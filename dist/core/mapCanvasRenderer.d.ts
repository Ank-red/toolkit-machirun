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
  /** 選択中地物の所属レイヤー ID（異レイヤー連番 ID 衝突回避用、省略可） */
  readonly selectedLayerId?: string | null;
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
  /** 新規通信を起こさずキャッシュ済みタイルのみ確認する関数（省略可） */
  readonly peekTileImage?: (url: string) => CanvasImageCacheEntry | null;
}
/**
 * 地図フレーム全体を 2D Canvas へ描画する
 */
export declare function renderMapCanvasFrame(
  params: MapCanvasRenderParams,
): void;
/**
 * CSS 色文字列（3/4/6/8 桁 hex・カンマ/スペース区切り `rgb()`/`rgba()`）が暗色か判定する
 *
 * @param color CSS 色文字列
 * @returns 相対輝度が 128 未満（または解析不能時の既定）なら `true`
 */
export declare function isDarkColor(color: string): boolean;
