/**
 * HTML5 2D Canvas 地図描画ヘルパー（`MapCanvas.svelte` 内部用）
 *
 * 背景描画（`mapCanvasBackground.ts`）、オーバーレイ描画（`mapCanvasOverlays.ts`）、
 * 水平維持ラベルキュー（`mapCanvasLabels.ts`）を統括し、建物ポリゴンと道路 2 パス描画を実行する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { projectGeoToScreen } from "./geo.ts";
import {
  isMapLayerCategory,
  MAP_CATEGORY_SPECS,
  resolveCategorySpec,
} from "./layers.ts";
import { drawMapBackground, drawMapScaleBar } from "./mapCanvasBackground.ts";
import {
  computeViewportGeoBounds,
  getFeatureGeoBounds,
  intersectsGeoBounds,
} from "./mapCanvasBounds.ts";
import {
  CanvasLabelQueue,
  LABEL_PRIORITY,
  MAP_FONT_FAMILY,
  resolveFacilityLabelTier,
} from "./mapCanvasLabels.ts";
import {
  drawCurrentPositionOverlay,
  drawHighlightedFeaturesOverlay,
  drawRouteOverlay,
} from "./mapCanvasOverlays.ts";
import {
  getCachedRoadLayerData,
  isRailwayFeature,
  isSameFeature,
  resolveVisibleRoadSegments,
} from "./mapCanvasRoadCache.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  CanvasImageCacheEntry,
  CanvasThemeColors,
} from "./mapCanvasBackground.ts";
import type { RoadSegmentDrawItem } from "./mapCanvasRoadCache.ts";
import type {
  GeoBounds,
  GeoPosition,
  MapBackgroundConfig,
  MapFeature,
  MapLayerCategory,
  MapLayerSource,
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoutePlan,
  WorldCoordinateTransform,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

export type { CanvasImageCacheEntry, CanvasThemeColors };

const VIEWPORT_CULL_PAD_PX = 64;
const ROAD_CASING_MIN_ZOOM = 13;
const FOOTWAY_DASH_PATTERN: readonly number[] = [4, 4];
const TUNNEL_DASH_PATTERN: readonly number[] = [8, 5];
const TUNNEL_ALPHA_FACTOR = 0.58;
const DEFAULT_RAILWAY_DASH_PATTERN: readonly number[] = [8, 8];

const LABEL_MIN_ZOOM_BY_CATEGORY: Record<MapLayerCategory, number> = {
  "bus-stop": 15,
  landmark: 10.5,
  railway: 10.5,
  public: 13.5,
  tourism: 13.5,
  shop: 13.5,
  "bus-route": 14,
  road: 15,
  building: 99,
  custom: 15,
};

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 1 フレーム描画に必要な入力セット */
export interface MapCanvasRenderParams {
  /** 2D 描画コンテキスト */
  readonly ctx: CanvasRenderingContext2D;
  /** 現在のビューポート */
  readonly viewport: MapViewport;
  /** テーマ色 */
  readonly theme: CanvasThemeColors;
  /** 背景設定 */
  readonly background: MapBackgroundConfig;
  /** 表示対象レイヤー群 */
  readonly layers: readonly MapLayerSource[];
  /** 選択中地物 */
  readonly selectedFeature: MapFeature | null;
  /** 選択中地物の所属レイヤー ID（異レイヤー連番 ID 衝突回避用、省略可） */
  readonly selectedLayerId?: string | null;
  /** 親レイヤー非表示時でも強調表示する検索結果一覧 */
  readonly highlightedFeatures?: readonly MapSearchResult[];
  /** 探索済み経路計画 */
  readonly routePlan: RoutePlan | null;
  /** 現在地サンプル／スナップショット */
  readonly position: PositionSample | PositionSnapshot | null;
  /** ワールド⇔地理座標変換 */
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** 背景画像取得関数 */
  readonly getBackgroundImage: (url: string) => CanvasImageCacheEntry | null;
  /** XYZ タイル画像取得関数（LRU 更新込み） */
  readonly getTileImage: (url: string) => CanvasImageCacheEntry | null;
  /** 新規通信を起こさずキャッシュ済みタイルのみ確認する関数（省略可） */
  readonly peekTileImage?: (url: string) => CanvasImageCacheEntry | null;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 地図フレーム全体を 2D Canvas へ描画する
 */
export function renderMapCanvasFrame(params: MapCanvasRenderParams): void {
  const { ctx, viewport, theme } = params;
  ctx.fillStyle = theme.bgSurface;
  ctx.fillRect(0, 0, viewport.widthPx, viewport.heightPx);

  const viewportBounds = computeViewportGeoBounds(
    viewport,
    viewport.widthPx,
    viewport.heightPx,
    VIEWPORT_CULL_PAD_PX,
  );
  const labelQueue = new CanvasLabelQueue(viewport.widthPx, viewport.heightPx);
  drawMapBackground({
    ctx,
    viewport,
    background: params.background,
    theme,
    getBackgroundImage: params.getBackgroundImage,
    getTileImage: params.getTileImage,
    ...(params.peekTileImage ? { peekTileImage: params.peekTileImage } : {}),
  });
  drawLayers(
    ctx,
    viewport,
    viewportBounds,
    params.layers,
    params.selectedFeature,
    params.selectedLayerId ?? null,
    theme,
    labelQueue,
  );
  drawRouteOverlay(
    ctx,
    viewport,
    params.routePlan,
    params.coordinateTransform,
    theme,
    labelQueue,
  );
  drawHighlightedFeaturesOverlay(
    ctx,
    viewport,
    params.highlightedFeatures,
    theme,
    labelQueue,
  );
  drawCurrentPositionOverlay(
    ctx,
    viewport,
    params.position,
    params.coordinateTransform,
    theme.primaryColor,
  );
  labelQueue.flush(ctx, viewport.widthPx, viewport.heightPx);
  drawMapScaleBar(ctx, viewport, theme);
}

/**
 * CSS 色文字列（3/4/6/8 桁 hex・カンマ/スペース区切り `rgb()`/`rgba()`）が暗色か判定する
 *
 * @param color CSS 色文字列
 * @returns 相対輝度が 128 未満（または解析不能時の既定）なら `true`
 */
export function isDarkColor(color: string): boolean {
  const trimmed = color.trim();
  const hex3 = /^#([0-9a-fA-F]{3,4})$/.exec(trimmed);
  if (hex3?.[1]) {
    const r = Number.parseInt(hex3[1][0]! + hex3[1][0]!, 16);
    const g = Number.parseInt(hex3[1][1]! + hex3[1][1]!, 16);
    const b = Number.parseInt(hex3[1][2]! + hex3[1][2]!, 16);
    return 0.299 * r + 0.587 * g + 0.114 * b < 128;
  }
  const hex6or8 = /^#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/.exec(trimmed);
  if (hex6or8?.[1]) {
    const r = Number.parseInt(hex6or8[1].slice(0, 2), 16);
    const g = Number.parseInt(hex6or8[1].slice(2, 4), 16);
    const b = Number.parseInt(hex6or8[1].slice(4, 6), 16);
    return 0.299 * r + 0.587 * g + 0.114 * b < 128;
  }
  const rgb =
    /^rgba?\(\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/i.exec(
      trimmed,
    );
  if (rgb?.[1] && rgb[2] && rgb[3]) {
    const toByte = (v: string): number =>
      v.endsWith("%") ? Number.parseFloat(v) * 2.55 : Number(v);
    return (
      0.299 * toByte(rgb[1]) + 0.587 * toByte(rgb[2]) + 0.114 * toByte(rgb[3]) <
      128
    );
  }
  return true;
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function drawLayers(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  viewportBounds: GeoBounds,
  layers: readonly MapLayerSource[],
  selectedFeature: MapFeature | null,
  selectedLayerId: string | null,
  theme: CanvasThemeColors,
  labelQueue: CanvasLabelQueue,
): void {
  const sorted = [...layers]
    .filter((layer) => layer.visible)
    .sort((a, b) => {
      const za = a.entry.zIndex ?? resolveCategorySpec(a.entry.category).zIndex;
      const zb = b.entry.zIndex ?? resolveCategorySpec(b.entry.category).zIndex;
      return za - zb;
    });

  const isDark = isDarkColor(theme.bgSurface);
  for (const layer of sorted) {
    const spec = resolveCategorySpec(layer.entry.category);
    const layerColor = layer.entry.color ?? spec.defaultColor;
    if (spec.category === "road") {
      drawRoadLayerTwoPass(
        ctx,
        vp,
        viewportBounds,
        layer,
        layerColor,
        spec.lineWidth,
        selectedFeature,
        selectedLayerId,
        theme,
        labelQueue,
      );
      continue;
    }

    const useCasing =
      vp.zoom >= ROAD_CASING_MIN_ZOOM && spec.category === "bus-route";
    for (const feature of layer.collection.features) {
      const featureBounds = getFeatureGeoBounds(feature);
      if (
        !featureBounds ||
        !intersectsGeoBounds(featureBounds, viewportBounds)
      ) {
        continue;
      }
      const isSelected = isSameFeature(
        selectedFeature,
        feature,
        selectedLayerId,
        layer.entry.id,
      );
      const color = feature.properties.color ?? layerColor;
      const strokeWidth = feature.properties.strokeWidth ?? spec.lineWidth;
      const { geometry } = feature;
      if (geometry.type === "Polygon") {
        drawPolygon(
          ctx,
          geometry.coordinates,
          vp,
          color,
          spec.category === "building",
          isDark,
          isSelected,
          theme,
        );
      } else if (geometry.type === "LineString") {
        if (isRailwayFeature(feature, spec.category)) {
          drawRailwayPolyline(
            ctx,
            geometry.coordinates,
            vp,
            feature.properties.color ??
              (spec.category === "railway"
                ? layerColor
                : MAP_CATEGORY_SPECS.railway.defaultColor),
            feature.properties.strokeWidth ??
              MAP_CATEGORY_SPECS.railway.lineWidth,
            isSelected,
            theme,
          );
          enqueueLineLabel(
            geometry.coordinates,
            vp,
            feature.properties.name,
            "railway",
            isSelected,
            theme,
            labelQueue,
          );
        } else {
          drawPolyline(
            ctx,
            geometry.coordinates,
            vp,
            color,
            strokeWidth,
            useCasing,
            isSelected,
            theme,
          );
          enqueueLineLabel(
            geometry.coordinates,
            vp,
            feature.properties.name,
            spec.category,
            isSelected,
            theme,
            labelQueue,
          );
        }
      } else if (geometry.type === "MultiLineString") {
        const isRail = isRailwayFeature(feature, spec.category);
        const railColor =
          feature.properties.color ??
          (spec.category === "railway"
            ? layerColor
            : MAP_CATEGORY_SPECS.railway.defaultColor);
        const railWidth =
          feature.properties.strokeWidth ??
          MAP_CATEGORY_SPECS.railway.lineWidth;
        for (const line of geometry.coordinates) {
          if (isRail) {
            drawRailwayPolyline(
              ctx,
              line,
              vp,
              railColor,
              railWidth,
              isSelected,
              theme,
            );
          } else {
            drawPolyline(
              ctx,
              line,
              vp,
              color,
              strokeWidth,
              useCasing,
              isSelected,
              theme,
            );
          }
        }
        const firstLine = geometry.coordinates[0];
        if (firstLine) {
          enqueueLineLabel(
            firstLine,
            vp,
            feature.properties.name,
            isRail ? "railway" : spec.category,
            isSelected,
            theme,
            labelQueue,
          );
        }
      } else if (geometry.type === "Point") {
        const isEntrance = feature.properties.featureKind === "entrance";
        const pointCategory = isMapLayerCategory(feature.properties.category)
          ? feature.properties.category
          : spec.category;
        const pointSpec = resolveCategorySpec(pointCategory);
        const tierSpec = resolveFacilityLabelTier(
          pointCategory,
          feature.properties,
        );
        drawPoint(
          ctx,
          geometry.coordinates,
          vp,
          feature.properties.color ??
            (pointCategory === spec.category
              ? layerColor
              : pointSpec.defaultColor),
          tierSpec.tier === "major"
            ? pointSpec.pointRadius + 1
            : pointSpec.pointRadius,
          isEntrance,
          tierSpec.minZoom,
          tierSpec.priority,
          tierSpec.fontSizePx,
          tierSpec.bold,
          isSelected,
          feature.properties.name,
          theme,
          labelQueue,
        );
      }
    }
  }
}

function drawRoadLayerTwoPass(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  viewportBounds: GeoBounds,
  layer: MapLayerSource,
  layerColor: string,
  defaultWidth: number,
  selectedFeature: MapFeature | null,
  selectedLayerId: string | null,
  theme: CanvasThemeColors,
  labelQueue: CanvasLabelQueue,
): void {
  const cached = getCachedRoadLayerData(layer.collection);
  const tunnelSegments = resolveVisibleRoadSegments(
    cached.tunnelSegments,
    vp,
    viewportBounds,
    layer.entry.id,
    layerColor,
    defaultWidth,
    selectedFeature,
    selectedLayerId,
  );
  const surfaceSegments = resolveVisibleRoadSegments(
    cached.surfaceSegments,
    vp,
    viewportBounds,
    layer.entry.id,
    layerColor,
    defaultWidth,
    selectedFeature,
    selectedLayerId,
  );
  const railwaySegments = resolveVisibleRoadSegments(
    cached.railwaySegments,
    vp,
    viewportBounds,
    layer.entry.id,
    MAP_CATEGORY_SPECS.railway.defaultColor,
    MAP_CATEGORY_SPECS.railway.lineWidth,
    selectedFeature,
    selectedLayerId,
  );
  if (
    tunnelSegments.length === 0 &&
    surfaceSegments.length === 0 &&
    railwaySegments.length === 0
  ) {
    return;
  }

  const useCasing = vp.zoom >= ROAD_CASING_MIN_ZOOM;
  const baseAlpha =
    typeof ctx.globalAlpha === "number" && Number.isFinite(ctx.globalAlpha)
      ? ctx.globalAlpha
      : 1;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // トンネル区間は通常地上道路より下層（先頭パス）に分離描画する
  if (tunnelSegments.length > 0) {
    drawRoadSegmentPass(
      ctx,
      tunnelSegments,
      vp,
      useCasing,
      true,
      baseAlpha,
      theme,
      labelQueue,
    );
  }
  if (surfaceSegments.length > 0) {
    drawRoadSegmentPass(
      ctx,
      surfaceSegments,
      vp,
      useCasing,
      false,
      baseAlpha,
      theme,
      labelQueue,
    );
  }

  ctx.setLineDash([]);
  ctx.globalAlpha = baseAlpha;
  ctx.restore();

  if (railwaySegments.length > 0) {
    for (const seg of railwaySegments) {
      drawRailwayPolyline(
        ctx,
        seg.coords,
        vp,
        seg.color,
        seg.width,
        seg.isSelected,
        theme,
      );
      enqueueLineLabel(
        seg.coords,
        vp,
        seg.name,
        "railway",
        seg.isSelected,
        theme,
        labelQueue,
      );
    }
  }
}

function drawRoadSegmentPass(
  ctx: CanvasRenderingContext2D,
  segments: readonly RoadSegmentDrawItem[],
  vp: MapViewport,
  useCasing: boolean,
  isTunnelPass: boolean,
  baseAlpha: number,
  theme: CanvasThemeColors,
  labelQueue: CanvasLabelQueue,
): void {
  const alphaScale = isTunnelPass ? TUNNEL_ALPHA_FACTOR : 1;
  for (const seg of segments) {
    if (seg.coords.length < 2) continue;
    if (seg.roadClass === "footway" && !seg.isSelected) continue;
    if (!useCasing && !seg.isSelected) continue;
    tracePolyline(ctx, seg.coords, vp);
    ctx.setLineDash(isTunnelPass ? [...TUNNEL_DASH_PATTERN] : []);
    ctx.strokeStyle = seg.isSelected ? theme.primaryColor : theme.bgSurface;
    ctx.globalAlpha = baseAlpha * (seg.isSelected ? 1 : 0.88) * alphaScale;
    ctx.lineWidth = seg.isSelected ? seg.width + 5 : seg.width + 3;
    ctx.stroke();
  }

  ctx.globalAlpha = baseAlpha * alphaScale;
  for (const seg of segments) {
    if (seg.coords.length < 2) continue;
    tracePolyline(ctx, seg.coords, vp);
    ctx.setLineDash(
      isTunnelPass
        ? [...TUNNEL_DASH_PATTERN]
        : seg.roadClass === "footway"
          ? [...FOOTWAY_DASH_PATTERN]
          : [],
    );
    ctx.strokeStyle = seg.color;
    ctx.lineWidth = seg.width;
    ctx.stroke();
    enqueueLineLabel(
      seg.coords,
      vp,
      seg.name,
      "road",
      seg.isSelected,
      theme,
      labelQueue,
    );
  }
}

function drawPolygon(
  ctx: CanvasRenderingContext2D,
  rings: readonly (readonly GeoPosition[])[],
  vp: MapViewport,
  color: string,
  isBuilding: boolean,
  isDark: boolean,
  isSelected: boolean,
  theme: CanvasThemeColors,
): void {
  if (rings.length === 0) return;
  ctx.save();
  ctx.beginPath();
  for (const ring of rings) {
    if (ring.length < 3) continue;
    ring.forEach((pos, idx) => {
      const pt = projectGeoToScreen({ lon: pos[0], lat: pos[1] }, vp);
      if (idx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.closePath();
  }
  if (isBuilding) {
    ctx.fillStyle = isSelected
      ? theme.primaryColor
      : isDark
        ? "#37474f"
        : "#cfd8dc";
    ctx.globalAlpha = isSelected ? 0.36 : isDark ? 0.42 : 0.65;
    ctx.fill("evenodd");
    ctx.globalAlpha = isSelected ? 1 : 0.7;
    ctx.strokeStyle = isSelected ? theme.primaryColor : theme.outlineColor;
    ctx.lineWidth = isSelected ? 2.5 : 1;
    ctx.stroke();
  } else {
    ctx.fillStyle = color;
    ctx.globalAlpha = isSelected ? 0.35 : 0.18;
    ctx.fill("evenodd");
    ctx.globalAlpha = 1;
    ctx.strokeStyle = isSelected ? theme.primaryColor : color;
    ctx.lineWidth = isSelected ? 3 : 1.5;
    ctx.stroke();
  }
  ctx.restore();
}

function drawPolyline(
  ctx: CanvasRenderingContext2D,
  coords: readonly GeoPosition[],
  vp: MapViewport,
  color: string,
  width: number,
  useCasing: boolean,
  isSelected: boolean,
  theme: CanvasThemeColors,
): void {
  if (coords.length < 2) return;
  ctx.save();
  tracePolyline(ctx, coords, vp);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (isSelected) {
    ctx.strokeStyle = theme.primaryColor;
    ctx.lineWidth = width + 5;
    ctx.stroke();
  } else if (useCasing) {
    ctx.strokeStyle = theme.bgSurface;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = width + 2.5;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.restore();
}

function drawRailwayPolyline(
  ctx: CanvasRenderingContext2D,
  coords: readonly GeoPosition[],
  vp: MapViewport,
  color: string,
  width: number,
  isSelected: boolean,
  theme: CanvasThemeColors,
): void {
  if (coords.length < 2) return;
  const dash =
    MAP_CATEGORY_SPECS.railway.dashPattern ?? DEFAULT_RAILWAY_DASH_PATTERN;
  const innerWidth = Math.max(1.5, width - 1);
  ctx.save();
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";

  if (isSelected) {
    tracePolyline(ctx, coords, vp);
    ctx.setLineDash([]);
    ctx.strokeStyle = theme.primaryColor;
    ctx.lineWidth = width + 6;
    ctx.stroke();
  }

  // 外枠線 → 白色軌道下地 → 色破線の交互描画で道路と明確に区別する
  tracePolyline(ctx, coords, vp);
  ctx.setLineDash([]);
  ctx.strokeStyle = color;
  ctx.lineWidth = width + 1.5;
  ctx.stroke();

  tracePolyline(ctx, coords, vp);
  ctx.setLineDash([]);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = innerWidth;
  ctx.stroke();

  tracePolyline(ctx, coords, vp);
  ctx.setLineDash([...dash]);
  ctx.strokeStyle = color;
  ctx.lineWidth = innerWidth;
  ctx.stroke();

  ctx.setLineDash([]);
  ctx.restore();
}

function drawPoint(
  ctx: CanvasRenderingContext2D,
  pos: GeoPosition,
  vp: MapViewport,
  color: string,
  radius: number,
  isEntrance: boolean,
  minLabelZoom: number,
  labelPriority: number,
  fontSizePx: number,
  bold: boolean,
  isSelected: boolean,
  name: string | undefined,
  theme: CanvasThemeColors,
  labelQueue: CanvasLabelQueue,
): void {
  const pt = projectGeoToScreen({ lon: pos[0], lat: pos[1] }, vp);
  const compactDot = !isSelected && vp.zoom < minLabelZoom - 1.5;
  const r = isSelected
    ? radius + 2.5
    : compactDot
      ? Math.max(2.5, radius - 2)
      : radius;
  ctx.save();
  ctx.beginPath();
  if (isEntrance) {
    const er = Math.max(4, r - 0.5);
    ctx.moveTo(pt.x, pt.y - er);
    ctx.lineTo(pt.x + er, pt.y);
    ctx.lineTo(pt.x, pt.y + er);
    ctx.lineTo(pt.x - er, pt.y);
    ctx.closePath();
  } else {
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
  }
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = isSelected ? 3 : 1.5;
  ctx.strokeStyle = isSelected ? theme.primaryColor : "#ffffff";
  ctx.stroke();
  ctx.restore();

  if (name && (vp.zoom >= minLabelZoom || isSelected)) {
    const weight = isSelected || bold ? "bold " : "";
    const size = isSelected ? Math.max(12, fontSizePx) : fontSizePx;
    labelQueue.add({
      text: name,
      x: pt.x + r + 5,
      y: pt.y,
      align: "left",
      baseline: "middle",
      priority: isSelected ? LABEL_PRIORITY.selected : labelPriority,
      font: `${weight}${size}px ${MAP_FONT_FAMILY}`,
      textColor: theme.onSurfaceColor,
      haloColor: theme.bgSurface,
      haloWidth: 3.5,
    });
  }
}

function enqueueLineLabel(
  coords: readonly GeoPosition[],
  vp: MapViewport,
  name: string | undefined,
  category: MapLayerCategory,
  isSelected: boolean,
  theme: CanvasThemeColors,
  labelQueue: CanvasLabelQueue,
): void {
  if (!name || coords.length < 2) return;
  if (!isSelected && vp.zoom < LABEL_MIN_ZOOM_BY_CATEGORY[category]) return;
  const mid = coords[Math.floor(coords.length * 0.5)];
  if (!mid) return;
  const pt = projectGeoToScreen({ lon: mid[0], lat: mid[1] }, vp);
  labelQueue.add({
    text: name,
    x: pt.x,
    y: pt.y,
    align: "center",
    baseline: "middle",
    priority: isSelected ? LABEL_PRIORITY.selected : LABEL_PRIORITY.road,
    font: `${isSelected ? "bold 11px" : "10px"} ${MAP_FONT_FAMILY}`,
    textColor: theme.onSurfaceColor,
    haloColor: theme.bgSurface,
    haloWidth: 3,
  });
}

function tracePolyline(
  ctx: CanvasRenderingContext2D,
  coords: readonly GeoPosition[],
  vp: MapViewport,
): void {
  ctx.beginPath();
  coords.forEach((pos, idx) => {
    const pt = projectGeoToScreen({ lon: pos[0], lat: pos[1] }, vp);
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
}
