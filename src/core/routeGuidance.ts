/**
 * 経路案内ステップ生成・マイクロステップ統合・進行状況評価モジュール
 *
 * `./routing.ts` から再エクスポートされ、単一窓口を維持する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  DEFAULT_GRADE_SEPARATION_M,
  distance3D,
  getEdgePoints,
  projectPointToSegment2D,
  ROUTING_EPSILON,
} from "./roadGraph.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type {
  RoadEdge,
  RoadNode,
  RouteGuidanceManeuver,
  RouteGuidanceStep,
  RoutePlan,
  RouteProgress,
  TravelMode,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 既定のルート逸脱判定閾値（メートル） */
export const DEFAULT_OFF_ROUTE_THRESHOLD_M = 15;

/** 既定の目的地到達判定閾値（メートル） */
export const DEFAULT_ARRIVAL_THRESHOLD_M = 8;

/** `findRoute` が生成した `RoutePlan` とポリライン各セグメントの `edgeId` 対応表 */
export const PLAN_SEGMENT_EDGE_IDS = new WeakMap<
  RoutePlan,
  readonly string[]
>();

/** `findRoute` が生成した `RoutePlan` とポリライン各セグメントのトンネル属性対応表 */
export const PLAN_SEGMENT_IS_TUNNEL = new WeakMap<
  RoutePlan,
  readonly boolean[]
>();

const MICRO_STEP_THRESHOLD_M = 8;
const CONTINUITY_BACK_MARGIN_M = 25;
const CONTINUITY_AHEAD_MARGIN_M = 120;
const CONTINUITY_JUMP_PENALTY_M = 35;
const RAD_TO_DEG = 180 / Math.PI;

/** マヌーバごとの日本語案内ラベル */
export const MANEUVER_LABELS: Record<RouteGuidanceManeuver, string> = {
  depart: "出発します",
  straight: "直進します",
  "slight-right": "やや右方向へ進みます",
  right: "右折します",
  "sharp-right": "大きく右折します",
  uturn: "U ターンします",
  "sharp-left": "大きく左折します",
  left: "左折します",
  "slight-left": "やや左方向へ進みます",
  "board-transit": "交通機関に乗車します",
  "alight-transit": "交通機関を降車します",
  "transfer-transit": "交通機関を乗り換えます",
  arrive: "目的地に到着します",
};

// ─── ④ 型・インターフェース定義 ─────────────────────────────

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

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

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
interface ClosestPlanProjection {
  readonly bestDist2D: number;
  readonly bestPoint: WorldPoint;
  readonly bestAlong: number;
  readonly bestSegIndex: number;
  readonly cumulative: number;
}

function findClosestPointAlongPlan(
  position: WorldPoint,
  points: readonly WorldPoint[],
  prevAlongM: number | null,
): ClosestPlanProjection {
  let bestScore = Number.POSITIVE_INFINITY;
  let bestDist2D = Number.POSITIVE_INFINITY;
  let bestPoint = points[0]!;
  let bestAlong = 0;
  let bestSegIndex = 0;
  let cumulative = 0;

  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const segLen = distance3D(a, b);
    const segStart = cumulative;
    const segEnd = cumulative + segLen;
    const proj = projectPointToSegment2D(position, a, b);
    const interpY = a.y + (b.y - a.y) * proj.t;
    const elevDiff = Math.abs(position.y - interpY);
    const elevPenalty =
      elevDiff > DEFAULT_GRADE_SEPARATION_M
        ? elevDiff * 4 + 10
        : elevDiff * 1.5;
    // 前回進行位置近傍の連続ウィンドウ外にのみ軽いバイアスを課し、
    // トンネル入口の自己ロックを防ぎつつ周回・往復路での進捗ジャンプを抑止する
    const isOutsideContinuityWindow =
      prevAlongM !== null &&
      (segEnd < prevAlongM - CONTINUITY_BACK_MARGIN_M ||
        segStart > prevAlongM + CONTINUITY_AHEAD_MARGIN_M);
    const continuityPenalty = isOutsideContinuityWindow
      ? CONTINUITY_JUMP_PENALTY_M
      : 0;
    const score = proj.distanceM + elevPenalty + continuityPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestDist2D = proj.distanceM;
      bestPoint = { x: proj.x, y: interpY, z: proj.z };
      bestAlong = segStart + segLen * proj.t;
      bestSegIndex = i;
    }
    cumulative = segEnd;
  }

  return { bestDist2D, bestPoint, bestAlong, bestSegIndex, cumulative };
}

/** 現在位置から経路計画上の進捗（残り距離・次案内距離・スナップ先 `edgeId`・逸脱判定）を評価する */
export function evaluateRouteProgress(
  position: WorldPoint,
  plan: RoutePlan,
  options: EvaluateRouteProgressOptions = {},
): RouteProgress {
  const offRouteThresholdM =
    options.offRouteThresholdM ?? DEFAULT_OFF_ROUTE_THRESHOLD_M;
  const arrivalThresholdM =
    options.arrivalThresholdM ?? DEFAULT_ARRIVAL_THRESHOLD_M;

  if (plan.points.length === 0) {
    return {
      snappedPoint: position,
      edgeId: null,
      distanceAlongRouteM: 0,
      remainingDistanceM: 0,
      nextStepIndex: 0,
      distanceToNextStepM: 0,
      deviationM: 0,
      isOffRoute: false,
      isArrived: true,
    };
  }

  if (plan.points.length === 1) {
    const pt = plan.points[0]!;
    const dist = Math.hypot(position.x - pt.x, position.z - pt.z);
    return {
      snappedPoint: pt,
      edgeId: plan.edgeIds[0] ?? null,
      distanceAlongRouteM: 0,
      remainingDistanceM: 0,
      nextStepIndex: 0,
      distanceToNextStepM: 0,
      deviationM: dist,
      isOffRoute: dist > offRouteThresholdM,
      isArrived: dist <= arrivalThresholdM,
    };
  }

  const segTunnels = plan.segmentIsTunnel ?? PLAN_SEGMENT_IS_TUNNEL.get(plan);
  const prevAlongM =
    options.previousProgress &&
    Number.isFinite(options.previousProgress.distanceAlongRouteM)
      ? options.previousProgress.distanceAlongRouteM
      : null;
  const { bestDist2D, bestPoint, bestAlong, bestSegIndex, cumulative } =
    findClosestPointAlongPlan(position, plan.points, prevAlongM);

  const totalLen = Math.max(plan.totalDistanceM, cumulative);
  const remaining = Math.max(0, totalLen - bestAlong);
  const isOffRoute = bestDist2D > offRouteThresholdM;
  const isArrived = remaining <= arrivalThresholdM && !isOffRoute;

  const stepOffsets = computeStepOffsets(plan);
  let nextStepIndex = options.minStepIndex ?? 0;
  for (let i = nextStepIndex; i < stepOffsets.length; i += 1) {
    nextStepIndex = i;
    if (stepOffsets[i]! > bestAlong + 0.5) break;
  }

  const bestSegTunnel = segTunnels?.[bestSegIndex];
  return {
    snappedPoint: bestPoint,
    edgeId: resolveSnappedSegmentEdgeId(
      plan,
      bestSegIndex,
      bestAlong,
      stepOffsets,
    ),
    distanceAlongRouteM: bestAlong,
    remainingDistanceM: remaining,
    nextStepIndex,
    distanceToNextStepM: Math.max(
      0,
      (stepOffsets[nextStepIndex] ?? totalLen) - bestAlong,
    ),
    deviationM: bestDist2D,
    isOffRoute,
    isArrived,
    ...(bestSegTunnel !== undefined ? { isTunnel: bestSegTunnel } : {}),
  };
}

/** 2 点間の水平方位角（度、0〜360、北 `+Z` = 0°・東 `+X` = 90°）を計算する */
export function computeHeadingDeg(from: WorldPoint, to: WorldPoint): number {
  const deg = Math.atan2(to.x - from.x, to.z - from.z) * RAD_TO_DEG;
  return ((deg % 360) + 360) % 360;
}

/** 折れ角（度、-180〜180、右折が正・左折が負）からマヌーバ種別を分類する */
export function classifyTurnManeuver(
  turnAngleDeg: number,
): RouteGuidanceManeuver {
  const abs = Math.abs(turnAngleDeg);
  if (abs < 20) return "straight";
  if (abs >= 160) return "uturn";
  if (turnAngleDeg > 0) {
    if (abs < 60) return "slight-right";
    if (abs < 120) return "right";
    return "sharp-right";
  }
  if (abs < 60) return "slight-left";
  if (abs < 120) return "left";
  return "sharp-left";
}

function shouldMergeGuidanceStep(params: {
  readonly prev: GuidanceHop;
  readonly curr: GuidanceHop;
  readonly lastStep: RouteGuidanceStep;
  readonly maneuver: RouteGuidanceManeuver;
  readonly turnAngle: number;
}): boolean {
  const { prev, curr, lastStep, maneuver, turnAngle } = params;
  const prevName = prev.edge.name?.trim();
  const currName = curr.edge.name?.trim();
  const sameTunnel = isEdgeTunnel(prev.edge) === isEdgeTunnel(curr.edge);
  if (!sameTunnel) return false;

  const sameNamedRoad = Boolean(prevName && currName && prevName === currName);
  if (maneuver === "straight" && sameNamedRoad) {
    return true;
  }
  const bothUnnamedStraight =
    !prevName &&
    !currName &&
    maneuver === "straight" &&
    (lastStep.maneuver === "straight" || lastStep.maneuver === "depart");
  if (bothUnnamedStraight) {
    return true;
  }
  return (
    sameNamedRoad &&
    lastStep.distanceM < MICRO_STEP_THRESHOLD_M &&
    Math.abs(turnAngle) < 60
  );
}

/** 経路ホップ列からターンバイターン案内ステップ（マイクロステップ統合済み）を生成する */
export function buildGuidanceStepsFromHops(
  hops: readonly GuidanceHop[],
  nodeMap: Map<string, RoadNode>,
  mode: TravelMode,
): RouteGuidanceStep[] {
  if (hops.length === 0) return [];
  const firstHop = hops[0]!;
  const firstPts = getOrientedEdgePoints(firstHop, nodeMap);
  const steps: RouteGuidanceStep[] = [
    {
      index: 0,
      maneuver: "depart",
      distanceM: firstHop.edge.lengthM,
      instruction: formatStepInstruction("depart", firstHop.edge.name),
      edgeId: firstHop.sourceEdgeId,
      ...(firstHop.edge.name ? { name: firstHop.edge.name } : {}),
      point: firstPts[0]!,
      turnAngleDeg: 0,
      travelMode: mode,
    },
  ];

  for (let i = 1; i < hops.length; i += 1) {
    const prev = hops[i - 1]!;
    const curr = hops[i]!;
    const prevPts = getOrientedEdgePoints(prev, nodeMap);
    const currPts = getOrientedEdgePoints(curr, nodeMap);
    const exitHeading = resolveExitHeadingDeg(prevPts);
    const entryHeading = resolveEntryHeadingDeg(currPts);
    const turnAngle =
      exitHeading !== null && entryHeading !== null
        ? shortestAngleDiffDeg(exitHeading, entryHeading)
        : 0;
    const maneuver = classifyTurnManeuver(turnAngle);
    const lastStep = steps[steps.length - 1]!;

    if (
      shouldMergeGuidanceStep({
        prev,
        curr,
        lastStep,
        maneuver,
        turnAngle,
      })
    ) {
      steps[steps.length - 1] = {
        ...lastStep,
        distanceM: lastStep.distanceM + curr.edge.lengthM,
      };
      continue;
    }

    const enteringTunnel = !isEdgeTunnel(prev.edge) && isEdgeTunnel(curr.edge);
    steps.push({
      index: steps.length,
      maneuver,
      distanceM: curr.edge.lengthM,
      instruction: formatStepInstruction(
        maneuver,
        curr.edge.name,
        enteringTunnel,
      ),
      edgeId: curr.sourceEdgeId,
      ...(curr.edge.name ? { name: curr.edge.name } : {}),
      point: currPts[0]!,
      turnAngleDeg: turnAngle,
      travelMode: mode,
    });
  }

  const lastHop = hops[hops.length - 1]!;
  const lastPts = getOrientedEdgePoints(lastHop, nodeMap);
  steps.push({
    index: steps.length,
    maneuver: "arrive",
    distanceM: 0,
    instruction: MANEUVER_LABELS.arrive,
    edgeId: lastHop.sourceEdgeId,
    ...(lastHop.edge.name ? { name: lastHop.edge.name } : {}),
    point: lastPts[lastPts.length - 1]!,
    turnAngleDeg: 0,
    travelMode: mode,
  });
  return steps;
}

/** 2 つの角度の最短符号付き差分（-180 〜 180）を返す */
export function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function resolveSnappedSegmentEdgeId(
  plan: RoutePlan,
  segIndex: number,
  bestAlong: number,
  stepOffsets: readonly number[],
): string | null {
  const mapped = plan.segmentEdgeIds ?? PLAN_SEGMENT_EDGE_IDS.get(plan);
  if (mapped && mapped.length > 0) {
    return mapped[Math.min(segIndex, mapped.length - 1)] ?? null;
  }
  for (let i = stepOffsets.length - 1; i >= 0; i -= 1) {
    if (bestAlong + 1e-6 >= (stepOffsets[i] ?? 0)) {
      const edgeId = plan.steps[i]?.edgeId;
      if (edgeId) return edgeId;
    }
  }
  return (
    plan.edgeIds[Math.min(segIndex, Math.max(0, plan.edgeIds.length - 1))] ??
    null
  );
}

function computeStepOffsets(plan: RoutePlan): number[] {
  const offsets: number[] = [];
  let acc = 0;
  for (const step of plan.steps) {
    offsets.push(acc);
    acc += step.distanceM;
  }
  return offsets;
}

function formatStepInstruction(
  maneuver: RouteGuidanceManeuver,
  name?: string,
  enteringTunnel = false,
): string {
  if (enteringTunnel) {
    if (maneuver === "straight") {
      return name ? `${name}（トンネル）に入ります` : "トンネルに入ります";
    }
    const base = name
      ? `${name}方面へ${MANEUVER_LABELS[maneuver]}`
      : MANEUVER_LABELS[maneuver];
    return `${base}（トンネルに入ります）`;
  }
  const base = MANEUVER_LABELS[maneuver];
  return name ? `${name}方面へ${base}` : base;
}

function isEdgeTunnel(edge: RoadEdge): boolean {
  return edge.isTunnel === true || edge.structure === "tunnel";
}

function resolveExitHeadingDeg(pts: readonly WorldPoint[]): number | null {
  for (let i = pts.length - 1; i >= 1; i -= 1) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    if (Math.hypot(b.x - a.x, b.z - a.z) > ROUTING_EPSILON) {
      return computeHeadingDeg(a, b);
    }
  }
  return null;
}

function resolveEntryHeadingDeg(pts: readonly WorldPoint[]): number | null {
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (Math.hypot(b.x - a.x, b.z - a.z) > ROUTING_EPSILON) {
      return computeHeadingDeg(a, b);
    }
  }
  return null;
}

function getOrientedEdgePoints(
  hop: GuidanceHop,
  nodeMap: Map<string, RoadNode>,
): readonly WorldPoint[] {
  const pts = getEdgePoints(hop.edge, nodeMap);
  return hop.reversed ? [...pts].reverse() : pts;
}
