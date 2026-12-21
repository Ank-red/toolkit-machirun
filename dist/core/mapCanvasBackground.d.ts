/**
 * 地図背景（グリッド／画像／XYZ タイル）およびスケールバー描画モジュール
 *
 * `mapCanvasRenderer.ts` 内部用。回転時は画像・タイル・グリッド層のみ
 * 単一回転変換を適用し、ベクター層との二重回転を防ぐ。
 */
import type { MapBackgroundConfig, MapViewport } from "./types.js";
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
/** 背景描画の入力パラメータ */
export interface CanvasBackgroundDrawParams {
  /** 2D 描画コンテキスト */
  readonly ctx: CanvasRenderingContext2D;
  /** 現在のビューポート（回転角 `bearingDeg` 含む） */
  readonly viewport: MapViewport;
  /** 背景設定 */
  readonly background: MapBackgroundConfig;
  /** テーマ色 */
  readonly theme: CanvasThemeColors;
  /** 背景画像取得関数 */
  readonly getBackgroundImage: (url: string) => CanvasImageCacheEntry | null;
  /** XYZ タイル画像取得関数 */
  readonly getTileImage: (url: string) => CanvasImageCacheEntry | null;
}
/**
 * ビューポートから正規化済みの回転角（度）を取り出す
 */
export declare function getBearingDeg(vp: MapViewport): number;
/**
 * 背景層（グリッド／単一画像／XYZ タイル）を単一回転変換下で描画する
 */
export declare function drawMapBackground(
  params: CanvasBackgroundDrawParams,
): void;
/**
 * 左下に縮尺スケールバーをスクリーン水平で描画する
 */
export declare function drawMapScaleBar(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  theme: CanvasThemeColors,
): void;
