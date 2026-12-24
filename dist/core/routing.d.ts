/**
 * 道路グラフスナップ・マルチモーダル時間最適 A* 経路探索モジュール
 *
 * 道路グラフ構築 API（`buildRoadGraphFromGeoJson` 等）、スナップ API
 * （`snapPositionToRoadGraph` 等）、および案内・進捗 API
 * （`evaluateRouteProgress` 等）を再エクスポートし、`@ankred/toolkit-machirun/routing`
 * サブパスの単一窓口を提供する。
 */
import {
  buildRoadGraphFromGeoJson,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_SNAP_TOLERANCE_M,
} from "./roadGraph.js";
import { snapPositionToRoadGraph } from "./roadSnap.js";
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
import type { RoadSnapResult, SnapToRoadOptions } from "./roadSnap.js";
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
  snapPositionToRoadGraph,
};
export type {
  BuildRoadGraphOptions,
  EvaluateRouteProgressOptions,
  RoadGraphInputLayer,
  RoadSnapResult,
  SnapToRoadOptions,
};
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
  /** `mode: "transit"` で交通機関経路が見つからない場合に道路徒歩へフォールバックするか（既定 `true`） */
  readonly allowTransitWalkFallback?: boolean;
  /** 公共交通レイヤー座標変換パラメータ（省略可） */
  readonly coordinateTransform?: WorldCoordinateTransform;
}
/**
 * バイナリ最小ヒープを用いた時間最適 A* アルゴリズムで経路を探索し、
 * ターンバイターンまたは乗降案内を生成する
 */
export declare function findRoute(
  graph: RoadGraph,
  start: string | WorldPoint,
  goal: string | WorldPoint,
  options?: FindRouteOptions,
): RoutePlan | null;
