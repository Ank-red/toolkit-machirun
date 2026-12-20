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
  MapLayerSource,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoutePlan,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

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
  drawLayers(
    ctx,
    viewport,
    params.layers,
    params.selectedFeature,
    theme.primaryColor,
    theme.onSurfaceColor,
  );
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
  const step = 64;
  ctx.save();
  ctx.strokeStyle = outlineColor;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = (vp.widthPx * 0.5) % step; x < vp.widthPx; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, vp.heightPx);
  }
  for (let y = (vp.heightPx * 0.5) % step; y < vp.heightPx; y += step) {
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
  primaryColor: string,
  labelColor: string,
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
          primaryColor,
        );
      } else if (geometry.type === "LineString") {
        drawPolyline(
          ctx,
          geometry.coordinates,
          vp,
          color,
          strokeWidth,
          isSelected,
          primaryColor,
        );
      } else if (geometry.type === "MultiLineString") {
        for (const line of geometry.coordinates) {
          drawPolyline(
            ctx,
            line,
            vp,
            color,
            strokeWidth,
            isSelected,
            primaryColor,
          );
        }
      } else if (geometry.type === "Point") {
        drawPoint(
          ctx,
          geometry.coordinates,
          vp,
          color,
          spec.pointRadius,
          isSelected,
          primaryColor,
          feature.properties.name,
          labelColor,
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
  isSelected: boolean,
  primaryColor: string,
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
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = width + 4;
    ctx.stroke();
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
  isSelected: boolean,
  primaryColor: string,
  name: string | undefined,
  labelColor: string,
): void {
  const pt = projectGeoToScreen({ lon: pos[0], lat: pos[1] }, vp);
  const r = isSelected ? radius + 2.5 : radius;
  ctx.save();
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = isSelected ? 3 : 1.5;
  ctx.strokeStyle = isSelected ? primaryColor : "#ffffff";
  ctx.stroke();
  if (name && (vp.zoom >= 11 || isSelected)) {
    ctx.font = isSelected ? "bold 12px sans-serif" : "11px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0,0,0,0.65)";
    ctx.strokeText(name, pt.x + r + 5, pt.y);
    ctx.fillStyle = labelColor;
    ctx.fillText(name, pt.x + r + 5, pt.y);
  }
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
