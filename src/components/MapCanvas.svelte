<script lang="ts">
  import { onMount } from "svelte";
  import {
    hitTestMapFeatures,
    projectGeoToScreen,
    unprojectScreenToGeo,
  } from "../core/geo.ts";
  import { validateMapAssetUrl } from "../core/layers.ts";
  import { renderMapCanvasFrame } from "../core/mapCanvasRenderer.ts";
  import type { CanvasImageCacheEntry } from "../core/mapCanvasRenderer.ts";
  import type {
    GeoPoint,
    MapBackgroundConfig,
    MapFeature,
    MapFeatureHit,
    MapLayerSource,
    MapViewport,
    PositionSample,
    PositionSnapshot,
    RoutePlan,
    WorldCoordinateTransform,
  } from "../core/types.ts";

  interface Props {
    /** 表示対象のレイヤー群 */
    layers: readonly MapLayerSource[];
    /** 背景描画設定（既定 `{ kind: "none" }`） */
    background?: MapBackgroundConfig;
    /** ワールド座標⇔地理座標変換（経路・現在地描画時に使用） */
    coordinateTransform?: WorldCoordinateTransform;
    /** 中心地理座標（`$bindable`） */
    center?: GeoPoint;
    /** ズームレベル（`$bindable`） */
    zoom?: number;
    /** 最小ズームレベル */
    minZoom?: number;
    /** 最大ズームレベル */
    maxZoom?: number;
    /** 選択中の地物（強調ハイライト） */
    selectedFeature?: MapFeature | null;
    /** 描画する探索済み経路計画 */
    routePlan?: RoutePlan | null;
    /** 現在地・方位サンプルまたはスナップショット */
    position?: PositionSample | PositionSnapshot | null;
    /** 地物選択時のコールバック */
    onSelectFeature?: (hit: MapFeatureHit | null) => void;
    /** ビューポート変更時のコールバック */
    onViewportChange?: (viewport: MapViewport) => void;
    /** Canvas のアクセシブルラベル */
    ariaLabel?: string;
  }

  const MAX_TILE_CACHE_ENTRIES = 128;
  const CLICK_MOVE_THRESHOLD_PX = 6;
  const DEFAULT_CENTER: GeoPoint = { lon: 0, lat: 0 };

  let {
    layers,
    background = { kind: "none" },
    coordinateTransform = undefined,
    center = $bindable<GeoPoint>(DEFAULT_CENTER),
    zoom = $bindable<number>(14),
    minZoom = 1,
    maxZoom = 20,
    selectedFeature = null,
    routePlan = null,
    position = null,
    onSelectFeature = undefined,
    onViewportChange = undefined,
    ariaLabel = "インタラクティブ地図",
  }: Props = $props();

  let containerEl = $state<HTMLDivElement | undefined>(undefined);
  let canvasEl = $state<HTMLCanvasElement | undefined>(undefined);
  let widthPx = $state(0);
  let heightPx = $state(0);
  let renderTick = $state(0);

  const tileCache = new Map<string, CanvasImageCacheEntry>();
  let bgImageUrl = "";
  let bgImageEntry: CanvasImageCacheEntry | null = null;
  let rafId = 0;

  const activePointers = new Map<number, { x: number; y: number }>();
  let dragStartPoint: { x: number; y: number } | null = null;
  let didDragMove = false;
  let lastPinchDist = 0;

  const currentViewport = $derived<MapViewport>({
    center,
    zoom,
    widthPx,
    heightPx,
    tileSize: background.kind === "xyz" ? (background.tileSize ?? 256) : 256,
  });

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

  function touchTileCache(url: string): CanvasImageCacheEntry | null {
    const safeUrl = validateMapAssetUrl(url);
    if (!safeUrl) return null;

    const existing = tileCache.get(safeUrl);
    if (existing) {
      // LRU 更新（削除→再挿入で末尾を最新扱い）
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

    const styles = getComputedStyle(canvas);
    ctx.save();
    ctx.scale(dpr, dpr);
    renderMapCanvasFrame({
      ctx,
      viewport: currentViewport,
      theme: {
        bgSurface:
          styles.getPropertyValue("--surface-container-low").trim() ||
          "#1d1b20",
        outlineColor:
          styles.getPropertyValue("--outline-variant").trim() || "#49454f",
        primaryColor: styles.getPropertyValue("--primary").trim() || "#6750a4",
        onSurfaceColor:
          styles.getPropertyValue("--on-surface").trim() || "#e6e1e5",
      },
      background,
      layers,
      selectedFeature,
      routePlan,
      position,
      coordinateTransform,
      getBackgroundImage: ensureBackgroundImage,
      getTileImage: touchTileCache,
    });
    ctx.restore();
  }

  function notifyViewport(): void {
    onViewportChange?.(currentViewport);
  }

  function panByPixels(dx: number, dy: number): void {
    const vp = currentViewport;
    center = unprojectScreenToGeo(
      { x: vp.widthPx * 0.5 - dx, y: vp.heightPx * 0.5 - dy },
      vp,
    );
    notifyViewport();
  }

  function zoomAroundPoint(
    nextZoomRaw: number,
    focalX: number,
    focalY: number,
  ): void {
    const nextZoom = Math.max(minZoom, Math.min(maxZoom, nextZoomRaw));
    if (nextZoom === zoom) return;
    const vp = currentViewport;
    const beforeGeo = unprojectScreenToGeo({ x: focalX, y: focalY }, vp);
    const afterVp: MapViewport = { ...vp, zoom: nextZoom };
    const afterPt = projectGeoToScreen(beforeGeo, afterVp);
    zoom = nextZoom;
    center = unprojectScreenToGeo(
      {
        x: vp.widthPx * 0.5 + (afterPt.x - focalX),
        y: vp.heightPx * 0.5 + (afterPt.y - focalY),
      },
      afterVp,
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
      }
      panByPixels(next.x - prev.x, next.y - prev.y);
    } else if (activePointers.size === 2) {
      const [p1, p2] = [...activePointers.values()];
      if (!p1 || !p2) return;
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      if (lastPinchDist > 1 && dist > 1) {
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
      onSelectFeature(hitTestMapFeatures(pt, layers, currentViewport));
    }
    if (activePointers.size === 0) {
      dragStartPoint = null;
      lastPinchDist = 0;
    }
  }

  function handleWheel(event: WheelEvent): void {
    event.preventDefault();
    const pt = getCanvasLocalPoint(event);
    zoomAroundPoint(zoom + (event.deltaY < 0 ? 0.5 : -0.5), pt.x, pt.y);
  }

  $effect(() => {
    scheduleRender([
      layers,
      background,
      coordinateTransform,
      center,
      zoom,
      widthPx,
      heightPx,
      selectedFeature,
      routePlan,
      position,
      renderTick,
    ]);
  });

  onMount(() => {
    const el = containerEl;
    if (!el) return;
    const updateSize = (): void => {
      const rect = el.getBoundingClientRect();
      widthPx = Math.max(0, Math.floor(rect.width));
      heightPx = Math.max(0, Math.floor(rect.height));
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (rafId !== 0) cancelAnimationFrame(rafId);
      tileCache.clear();
      bgImageEntry = null;
    };
  });
</script>

<div class="ank-map-canvas-host" bind:this={containerEl}>
  <canvas
    bind:this={canvasEl}
    class="ank-map-canvas"
    aria-label={ariaLabel}
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={handlePointerUp}
    onpointercancel={handlePointerUp}
    onwheel={handleWheel}
  ></canvas>
</div>

<style>
  .ank-map-canvas-host {
    block-size: 100%;
    inline-size: 100%;
    min-block-size: 240px;
    overflow: hidden;
    position: relative;
    touch-action: none;
  }

  .ank-map-canvas {
    block-size: 100%;
    cursor: grab;
    display: block;
    inline-size: 100%;
  }

  .ank-map-canvas:active {
    cursor: grabbing;
  }
</style>
