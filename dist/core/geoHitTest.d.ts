/**
 * 地図地物のスクリーン空間当たり判定モジュール（`./geo.ts` から再エクスポート）
 *
 * ブラウザ／Bun 双方で動作する純粋計算のみを収録し、外部ライブラリへ依存しない。
 */
import type {
  MapFeature,
  MapFeatureHit,
  MapLayerSource,
  MapViewport,
  ScreenPoint,
} from "./types.js";
/** 当たり判定の既定許容距離（CSS px） */
export declare const DEFAULT_HIT_THRESHOLD_PX = 12;
/** 歩道描画および当たり判定の最小ズームレベル */
export declare const FOOTWAY_MIN_ZOOM = 14.5;
/** 地物当たり判定のオプション */
export interface HitTestOptions {
  /** 点・線の許容距離（CSS px、既定 `12`） */
  readonly thresholdPx?: number;
  /** 非表示レイヤーも対象にするか（既定 `false`） */
  readonly includeHidden?: boolean;
  /** 選択中の地物（`FOOTWAY_MIN_ZOOM` 未満の歩道スキップ対象から除外する） */
  readonly selectedFeature?: MapFeature | null;
}
/**
 * スクリーン座標に対してレイヤー群の地物当たり判定を行う
 *
 * 優先順位は `Point` → `LineString` / `MultiLineString` → `Polygon` とし、
 * 同一優先度では距離が最小かつより前面（`zIndex` が大きい）の地物を返す。
 *
 * @param screen 判定対象のスクリーン座標
 * @param layers 判定対象のレイヤー配列
 * @param viewport 現在のビューポート
 * @param options 許容距離・非表示レイヤー含有フラグ
 * @returns ヒット情報（該当なしの場合は `null`）
 */
export declare function hitTestMapFeatures(
  screen: ScreenPoint,
  layers: readonly MapLayerSource[],
  viewport: MapViewport,
  options?: HitTestOptions,
): MapFeatureHit | null;
