/**
 * 地図レイヤー・マニフェスト正規化・安全な GeoJSON 検証モジュール
 *
 * プロトタイプ汚染キーや危険なアセット URL を入り口で遮断し、
 * v1 / v2 マニフェストを統一された `MapManifestV2` へ正規化する。
 */
import type {
  CategoryVisualSpec,
  MapFeatureCollection,
  MapLayerCategory,
  MapLayerManifestEntry,
  MapManifestV2,
} from "./types.js";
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
 * 地図アセット・タイル・GeoJSON の URL を安全検証する
 *
 * 許可スキーム:
 * - `https:`（完全 URL）
 * - 同一オリジン相対パス（先頭 `/`、ただしプロトコル相対 `//` は拒否）
 * - `blob:`
 * - `data:image/`（非 SVG ラスター画像の Base64 のみ）
 *
 * @param rawUrl 検証対象の URL 文字列
 * @returns 正規化済み安全 URL（不許可・不正な場合は `null`）
 */
export declare function validateMapAssetUrl(rawUrl: string): string | null;
/**
 * マニフェスト内のアセット URL を安全に検証・解決する
 *
 * 既に `validateMapAssetUrl` を通過する URL はそのまま返し、相対パスの場合は
 * `manifestUrl` を基準に同一オリジン（`https:`）または POSIX 絶対パス（`/` 始まり）へ
 * 解決した上で再検証する。制御文字・バックスラッシュ・スキーム混入・ルート外脱出を拒否する。
 *
 * @param rawUrl マニフェスト内の URL または相対パス
 * @param manifestUrl 相対解決の基準 URL（省略時は相対パス不許可）
 * @returns 解決・検証済みの URL（不正な場合は `null`）
 */
export declare function resolveManifestAssetUrl(
  rawUrl: string,
  manifestUrl?: string,
): string | null;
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
  category: MapLayerCategory | string | undefined,
): CategoryVisualSpec;
