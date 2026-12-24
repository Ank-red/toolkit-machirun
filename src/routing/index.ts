/**
 * `@ankred/toolkit-machirun/routing` サブパス公開エントリ
 *
 * 道路グラフ自動構築・スナップ・マルチモーダル時間最適 A* 経路探索・
 * 進行状況評価、および停留所名正規化照合・連続停留所ルート合成 API を公開する。
 */

export {
  buildRoadGraphFromGeoJson,
  classifyTurnManeuver,
  computeHeadingDeg,
  DEFAULT_ARRIVAL_THRESHOLD_M,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_OFF_ROUTE_THRESHOLD_M,
  DEFAULT_SNAP_TOLERANCE_M,
  evaluateRouteProgress,
  findRoute,
  snapPositionToRoadGraph,
  type BuildRoadGraphOptions,
  type EvaluateRouteProgressOptions,
  type FindRouteOptions,
  type RoadGraphInputLayer,
  type RoadSnapResult,
  type SnapToRoadOptions,
} from "../core/routing.ts";
export {
  buildSequentialStopsRoute,
  composeActiveMultiStopRoute,
  type BuildSequentialStopsRouteOptions,
  type ComposeActiveMultiStopRouteOptions,
  type SequentialStopsRoute,
} from "../core/multiStopRoute.ts";
export {
  AUTO_REROUTE_CONSECUTIVE_COUNT,
  AUTO_REROUTE_COOLDOWN_MS,
  AUTO_REROUTE_DEVIATION_THRESHOLD_M,
  AUTO_REROUTE_MIN_SUSTAINED_MS,
  AutoRerouteMonitor,
  estimateRemainingDurationSec,
  formatDistanceM,
  formatDurationSec,
  type AutoRerouteMonitorOptions,
} from "../core/navigationMonitor.ts";
export {
  DEFAULT_STOP_GEO_DELTA_DEG,
  normalizeStopNameForMatch,
  resolveStopSequenceWorldPoints,
  type ResolvedStopWorldPoint,
  type ResolveStopSequenceOptions,
  type StopLocationInput,
  type StopMatchSource,
  type StopSequenceInput,
} from "../core/stopMatching.ts";
