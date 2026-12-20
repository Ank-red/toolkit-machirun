/**
 * 道路グラフスナップ・A* 経路探索・ターンバイターン案内モジュール
 *
 * 道路グラフ構築 API（`buildRoadGraphFromGeoJson` 等）も `./roadGraph.ts` から
 * 再エクスポートし、`@ankred/toolkit-machirun/routing` サブパスの単一窓口を提供する。
 */
import {
  buildRoadGraphFromGeoJson,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_SNAP_TOLERANCE_M,
} from "./roadGraph.js";
import type {
  BuildRoadGraphOptions,
  RoadGraphInputLayer,
} from "./roadGraph.js";
import type {
  RoadGraph,
  RouteGuidanceManeuver,
  RoutePlan,
  RouteProgress,
  WorldPoint,
} from "./types.js";
export {
  buildRoadGraphFromGeoJson,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_SNAP_TOLERANCE_M,
};
export type { BuildRoadGraphOptions, RoadGraphInputLayer };
/** 既定のルート逸脱判定閾値（メートル） */
export declare const DEFAULT_OFF_ROUTE_THRESHOLD_M = 15;
/** 既定の目的地到達判定閾値（メートル） */
export declare const DEFAULT_ARRIVAL_THRESHOLD_M = 8;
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
}
/** 経路探索のオプション */
export interface FindRouteOptions {
  /** 進行開始方位角（度、省略可） */
  readonly startYawDeg?: number;
  /** 所要時間推定用の平均移動速度（メートル/秒、省略可） */
  readonly averageSpeedMps?: number;
  /** スナップ許容鉛直差（メートル、既定 `2.5`） */
  readonly maxElevationDiffM?: number;
}
/** 進行状況評価のオプション */
export interface EvaluateRouteProgressOptions {
  /** ルート逸脱とみなす水平距離（メートル、既定 `15`） */
  readonly offRouteThresholdM?: number;
  /** 到着とみなす残距離（メートル、既定 `8`） */
  readonly arrivalThresholdM?: number;
  /** 現在の進行ステップ下限（逆戻り防止用、既定 `0`） */
  readonly minStepIndex?: number;
}
/**
 * 現在地 `(x, y, z)` と進行角から道路グラフ上の最適エッジスナップ点を求める
 *
 * @param position 現在位置（ワールド座標）
 * @param graph 対象道路グラフ
 * @param options 方位・最大距離・鉛直差制限
 * @returns 最適スナップ結果（該当なしの場合は `null`）
 */
export declare function snapPositionToRoadGraph(
  position: WorldPoint,
  graph: RoadGraph,
  options?: SnapToRoadOptions,
): RoadSnapResult | null;
/**
 * A* アルゴリズムで最短経路を探索し、折れ角からターンバイターン案内ステップを生成する
 *
 * @param graph 探索対象の道路グラフ
 * @param start 出発地（ノード ID またはワールド座標）
 * @param goal 目的地（ノード ID またはワールド座標）
 * @param options 方位・平均速度・鉛直差制限
 * @returns 経路計画（到達不能な場合は `null`）
 */
export declare function findRoute(
  graph: RoadGraph,
  start: string | WorldPoint,
  goal: string | WorldPoint,
  options?: FindRouteOptions,
): RoutePlan | null;
/**
 * 現在位置から経路計画上の進捗（残り距離・次案内距離・逸脱判定）を評価する
 *
 * @param position 現在位置（ワールド座標）
 * @param plan 追従中の経路計画
 * @param options 逸脱・到着閾値
 * @returns 進捗評価結果
 */
export declare function evaluateRouteProgress(
  position: WorldPoint,
  plan: RoutePlan,
  options?: EvaluateRouteProgressOptions,
): RouteProgress;
/**
 * 2 点間の水平方位角（度、0〜360、北 `+Z` = 0°・東 `+X` = 90°）を計算する
 */
export declare function computeHeadingDeg(
  from: WorldPoint,
  to: WorldPoint,
): number;
/**
 * 折れ角（度、-180〜180、右折が正・左折が負）からマヌーバ種別を分類する
 */
export declare function classifyTurnManeuver(
  turnAngleDeg: number,
): RouteGuidanceManeuver;
