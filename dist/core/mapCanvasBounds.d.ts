/**
 * 地図キャンバスの空間カリング用地理境界（AABB）計算・キャッシュモジュール
 *
 * `MapFeature` ごとの地理境界を `WeakMap` に保持し、ビューポート四隅の
 * 回転付き逆投影（`unprojectScreenToGeo`）と交差判定することで、画面外地物の
 * 座標投影と描画を事前に排除する。
 */
import type { GeoBounds, MapFeature, MapViewport } from "./types.js";
/** ビューポート逆投影境界の既定余白（CSS px） */
export declare const DEFAULT_VIEWPORT_PAD_PX = 48;
export type { GeoBounds };
/**
 * 地物の地理 AABB を算出し、`WeakMap` にキャッシュして返す
 *
 * `Point` / `MultiPoint` / `LineString` / `MultiLineString` / `Polygon` / `MultiPolygon` に対応。
 * 有効座標がない場合は `null` を返す（`null` もキャッシュ対象）。
 *
 * @param feature 対象の地物（参照同一性でキャッシュ）
 * @returns 包含する地理境界（有効座標がない場合は `null`）
 */
export declare function getFeatureGeoBounds(
  feature: MapFeature,
): GeoBounds | null;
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
export declare function computeViewportGeoBounds(
  viewport: MapViewport,
  width: number,
  height: number,
  padPx?: number,
): GeoBounds;
/**
 * 2 つの地理境界 AABB が交差するか判定する（境界接触を含む）
 *
 * @param a 境界 A
 * @param b 境界 B
 * @returns 交差していれば `true`
 */
export declare function intersectsGeoBounds(
  a: GeoBounds,
  b: GeoBounds,
): boolean;
