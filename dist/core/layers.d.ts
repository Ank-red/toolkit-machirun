/**
 * 地図レイヤー・マニフェスト正規化・安全な GeoJSON 検証モジュール
 *
 * プロトタイプ汚染キーや危険なアセット URL を入り口で遮断し、
 * v1 / v2 マニフェストを統一された `MapManifestV2` へ正規化する。
 */
import { resolveManifestAssetUrl, validateMapAssetUrl } from "./assetUrl.js";
import {
  basemapToBackgroundConfig,
  resolveActiveBasemapId,
} from "./basemaps.js";
import type {
  FindNearestPlaceOptions,
  SearchMapFeaturesOptions,
} from "./search.js";
import type {
  CategoryVisualSpec,
  MapFeatureCollection,
  MapFeatureHit,
  MapLayerCategory,
  MapLayerManifestEntry,
  MapLayerSource,
  MapManifestV2,
  MapSearchResult,
  MapViewport,
  ScreenPoint,
} from "./types.js";
export {
  basemapToBackgroundConfig,
  resolveActiveBasemapId,
  resolveManifestAssetUrl,
  validateMapAssetUrl,
};
export type { FindNearestPlaceOptions, SearchMapFeaturesOptions };
/** 既定の安全上限地物数 */
export declare const DEFAULT_MAX_FEATURES = 50000;
/** 既定のカテゴリ描画仕様レジストリ */
export declare const MAP_CATEGORY_SPECS: Record<
  MapLayerCategory,
  CategoryVisualSpec
>;
/** GeoJSON 安全パースのオプション */
export interface ParseGeoJsonOptions {
  /** 許容する最大地物数（既定 `50_000`） */
  readonly maxFeatures?: number;
  /** 座標の経緯度範囲チェックを行うか（ワールド平面座標を使う場合は `false`、既定 `false`） */
  readonly enforceLonLatBounds?: boolean;
}
/** マニフェスト正規化のオプション */
export interface NormalizeManifestOptions {
  /** レガシー v1 レイヤー ID から表示名・カテゴリ・URL 等を補完する任意コールバック */
  readonly resolveLegacyLayerMeta?: (
    layerId: string,
  ) => Partial<MapLayerManifestEntry> | undefined;
  /** URL が欠落したレガシーレイヤーに適用するベースディレクトリ（例: `"/data/"`） */
  readonly legacyBaseUrl?: string;
  /** 相対パス解決の基準となるマニフェスト URL（`https:` 絶対 URL または `/` 始まり） */
  readonly manifestUrl?: string;
}
/**
 * 指定文字列が有効な `MapLayerCategory` か判定する
 *
 * @param value 判定対象の値
 * @returns 有効なカテゴリなら `true`
 */
export declare function isMapLayerCategory(
  value: unknown,
): value is MapLayerCategory;
/**
 * GeoJSON をプロトタイプ汚染防御・有限値検査付きで安全に解析する
 *
 * @param input JSON 文字列またはパース済みオブジェクト
 * @param options 上限件数・座標範囲チェック設定
 * @returns 検証済みの `MapFeatureCollection`
 * @throws 危険キー混入・不正形式・非有限座標を検出した場合
 */
export declare function parseSafeGeoJson(
  input: unknown,
  options?: ParseGeoJsonOptions,
): MapFeatureCollection;
/**
 * v1 / v2 形式の地図マニフェストを統一 `MapManifestV2` へ正規化する
 *
 * @param raw 入力マニフェスト（JSON 文字列またはオブジェクト）
 * @param options レガシー v1 補完オプション
 * @returns 正規化済みの `MapManifestV2`
 * @throws 危険キー・不正構造・不安全な URL が含まれる場合
 */
export declare function normalizeMapManifest(
  raw: unknown,
  options?: NormalizeManifestOptions,
): MapManifestV2;
/**
 * レイヤーのカテゴリから描画仕様を解決する
 *
 * @param category 対象カテゴリ（省略または不正時は `"custom"`）
 * @returns 対応する `CategoryVisualSpec`
 */
export declare function resolveCategorySpec(
  category: MapLayerCategory | (string & {}) | undefined,
): CategoryVisualSpec;
/**
 * 表示・非表示を問わず全レイヤー横断で地図地物を検索する
 *
 * @param layers 検索対象の全レイヤー配列
 * @param options 検索クエリ・カテゴリ・基準座標・上限件数
 * @returns スコア降順（同点時は距離昇順）の検索結果一覧
 */
export declare function searchMapFeatures(
  layers: readonly MapLayerSource[],
  options?: SearchMapFeaturesOptions,
): MapSearchResult[];
/**
 * スクリーンクリック位置の最寄り施設を解決する（建物内部の非表示 POI 逆引き対応）
 *
 * @param pointPx クリックされたスクリーン座標
 * @param layers 全レイヤー配列
 * @param viewport 現在のビューポート（回転角 `bearingDeg` 含む）
 * @param options 許容距離・非表示 POI 逆引きフラグ
 * @returns 解決されたヒット情報（該当なし時は `null`）
 */
export declare function findNearestPlaceAtScreenPoint(
  pointPx: ScreenPoint,
  layers: readonly MapLayerSource[],
  viewport: MapViewport,
  options?: FindNearestPlaceOptions,
): MapFeatureHit | null;
