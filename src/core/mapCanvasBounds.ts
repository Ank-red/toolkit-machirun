/**
 * 地図キャンバスの空間カリング用地理境界（AABB）計算・キャッシュモジュール
 *
 * `MapFeature` ごとの地理境界を `WeakMap` に保持し、ビューポート四隅の
 * 回転付き逆投影（`unprojectScreenToGeo`）と交差判定することで、画面外地物の 座標投影と描画を事前に排除する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  boundsIntersect,
  MAX_MERCATOR_LAT,
  unprojectScreenToGeo,
} from "./geo.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type {
  GeoBounds,
  GeoPoint,
  GeoPosition,
  MapFeature,
  MapGeometry,
  MapViewport,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** ビューポート逆投影境界の既定余白（CSS px） */
export const DEFAULT_VIEWPORT_PAD_PX = 48;

/** `maxBounds` パン制限の既定外側余白比率 */
export const DEFAULT_MAX_BOUNDS_PADDING_RATIO = 0.15;

/** `maxBounds` フィットズームに対するズームアウト余裕（レベル） */
const DYNAMIC_MIN_ZOOM_MARGIN = 0.5;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_TILE_SIZE = 256;
const FULL_WORLD_BOUNDS: GeoBounds = Object.freeze({
  minLon: -180,
  minLat: -MAX_MERCATOR_LAT,
  maxLon: 180,
  maxLat: MAX_MERCATOR_LAT,
});
const featureGeoBoundsCache = new WeakMap<MapFeature, GeoBounds | null>();

// ─── ④ 型・インターフェース定義 ─────────────────────────────

export type { GeoBounds };

type FeatureGeometryLike =
  | MapGeometry
  | {
      readonly type: "MultiPoint";
      readonly coordinates: readonly GeoPosition[];
    }
  | {
      readonly type: "MultiPolygon";
      readonly coordinates: readonly (readonly (readonly GeoPosition[])[])[];
    };

interface MutableGeoBounds {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 地物の地理 AABB を算出し、`WeakMap` にキャッシュして返す
 *
 * `Point` / `MultiPoint` / `LineString` / `MultiLineString` / `Polygon` /
 * `MultiPolygon` に対応。 有効座標がない場合は `null` を返す（`null` もキャッシュ対象）。
 *
 * @param feature 対象の地物（参照同一性でキャッシュ）
 * @returns 包含する地理境界（有効座標がない場合は `null`）
 */
export function getFeatureGeoBounds(feature: MapFeature): GeoBounds | null {
  if (featureGeoBoundsCache.has(feature)) {
    return featureGeoBoundsCache.get(feature) ?? null;
  }
  const acc: MutableGeoBounds = {
    minLon: Infinity,
    minLat: Infinity,
    maxLon: -Infinity,
    maxLat: -Infinity,
  };
  visitGeometryCoords(feature.geometry, acc);
  const bounds: GeoBounds | null = Number.isFinite(acc.minLon)
    ? {
        minLon: acc.minLon,
        minLat: acc.minLat,
        maxLon: acc.maxLon,
        maxLat: acc.maxLat,
      }
    : null;
  featureGeoBoundsCache.set(feature, bounds);
  return bounds;
}

/**
 * ビューポート四隅を余白付き・回転考慮で逆投影し、包含する地理 AABB を O(1) で返す
 *
 * 広域表示（世界幅の半分以上）または反経度線またぎ時は誤カリング防止のため全経度境界を返す。
 *
 * @param viewport 現在の地図ビューポート
 * @param width キャンバス幅（CSS px）
 * @param height キャンバス高さ（CSS px）
 * @param padPx 外側余白（CSS px、既定 `48`、負値は `0` 扱い）
 * @returns 包含する地理境界
 */
export function computeViewportGeoBounds(
  viewport: MapViewport,
  width: number,
  height: number,
  padPx: number = DEFAULT_VIEWPORT_PAD_PX,
): GeoBounds {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  const pad = Number.isFinite(padPx)
    ? Math.max(0, padPx)
    : DEFAULT_VIEWPORT_PAD_PX;
  const zoom = Number.isFinite(viewport.zoom)
    ? Math.min(22, Math.max(0, viewport.zoom))
    : 0;
  const scale = (viewport.tileSize ?? DEFAULT_TILE_SIZE) * 2 ** zoom;
  if (scale <= 0 || Math.hypot(w + pad * 2, h + pad * 2) / scale >= 0.5) {
    return FULL_WORLD_BOUNDS;
  }

  const vp: MapViewport =
    viewport.widthPx === w && viewport.heightPx === h
      ? viewport
      : { ...viewport, widthPx: w, heightPx: h };
  const nw = unprojectScreenToGeo({ x: -pad, y: -pad }, vp);
  const ne = unprojectScreenToGeo({ x: w + pad, y: -pad }, vp);
  const se = unprojectScreenToGeo({ x: w + pad, y: h + pad }, vp);
  const sw = unprojectScreenToGeo({ x: -pad, y: h + pad }, vp);
  const minLon = Math.min(nw.lon, ne.lon, se.lon, sw.lon);
  const maxLon = Math.max(nw.lon, ne.lon, se.lon, sw.lon);
  const minLat = Math.min(nw.lat, ne.lat, se.lat, sw.lat);
  const maxLat = Math.max(nw.lat, ne.lat, se.lat, sw.lat);
  if (![minLon, maxLon, minLat, maxLat].every(Number.isFinite)) {
    return FULL_WORLD_BOUNDS;
  }
  return maxLon - minLon > 180
    ? { minLon: -180, minLat, maxLon: 180, maxLat }
    : { minLon, minLat, maxLon, maxLat };
}

/**
 * 2 つの地理境界 AABB が交差するか判定する（境界接触を含む）
 *
 * @param a 境界 A
 * @param b 境界 B
 * @returns 交差していれば `true`
 */
export function intersectsGeoBounds(a: GeoBounds, b: GeoBounds): boolean {
  return boundsIntersect(a, b);
}

/**
 * マップ領域サイズとビューポート画素サイズから実効最小ズーム下限を算出する
 *
 * `maxBounds` 全体が画面に収まるフィットズームから `0.5` レベルの余裕を持たせた値を下限とし、
 * 領域から極端に引きすぎて周囲が巨大空白になることを防ぐ。
 *
 * @param explicitMinZoom 呼出側が明示した最小ズーム
 * @param maxBounds 対象領域境界（省略時は `explicitMinZoom` をそのまま返す）
 * @param widthPx ビューポート幅（CSS px）
 * @param heightPx ビューポート高さ（CSS px）
 * @param tileSize タイルサイズ（px、既定 `256`）
 * @param maxZoom 最大ズーム上限（既定 `20`）
 * @returns 実効最小ズームレベル
 */
export interface EffectiveMinZoomOptions {
  /** タイルサイズ（px、既定 `256`） */
  readonly tileSize?: number;
  /** 最大ズーム上限（既定 `20`） */
  readonly maxZoom?: number;
}

/** `maxBounds` とビューポート寸法から実効最小ズームレベルを算出する */
export function computeEffectiveMinZoom(
  explicitMinZoom: number,
  maxBounds: GeoBounds | undefined,
  viewport: { readonly widthPx: number; readonly heightPx: number },
  options: EffectiveMinZoomOptions = {},
): number {
  const { widthPx, heightPx } = viewport;
  const tileSize = options.tileSize ?? DEFAULT_TILE_SIZE;
  const maxZoom = options.maxZoom ?? 20;
  const safeMin = Number.isFinite(explicitMinZoom) ? explicitMinZoom : 0;
  const safeMax = Number.isFinite(maxZoom) ? Math.max(safeMin, maxZoom) : 20;
  if (
    !maxBounds ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    widthPx <= 0 ||
    heightPx <= 0
  ) {
    return Math.min(safeMax, Math.max(0, safeMin));
  }
  const safeTile =
    Number.isFinite(tileSize) && tileSize > 0 ? tileSize : DEFAULT_TILE_SIZE;
  const normW = Math.max(1e-9, (maxBounds.maxLon - maxBounds.minLon) / 360);
  const normH = Math.max(
    1e-9,
    latToNormalizedMercatorY(maxBounds.minLat) -
      latToNormalizedMercatorY(maxBounds.maxLat),
  );
  const fitZoomX = Math.log2(widthPx / (safeTile * normW));
  const fitZoomY = Math.log2(heightPx / (safeTile * normH));
  const fitZoom = Math.min(fitZoomX, fitZoomY);
  if (!Number.isFinite(fitZoom)) {
    return Math.min(safeMax, Math.max(0, safeMin));
  }
  const dynamicMin = Math.max(0, fitZoom - DYNAMIC_MIN_ZOOM_MARGIN);
  return Math.min(safeMax, Math.max(safeMin, dynamicMin));
}

/**
 * パン中心座標を `maxBounds`（＋外側余白比率）の範囲内へクランプする
 *
 * @param center 現在の中心地理座標
 * @param maxBounds 許容する地理境界（省略時は `center` をそのまま返す）
 * @param paddingRatio 境界幅・高さに対する余白比率（既定 `0.15`）
 * @returns クランプ後の中心地理座標
 */
export function clampCenterToMaxBounds(
  center: GeoPoint,
  maxBounds: GeoBounds | undefined,
  paddingRatio: number = DEFAULT_MAX_BOUNDS_PADDING_RATIO,
): GeoPoint {
  if (!maxBounds) return center;
  const ratio = Number.isFinite(paddingRatio) ? Math.max(0, paddingRatio) : 0;
  const padLon = Math.max(0, (maxBounds.maxLon - maxBounds.minLon) * ratio);
  const padLat = Math.max(0, (maxBounds.maxLat - maxBounds.minLat) * ratio);
  const minLon = Math.max(-180, maxBounds.minLon - padLon);
  const maxLon = Math.min(180, maxBounds.maxLon + padLon);
  const minLat = Math.max(-MAX_MERCATOR_LAT, maxBounds.minLat - padLat);
  const maxLat = Math.min(MAX_MERCATOR_LAT, maxBounds.maxLat + padLat);
  const fallbackLon = (minLon + maxLon) * 0.5;
  const fallbackLat = (minLat + maxLat) * 0.5;
  const lon = Number.isFinite(center.lon)
    ? Math.min(maxLon, Math.max(minLon, center.lon))
    : fallbackLon;
  const lat = Number.isFinite(center.lat)
    ? Math.min(maxLat, Math.max(minLat, center.lat))
    : fallbackLat;
  return { lon, lat, ...(center.alt !== undefined ? { alt: center.alt } : {}) };
}

/**
 * 指定地理境界がビューポートへ収まる中心座標・ズームレベルを算出する
 *
 * @param bounds 収めたい地理境界
 * @param widthPx ビューポート幅（CSS px）
 * @param heightPx ビューポート高さ（CSS px）
 * @param options 余白・ズーム制限・タイルサイズ
 * @returns 算出された中心座標およびズームレベル（寸法不正時は `null`）
 */
export function computeFitBoundsViewport(
  bounds: GeoBounds,
  widthPx: number,
  heightPx: number,
  options: {
    readonly paddingPx?: number;
    readonly minZoom?: number;
    readonly maxZoom?: number;
    readonly tileSize?: number;
  } = {},
): { readonly center: GeoPoint; readonly zoom: number } | null {
  if (
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    widthPx <= 0 ||
    heightPx <= 0
  ) {
    return null;
  }
  const pad =
    options.paddingPx !== undefined && Number.isFinite(options.paddingPx)
      ? Math.max(0, options.paddingPx)
      : 24;
  const availW = Math.max(1, widthPx - pad * 2);
  const availH = Math.max(1, heightPx - pad * 2);
  const tileSize =
    options.tileSize !== undefined &&
    Number.isFinite(options.tileSize) &&
    options.tileSize > 0
      ? options.tileSize
      : DEFAULT_TILE_SIZE;
  const minZoom = options.minZoom ?? 0;
  const maxZoom = options.maxZoom ?? 20;

  const normMinX = (bounds.minLon + 180) / 360;
  const normMaxX = (bounds.maxLon + 180) / 360;
  const normMinY = latToNormalizedMercatorY(bounds.maxLat);
  const normMaxY = latToNormalizedMercatorY(bounds.minLat);
  const normW = Math.max(1e-9, normMaxX - normMinX);
  const normH = Math.max(1e-9, normMaxY - normMinY);

  const fitZoom = Math.min(
    Math.log2(availW / (tileSize * normW)),
    Math.log2(availH / (tileSize * normH)),
  );
  const zoom = Math.min(
    maxZoom,
    Math.max(minZoom, Number.isFinite(fitZoom) ? fitZoom : minZoom),
  );
  const centerLon = (bounds.minLon + bounds.maxLon) * 0.5;
  const centerNormY = (normMinY + normMaxY) * 0.5;
  const mercN = Math.PI - 2 * Math.PI * Math.min(1, Math.max(0, centerNormY));
  const centerLat = Math.min(
    MAX_MERCATOR_LAT,
    Math.max(-MAX_MERCATOR_LAT, Math.atan(Math.sinh(mercN)) * RAD_TO_DEG),
  );
  return { center: { lon: centerLon, lat: centerLat }, zoom };
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function latToNormalizedMercatorY(lat: number): number {
  const clamped = Math.min(MAX_MERCATOR_LAT, Math.max(-MAX_MERCATOR_LAT, lat));
  const sinLat = Math.sin(clamped * DEG_TO_RAD);
  return 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
}

function extendBounds(acc: MutableGeoBounds, pos: GeoPosition): void {
  const [lon, lat] = pos;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
  if (lon < acc.minLon) acc.minLon = lon;
  if (lon > acc.maxLon) acc.maxLon = lon;
  if (lat < acc.minLat) acc.minLat = lat;
  if (lat > acc.maxLat) acc.maxLat = lat;
}

function visitGeometryCoords(
  geometry: FeatureGeometryLike,
  acc: MutableGeoBounds,
): void {
  switch (geometry.type) {
    case "Point":
      extendBounds(acc, geometry.coordinates);
      break;
    case "MultiPoint":
    case "LineString":
      for (const pos of geometry.coordinates) extendBounds(acc, pos);
      break;
    case "MultiLineString":
    case "Polygon":
      for (const ring of geometry.coordinates) {
        for (const pos of ring) extendBounds(acc, pos);
      }
      break;
    case "MultiPolygon":
      for (const polygon of geometry.coordinates) {
        for (const ring of polygon) {
          for (const pos of ring) extendBounds(acc, pos);
        }
      }
      break;
  }
}
