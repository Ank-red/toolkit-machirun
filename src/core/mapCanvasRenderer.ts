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
import {
  drawMapBackground,
  drawMapScaleBar,
  resolveCanvasThemeColors,
} from "./mapCanvasBackground.ts";
import type {
  CanvasImageCacheEntry,
  CanvasThemeColors,
} from "./mapCanvasBackground.ts";
import {
  computeViewportGeoBounds,
  getFeatureGeoBounds,
  intersectsGeoBounds,
} from "./mapCanvasBounds.ts";
import {
  CanvasLabelQueue,
  enqueueLineLabel,
  LABEL_PRIORITY,
  MAP_FONT_FAMILY,
  resolveFacilityLabelTier,
} from "./mapCanvasLabels.ts";
import {
  drawCurrentPositionOverlay,
  drawHighlightedFeaturesOverlay,
  drawRouteOverlay,
} from "./mapCanvasOverlays.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import {
  getCachedRoadLayerData,
  isRailwayFeature,
  isSameFeature,
  resolveVisibleRoadSegments,
} from "./mapCanvasRoadCache.ts";
import type { RoadSegmentDrawItem } from "./mapCanvasRoadCache.ts";
import type {
  CategoryVisualSpec,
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

/** 地図フレーム全体を 2D Canvas へ描画する */
export function renderMapCanvasFrame(params: MapCanvasRenderParams): void {
  const { ctx, viewport } = params;
  const theme = resolveCanvasThemeColors(params.theme);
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
  drawLayers({
    ctx,
    vp: viewport,
    viewportBounds,
    layers: params.layers,
    selectedFeature: params.selectedFeature,
    selectedLayerId: params.selectedLayerId ?? null,
    theme,
    labelQueue,
  });
  drawRouteOverlay({
    ctx,
    vp: viewport,
    routePlan: params.routePlan,
    transform: params.coordinateTransform,
    theme,
    labelQueue,
  });
  drawHighlightedFeaturesOverlay({
    ctx,
    vp: viewport,
    highlighted: params.highlightedFeatures,
    theme,
    labelQueue,
  });
  drawCurrentPositionOverlay({
    ctx,
    vp: viewport,
    position: params.position,
    transform: params.coordinateTransform,
    primaryColor: theme.primaryColor,
  });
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

interface RenderLayerContext {
  readonly ctx: CanvasRenderingContext2D;
  readonly vp: MapViewport;
  readonly viewportBounds: GeoBounds;
  readonly selectedFeature: MapFeature | null;
  readonly selectedLayerId: string | null;
  readonly theme: CanvasThemeColors;
  readonly labelQueue: CanvasLabelQueue;
  readonly isDark: boolean;
}

function drawLineFeatureGeometry(params: {
  readonly renderCtx: RenderLayerContext;
  readonly spec: CategoryVisualSpec;
  readonly layerColor: string;
  readonly feature: MapFeature;
  readonly lines: readonly (readonly GeoPosition[])[];
  readonly isSelected: boolean;
}): void {
  const { renderCtx, spec, layerColor, feature, lines, isSelected } = params;
  const { ctx, vp, theme, labelQueue } = renderCtx;
  const color = feature.properties.color ?? layerColor;
  const strokeWidth = feature.properties.strokeWidth ?? spec.lineWidth;
  const useCasing =
    vp.zoom >= ROAD_CASING_MIN_ZOOM && spec.category === "bus-route";
  const isRail = isRailwayFeature(feature, spec.category);
  const defaultRailColor =
    spec.category === "railway"
      ? layerColor
      : MAP_CATEGORY_SPECS.railway.defaultColor;
  const lineColor = isRail
    ? (feature.properties.color ?? defaultRailColor)
    : color;
  const lineWidth = isRail
    ? (feature.properties.strokeWidth ?? MAP_CATEGORY_SPECS.railway.lineWidth)
    : strokeWidth;

  for (const line of lines) {
    if (isRail) {
      drawRailwayPolyline({
        ctx,
        coords: line,
        vp,
        color: lineColor,
        width: lineWidth,
        isSelected,
        theme,
      });
    } else {
      drawPolyline({
        ctx,
        coords: line,
        vp,
        color: lineColor,
        width: lineWidth,
        useCasing,
        isSelected,
        theme,
      });
    }
  }
  if (lines[0]) {
    enqueueLineLabel({
      coords: lines[0],
      vp,
      name: feature.properties.name,
      category: isRail ? "railway" : spec.category,
      isSelected,
      theme,
      labelQueue,
    });
  }
}

function drawFeatureGeometry(params: {
  readonly renderCtx: RenderLayerContext;
  readonly layer: MapLayerSource;
  readonly spec: CategoryVisualSpec;
  readonly layerColor: string;
  readonly feature: MapFeature;
}): void {
  const { renderCtx, layer, spec, layerColor, feature } = params;
  const {
    ctx,
    vp,
    selectedFeature,
    selectedLayerId,
    theme,
    labelQueue,
    isDark,
  } = renderCtx;
  const isSelected = isSameFeature(
    selectedFeature,
    feature,
    selectedLayerId,
    layer.entry.id,
  );
  const { geometry } = feature;
  if (geometry.type === "Polygon") {
    drawPolygon({
      ctx,
      rings: geometry.coordinates,
      vp,
      color: feature.properties.color ?? layerColor,
      category: spec.category,
      isDark,
      isSelected,
      theme,
    });
    return;
  }
  if (geometry.type === "LineString" || geometry.type === "MultiLineString") {
    const lines =
      geometry.type === "LineString"
        ? [geometry.coordinates]
        : geometry.coordinates;
    drawLineFeatureGeometry({
      renderCtx,
      spec,
      layerColor,
      feature,
      lines,
      isSelected,
    });
    return;
  }
  if (geometry.type === "Point") {
    const isEntrance = feature.properties.featureKind === "entrance";
    const pointCategory = isMapLayerCategory(feature.properties.category)
      ? feature.properties.category
      : spec.category;
    const pointSpec = resolveCategorySpec(pointCategory);
    const tierSpec = resolveFacilityLabelTier(
      pointCategory,
      feature.properties,
    );
    const baseColor =
      pointCategory === spec.category ? layerColor : pointSpec.defaultColor;
    drawPoint({
      ctx,
      pos: geometry.coordinates,
      vp,
      color: feature.properties.color ?? baseColor,
      radius:
        tierSpec.tier === "major"
          ? pointSpec.pointRadius + 1
          : pointSpec.pointRadius,
      isEntrance,
      minLabelZoom: tierSpec.minZoom,
      labelPriority: tierSpec.priority,
      fontSizePx: tierSpec.fontSizePx,
      bold: tierSpec.bold,
      isSelected,
      name: feature.properties.name,
      theme,
      labelQueue,
    });
  }
}

interface DrawLayersParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly vp: MapViewport;
  readonly viewportBounds: GeoBounds;
  readonly layers: readonly MapLayerSource[];
  readonly selectedFeature: MapFeature | null;
  readonly selectedLayerId: string | null;
  readonly theme: CanvasThemeColors;
  readonly labelQueue: CanvasLabelQueue;
}

function drawLayers(params: DrawLayersParams): void {
  const {
    ctx,
    vp,
    viewportBounds,
    layers,
    selectedFeature,
    selectedLayerId,
    theme,
    labelQueue,
  } = params;
  const sorted = [...layers]
    .filter((layer) => layer.visible)
    .sort((a, b) => {
      const za = a.entry.zIndex ?? resolveCategorySpec(a.entry.category).zIndex;
      const zb = b.entry.zIndex ?? resolveCategorySpec(b.entry.category).zIndex;
      return za - zb;
    });

  const renderCtx: RenderLayerContext = {
    ctx,
    vp,
    viewportBounds,
    selectedFeature,
    selectedLayerId,
    theme,
    labelQueue,
    isDark: isDarkColor(theme.bgSurface),
  };

  for (const layer of sorted) {
    const spec = resolveCategorySpec(layer.entry.category);
    const layerColor = layer.entry.color ?? spec.defaultColor;
    if (spec.category === "road") {
      drawRoadLayerTwoPass({
        renderCtx,
        layer,
        layerColor,
        defaultWidth: spec.lineWidth,
      });
      continue;
    }

    for (const feature of layer.collection.features) {
      const featureBounds = getFeatureGeoBounds(feature);
      if (
        !featureBounds ||
        !intersectsGeoBounds(featureBounds, viewportBounds)
      ) {
        continue;
      }
      drawFeatureGeometry({ renderCtx, layer, spec, layerColor, feature });
    }
  }
}

interface RoadLayerTwoPassParams {
  readonly renderCtx: RenderLayerContext;
  readonly layer: MapLayerSource;
  readonly layerColor: string;
  readonly defaultWidth: number;
}

function drawRoadLayerTwoPass(params: RoadLayerTwoPassParams): void {
  const { renderCtx, layer, layerColor, defaultWidth } = params;
  const {
    ctx,
    vp,
    viewportBounds,
    selectedFeature,
    selectedLayerId,
    theme,
    labelQueue,
  } = renderCtx;
  const cached = getCachedRoadLayerData(layer.collection);
  const tunnelSegments = resolveVisibleRoadSegments({
    cachedSegments: cached.tunnelSegments,
    vp,
    viewportBounds,
    layerId: layer.entry.id,
    layerColor,
    defaultWidth,
    selectedFeature,
    selectedLayerId,
  });
  const surfaceSegments = resolveVisibleRoadSegments({
    cachedSegments: cached.surfaceSegments,
    vp,
    viewportBounds,
    layerId: layer.entry.id,
    layerColor,
    defaultWidth,
    selectedFeature,
    selectedLayerId,
  });
  const railwaySegments = resolveVisibleRoadSegments({
    cachedSegments: cached.railwaySegments,
    vp,
    viewportBounds,
    layerId: layer.entry.id,
    layerColor: MAP_CATEGORY_SPECS.railway.defaultColor,
    defaultWidth: MAP_CATEGORY_SPECS.railway.lineWidth,
    selectedFeature,
    selectedLayerId,
  });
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
    drawRoadSegmentPass({
      ctx,
      segments: tunnelSegments,
      vp,
      useCasing,
      isTunnelPass: true,
      baseAlpha,
      theme,
      labelQueue,
    });
  }
  if (surfaceSegments.length > 0) {
    drawRoadSegmentPass({
      ctx,
      segments: surfaceSegments,
      vp,
      useCasing,
      isTunnelPass: false,
      baseAlpha,
      theme,
      labelQueue,
    });
  }

  ctx.setLineDash([]);
  ctx.globalAlpha = baseAlpha;
  ctx.restore();

  if (railwaySegments.length > 0) {
    for (const seg of railwaySegments) {
      drawRailwayPolyline({
        ctx,
        coords: seg.coords,
        vp,
        color: seg.color,
        width: seg.width,
        isSelected: seg.isSelected,
        theme,
      });
      enqueueLineLabel({
        coords: seg.coords,
        vp,
        name: seg.name,
        category: "railway",
        isSelected: seg.isSelected,
        theme,
        labelQueue,
      });
    }
  }
}

interface RoadSegmentPassParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly segments: readonly RoadSegmentDrawItem[];
  readonly vp: MapViewport;
  readonly useCasing: boolean;
  readonly isTunnelPass: boolean;
  readonly baseAlpha: number;
  readonly theme: CanvasThemeColors;
  readonly labelQueue: CanvasLabelQueue;
}

function resolveRoadSegmentDash(
  isTunnelPass: boolean,
  width: number,
  roadClass: RoadSegmentDrawItem["roadClass"],
): number[] {
  if (isTunnelPass) return resolveTunnelDashPattern(width);
  if (roadClass === "footway") return [...FOOTWAY_DASH_PATTERN];
  return [];
}

function drawRoadSegmentPass(params: RoadSegmentPassParams): void {
  const {
    ctx,
    segments,
    vp,
    useCasing,
    isTunnelPass,
    baseAlpha,
    theme,
    labelQueue,
  } = params;
  const alphaScale = isTunnelPass ? TUNNEL_ALPHA_FACTOR : 1;
  for (const seg of segments) {
    if (seg.coords.length < 2) continue;
    if (seg.roadClass === "footway" && !seg.isSelected) continue;
    if (!useCasing && !seg.isSelected) continue;
    tracePolyline(ctx, seg.coords, vp);
    ctx.setLineDash(isTunnelPass ? resolveTunnelDashPattern(seg.width) : []);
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
      resolveRoadSegmentDash(isTunnelPass, seg.width, seg.roadClass),
    );
    ctx.strokeStyle = seg.color;
    ctx.lineWidth = seg.width;
    ctx.stroke();
    enqueueLineLabel({
      coords: seg.coords,
      vp,
      name: seg.name,
      category: "road",
      isSelected: seg.isSelected,
      theme,
      labelQueue,
    });
  }
}

interface DrawPolygonParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly rings: readonly (readonly GeoPosition[])[];
  readonly vp: MapViewport;
  readonly color: string;
  readonly category: MapLayerCategory;
  readonly isDark: boolean;
  readonly isSelected: boolean;
  readonly theme: CanvasThemeColors;
}

interface PolygonPaintStyle {
  readonly fillStyle: string;
  readonly fillAlpha: number;
  readonly strokeStyle: string;
  readonly strokeAlpha: number;
  readonly lineWidth: number;
}

function resolvePolygonPaintStyle(params: {
  readonly category: MapLayerCategory;
  readonly color: string;
  readonly isDark: boolean;
  readonly isSelected: boolean;
  readonly theme: CanvasThemeColors;
}): PolygonPaintStyle {
  const { category, color, isDark, isSelected, theme } = params;
  if (category === "building") {
    const baseFill = isDark ? "#37474f" : "#cfd8dc";
    const baseFillAlpha = isDark ? 0.42 : 0.65;
    return {
      fillStyle: isSelected ? theme.primaryColor : baseFill,
      fillAlpha: isSelected ? 0.36 : baseFillAlpha,
      strokeStyle: isSelected ? theme.primaryColor : theme.outlineColor,
      strokeAlpha: isSelected ? 1 : 0.7,
      lineWidth: isSelected ? 2.5 : 1,
    };
  }
  if (category === "plaza") {
    const baseFill = isDark
      ? "rgba(120, 144, 156, 0.24)"
      : "rgba(176, 190, 197, 0.45)";
    return {
      fillStyle: isSelected ? theme.primaryColor : baseFill,
      fillAlpha: isSelected ? 0.35 : 1,
      strokeStyle: isSelected ? theme.primaryColor : color,
      strokeAlpha: isSelected ? 1 : 0.5,
      lineWidth: isSelected ? 2.5 : 1.5,
    };
  }
  return {
    fillStyle: color,
    fillAlpha: isSelected ? 0.35 : 0.18,
    strokeStyle: isSelected ? theme.primaryColor : color,
    strokeAlpha: 1,
    lineWidth: isSelected ? 3 : 1.5,
  };
}

function drawPolygon(params: DrawPolygonParams): void {
  const { ctx, rings, vp, color, category, isDark, isSelected, theme } = params;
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
  const style = resolvePolygonPaintStyle({
    category,
    color,
    isDark,
    isSelected,
    theme,
  });
  ctx.fillStyle = style.fillStyle;
  ctx.globalAlpha = style.fillAlpha;
  ctx.fill("evenodd");
  ctx.globalAlpha = style.strokeAlpha;
  ctx.strokeStyle = style.strokeStyle;
  ctx.lineWidth = style.lineWidth;
  ctx.stroke();
  ctx.restore();
}

interface DrawPolylineParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly coords: readonly GeoPosition[];
  readonly vp: MapViewport;
  readonly color: string;
  readonly width: number;
  readonly useCasing: boolean;
  readonly isSelected: boolean;
  readonly theme: CanvasThemeColors;
}

function drawPolyline(params: DrawPolylineParams): void {
  const { ctx, coords, vp, color, width, useCasing, isSelected, theme } =
    params;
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

interface DrawRailwayPolylineParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly coords: readonly GeoPosition[];
  readonly vp: MapViewport;
  readonly color: string;
  readonly width: number;
  readonly isSelected: boolean;
  readonly theme: CanvasThemeColors;
}

function drawRailwayPolyline(params: DrawRailwayPolylineParams): void {
  const { ctx, coords, vp, color, width, isSelected, theme } = params;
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

interface DrawPointParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly pos: GeoPosition;
  readonly vp: MapViewport;
  readonly color: string;
  readonly radius: number;
  readonly isEntrance: boolean;
  readonly minLabelZoom: number;
  readonly labelPriority: number;
  readonly fontSizePx: number;
  readonly bold: boolean;
  readonly isSelected: boolean;
  readonly name: string | undefined;
  readonly theme: CanvasThemeColors;
  readonly labelQueue: CanvasLabelQueue;
}

function resolvePointDrawRadius(
  radius: number,
  isSelected: boolean,
  compactDot: boolean,
): number {
  if (isSelected) return radius + 2.5;
  if (compactDot) return Math.max(2.5, radius - 2);
  return radius;
}

function drawPoint(params: DrawPointParams): void {
  const {
    ctx,
    pos,
    vp,
    color,
    radius,
    isEntrance,
    minLabelZoom,
    labelPriority,
    fontSizePx,
    bold,
    isSelected,
    name,
    theme,
    labelQueue,
  } = params;
  const pt = projectGeoToScreen({ lon: pos[0], lat: pos[1] }, vp);
  const compactDot = !isSelected && vp.zoom < minLabelZoom - 1.5;
  const r = resolvePointDrawRadius(radius, isSelected, compactDot);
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

function resolveTunnelDashPattern(widthPx: number): number[] {
  if (widthPx <= 6) {
    return [...TUNNEL_DASH_PATTERN];
  }
  return [
    Math.round(Math.max(8, widthPx * 1.15)),
    Math.round(Math.max(5, widthPx * 1.35)),
  ];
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
