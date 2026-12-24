/**
 * 経路案内ステップ生成・マイクロステップ統合・進行状況評価モジュール
 *
 * `./routing.ts` から再エクスポートされ、単一窓口を維持する。
 */
import type {
  RoadEdge,
  RoadNode,
  RouteGuidanceManeuver,
  RouteGuidanceStep,
  RoutePlan,
  RouteProgress,
  TravelMode,
  WorldPoint,
} from "./types.js";
/** 既定のルート逸脱判定閾値（メートル） */
export declare const DEFAULT_OFF_ROUTE_THRESHOLD_M = 15;
/** 既定の目的地到達判定閾値（メートル） */
export declare const DEFAULT_ARRIVAL_THRESHOLD_M = 8;
/** `findRoute` が生成した `RoutePlan` とポリライン各セグメントの `edgeId` 対応表 */
export declare const PLAN_SEGMENT_EDGE_IDS: WeakMap<
  RoutePlan,
  readonly string[]
>;
/** `findRoute` が生成した `RoutePlan` とポリライン各セグメントのトンネル属性対応表 */
export declare const PLAN_SEGMENT_IS_TUNNEL: WeakMap<
  RoutePlan,
  readonly boolean[]
>;
/** マヌーバごとの日本語案内ラベル */
export declare const MANEUVER_LABELS: Record<RouteGuidanceManeuver, string>;
/** 進行状況評価のオプション */
export interface EvaluateRouteProgressOptions {
  /** ルート逸脱とみなす水平距離（メートル、既定 `15`） */
  readonly offRouteThresholdM?: number;
  /** 到着とみなす残距離（メートル、既定 `8`） */
  readonly arrivalThresholdM?: number;
  /** 現在の進行ステップ下限（逆戻り防止用、既定 `0`） */
  readonly minStepIndex?: number;
  /** 前回の進行状況（指定時は前後の連続区間を優先し、周回・往復路の進捗飛びを抑止する） */
  readonly previousProgress?: RouteProgress | null;
  /** 後方互換用フィールド（トンネル自己ロック廃止のため現在は無視しマッチ区間属性を返す） */
  readonly isTunnel?: boolean;
}
/** 経路ホップ表現（`routing.ts` 内部共通） */
export interface GuidanceHop {
  /** 経由エッジ */
  readonly edge: RoadEdge;
  /** 分割前の元エッジ ID */
  readonly sourceEdgeId: string;
  /** 進行方向始点ノード ID */
  readonly from: string;
  /** 進行方向終点ノード ID */
  readonly to: string;
  /** 逆向き走行フラグ */
  readonly reversed: boolean;
  /** 所要時間（秒） */
  readonly durationSec: number;
}
/**
 * 現在位置から経路計画上の進捗（残り距離・次案内距離・スナップ先 `edgeId`・逸脱判定）を評価する
 *
 * 標高差を考慮して最寄りポリラインセグメントを選定し、該当セグメントの実際の `edgeId` を返す。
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
/**
 * 経路ホップ列からターンバイターン案内ステップ（マイクロステップ統合済み）を生成する
 */
export declare function buildGuidanceStepsFromHops(
  hops: readonly GuidanceHop[],
  nodeMap: Map<string, RoadNode>,
  mode: TravelMode,
): RouteGuidanceStep[];
/**
 * 2 つの角度の最短符号付き差分（-180 〜 180）を返す
 */
export declare function shortestAngleDiffDeg(
  fromDeg: number,
  toDeg: number,
): number;
