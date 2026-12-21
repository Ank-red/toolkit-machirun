/**
 * HTML5 2D Canvas 地図描画ヘルパー（`MapCanvas.svelte` 内部用）
 *
 * 背景描画（`mapCanvasBackground.ts`）、オーバーレイ描画（`mapCanvasOverlays.ts`）、
 * 水平維持ラベルキュー（`mapCanvasLabels.ts`）を統括し、建物ポリゴンと道路 2 パス描画を実行する。
 */
import type {
  CanvasImageCacheEntry,
  CanvasThemeColors,
} from "./mapCanvasBackground.js";
import type {
  MapBackgroundConfig,
  MapFeature,
  MapLayerSource,
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoutePlan,
  WorldCoordinateTransform,
} from "./types.js";
export type { CanvasImageCacheEntry, CanvasThemeColors };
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
  /** 親レイヤー非表示時でも強調表示する検索結果一覧 */
  readonly highlightedFeatures?: readonly MapSearchResult[];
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
