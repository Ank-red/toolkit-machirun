/**
 * HTML5 2D Canvas 地図描画ヘルパー（`MapCanvas.svelte` 内部用）
 *
 * 背景グリッド／画像／XYZ タイル、GeoJSON レイヤー、経路ポリライン、
 * 現在地・方位マーカーの描画を純粋関数群へ分離し、コンポーネントの肥大化を防ぐ。
 */
import type {
  MapBackgroundConfig,
  MapFeature,
  MapLayerSource,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoutePlan,
  WorldCoordinateTransform,
} from "./types.js";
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
/** 1 フレーム描画に必要な入力セット */
export interface MapCanvasRenderParams {
  /** 2D 描画コンテキスト */
  readonly ctx: CanvasRenderingContext2D;
  /** 現在のビューポート */
  readonly viewport: MapViewport;
  /** テーマ色 */
  readonly theme: CanvasThemeColors;
  /** 背景設定 */
  readonly background: MapBackgroundConfig;
  /** 表示対象レイヤー群 */
  readonly layers: readonly MapLayerSource[];
  /** 選択中地物 */
  readonly selectedFeature: MapFeature | null;
  /** 探索済み経路計画 */
  readonly routePlan: RoutePlan | null;
  /** 現在地サンプル／スナップショット */
  readonly position: PositionSample | PositionSnapshot | null;
  /** ワールド⇔地理座標変換 */
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** 背景画像取得関数 */
  readonly getBackgroundImage: (url: string) => CanvasImageCacheEntry | null;
  /** XYZ タイル画像取得関数（LRU 更新込み） */
  readonly getTileImage: (url: string) => CanvasImageCacheEntry | null;
}
/**
 * 地図フレーム全体を 2D Canvas へ描画する
 */
export declare function renderMapCanvasFrame(
  params: MapCanvasRenderParams,
): void;
