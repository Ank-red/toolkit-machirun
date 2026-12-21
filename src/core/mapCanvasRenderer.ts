/**
 * HTML5 2D Canvas 地図描画ヘルパー（`MapCanvas.svelte` 内部用）
 *
 * 背景グリッド／画像／XYZ タイル、GeoJSON レイヤー、経路ポリライン、
 * 現在地・方位マーカーの描画を純粋関数群へ分離し、コンポーネントの肥大化を防ぐ。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  computeVisibleXyzTiles,
  projectGeoToScreen,
  worldToGeo,
} from "./geo.ts";
import { resolveCategorySpec } from "./layers.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  GeoBounds,
  GeoPoint,
  GeoPosition,
  MapBackgroundConfig,
  MapFeature,
  MapLayerCategory,
  MapLayerSource,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoutePlan,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 道路・バス路線に外側ケーシング縁取りを施す最小ズーム */
const ROAD_CASING_MIN_ZOOM = 13;

/** 縮尺スケールバーの候補距離（メートル） */
const SCALE_BAR_CANDIDATES_M = [50, 100, 200, 500, 1000] as const;

/** カテゴリ別のラベル表示開始ズーム */
const LABEL_MIN_ZOOM_BY_CATEGORY: Record<MapLayerCategory, number> = {
  "bus-stop": 12,
  landmark: 12,
  public: 13.5,
  tourism: 13.5,
  shop: 14,
  "bus-route": 14,
  road: 15,
  custom: 14,
};

/** ケーシング縁取りを適用する線地物カテゴリ */
const CASING_LINE_CATEGORIES = new Set<MapLayerCategory>(["road", "bus-route"]);

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** タイル／背景画像の読込キャッシュエントリ */
export interface CanvasImageCacheEntry {
  /** 読込対象の画像要素 */
  readonly image: HTMLImageElement;
  /** 読込状態 */
  status: "loading" | "loaded" | "error";
}

/** テーマ色トークン */
export interface CanvasThemeColors {
  /** 背景サーフェス色 */
  readonly bgSurface: string;
  /** 補助線／グリッド色 */
  readonly outlineColor: string;
  /** 強調プライマリ色 */
  readonly primaryColor: string;
  /** テキストラベル色 */
  readonly onSurfaceColor: string;
}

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
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 地図フレーム全体を 2D Canvas へ描画する
 */
export function renderMapCanvasFrame(params: MapCanvasRenderParams): void {
  const { ctx, viewport, theme } = params;
  ctx.fillStyle = theme.bgSurface;
  ctx.fillRect(0, 0, viewport.widthPx, viewport.heightPx);

  drawBackground(params);
  drawLayers(ctx, viewport, params.layers, params.selectedFeature, theme);
  drawRoute(
    ctx,
    viewport,
    params.routePlan,
    params.coordinateTransform,
    theme.primaryColor,
  );
  drawCurrentPosition(
    ctx,
    viewport,
    params.position,
    params.coordinateTransform,
    theme.primaryColor,
  );
  drawScaleBar(ctx, viewport, theme);
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function resolveWorldPointToGeo(
  point: WorldPoint,
  transform?: WorldCoordinateTransform,
): GeoPoint {
  if (transform) return worldToGeo(point, transform);
  return { lon: point.x, lat: point.z, alt: point.y };
}

function drawBackground(params: MapCanvasRenderParams): void {
  const { ctx, viewport, background, theme } = params;
  if (background.kind === "none") {
    drawFallbackGrid(ctx, viewport, theme.outlineColor);
    return;
  }

  if (background.kind === "image") {
    const entry = params.getBackgroundImage(background.imageUrl);
    const rect = boundsToScreenRect(background.bounds, viewport);
    if (entry?.status === "loaded" && rect.w > 0 && rect.h > 0) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, background.opacity ?? 1));
      ctx.drawImage(entry.image, rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
    } else {
      drawPlaceholderRect(
        ctx,
        rect.x,
        rect.y,
        rect.w,
        rect.h,
        theme.outlineColor,
        theme.onSurfaceColor,
        entry?.status === "error" ? "画像読込失敗" : "背景画像読込中",
      );
    }
    return;
  }

  const tiles = computeVisibleXyzTiles(viewport, {
    tileUrlTemplate: background.tileUrlTemplate,
    minZoom: background.minZoom,
    maxZoom: background.maxZoom,
    ...(background.bounds ? { bounds: background.bounds } : {}),
    ...(background.tileSize ? { tileSize: background.tileSize } : {}),
    maxTiles: 64,
  });

  const alpha = Math.max(0, Math.min(1, background.opacity ?? 1));
  for (const tile of tiles) {
    const entry = params.getTileImage(tile.url);
    const rect = boundsToScreenRect(tile.bounds, viewport);
    if (entry?.status === "loaded") {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.drawImage(entry.image, rect.x, rect.y, rect.w, rect.h);
      ctx.restore();
    } else {
      drawPlaceholderRect(
        ctx,
        rect.x,
        rect.y,
        rect.w,
        rect.h,
        theme.outlineColor,
        theme.onSurfaceColor,
        entry?.status === "error"
          ? `${tile.z}/${tile.x}/${tile.y} (エラー)`
          : `${tile.z}/${tile.x}/${tile.y}`,
      );
    }
  }
}

function drawFallbackGrid(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  outlineColor: string,
): void {
  const frac = vp.zoom - Math.floor(vp.zoom);
  const majorStep = Math.round(64 + frac * 64);
  const minorStep = majorStep * 0.5;
  ctx.save();
  ctx.strokeStyle = outlineColor;
  ctx.lineWidth = 1;

  ctx.globalAlpha = 0.08;
  ctx.beginPath();
  for (let x = (vp.widthPx * 0.5) % minorStep; x < vp.widthPx; x += minorStep) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, vp.heightPx);
  }
  for (
    let y = (vp.heightPx * 0.5) % minorStep;
    y < vp.heightPx;
    y += minorStep
  ) {
    ctx.moveTo(0, y);
    ctx.lineTo(vp.widthPx, y);
  }
  ctx.stroke();

  ctx.globalAlpha = 0.16;
  ctx.beginPath();
  for (let x = (vp.widthPx * 0.5) % majorStep; x < vp.widthPx; x += majorStep) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, vp.heightPx);
  }
  for (
    let y = (vp.heightPx * 0.5) % majorStep;
    y < vp.heightPx;
    y += majorStep
  ) {
    ctx.moveTo(0, y);
    ctx.lineTo(vp.widthPx, y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawPlaceholderRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  outlineColor: string,
  labelColor: string,
  label: string,
): void {
  if (w <= 2 || h <= 2) return;
  ctx.save();
  ctx.strokeStyle = outlineColor;
  ctx.globalAlpha = 0.45;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
  if (w >= 64 && h >= 28) {
    ctx.fillStyle = labelColor;
    ctx.globalAlpha = 0.55;
    ctx.font = "11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + w * 0.5, y + h * 0.5);
  }
  ctx.restore();
}

function drawLayers(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  layers: readonly MapLayerSource[],
  selectedFeature: MapFeature | null,
  theme: CanvasThemeColors,
): void {
  const sorted = [...layers]
    .filter((layer) => layer.visible)
    .sort((a, b) => {
      const za = a.entry.zIndex ?? resolveCategorySpec(a.entry.category).zIndex;
      const zb = b.entry.zIndex ?? resolveCategorySpec(b.entry.category).zIndex;
      return za - zb;
    });

  for (const layer of sorted) {
    const spec = resolveCategorySpec(layer.entry.category);
    const layerColor = layer.entry.color ?? spec.defaultColor;
    const useCasing =
      vp.zoom >= ROAD_CASING_MIN_ZOOM &&
      CASING_LINE_CATEGORIES.has(spec.category);

    for (const feature of layer.collection.features) {
      const isSelected =
        selectedFeature !== null &&
        (selectedFeature === feature ||
          (selectedFeature.id !== undefined &&
            selectedFeature.id === feature.id));
      const color = feature.properties.color ?? layerColor;
      const strokeWidth = feature.properties.strokeWidth ?? spec.lineWidth;
      const { geometry } = feature;
      if (geometry.type === "Polygon") {
        drawPolygon(
          ctx,
          geometry.coordinates,
          vp,
          color,
          isSelected,
          theme.primaryColor,
        );
      } else if (geometry.type === "LineString") {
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
      } else if (geometry.type === "MultiLineString") {
        for (const line of geometry.coordinates) {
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
      } else if (geometry.type === "Point") {
        const isEntrance = feature.properties.featureKind === "entrance";
        const minLabelZoom = isEntrance
          ? 15
          : LABEL_MIN_ZOOM_BY_CATEGORY[spec.category];
        drawPoint(
          ctx,
          geometry.coordinates,
          vp,
          color,
          spec.pointRadius,
          isEntrance,
          minLabelZoom,
          isSelected,
          feature.properties.name,
          theme,
        );
      }
    }
  }
}

function drawPolygon(
  ctx: CanvasRenderingContext2D,
  rings: readonly (readonly GeoPosition[])[],
  vp: MapViewport,
  color: string,
  isSelected: boolean,
  primaryColor: string,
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
  ctx.fillStyle = color;
  ctx.globalAlpha = isSelected ? 0.35 : 0.18;
  ctx.fill("evenodd");
  ctx.globalAlpha = 1;
  ctx.strokeStyle = isSelected ? primaryColor : color;
  ctx.lineWidth = isSelected ? 3 : 1.5;
  ctx.stroke();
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
  ctx.beginPath();
  coords.forEach((pos, idx) => {
    const pt = projectGeoToScreen({ lon: pos[0], lat: pos[1] }, vp);
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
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

function drawPoint(
  ctx: CanvasRenderingContext2D,
  pos: GeoPosition,
  vp: MapViewport,
  color: string,
  radius: number,
  isEntrance: boolean,
  minLabelZoom: number,
  isSelected: boolean,
  name: string | undefined,
  theme: CanvasThemeColors,
): void {
  const pt = projectGeoToScreen({ lon: pos[0], lat: pos[1] }, vp);
  const r = isSelected ? radius + 2.5 : radius;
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
  if (name && (vp.zoom >= minLabelZoom || isSelected)) {
    ctx.font = isSelected ? "bold 12px sans-serif" : "11px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = theme.bgSurface;
    ctx.strokeText(name, pt.x + r + 5, pt.y);
    ctx.fillStyle = theme.onSurfaceColor;
    ctx.fillText(name, pt.x + r + 5, pt.y);
  }
  ctx.restore();
}

function drawScaleBar(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  theme: CanvasThemeColors,
): void {
  if (vp.widthPx < 180 || vp.heightPx < 120) return;
  const tileSize = vp.tileSize ?? 256;
  const cosLat = Math.max(0.05, Math.cos((vp.center.lat * Math.PI) / 180));
  const metersPerPx =
    ((156543.03392 * cosLat) / 2 ** vp.zoom) * (256 / tileSize);
  if (!Number.isFinite(metersPerPx) || metersPerPx <= 0) return;

  let chosenM: number = SCALE_BAR_CANDIDATES_M[0];
  let barWidthPx = chosenM / metersPerPx;
  for (const candidate of SCALE_BAR_CANDIDATES_M) {
    const px = candidate / metersPerPx;
    if (px <= 150) {
      chosenM = candidate;
      barWidthPx = px;
    }
  }
  if (barWidthPx < 24) return;

  const x = 16;
  const y = vp.heightPx - 16;
  const label = chosenM >= 1000 ? `${chosenM / 1000} km` : `${chosenM} m`;

  ctx.save();
  ctx.strokeStyle = theme.bgSurface;
  ctx.lineWidth = 4;
  ctx.lineCap = "square";
  ctx.beginPath();
  ctx.moveTo(x, y - 6);
  ctx.lineTo(x, y);
  ctx.lineTo(x + barWidthPx, y);
  ctx.lineTo(x + barWidthPx, y - 6);
  ctx.stroke();

  ctx.strokeStyle = theme.onSurfaceColor;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x, y - 6);
  ctx.lineTo(x, y);
  ctx.lineTo(x + barWidthPx, y);
  ctx.lineTo(x + barWidthPx, y - 6);
  ctx.stroke();

  ctx.font = "11px sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = theme.bgSurface;
  ctx.strokeText(label, x, y - 5);
  ctx.fillStyle = theme.onSurfaceColor;
  ctx.fillText(label, x, y - 5);
  ctx.restore();
}

function drawRoute(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  routePlan: RoutePlan | null,
  transform: WorldCoordinateTransform | undefined,
  primaryColor: string,
): void {
  if (!routePlan || routePlan.points.length < 2) return;
  ctx.save();
  ctx.beginPath();
  routePlan.points.forEach((wp, idx) => {
    const pt = projectGeoToScreen(resolveWorldPointToGeo(wp, transform), vp);
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 8;
  ctx.stroke();
  ctx.strokeStyle = primaryColor;
  ctx.lineWidth = 4.5;
  ctx.stroke();

  const startPt = projectGeoToScreen(
    resolveWorldPointToGeo(routePlan.points[0]!, transform),
    vp,
  );
  const endPt = projectGeoToScreen(
    resolveWorldPointToGeo(
      routePlan.points[routePlan.points.length - 1]!,
      transform,
    ),
    vp,
  );
  drawMarkerDot(ctx, startPt.x, startPt.y, "#2e7d32");
  drawMarkerDot(ctx, endPt.x, endPt.y, "#c62828");
  ctx.restore();
}

function drawCurrentPosition(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  position: PositionSample | PositionSnapshot | null,
  transform: WorldCoordinateTransform | undefined,
  primaryColor: string,
): void {
  if (!position) return;
  const pt = projectGeoToScreen(
    resolveWorldPointToGeo(
      { x: position.x, y: position.y, z: position.z },
      transform,
    ),
    vp,
  );
  ctx.save();
  ctx.translate(pt.x, pt.y);
  ctx.beginPath();
  ctx.arc(0, 0, 14, 0, Math.PI * 2);
  ctx.fillStyle = primaryColor;
  ctx.globalAlpha = 0.22;
  ctx.fill();
  ctx.globalAlpha = 1;
  if (position.yawDeg !== undefined && Number.isFinite(position.yawDeg)) {
    ctx.save();
    ctx.rotate((position.yawDeg * Math.PI) / 180);
    ctx.beginPath();
    ctx.moveTo(0, -16);
    ctx.lineTo(6, -5);
    ctx.lineTo(-6, -5);
    ctx.closePath();
    ctx.fillStyle = primaryColor;
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }
  drawMarkerDot(ctx, 0, 0, primaryColor);
  ctx.restore();
}

function drawMarkerDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  fill: string,
): void {
  ctx.beginPath();
  ctx.arc(x, y, 6, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function boundsToScreenRect(
  bounds: GeoBounds,
  vp: MapViewport,
): { x: number; y: number; w: number; h: number } {
  const nw = projectGeoToScreen({ lon: bounds.minLon, lat: bounds.maxLat }, vp);
  const se = projectGeoToScreen({ lon: bounds.maxLon, lat: bounds.minLat }, vp);
  return { x: nw.x, y: nw.y, w: se.x - nw.x, h: se.y - nw.y };
}
