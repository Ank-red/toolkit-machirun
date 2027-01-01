<script lang="ts">
  import { onMount, untrack } from "svelte";
  import {
    projectGeoToScreen,
    unprojectScreenToGeo,
    worldToGeo,
  } from "../core/geo.ts";
  import { hitTestMapFeatures } from "../core/geoHitTest.ts";
  import {
    basemapToBackgroundConfig,
    findNearestPlaceAtScreenPoint,
    resolveActiveBasemapId,
    validateMapAssetUrl,
  } from "../core/layers.ts";
  import {
    resolveCanvasCssColor,
    resolveCanvasThemeColors,
  } from "../core/mapCanvasBackground.ts";
  import {
    clampCenterToMaxBounds,
    computeEffectiveMinZoom,
    computeFitBoundsViewport,
    DEFAULT_MAX_BOUNDS_PADDING_RATIO,
  } from "../core/mapCanvasBounds.ts";
  import { renderMapCanvasFrame } from "../core/mapCanvasRenderer.ts";
  import type {
    CanvasImageCacheEntry,
    CanvasThemeColors,
  } from "../core/mapCanvasRenderer.ts";
  import type { MapCanvasProps } from "../core/svelteComponentProps.ts";
  import type {
    GeoBounds,
    GeoPoint,
    MapBackgroundConfig,
    MapOrientationMode,
    MapViewport,
  } from "../core/types.ts";

  const MAX_TILE_CACHE_ENTRIES = 128;
  const CLICK_MOVE_THRESHOLD_PX = 6;
  const FOLLOW_CENTER_EPSILON_DEG = 3.2e-6;
  const HEADING_BEARING_EPSILON_DEG = 0.8;
  const DEFAULT_CENTER: GeoPoint = { lon: 0, lat: 0 };
  const DEFAULT_THEME_COLORS: CanvasThemeColors = {
    bgSurface: "#1d1b20",
    outlineColor: "#49454f",
    primaryColor: "#6750a4",
    onSurfaceColor: "#e6e1e5",
  };

  let {
    layers,
    background = { kind: "none" },
    basemaps = [],
    activeBasemapId = $bindable<string>(""),
    onBasemapChange,
    showBasemapSwitcher = true,
    coordinateTransform,
    center = $bindable<GeoPoint>(DEFAULT_CENTER),
    zoom = $bindable<number>(14),
    bearingDeg = $bindable<number>(0),
    orientationMode = $bindable<MapOrientationMode>("north-up"),
    followPosition = $bindable<boolean>(false),
    minZoom = 1,
    maxZoom = 20,
    maxBounds,
    maxBoundsPaddingRatio = DEFAULT_MAX_BOUNDS_PADDING_RATIO,
    selectedFeature = null,
    highlightedFeatures,
    allowHiddenPoiSelect = false,
    showNavigationControls = true,
    routePlan = null,
    position = null,
    onSelectFeature,
    onViewportChange,
    ariaLabel = "インタラクティブ地図",
  }: MapCanvasProps = $props();

  let containerEl = $state<HTMLDivElement | undefined>(undefined);
  let canvasEl = $state<HTMLCanvasElement | undefined>(undefined);
  let themeProbeEl = $state<HTMLSpanElement | undefined>(undefined);
  let widthPx = $state(0);
  let heightPx = $state(0);
  let renderTick = $state(0);

  const tileCache = new Map<string, CanvasImageCacheEntry>();
  let bgImageUrl = "";
  let bgImageEntry: CanvasImageCacheEntry | null = null;
  let cachedTheme: CanvasThemeColors = DEFAULT_THEME_COLORS;
  let rafId = 0;

  const activePointers = new Map<number, { x: number; y: number }>();
  let dragStartPoint: { x: number; y: number } | null = null;
  let didDragMove = false;
  let lastPinchDist = 0;
  let prevOrientationMode: MapOrientationMode = orientationMode;

  const resolvedBasemapId = $derived(
    resolveActiveBasemapId(basemaps, activeBasemapId),
  );
  const activeBasemap = $derived(
    basemaps.find((entry) => entry.id === resolvedBasemapId) ?? null,
  );
  const effectiveBackground = $derived<MapBackgroundConfig>(
    activeBasemap ? basemapToBackgroundConfig(activeBasemap) : background,
  );
  const activeTileSize = $derived(
    effectiveBackground.kind === "xyz"
      ? (effectiveBackground.tileSize ?? 256)
      : 256,
  );
  const effectiveMinZoom = $derived(
    computeEffectiveMinZoom(
      minZoom,
      maxBounds,
      { widthPx, heightPx },
      { tileSize: activeTileSize, maxZoom },
    ),
  );

  const currentViewport = $derived<MapViewport>({
    center,
    zoom,
    widthPx,
    heightPx,
    bearingDeg,
    tileSize: activeTileSize,
  });

  /**
   * 指定された地理境界が画面内に収まるよう明示的にビューポートを移動・拡縮する
   *
   * `layers` 参照更新では自動呼び出しされない。
   *
   * @param bounds 表示したい地理境界
   * @param paddingPx 内側余白（CSS px、既定 `24`）
   */
  export function fitToBounds(bounds: GeoBounds, paddingPx: number = 24): void {
    const fitted = computeFitBoundsViewport(bounds, widthPx, heightPx, {
      paddingPx,
      minZoom: effectiveMinZoom,
      maxZoom,
      tileSize: activeTileSize,
    });
    if (!fitted) return;
    zoom = fitted.zoom;
    center = clampCenterToMaxBounds(
      fitted.center,
      maxBounds,
      maxBoundsPaddingRatio,
    );
    notifyViewport();
  }

  function wrap360(deg: number): number {
    return ((deg % 360) + 360) % 360;
  }

  function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number {
    return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
  }

  function scheduleRender(renderDeps?: readonly unknown[]): void {
    // 非同期 rAF 描画の前に依存配列を同期評価させ、トランスパイラによる依存読取の削除を防ぐ
    if (renderDeps !== undefined && renderDeps.length === 0) return;
    if (rafId !== 0) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      draw();
    });
  }

  function createCachedImage(safeUrl: string): CanvasImageCacheEntry {
    const image = new Image();
    image.crossOrigin = "anonymous";
    const entry: CanvasImageCacheEntry = { image, status: "loading" };
    image.onload = () => {
      entry.status = "loaded";
      renderTick += 1;
      scheduleRender();
    };
    image.onerror = () => {
      entry.status = "error";
      renderTick += 1;
      scheduleRender();
    };
    image.src = safeUrl;
    return entry;
  }

  function peekTileCache(url: string): CanvasImageCacheEntry | null {
    const safeUrl = validateMapAssetUrl(url);
    if (!safeUrl) return null;
    return tileCache.get(safeUrl) ?? null;
  }

  function touchTileCache(url: string): CanvasImageCacheEntry | null {
    const safeUrl = validateMapAssetUrl(url);
    if (!safeUrl) return null;

    const existing = tileCache.get(safeUrl);
    if (existing) {
      tileCache.delete(safeUrl);
      tileCache.set(safeUrl, existing);
      return existing;
    }

    const entry = createCachedImage(safeUrl);
    tileCache.set(safeUrl, entry);
    while (tileCache.size > MAX_TILE_CACHE_ENTRIES) {
      const oldestKey = tileCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = tileCache.get(oldestKey);
      if (oldest && oldest.status === "loading") {
        oldest.image.src = "";
      }
      tileCache.delete(oldestKey);
    }
    return entry;
  }

  function ensureBackgroundImage(rawUrl: string): CanvasImageCacheEntry | null {
    const safeUrl = validateMapAssetUrl(rawUrl);
    if (!safeUrl) return null;
    if (bgImageUrl === safeUrl && bgImageEntry) return bgImageEntry;
    bgImageUrl = safeUrl;
    bgImageEntry = createCachedImage(safeUrl);
    return bgImageEntry;
  }

  function resolveDocumentPrefersDark(
    canvasStyles: CSSStyleDeclaration,
  ): boolean {
    if (typeof document !== "undefined") {
      for (const el of [document.documentElement, document.body]) {
        if (!el) continue;
        const explicit =
          el.getAttribute("data-aq-theme") ?? el.getAttribute("data-theme");
        if (explicit === "dark") return true;
        if (explicit === "light") return false;
        if (el.classList?.contains("dark")) return true;
        if (el.classList?.contains("light")) return false;
      }
    }
    const scheme = canvasStyles.colorScheme?.trim();
    if (scheme === "dark") return true;
    if (scheme === "light") return false;
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function"
    ) {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    return true;
  }

  function refreshThemeColors(): void {
    const canvas = canvasEl;
    if (!canvas || typeof getComputedStyle !== "function") return;
    const canvasStyles = getComputedStyle(canvas);
    const preferDark = resolveDocumentPrefersDark(canvasStyles);
    const probeStyles = themeProbeEl ? getComputedStyle(themeProbeEl) : null;
    const readToken = (
      probeValue: string | undefined,
      cssVarName: string,
      fallback: string,
    ): string => {
      const fromProbe = resolveCanvasCssColor(probeValue, "", preferDark);
      if (fromProbe) return fromProbe;
      return resolveCanvasCssColor(
        canvasStyles.getPropertyValue(cssVarName),
        fallback,
        preferDark,
      );
    };
    cachedTheme = resolveCanvasThemeColors(
      {
        bgSurface: readToken(
          probeStyles?.backgroundColor,
          "--surface-container-low",
          DEFAULT_THEME_COLORS.bgSurface,
        ),
        outlineColor: readToken(
          probeStyles?.borderTopColor,
          "--outline-variant",
          DEFAULT_THEME_COLORS.outlineColor,
        ),
        primaryColor: readToken(
          probeStyles?.outlineColor,
          "--primary",
          DEFAULT_THEME_COLORS.primaryColor,
        ),
        onSurfaceColor: readToken(
          probeStyles?.color,
          "--on-surface",
          DEFAULT_THEME_COLORS.onSurfaceColor,
        ),
      },
      DEFAULT_THEME_COLORS,
      preferDark,
    );
  }

  function draw(): void {
    const canvas = canvasEl;
    if (!canvas || widthPx <= 0 || heightPx <= 0) return;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const targetW = Math.round(widthPx * dpr);
    const targetH = Math.round(heightPx * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    renderMapCanvasFrame({
      ctx,
      viewport: currentViewport,
      theme: cachedTheme,
      background: effectiveBackground,
      layers,
      selectedFeature,
      highlightedFeatures,
      routePlan,
      position,
      coordinateTransform,
      getBackgroundImage: ensureBackgroundImage,
      getTileImage: touchTileCache,
      peekTileImage: peekTileCache,
    });
    ctx.restore();
  }

  function notifyViewport(): void {
    onViewportChange?.(currentViewport);
  }

  function panByPixels(dx: number, dy: number): void {
    const vp = currentViewport;
    const rawCenter = unprojectScreenToGeo(
      { x: vp.widthPx * 0.5 - dx, y: vp.heightPx * 0.5 - dy },
      vp,
    );
    center = clampCenterToMaxBounds(
      rawCenter,
      maxBounds,
      maxBoundsPaddingRatio,
    );
    notifyViewport();
  }

  function zoomAroundPoint(
    nextZoomRaw: number,
    focalX: number,
    focalY: number,
  ): void {
    const nextZoom = Math.max(effectiveMinZoom, Math.min(maxZoom, nextZoomRaw));
    if (nextZoom === zoom) return;
    const vp = currentViewport;
    const beforeGeo = unprojectScreenToGeo({ x: focalX, y: focalY }, vp);
    const afterVp: MapViewport = { ...vp, zoom: nextZoom };
    const afterPt = projectGeoToScreen(beforeGeo, afterVp);
    zoom = nextZoom;
    const rawCenter = unprojectScreenToGeo(
      {
        x: vp.widthPx * 0.5 + (afterPt.x - focalX),
        y: vp.heightPx * 0.5 + (afterPt.y - focalY),
      },
      afterVp,
    );
    center = clampCenterToMaxBounds(
      rawCenter,
      maxBounds,
      maxBoundsPaddingRatio,
    );
    notifyViewport();
  }

  function getCanvasLocalPoint(event: PointerEvent | WheelEvent): {
    x: number;
    y: number;
  } {
    const rect = canvasEl?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function handlePointerDown(event: PointerEvent): void {
    const pt = getCanvasLocalPoint(event);
    canvasEl?.setPointerCapture(event.pointerId);
    activePointers.set(event.pointerId, pt);
    if (activePointers.size === 1) {
      dragStartPoint = pt;
      didDragMove = false;
    } else if (activePointers.size === 2) {
      const [p1, p2] = [...activePointers.values()];
      lastPinchDist = p1 && p2 ? Math.hypot(p2.x - p1.x, p2.y - p1.y) : 0;
      didDragMove = true;
    }
  }

  function handlePointerMove(event: PointerEvent): void {
    const prev = activePointers.get(event.pointerId);
    if (!prev) return;
    const next = getCanvasLocalPoint(event);
    activePointers.set(event.pointerId, next);

    if (activePointers.size === 1) {
      if (
        dragStartPoint &&
        Math.hypot(next.x - dragStartPoint.x, next.y - dragStartPoint.y) >
          CLICK_MOVE_THRESHOLD_PX
      ) {
        didDragMove = true;
        if (followPosition) followPosition = false;
      }
      panByPixels(next.x - prev.x, next.y - prev.y);
    } else if (activePointers.size === 2) {
      const [p1, p2] = [...activePointers.values()];
      if (!p1 || !p2) return;
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      if (lastPinchDist > 1 && dist > 1) {
        if (followPosition) followPosition = false;
        zoomAroundPoint(
          zoom + Math.log2(dist / lastPinchDist),
          (p1.x + p2.x) * 0.5,
          (p1.y + p2.y) * 0.5,
        );
      }
      lastPinchDist = dist;
    }
  }

  function handlePointerUp(event: PointerEvent): void {
    const wasSingle = activePointers.size === 1;
    const pt = getCanvasLocalPoint(event);
    activePointers.delete(event.pointerId);
    if (canvasEl?.hasPointerCapture(event.pointerId)) {
      canvasEl.releasePointerCapture(event.pointerId);
    }
    if (wasSingle && !didDragMove && onSelectFeature) {
      const hit = allowHiddenPoiSelect
        ? findNearestPlaceAtScreenPoint(pt, layers, currentViewport)
        : hitTestMapFeatures(pt, layers, currentViewport, { selectedFeature });
      onSelectFeature(hit);
    }
    if (activePointers.size === 0) {
      dragStartPoint = null;
      didDragMove = false;
      lastPinchDist = 0;
    }
  }

  function handlePointerCancel(event: PointerEvent): void {
    activePointers.delete(event.pointerId);
    if (canvasEl?.hasPointerCapture(event.pointerId)) {
      canvasEl.releasePointerCapture(event.pointerId);
    }
    if (activePointers.size === 0) {
      dragStartPoint = null;
      didDragMove = false;
      lastPinchDist = 0;
    }
  }

  function handleWheel(event: WheelEvent): void {
    event.preventDefault();
    const pt = getCanvasLocalPoint(event);
    zoomAroundPoint(zoom + (event.deltaY < 0 ? 0.5 : -0.5), pt.x, pt.y);
  }

  function selectBasemap(id: string): void {
    if (id === resolvedBasemapId) return;
    activeBasemapId = id;
    onBasemapChange?.(id);
  }

  function toggleOrientationMode(): void {
    const nextMode: MapOrientationMode =
      orientationMode === "north-up" ? "heading-up" : "north-up";
    orientationMode = nextMode;
    prevOrientationMode = nextMode;
    if (nextMode === "north-up") {
      bearingDeg = 0;
      notifyViewport();
      return;
    }
    const yaw = position?.yawDeg;
    if (yaw !== undefined && Number.isFinite(yaw)) {
      bearingDeg = wrap360(yaw);
    }
    notifyViewport();
  }

  function recenterOnPosition(): void {
    if (!position) return;
    followPosition = true;
    const target = coordinateTransform
      ? worldToGeo(
          { x: position.x, y: position.y, z: position.z },
          coordinateTransform,
        )
      : { lon: position.x, lat: position.z, alt: position.y };
    center = clampCenterToMaxBounds(
      { lon: target.lon, lat: target.lat },
      maxBounds,
      maxBoundsPaddingRatio,
    );
    notifyViewport();
  }

  $effect(() => {
    const mode = orientationMode;
    const currentBearing = untrack(() => bearingDeg);
    const switchedToHeadingUp =
      mode === "heading-up" && prevOrientationMode !== "heading-up";
    prevOrientationMode = mode;

    if (mode === "north-up") {
      if (currentBearing !== 0) {
        bearingDeg = 0;
      }
      // north-up 時は yawDeg を読まない単方向制御とし、古い方位での再上書きを防ぐ
      return;
    }
    const yaw = position?.yawDeg;
    if (yaw !== undefined && Number.isFinite(yaw)) {
      const targetBearing = wrap360(yaw);
      const diff = shortestAngleDiffDeg(currentBearing, targetBearing);
      if (
        switchedToHeadingUp ||
        Math.abs(diff) >= HEADING_BEARING_EPSILON_DEG
      ) {
        bearingDeg = targetBearing;
      }
    }
  });

  $effect(() => {
    const shouldFollow = followPosition;
    const pos = position;
    const transform = coordinateTransform;
    if (!shouldFollow || !pos) return;
    const nextGeo = transform
      ? worldToGeo({ x: pos.x, y: pos.y, z: pos.z }, transform)
      : { lon: pos.x, lat: pos.z, alt: pos.y };
    const clamped = clampCenterToMaxBounds(
      { lon: nextGeo.lon, lat: nextGeo.lat },
      maxBounds,
      maxBoundsPaddingRatio,
    );
    const currentCenter = untrack(() => center);
    if (
      Math.abs(currentCenter.lon - clamped.lon) >= FOLLOW_CENTER_EPSILON_DEG ||
      Math.abs(currentCenter.lat - clamped.lat) >= FOLLOW_CENTER_EPSILON_DEG
    ) {
      center = clamped;
    }
  });

  $effect(() => {
    if (!maxBounds) return;
    const minZ = effectiveMinZoom;
    const currentZoom = untrack(() => zoom);
    if (currentZoom < minZ) {
      zoom = minZ;
    }
    const currentCenter = untrack(() => center);
    const clamped = clampCenterToMaxBounds(
      currentCenter,
      maxBounds,
      maxBoundsPaddingRatio,
    );
    if (
      clamped.lon !== currentCenter.lon ||
      clamped.lat !== currentCenter.lat
    ) {
      center = clamped;
    }
  });

  $effect(() => {
    scheduleRender([
      layers,
      background,
      basemaps,
      activeBasemapId,
      effectiveBackground,
      coordinateTransform,
      center,
      zoom,
      bearingDeg,
      orientationMode,
      followPosition,
      maxBounds,
      effectiveMinZoom,
      widthPx,
      heightPx,
      selectedFeature,
      highlightedFeatures,
      routePlan,
      position,
      renderTick,
    ]);
  });

  onMount(() => {
    const el = containerEl;
    if (!el) return;
    let disposed = false;
    const updateSize = (): void => {
      const rect = el.getBoundingClientRect();
      widthPx = Math.max(0, Math.floor(rect.width));
      heightPx = Math.max(0, Math.floor(rect.height));
    };
    updateSize();
    refreshThemeColors();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    const notifyThemeChanged = (): void => {
      if (disposed) return;
      refreshThemeColors();
      renderTick += 1;
      scheduleRender();
    };
    let themeObserver: MutationObserver | null = null;
    if (
      typeof MutationObserver !== "undefined" &&
      typeof document !== "undefined" &&
      document.documentElement
    ) {
      const themeAttrFilter = ["class", "data-theme", "data-aq-theme", "style"];
      themeObserver = new MutationObserver(notifyThemeChanged);
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: themeAttrFilter,
      });
      if (document.body) {
        themeObserver.observe(document.body, {
          attributes: true,
          attributeFilter: themeAttrFilter,
        });
      }
      if (document.head) {
        themeObserver.observe(document.head, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      }
    }
    const colorSchemeMql =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    colorSchemeMql?.addEventListener?.("change", notifyThemeChanged);
    const fontReady =
      typeof document !== "undefined" ? document.fonts?.ready : undefined;
    if (fontReady !== undefined) {
      void fontReady.then(() => {
        if (disposed) return;
        renderTick += 1;
        scheduleRender();
      });
    }
    return () => {
      disposed = true;
      observer.disconnect();
      themeObserver?.disconnect();
      colorSchemeMql?.removeEventListener?.("change", notifyThemeChanged);
      if (rafId !== 0) cancelAnimationFrame(rafId);
      tileCache.clear();
      bgImageEntry = null;
    };
  });
</script>

<div class="ank-map-canvas-host" bind:this={containerEl}>
  <span bind:this={themeProbeEl} class="ank-map-theme-probe" aria-hidden="true"
  ></span>
  <canvas
    bind:this={canvasEl}
    class="ank-map-canvas"
    aria-label={ariaLabel}
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={handlePointerUp}
    onpointercancel={handlePointerCancel}
    onwheel={handleWheel}
  ></canvas>

  {#if showNavigationControls}
    <nav class="ank-map-nav-controls" aria-label="地図操作コントロール">
      <button
        type="button"
        class={[
          "circle small elevated",
          orientationMode === "heading-up" ? "primary" : "surface-container",
        ]}
        aria-pressed={orientationMode === "heading-up"}
        aria-label={orientationMode === "heading-up"
          ? "北向き固定へ切替"
          : "進行方向追従へ切替"}
        title={orientationMode === "heading-up" ? "進行方向上向き" : "北上向き"}
        onclick={toggleOrientationMode}
      >
        <i
          aria-hidden="true"
          class="ank-compass-needle"
          style={`transform: rotate(${-bearingDeg}deg);`}>explore</i
        >
      </button>

      {#if position}
        <button
          type="button"
          class={[
            "circle small elevated",
            followPosition ? "primary" : "surface-container",
          ]}
          aria-pressed={followPosition}
          aria-label="現在地へ戻って追従"
          title="現在地へ追従"
          onclick={recenterOnPosition}
        >
          <i aria-hidden="true">my_location</i>
        </button>
      {/if}
    </nav>
  {/if}

  {#if showBasemapSwitcher && basemaps.length > 1}
    <nav class="ank-map-basemap-switcher" aria-label="背景地図切替">
      {#each basemaps as entry (entry.id)}
        <button
          type="button"
          class={[
            "small elevated ank-basemap-btn",
            entry.id === resolvedBasemapId ? "primary" : "surface-container",
          ]}
          aria-pressed={entry.id === resolvedBasemapId}
          title={entry.attribution ?? entry.label}
          onclick={() => selectBasemap(entry.id)}
        >
          {entry.label}
        </button>
      {/each}
    </nav>
  {/if}
</div>

<style>
  .ank-map-canvas-host {
    position: relative;
    inline-size: 100%;
    min-inline-size: 0;
    block-size: 100%;
    min-block-size: var(--ank-map-min-height, 180px);
    overflow: hidden;
    touch-action: none;
  }

  .ank-map-theme-probe {
    position: absolute;
    visibility: hidden;
    inline-size: 0;
    block-size: 0;
    overflow: hidden;
    color: var(--on-surface, #e6e1e5);
    background-color: var(--surface-container-low, #1d1b20);
    border-block-start: 0 solid var(--outline-variant, #49454f);
    outline: 0 solid var(--primary, #6750a4);
    pointer-events: none;
  }

  .ank-map-canvas {
    display: block;
    inline-size: 100%;
    block-size: 100%;
    cursor: grab;
  }

  .ank-map-canvas:active {
    cursor: grabbing;
  }

  .ank-map-nav-controls {
    position: absolute;
    inset-block-start: 0.75rem;
    inset-inline-end: 0.75rem;
    z-index: 2;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin: 0;
  }

  .ank-map-basemap-switcher {
    position: absolute;
    inset-block-end: 2.5rem;
    inset-inline-start: 0.75rem;
    z-index: 2;
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    max-inline-size: calc(100% - 1.5rem);
    margin: 0;
  }

  .ank-basemap-btn {
    min-inline-size: 0;
    block-size: 1.75rem;
    margin: 0;
    padding-inline: 0.6rem;
    font-size: 0.75rem;
  }

  .ank-compass-needle {
    display: inline-block;
    transition: transform 120ms linear;
  }
</style>
