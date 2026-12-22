/**
 * 地図背景レイヤー定義（`MapBasemapEntry`）の検証・正規化・変換モジュール
 *
 * `{z}/{x}/{y}`・`{-y}` タイルテンプレート検証、`.avif` / `.webp` / `.png` /
 * `.jpg` / `.jpeg` 画像拡張子チェック、危険スキーム遮断を一元管理する。
 */
import type {
  GeoBounds,
  MapBackgroundConfig,
  MapBasemapEntry,
} from "./types.js";
/**
 * タイル URL テンプレートのプレースホルダを退避して安全検証・相対解決を行う
 *
 * @param rawTemplate `{z}`, `{x}`, `{y}` / `{-y}` を含むテンプレート文字列
 * @param label エラー表示用ラベル
 * @param manifestUrl 相対パス解決の基準 URL（省略可）
 * @returns 検証・解決済みのテンプレート文字列
 * @throws 不安全な URL スキームや相対脱出が検出された場合
 */
export declare function resolveSafeTileUrlTemplate(
  rawTemplate: string,
  label: string,
  manifestUrl?: string,
): string;
/**
 * マニフェストの `basemaps` 配列を安全に検証・正規化する
 *
 * @param rawBasemaps 未検証の背景レイヤー配列
 * @param manifestUrl 相対 URL 解決基準（省略可）
 * @returns 正規化済みの `MapBasemapEntry` 配列
 * @throws 必須項目不足・重複 ID・不正な URL または拡張子・不正な種別が含まれる場合
 */
export declare function parseBasemapEntries(
  rawBasemaps: readonly unknown[],
  manifestUrl?: string,
): readonly MapBasemapEntry[];
/**
 * 背景レイヤー一覧と希望 ID から実際に選択すべき背景 ID を解決する
 *
 * 優先順位: `preferredId` 一致 → `isDefault: true` → 先頭要素。
 *
 * @param basemaps 背景レイヤー一覧
 * @param preferredId 明示選択 ID または `defaultBasemapId`
 * @returns 解決された背景 ID（一覧が空の場合は `""`）
 */
export declare function resolveActiveBasemapId(
  basemaps: readonly MapBasemapEntry[],
  preferredId?: string,
): string;
/**
 * `MapBasemapEntry` を描画用の `MapBackgroundConfig` へ変換する
 *
 * @param entry 変換元の背景レイヤー定義
 * @returns 対応する `MapBackgroundConfig`（未設定・URL 欠落時は `{ kind: "none" }`）
 */
export declare function basemapToBackgroundConfig(
  entry: MapBasemapEntry | undefined | null,
): MapBackgroundConfig;
/**
 * `GeoBounds` が有限かつ逆転していないか検証する
 */
export declare function isValidBasemapGeoBounds(raw: unknown): raw is GeoBounds;
