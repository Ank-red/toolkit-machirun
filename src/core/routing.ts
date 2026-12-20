/**
 * 道路グラフスナップ・A* 経路探索・ターンバイターン案内モジュール
 *
 * 道路グラフ構築 API（`buildRoadGraphFromGeoJson` 等）も `./roadGraph.ts` から
 * 再エクスポートし、`@ankred/toolkit-machirun/routing` サブパスの単一窓口を提供する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  buildRoadGraphFromGeoJson,
  computePolylineLength3D,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_SNAP_TOLERANCE_M,
  distance3D,
  getEdgePoints,
  nodeToPoint,
  projectPointToSegment2D,
  ROUTING_EPSILON,
} from "./roadGraph.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  BuildRoadGraphOptions,
  RoadGraphInputLayer,
} from "./roadGraph.ts";
import type {
  RoadEdge,
  RoadGraph,
  RoadNode,
  RouteGuidanceManeuver,
  RouteGuidanceStep,
  RoutePlan,
  RouteProgress,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

export {
  buildRoadGraphFromGeoJson,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_SNAP_TOLERANCE_M,
};
export type { BuildRoadGraphOptions, RoadGraphInputLayer };

/** 既定のルート逸脱判定閾値（メートル） */
export const DEFAULT_OFF_ROUTE_THRESHOLD_M = 15;

/** 既定の目的地到達判定閾値（メートル） */
export const DEFAULT_ARRIVAL_THRESHOLD_M = 8;

const RAD_TO_DEG = 180 / Math.PI;

/** マヌーバごとの日本語案内ラベル */
const MANEUVER_LABELS: Record<RouteGuidanceManeuver, string> = {
  depart: "出発します",
  straight: "直進します",
  "slight-right": "やや右方向へ進みます",
  right: "右折します",
  "sharp-right": "大きく右折します",
  uturn: "U ターンします",
  "sharp-left": "大きく左折します",
  left: "左折します",
  "slight-left": "やや左方向へ進みます",
  arrive: "目的地に到着します",
};

// ─── ④ 型・インターフェース定義 ─────────────────────────────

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

interface AdjacencyEdge {
  edge: RoadEdge;
  from: string;
  to: string;
  reversed: boolean;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 現在地 `(x, y, z)` と進行角から道路グラフ上の最適エッジスナップ点を求める
 *
 * @param position 現在位置（ワールド座標）
 * @param graph 対象道路グラフ
 * @param options 方位・最大距離・鉛直差制限
 * @returns 最適スナップ結果（該当なしの場合は `null`）
 */
export function snapPositionToRoadGraph(
  position: WorldPoint,
  graph: RoadGraph,
  options: SnapToRoadOptions = {},
): RoadSnapResult | null {
  const maxDistanceM = options.maxDistanceM ?? Number.POSITIVE_INFINITY;
  const maxElevationDiffM =
    options.maxElevationDiffM ?? DEFAULT_GRADE_SEPARATION_M;
  const headingPenaltyM = options.headingPenaltyM ?? 12;
  const nodeMap = new Map<string, RoadNode>();
  for (const node of graph.nodes) nodeMap.set(node.id, node);

  let best: RoadSnapResult | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const edge of graph.edges) {
    const pts = getEdgePoints(edge, nodeMap);
    if (pts.length < 2) continue;

    let cumulative = 0;
    const totalLen = Math.max(ROUTING_EPSILON, computePolylineLength3D(pts));
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const segLen = distance3D(a, b);
      const proj = projectPointToSegment2D(position, a, b);
      const interpY = a.y + (b.y - a.y) * proj.t;
      const elevDiff = Math.abs(position.y - interpY);

      if (proj.distanceM <= maxDistanceM && elevDiff <= maxElevationDiffM) {
        const edgeHeading = computeHeadingDeg(a, b);
        let penalty = 0;
        if (options.yawDeg !== undefined) {
          const diff = Math.abs(
            shortestAngleDiffDeg(options.yawDeg, edgeHeading),
          );
          const effectiveDiff = edge.oneWay ? diff : Math.min(diff, 180 - diff);
          penalty = (effectiveDiff / 180) * headingPenaltyM;
        }
        const score = proj.distanceM + elevDiff * 0.5 + penalty;
        if (score < bestScore) {
          bestScore = score;
          const distFromStart = cumulative + segLen * proj.t;
          best = {
            edgeId: edge.id,
            point: { x: proj.x, y: interpY, z: proj.z },
            distanceM: proj.distanceM,
            elevationDiffM: elevDiff,
            ratio: Math.min(1, Math.max(0, distFromStart / totalLen)),
            distanceFromStartM: distFromStart,
            edgeHeadingDeg: edgeHeading,
          };
        }
      }
      cumulative += segLen;
    }
  }

  return best;
}

/**
 * A* アルゴリズムで最短経路を探索し、折れ角からターンバイターン案内ステップを生成する
 *
 * @param graph 探索対象の道路グラフ
 * @param start 出発地（ノード ID またはワールド座標）
 * @param goal 目的地（ノード ID またはワールド座標）
 * @param options 方位・平均速度・鉛直差制限
 * @returns 経路計画（到達不能な場合は `null`）
 */
export function findRoute(
  graph: RoadGraph,
  start: string | WorldPoint,
  goal: string | WorldPoint,
  options: FindRouteOptions = {},
): RoutePlan | null {
  if (graph.nodes.length === 0 || graph.edges.length === 0) return null;

  const nodeMap = new Map<string, RoadNode>();
  for (const n of graph.nodes) nodeMap.set(n.id, n);
  const edgeMap = new Map<string, RoadEdge>();
  for (const e of graph.edges) edgeMap.set(e.id, e);

  const startNodeId = resolveEndpointNodeId(
    start,
    graph,
    nodeMap,
    edgeMap,
    options.startYawDeg,
    options.maxElevationDiffM,
  );
  const goalNodeId = resolveEndpointNodeId(
    goal,
    graph,
    nodeMap,
    edgeMap,
    undefined,
    options.maxElevationDiffM,
  );
  if (!startNodeId || !goalNodeId) return null;

  if (startNodeId === goalNodeId) {
    const pt = nodeToPoint(nodeMap.get(startNodeId)!);
    return {
      points: [pt],
      nodeIds: [startNodeId],
      edgeIds: [],
      totalDistanceM: 0,
      steps: [
        {
          index: 0,
          maneuver: "arrive",
          distanceM: 0,
          instruction: MANEUVER_LABELS.arrive,
          point: pt,
          turnAngleDeg: 0,
        },
      ],
      ...(options.averageSpeedMps ? { estimatedDurationSec: 0 } : {}),
    };
  }

  const adjacency = buildAdjacency(graph.edges);
  const goalNode = nodeMap.get(goalNodeId)!;
  const openSet = new Set<string>([startNodeId]);
  const cameFrom = new Map<string, { prevNode: string; via: AdjacencyEdge }>();
  const gScore = new Map<string, number>([[startNodeId, 0]]);
  const fScore = new Map<string, number>([
    [startNodeId, distance3D(nodeMap.get(startNodeId)!, goalNode)],
  ]);

  while (openSet.size > 0) {
    let current: string | null = null;
    let bestF = Number.POSITIVE_INFINITY;
    for (const candidate of openSet) {
      const score = fScore.get(candidate) ?? Number.POSITIVE_INFINITY;
      if (score < bestF) {
        bestF = score;
        current = candidate;
      }
    }
    if (!current) break;
    if (current === goalNodeId) {
      return reconstructRoutePlan(
        current,
        cameFrom,
        nodeMap,
        options.averageSpeedMps,
      );
    }

    openSet.delete(current);
    const currentG = gScore.get(current) ?? Number.POSITIVE_INFINITY;
    for (const adj of adjacency.get(current) ?? []) {
      const tentativeG = currentG + adj.edge.lengthM;
      if (tentativeG < (gScore.get(adj.to) ?? Number.POSITIVE_INFINITY)) {
        cameFrom.set(adj.to, { prevNode: current, via: adj });
        gScore.set(adj.to, tentativeG);
        const neighborNode = nodeMap.get(adj.to);
        fScore.set(
          adj.to,
          tentativeG + (neighborNode ? distance3D(neighborNode, goalNode) : 0),
        );
        openSet.add(adj.to);
      }
    }
  }

  return null;
}

/**
 * 現在位置から経路計画上の進捗（残り距離・次案内距離・逸脱判定）を評価する
 *
 * @param position 現在位置（ワールド座標）
 * @param plan 追従中の経路計画
 * @param options 逸脱・到着閾値
 * @returns 進捗評価結果
 */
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

  let bestDist = Number.POSITIVE_INFINITY;
  let bestPoint = plan.points[0]!;
  let bestAlong = 0;
  let cumulative = 0;

  for (let i = 0; i < plan.points.length - 1; i += 1) {
    const a = plan.points[i]!;
    const b = plan.points[i + 1]!;
    const segLen = distance3D(a, b);
    const proj = projectPointToSegment2D(position, a, b);
    if (proj.distanceM < bestDist) {
      bestDist = proj.distanceM;
      bestPoint = { x: proj.x, y: a.y + (b.y - a.y) * proj.t, z: proj.z };
      bestAlong = cumulative + segLen * proj.t;
    }
    cumulative += segLen;
  }

  const totalLen = Math.max(plan.totalDistanceM, cumulative);
  const remaining = Math.max(0, totalLen - bestAlong);
  const isOffRoute = bestDist > offRouteThresholdM;
  const isArrived = remaining <= arrivalThresholdM && !isOffRoute;

  const stepOffsets = computeStepOffsets(plan);
  let nextStepIndex = options.minStepIndex ?? 0;
  for (let i = nextStepIndex; i < stepOffsets.length; i += 1) {
    nextStepIndex = i;
    if (stepOffsets[i]! > bestAlong + 0.5) break;
  }

  return {
    snappedPoint: bestPoint,
    edgeId:
      plan.edgeIds[
        Math.min(nextStepIndex, Math.max(0, plan.edgeIds.length - 1))
      ] ?? null,
    distanceAlongRouteM: bestAlong,
    remainingDistanceM: remaining,
    nextStepIndex,
    distanceToNextStepM: Math.max(
      0,
      (stepOffsets[nextStepIndex] ?? totalLen) - bestAlong,
    ),
    deviationM: bestDist,
    isOffRoute,
    isArrived,
  };
}

/**
 * 2 点間の水平方位角（度、0〜360、北 `+Z` = 0°・東 `+X` = 90°）を計算する
 */
export function computeHeadingDeg(from: WorldPoint, to: WorldPoint): number {
  const deg = Math.atan2(to.x - from.x, to.z - from.z) * RAD_TO_DEG;
  return ((deg % 360) + 360) % 360;
}

/**
 * 折れ角（度、-180〜180、右折が正・左折が負）からマヌーバ種別を分類する
 */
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

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function buildAdjacency(
  edges: readonly RoadEdge[],
): Map<string, AdjacencyEdge[]> {
  const map = new Map<string, AdjacencyEdge[]>();
  const add = (from: string, item: AdjacencyEdge): void => {
    const list = map.get(from);
    if (list) list.push(item);
    else map.set(from, [item]);
  };
  for (const edge of edges) {
    add(edge.from, { edge, from: edge.from, to: edge.to, reversed: false });
    if (!edge.oneWay) {
      add(edge.to, { edge, from: edge.to, to: edge.from, reversed: true });
    }
  }
  return map;
}

function resolveEndpointNodeId(
  target: string | WorldPoint,
  graph: RoadGraph,
  nodeMap: Map<string, RoadNode>,
  edgeMap: Map<string, RoadEdge>,
  yawDeg?: number,
  maxElevationDiffM?: number,
): string | null {
  if (typeof target === "string") return nodeMap.has(target) ? target : null;
  const snap = snapPositionToRoadGraph(target, graph, {
    ...(yawDeg !== undefined ? { yawDeg } : {}),
    ...(maxElevationDiffM !== undefined ? { maxElevationDiffM } : {}),
  });
  if (snap) {
    const edge = edgeMap.get(snap.edgeId);
    if (edge && nodeMap.has(edge.from) && nodeMap.has(edge.to)) {
      return snap.ratio <= 0.5 ? edge.from : edge.to;
    }
  }
  let closestId: string | null = null;
  let closestDist = Number.POSITIVE_INFINITY;
  for (const node of graph.nodes) {
    const d = distance3D(target, node);
    if (d < closestDist) {
      closestDist = d;
      closestId = node.id;
    }
  }
  return closestId;
}

function reconstructRoutePlan(
  goalNodeId: string,
  cameFrom: Map<string, { prevNode: string; via: AdjacencyEdge }>,
  nodeMap: Map<string, RoadNode>,
  averageSpeedMps?: number,
): RoutePlan {
  const hops: AdjacencyEdge[] = [];
  const nodeIds: string[] = [goalNodeId];
  let cursor = goalNodeId;
  while (cameFrom.has(cursor)) {
    const step = cameFrom.get(cursor)!;
    hops.push(step.via);
    nodeIds.push(step.prevNode);
    cursor = step.prevNode;
  }
  hops.reverse();
  nodeIds.reverse();

  const points: WorldPoint[] = [];
  const edgeIds: string[] = [];
  let totalDistanceM = 0;

  for (const hop of hops) {
    edgeIds.push(hop.edge.id);
    totalDistanceM += hop.edge.lengthM;
    const rawPts = getEdgePoints(hop.edge, nodeMap);
    const oriented = hop.reversed ? [...rawPts].reverse() : rawPts;
    for (let i = 0; i < oriented.length; i += 1) {
      const pt = oriented[i]!;
      if (
        points.length > 0 &&
        i === 0 &&
        distance3D(points[points.length - 1]!, pt) <= ROUTING_EPSILON
      ) {
        continue;
      }
      points.push(pt);
    }
  }

  return {
    points,
    nodeIds,
    edgeIds,
    totalDistanceM,
    steps: buildGuidanceSteps(hops, nodeMap),
    ...(averageSpeedMps && averageSpeedMps > 0
      ? { estimatedDurationSec: totalDistanceM / averageSpeedMps }
      : {}),
  };
}

function buildGuidanceSteps(
  hops: readonly AdjacencyEdge[],
  nodeMap: Map<string, RoadNode>,
): RouteGuidanceStep[] {
  if (hops.length === 0) return [];
  const steps: RouteGuidanceStep[] = [];
  const firstPts = getOrientedEdgePoints(hops[0]!, nodeMap);
  steps.push({
    index: 0,
    maneuver: "depart",
    distanceM: hops[0]!.edge.lengthM,
    instruction: formatStepInstruction("depart", hops[0]!.edge.name),
    edgeId: hops[0]!.edge.id,
    ...(hops[0]!.edge.name ? { name: hops[0]!.edge.name } : {}),
    point: firstPts[0]!,
    turnAngleDeg: 0,
  });

  for (let i = 1; i < hops.length; i += 1) {
    const prev = hops[i - 1]!;
    const curr = hops[i]!;
    const prevPts = getOrientedEdgePoints(prev, nodeMap);
    const currPts = getOrientedEdgePoints(curr, nodeMap);
    const turnAngle = shortestAngleDiffDeg(
      computeHeadingDeg(
        prevPts[prevPts.length - 2]!,
        prevPts[prevPts.length - 1]!,
      ),
      computeHeadingDeg(currPts[0]!, currPts[1]!),
    );
    const maneuver = classifyTurnManeuver(turnAngle);
    if (maneuver === "straight" && curr.edge.name === prev.edge.name) {
      const last = steps[steps.length - 1]!;
      steps[steps.length - 1] = {
        ...last,
        distanceM: last.distanceM + curr.edge.lengthM,
      };
      continue;
    }
    steps.push({
      index: steps.length,
      maneuver,
      distanceM: curr.edge.lengthM,
      instruction: formatStepInstruction(maneuver, curr.edge.name),
      edgeId: curr.edge.id,
      ...(curr.edge.name ? { name: curr.edge.name } : {}),
      point: currPts[0]!,
      turnAngleDeg: turnAngle,
    });
  }

  const lastHop = hops[hops.length - 1]!;
  const lastPts = getOrientedEdgePoints(lastHop, nodeMap);
  steps.push({
    index: steps.length,
    maneuver: "arrive",
    distanceM: 0,
    instruction: MANEUVER_LABELS.arrive,
    edgeId: lastHop.edge.id,
    ...(lastHop.edge.name ? { name: lastHop.edge.name } : {}),
    point: lastPts[lastPts.length - 1]!,
    turnAngleDeg: 0,
  });
  return steps;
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
): string {
  const base = MANEUVER_LABELS[maneuver];
  return name ? `${name}方面へ${base}` : base;
}

function getOrientedEdgePoints(
  hop: AdjacencyEdge,
  nodeMap: Map<string, RoadNode>,
): readonly WorldPoint[] {
  const pts = getEdgePoints(hop.edge, nodeMap);
  return hop.reversed ? [...pts].reverse() : pts;
}

function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}
