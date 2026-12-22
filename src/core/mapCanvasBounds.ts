/**
 * 地図キャンバスの空間カリング用地理境界（AABB）計算・キャッシュモジュール
 *
 * `MapFeature` ごとの地理境界を `WeakMap` に保持し、ビューポート四隅の
 * 回転付き逆投影（`unprojectScreenToGeo`）と交差判定することで、画面外地物の
 * 座標投影と描画を事前に排除する。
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
  GeoPosition,
  MapFeature,
  MapGeometry,
  MapViewport,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** ビューポート逆投影境界の既定余白（CSS px） */
export const DEFAULT_VIEWPORT_PAD_PX = 48;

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
 * `Point` / `MultiPoint` / `LineString` / `MultiLineString` / `Polygon` / `MultiPolygon` に対応。
 * 有効座標がない場合は `null` を返す（`null` もキャッシュ対象）。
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

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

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
