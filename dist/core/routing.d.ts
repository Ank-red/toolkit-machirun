/**
 * 道路グラフスナップ・マルチモーダル時間最適 A* 経路探索モジュール
 *
 * 道路グラフ構築 API（`buildRoadGraphFromGeoJson` 等）および案内・進捗 API
 * （`evaluateRouteProgress` 等）を再エクスポートし、`@ankred/toolkit-machirun/routing`
 * サブパスの単一窓口を提供する。
 */
import {
  buildRoadGraphFromGeoJson,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_SNAP_TOLERANCE_M,
} from "./roadGraph.js";
import {
  classifyTurnManeuver,
  computeHeadingDeg,
  DEFAULT_ARRIVAL_THRESHOLD_M,
  DEFAULT_OFF_ROUTE_THRESHOLD_M,
  evaluateRouteProgress,
} from "./routeGuidance.js";
import type {
  BuildRoadGraphOptions,
  RoadGraphInputLayer,
} from "./roadGraph.js";
import type { EvaluateRouteProgressOptions } from "./routeGuidance.js";
import type {
  MapLayerSource,
  RoadGraph,
  RoutePlan,
  RouteSnapMode,
  TravelMode,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.js";
export {
  buildRoadGraphFromGeoJson,
  classifyTurnManeuver,
  computeHeadingDeg,
  DEFAULT_ARRIVAL_THRESHOLD_M,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_OFF_ROUTE_THRESHOLD_M,
  DEFAULT_SNAP_TOLERANCE_M,
  evaluateRouteProgress,
};
export type {
  BuildRoadGraphOptions,
  EvaluateRouteProgressOptions,
  RoadGraphInputLayer,
};
/** グラフスナップ結果 */
export interface RoadSnapResult {
  /** スナップ先エッジ ID */
  readonly edgeId: string;
  /** エッジ上の最近接 3D ワールド座標 */
  readonly point: WorldPoint;
  /** 入力座標からの水平距離（メートル） */
  readonly distanceM: number;
  /** 入力座標からの鉛直差絶対値（メートル） */
  readonly elevationDiffM: number;
  /** エッジ折れ線上の正規化位置（0 〜 1） */
  readonly ratio: number;
  /** エッジ始点からの距離（メートル） */
  readonly distanceFromStartM: number;
  /** スナップ先エッジの進行方位角（度、0〜360） */
  readonly edgeHeadingDeg: number;
}
/** `snapPositionToRoadGraph` のオプション */
export interface SnapToRoadOptions {
  /** 現在進行方位角（度、0〜360、指定時は方向一致を優遇） */
  readonly yawDeg?: number;
  /** 許容する最大水平距離（メートル、既定 `Infinity`） */
  readonly maxDistanceM?: number;
  /** 許容する最大鉛直差（メートル、既定 `gradeSeparationM` = `2.5`） */
  readonly maxElevationDiffM?: number;
  /** 進行方向逆行時の追加コスト（メートル相当、既定 `12`） */
  readonly headingPenaltyM?: number;
  /** 対象移動手段でフィルタする場合に指定（省略時は全エッジ対象） */
  readonly mode?: TravelMode;
  /** 端点スナップモード（`"2d-surface"` は地上救済＋トンネル除外、`"3d-strict"` は厳格立体分離） */
  readonly snapMode?: RouteSnapMode;
  /** 現在地がトンネル走行中かどうかの継続ヒント（不一致エッジにペナルティ） */
  readonly isTunnelHint?: boolean;
}
/** 経路探索のオプション */
export interface FindRouteOptions {
  /** 進行開始方位角（度、省略可） */
  readonly startYawDeg?: number;
  /** 所要時間推定用の平均移動速度（メートル/秒、省略可） */
  readonly averageSpeedMps?: number;
  /** スナップ許容鉛直差（メートル、既定 `2.5`） */
  readonly maxElevationDiffM?: number;
  /** 出発地のスナップモード（省略時は従来互換） */
  readonly startSnapMode?: RouteSnapMode;
  /** 目的地のスナップモード（省略時は従来互換） */
  readonly goalSnapMode?: RouteSnapMode;
  /** `"3d-strict"` 時の許容鉛直差（メートル、既定 `3.5`） */
  readonly strictElevationDiffM?: number;
  /** 仮想分割スナップ時の最大水平距離（メートル、省略時は無制限） */
  readonly maxSnapDistanceM?: number;
  /** 出発地 3D 現在地がトンネル走行中かどうかの継続ヒント */
  readonly currentInTunnelHint?: boolean;
  /** 移動手段（既定 `"driving"`） */
  readonly mode?: TravelMode;
  /** `mode: "transit"` 時に用いる `bus-route` / `bus-stop` レイヤー群 */
  readonly transitLayers?: readonly MapLayerSource[];
  /** 公共交通レイヤー座標変換パラメータ（省略可） */
  readonly coordinateTransform?: WorldCoordinateTransform;
}
/**
 * 現在地 `(x, y, z)` と進行角から道路グラフ上の最適エッジスナップ点を求める
 *
 * @param position 現在位置（ワールド座標）
 * @param graph 対象道路グラフ
 * @param options 方位・最大距離・鉛直差制限・移動手段
 * @returns 最適スナップ結果（該当なしの場合は `null`）
 */
export declare function snapPositionToRoadGraph(
  position: WorldPoint,
  graph: RoadGraph,
  options?: SnapToRoadOptions,
): RoadSnapResult | null;
/**
 * 時間最適 A* アルゴリズムで経路を探索し、ターンバイターンまたは乗降案内を生成する
 *
 * `start` / `goal` が `WorldPoint` の場合は最寄り対応エッジ上へ一時仮想ノードを
 * 分割挿入し、長い道路エッジの端点まで逆戻りする遠回りを防止する。
 *
 * @param graph 探索対象の道路グラフ
 * @param start 出発地（ノード ID またはワールド座標）
 * @param goal 目的地（ノード ID またはワールド座標）
 * @param options 移動手段・方位・平均速度・公共交通レイヤー等
 * @returns 経路計画（到達不能な場合は `null`）
 */
export declare function findRoute(
  graph: RoadGraph,
  start: string | WorldPoint,
  goal: string | WorldPoint,
  options?: FindRouteOptions,
): RoutePlan | null;
