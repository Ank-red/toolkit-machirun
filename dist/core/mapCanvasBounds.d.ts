/**
 * 地図キャンバスの空間カリング用地理境界（AABB）計算・キャッシュモジュール
 *
 * `MapFeature` ごとの地理境界を `WeakMap` に保持し、ビューポート四隅の
 * 回転付き逆投影（`unprojectScreenToGeo`）と交差判定することで、画面外地物の 座標投影と描画を事前に排除する。
 */
import type { GeoBounds, GeoPoint, MapFeature, MapViewport } from "./types.js";
/** ビューポート逆投影境界の既定余白（CSS px） */
export declare const DEFAULT_VIEWPORT_PAD_PX = 48;
/** `maxBounds` パン制限の既定外側余白比率 */
export declare const DEFAULT_MAX_BOUNDS_PADDING_RATIO = 0.15;
export type { GeoBounds };
/**
 * 地物の地理 AABB を算出し、`WeakMap` にキャッシュして返す
 *
 * `Point` / `MultiPoint` / `LineString` / `MultiLineString` / `Polygon` /
 * `MultiPolygon` に対応。 有効座標がない場合は `null` を返す（`null` もキャッシュ対象）。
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
export declare function computeEffectiveMinZoom(
  explicitMinZoom: number,
  maxBounds: GeoBounds | undefined,
  viewport: {
    readonly widthPx: number;
    readonly heightPx: number;
  },
  options?: EffectiveMinZoomOptions,
): number;
/**
 * パン中心座標を `maxBounds`（＋外側余白比率）の範囲内へクランプする
 *
 * @param center 現在の中心地理座標
 * @param maxBounds 許容する地理境界（省略時は `center` をそのまま返す）
 * @param paddingRatio 境界幅・高さに対する余白比率（既定 `0.15`）
 * @returns クランプ後の中心地理座標
 */
export declare function clampCenterToMaxBounds(
  center: GeoPoint,
  maxBounds: GeoBounds | undefined,
  paddingRatio?: number,
): GeoPoint;
/**
 * 指定地理境界がビューポートへ収まる中心座標・ズームレベルを算出する
 *
 * @param bounds 収めたい地理境界
 * @param widthPx ビューポート幅（CSS px）
 * @param heightPx ビューポート高さ（CSS px）
 * @param options 余白・ズーム制限・タイルサイズ
 * @returns 算出された中心座標およびズームレベル（寸法不正時は `null`）
 */
export declare function computeFitBoundsViewport(
  bounds: GeoBounds,
  widthPx: number,
  heightPx: number,
  options?: {
    readonly paddingPx?: number;
    readonly minZoom?: number;
    readonly maxZoom?: number;
    readonly tileSize?: number;
  },
): {
  readonly center: GeoPoint;
  readonly zoom: number;
} | null;
