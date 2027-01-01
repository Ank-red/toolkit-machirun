/**
 * 地図背景（グリッド／画像／XYZ タイル）およびスケールバー描画モジュール
 *
 * `mapCanvasRenderer.ts` 内部用。回転時は画像・タイル・グリッド層のみ 単一回転変換を適用し、ベクター層との二重回転を防ぐ。
 */
import type { TileCoord } from "./geo.js";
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
/**
 * CSS カスタムプロパティや計算スタイルから取得した色文字列を HTML5 2D Canvas 互換の実色へ解決する
 *
 * `aquarim` 等の `light-dark(<light>, <dark>)` トークン文字列が未評価のまま渡された場合は `preferDark`
 * に応じた側の色を展開し、未解決 `var(...)` や透明初期値は `fallback` へ安全に倒す。
 */
export declare function resolveCanvasCssColor(
  rawColor: string | undefined,
  fallback: string,
  preferDark?: boolean,
): string;
/** `CanvasThemeColors` 全体を Canvas 2D 描画可能な色文字列へ正規化する */
export declare function resolveCanvasThemeColors(
  input: Partial<CanvasThemeColors>,
  fallback?: CanvasThemeColors,
  preferDark?: boolean,
): CanvasThemeColors;
/** Overzoom 切り抜き元矩形（画像ピクセル座標） */
export interface OverzoomTileCropRect {
  /** 元画像上の切り抜き開始 X（px） */
  readonly sx: number;
  /** 元画像上の切り抜き開始 Y（px） */
  readonly sy: number;
  /** 元画像上の切り抜き幅（px） */
  readonly sw: number;
  /** 元画像上の切り抜き高さ（px） */
  readonly sh: number;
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
  /** 新規通信を起こさずキャッシュ済みタイルのみ確認する関数（省略可） */
  readonly peekTileImage?: (url: string) => CanvasImageCacheEntry | null;
}
/**
 * 対象タイル座標を包含する指定ズームの親タイル座標を算出する
 *
 * @param tile 対象の子タイル座標
 * @param parentZoom 取得したい親ズームレベル（`0 <= parentZoom <= tile.z`）
 * @returns 親タイル座標（範囲外の場合は `null`）
 */
export declare function getParentTileCoord(
  tile: TileCoord,
  parentZoom: number,
): TileCoord | null;
/**
 * 親タイル画像から子タイル領域を切り抜くための元画像矩形（`sx, sy, sw, sh`）を算出する
 *
 * @param target 描画先の子タイル座標
 * @param parent 描画元に使う親タイル座標（`parent.z <= target.z`）
 * @param sourceWidthPx 親タイル元画像の幅（px、正の有限値）
 * @param sourceHeightPx 親タイル元画像の高さ（px、既定 `sourceWidthPx`）
 * @returns `drawImage` へそのまま渡せる切り抜き矩形（親子不整合・不正寸法時は `null`）
 */
export declare function computeOverzoomTileCrop(
  target: TileCoord,
  parent: TileCoord,
  sourceWidthPx: number,
  sourceHeightPx?: number,
): OverzoomTileCropRect | null;
/** ビューポートから正規化済みの回転角（度）を取り出す */
export declare function getBearingDeg(vp: MapViewport): number;
/** 背景層（グリッド／単一画像／XYZ タイル）を単一回転変換下で描画する */
export declare function drawMapBackground(
  params: CanvasBackgroundDrawParams,
): void;
/** 左下に縮尺スケールバーをスクリーン水平で描画する */
export declare function drawMapScaleBar(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  theme: CanvasThemeColors,
): void;
