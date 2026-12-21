/**
 * 地図地物の横断検索・建物ポリゴンからの非表示 POI 逆引きモジュール
 *
 * `./layers.ts` およびルートエントリから再エクスポートして利用する。
 */
import type {
  CategoryVisualSpec,
  GeoPosition,
  MapFeature,
  MapFeatureHit,
  MapLayerCategory,
  MapLayerSource,
  MapSearchResult,
  MapViewport,
  ScreenPoint,
} from "./types.js";
/** `searchMapFeatures` の検索オプション */
export interface SearchMapFeaturesOptions {
  /** 検索文字列（空または省略時はカテゴリ絞り込み等で全件候補化） */
  readonly query?: string;
  /** 絞り込み対象カテゴリ一覧（省略または空配列時は全カテゴリ対象） */
  readonly categories?: readonly MapLayerCategory[];
  /** 距離計算・同点時距離昇順ソートの基準地理座標（省略可） */
  readonly referencePoint?: GeoPosition;
  /** 返却件数上限（省略時は無制限） */
  readonly limit?: number;
}
/** `findNearestPlaceAtScreenPoint` の検索オプション */
export interface FindNearestPlaceOptions {
  /** クリック位置からの近傍探索最大距離（CSS px、既定 `28`） */
  readonly maxDistancePx?: number;
  /** 可視一致なしまたは建物のみヒット時に非表示 POI を逆引きするか（既定 `true`） */
  readonly includeHiddenPois?: boolean;
}
/** カテゴリ解決コールバック型（循環 import 回避用内部型） */
type CategoryResolver = (
  category: MapLayerCategory | string | undefined,
) => CategoryVisualSpec;
/**
 * 表示・非表示を問わず全レイヤー横断で地図地物を検索する
 *
 * 施設名・`RouteName`・`BusStopName`・レイヤー名・カテゴリラベルに対して
 * 完全一致 > 前方一致 > 部分一致でスコアリングし、同点時は基準点距離昇順で整列する。
 *
 * @param layers 検索対象の全レイヤー配列
 * @param resolveCategory カテゴリ仕様解決関数
 * @param options 検索クエリ・カテゴリ・基準座標・上限件数
 * @returns スコア降順の `MapSearchResult` 配列
 */
export declare function searchMapFeaturesWithResolver(
  layers: readonly MapLayerSource[],
  resolveCategory: CategoryResolver,
  options?: SearchMapFeaturesOptions,
): MapSearchResult[];
/**
 * スクリーンクリック位置の最寄り施設を解決する（建物ポリゴン→非表示 POI 逆引き対応）
 *
 * 可視レイヤーに一致が無い場合や可視の建物ポリゴンのみにヒットした場合、
 * `includeHiddenPois` が有効なら建物内部またはクリック近傍にある非表示 POI の
 * `Point` 地物を逆引きして返す。
 *
 * @param pointPx クリックされたスクリーン座標
 * @param layers 全レイヤー配列（可視・非表示混在可）
 * @param viewport 現在のビューポート（回転角 `bearingDeg` 含む）
 * @param resolveCategory カテゴリ仕様解決関数
 * @param options 許容距離・非表示 POI 逆引きフラグ
 * @returns 解決されたヒット情報（該当なし時は `null`）
 */
export declare function findNearestPlaceAtScreenPointWithResolver(
  pointPx: ScreenPoint,
  layers: readonly MapLayerSource[],
  viewport: MapViewport,
  resolveCategory: CategoryResolver,
  options?: FindNearestPlaceOptions,
): MapFeatureHit | null;
/**
 * 地物の代表中心地理座標を抽出する
 *
 * @param feature 対象地物
 * @returns `[lon, lat]` または `[lon, lat, alt]`（抽出不能時は `null`）
 */
export declare function extractFeatureCenter(
  feature: MapFeature,
): GeoPosition | null;
export {};
