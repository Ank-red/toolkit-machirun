/**
 * 道路グラフスナップ・マルチモーダル時間最適 A* 経路探索モジュール
 *
 * 道路グラフ構築 API（`buildRoadGraphFromGeoJson` 等）および案内・進捗 API
 * （`evaluateRouteProgress` 等）を再エクスポートし、`@ankred/toolkit-machirun/routing`
 * サブパスの単一窓口を提供する。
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
import {
  buildGuidanceStepsFromHops,
  classifyTurnManeuver,
  computeHeadingDeg,
  DEFAULT_ARRIVAL_THRESHOLD_M,
  DEFAULT_OFF_ROUTE_THRESHOLD_M,
  evaluateRouteProgress,
  MANEUVER_LABELS,
  PLAN_SEGMENT_EDGE_IDS,
  PLAN_SEGMENT_IS_TUNNEL,
  shortestAngleDiffDeg,
} from "./routeGuidance.ts";
import {
  findTransitRoute,
  TRANSIT_LINE_SPEED_MPS,
  TRANSIT_WALKING_SPEED_MPS,
} from "./transitRouting.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  BuildRoadGraphOptions,
  RoadGraphInputLayer,
} from "./roadGraph.ts";
import type {
  EvaluateRouteProgressOptions,
  GuidanceHop,
} from "./routeGuidance.ts";
import type {
  MapLayerSource,
  RoadEdge,
  RoadGraph,
  RoadNode,
  RoutePlan,
  RouteSnapMode,
  TravelMode,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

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

const DEFAULT_DRIVING_ARTERIAL_SPEED_MPS = 12.5;
const DEFAULT_DRIVING_STREET_SPEED_MPS = 10.0;
const DEFAULT_STRICT_ELEVATION_DIFF_M = 3.5;
const TUNNEL_HINT_MISMATCH_PENALTY_M = 25;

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

interface WorkingGraphState {
  readonly nodes: RoadNode[];
  readonly edges: RoadEdge[];
  readonly nodeMap: Map<string, RoadNode>;
  readonly edgeOriginId: Map<string, string>;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 現在地 `(x, y, z)` と進行角から道路グラフ上の最適エッジスナップ点を求める
 *
 * @param position 現在位置（ワールド座標）
 * @param graph 対象道路グラフ
 * @param options 方位・最大距離・鉛直差制限・移動手段
 * @returns 最適スナップ結果（該当なしの場合は `null`）
 */
export function snapPositionToRoadGraph(
  position: WorldPoint,
  graph: RoadGraph,
  options: SnapToRoadOptions = {},
): RoadSnapResult | null {
  const maxDistanceM = options.maxDistanceM ?? Number.POSITIVE_INFINITY;
  const headingPenaltyM = options.headingPenaltyM ?? 12;
  const nodeMap = new Map<string, RoadNode>();
  for (const node of graph.nodes) nodeMap.set(node.id, node);

  if (options.snapMode === "2d-surface") {
    return findBestRoadSnap(
      position,
      graph,
      nodeMap,
      maxDistanceM,
      Number.POSITIVE_INFINITY,
      headingPenaltyM,
      options,
      true,
    );
  }

  const maxElevationDiffM =
    options.snapMode === "3d-strict"
      ? (options.maxElevationDiffM ?? DEFAULT_STRICT_ELEVATION_DIFF_M)
      : (options.maxElevationDiffM ?? DEFAULT_GRADE_SEPARATION_M);

  const match = findBestRoadSnap(
    position,
    graph,
    nodeMap,
    maxDistanceM,
    maxElevationDiffM,
    headingPenaltyM,
    options,
  );
  if (match) return match;

  // 2D 由来地点（y = 0 等）で標高差制限未指定かつ 3d-strict でない場合は高所地上道路を救済する
  if (
    options.snapMode !== "3d-strict" &&
    options.maxElevationDiffM === undefined &&
    Math.abs(position.y) <= ROUTING_EPSILON
  ) {
    return findBestRoadSnap(
      position,
      graph,
      nodeMap,
      maxDistanceM,
      Number.POSITIVE_INFINITY,
      headingPenaltyM,
      options,
      true,
    );
  }

  return null;
}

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
export function findRoute(
  graph: RoadGraph,
  start: string | WorldPoint,
  goal: string | WorldPoint,
  options: FindRouteOptions = {},
): RoutePlan | null {
  if (graph.nodes.length === 0 || graph.edges.length === 0) return null;

  const requestedMode: TravelMode = options.mode ?? "driving";
  const effectiveRoadMode: TravelMode =
    requestedMode === "transit" ? "walking" : requestedMode;

  const working = createWorkingGraph(graph);
  const startNodeId = resolveEndpointWithVirtualSplit(
    start,
    working,
    "__virtual_start__",
    effectiveRoadMode,
    options.startYawDeg,
    options.startSnapMode === "3d-strict"
      ? (options.strictElevationDiffM ??
          options.maxElevationDiffM ??
          DEFAULT_STRICT_ELEVATION_DIFF_M)
      : options.maxElevationDiffM,
    options.startSnapMode,
    options.currentInTunnelHint,
    options.maxSnapDistanceM,
  );
  const goalNodeId = resolveEndpointWithVirtualSplit(
    goal,
    working,
    "__virtual_goal__",
    effectiveRoadMode,
    undefined,
    options.goalSnapMode === "3d-strict"
      ? (options.strictElevationDiffM ??
          options.maxElevationDiffM ??
          DEFAULT_STRICT_ELEVATION_DIFF_M)
      : options.maxElevationDiffM,
    options.goalSnapMode,
    undefined,
    options.maxSnapDistanceM,
  );
  if (!startNodeId || !goalNodeId) return null;

  if (startNodeId === goalNodeId) {
    const pt = nodeToPoint(working.nodeMap.get(startNodeId)!);
    const plan: RoutePlan = {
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
          travelMode: requestedMode,
        },
      ],
      estimatedDurationSec: 0,
      travelMode: requestedMode,
      legs: [],
    };
    PLAN_SEGMENT_EDGE_IDS.set(plan, []);
    return plan;
  }

  if (
    requestedMode === "transit" &&
    options.transitLayers &&
    options.transitLayers.length > 0
  ) {
    const transitResult = findTransitRoute(
      { schemaVersion: 1, nodes: working.nodes, edges: working.edges },
      startNodeId,
      goalNodeId,
      options.transitLayers,
      options.coordinateTransform,
    );
    if (transitResult) {
      PLAN_SEGMENT_EDGE_IDS.set(
        transitResult.plan,
        transitResult.segmentEdgeIds,
      );
      PLAN_SEGMENT_IS_TUNNEL.set(
        transitResult.plan,
        transitResult.segmentEdgeIds.map(() => false),
      );
      return transitResult.plan;
    }
  }

  const { adjacency, maxSpeedMps } = buildAdjacency(
    working,
    effectiveRoadMode,
    options.averageSpeedMps,
  );
  const goalNode = working.nodeMap.get(goalNodeId)!;
  const openSet = new Set<string>([startNodeId]);
  const cameFrom = new Map<string, { prevNode: string; via: GuidanceHop }>();
  const gScore = new Map<string, number>([[startNodeId, 0]]);
  const fScore = new Map<string, number>([
    [
      startNodeId,
      distance3D(working.nodeMap.get(startNodeId)!, goalNode) / maxSpeedMps,
    ],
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
        working.nodeMap,
        effectiveRoadMode,
        gScore.get(current) ?? 0,
      );
    }

    openSet.delete(current);
    const currentG = gScore.get(current) ?? Number.POSITIVE_INFINITY;
    for (const adj of adjacency.get(current) ?? []) {
      const tentativeG = currentG + adj.durationSec;
      if (tentativeG < (gScore.get(adj.to) ?? Number.POSITIVE_INFINITY)) {
        cameFrom.set(adj.to, { prevNode: current, via: adj });
        gScore.set(adj.to, tentativeG);
        const neighborNode = working.nodeMap.get(adj.to);
        fScore.set(
          adj.to,
          tentativeG +
            (neighborNode
              ? distance3D(neighborNode, goalNode) / maxSpeedMps
              : 0),
        );
        openSet.add(adj.to);
      }
    }
  }

  return null;
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function createWorkingGraph(graph: RoadGraph): WorkingGraphState {
  const nodes = [...graph.nodes];
  const edges = [...graph.edges];
  const nodeMap = new Map<string, RoadNode>();
  for (const n of nodes) nodeMap.set(n.id, n);
  const edgeOriginId = new Map<string, string>();
  for (const e of edges) edgeOriginId.set(e.id, e.id);
  return { nodes, edges, nodeMap, edgeOriginId };
}

function isEdgeTunnel(edge: RoadEdge): boolean {
  return edge.isTunnel === true || edge.structure === "tunnel";
}

function findBestRoadSnap(
  position: WorldPoint,
  graph: RoadGraph,
  nodeMap: Map<string, RoadNode>,
  maxDistanceM: number,
  maxElevationDiffM: number,
  headingPenaltyM: number,
  options: SnapToRoadOptions,
  surfaceRescue = false,
): RoadSnapResult | null {
  let bestSurface: RoadSnapResult | null = null;
  let bestSurfaceScore = Number.POSITIVE_INFINITY;
  let bestTunnel: RoadSnapResult | null = null;
  let bestTunnelScore = Number.POSITIVE_INFINITY;

  for (const edge of graph.edges) {
    if (options.mode && !isEdgeAllowedForMode(edge, options.mode)) continue;
    const isTunnel = isEdgeTunnel(edge);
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
          const effectiveDiff =
            options.mode !== "walking" && edge.oneWay
              ? diff
              : Math.min(diff, 180 - diff);
          penalty = (effectiveDiff / 180) * headingPenaltyM;
        }
        const elevWeight = surfaceRescue ? 0.05 : 0.8;
        const tunnelPenalty =
          !surfaceRescue && isTunnel
            ? position.y > interpY + 0.5
              ? 15
              : 0.5
            : 0;
        const tunnelHintPenalty =
          !surfaceRescue &&
          options.isTunnelHint !== undefined &&
          isTunnel !== options.isTunnelHint
            ? TUNNEL_HINT_MISMATCH_PENALTY_M
            : 0;
        const score =
          proj.distanceM +
          elevDiff * elevWeight +
          penalty +
          tunnelPenalty +
          tunnelHintPenalty;
        const distFromStart = cumulative + segLen * proj.t;
        const candidate: RoadSnapResult = {
          edgeId: edge.id,
          point: { x: proj.x, y: interpY, z: proj.z },
          distanceM: proj.distanceM,
          elevationDiffM: elevDiff,
          ratio: Math.min(1, Math.max(0, distFromStart / totalLen)),
          distanceFromStartM: distFromStart,
          edgeHeadingDeg: edgeHeading,
        };
        if (isTunnel) {
          if (score < bestTunnelScore) {
            bestTunnelScore = score;
            bestTunnel = candidate;
          }
        } else if (score < bestSurfaceScore) {
          bestSurfaceScore = score;
          bestSurface = candidate;
        }
      }
      cumulative += segLen;
    }
  }

  if (surfaceRescue) {
    return bestSurface ?? bestTunnel;
  }
  if (!bestSurface) return bestTunnel;
  if (!bestTunnel) return bestSurface;
  return bestTunnelScore < bestSurfaceScore ? bestTunnel : bestSurface;
}

function isEdgeAllowedForMode(edge: RoadEdge, mode: TravelMode): boolean {
  if (edge.allowedModes) return edge.allowedModes.includes(mode);
  if (mode === "driving") {
    return edge.roadClass !== "footway" && edge.roadClass !== "transit";
  }
  if (mode === "walking") return edge.roadClass !== "transit";
  return true;
}

function resolveEdgeSpeedMps(
  edge: RoadEdge,
  mode: TravelMode,
  overrideSpeedMps?: number,
): number {
  if (mode === "walking") {
    return overrideSpeedMps && overrideSpeedMps > 0
      ? overrideSpeedMps
      : TRANSIT_WALKING_SPEED_MPS;
  }
  if (mode === "transit" && edge.roadClass === "transit") {
    return TRANSIT_LINE_SPEED_MPS;
  }
  if (edge.speedLimitKmh !== undefined && edge.speedLimitKmh > 0) {
    return edge.speedLimitKmh / 3.6;
  }
  if (overrideSpeedMps && overrideSpeedMps > 0) return overrideSpeedMps;
  return edge.roadClass === "arterial"
    ? DEFAULT_DRIVING_ARTERIAL_SPEED_MPS
    : DEFAULT_DRIVING_STREET_SPEED_MPS;
}

function buildAdjacency(
  working: WorkingGraphState,
  mode: TravelMode,
  overrideSpeedMps?: number,
): { adjacency: Map<string, GuidanceHop[]>; maxSpeedMps: number } {
  const adjacency = new Map<string, GuidanceHop[]>();
  const add = (from: string, item: GuidanceHop): void => {
    const list = adjacency.get(from);
    if (list) list.push(item);
    else adjacency.set(from, [item]);
  };
  let maxSpeedMps = TRANSIT_WALKING_SPEED_MPS;
  for (const edge of working.edges) {
    if (!isEdgeAllowedForMode(edge, mode)) continue;
    const speedMps = Math.max(
      0.1,
      resolveEdgeSpeedMps(edge, mode, overrideSpeedMps),
    );
    if (speedMps > maxSpeedMps) maxSpeedMps = speedMps;
    const durationSec = edge.lengthM / speedMps;
    const sourceEdgeId = working.edgeOriginId.get(edge.id) ?? edge.id;
    add(edge.from, {
      edge,
      sourceEdgeId,
      from: edge.from,
      to: edge.to,
      reversed: false,
      durationSec,
    });
    if (mode === "walking" || !edge.oneWay) {
      add(edge.to, {
        edge,
        sourceEdgeId,
        from: edge.to,
        to: edge.from,
        reversed: true,
        durationSec,
      });
    }
  }
  return { adjacency, maxSpeedMps };
}

function resolveEndpointWithVirtualSplit(
  target: string | WorldPoint,
  working: WorkingGraphState,
  virtualId: string,
  mode: TravelMode,
  yawDeg?: number,
  maxElevationDiffM?: number,
  snapMode?: RouteSnapMode,
  isTunnelHint?: boolean,
  maxSnapDistanceM?: number,
): string | null {
  if (typeof target === "string") {
    return working.nodeMap.has(target) ? target : null;
  }

  const snap = snapPositionToRoadGraph(
    target,
    { schemaVersion: 1, nodes: working.nodes, edges: working.edges },
    {
      mode,
      ...(yawDeg !== undefined ? { yawDeg } : {}),
      ...(maxElevationDiffM !== undefined ? { maxElevationDiffM } : {}),
      ...(snapMode ? { snapMode } : {}),
      ...(isTunnelHint !== undefined ? { isTunnelHint } : {}),
      ...(maxSnapDistanceM !== undefined
        ? { maxDistanceM: maxSnapDistanceM }
        : {}),
    },
  );

  if (snap) {
    const edgeIdx = working.edges.findIndex((e) => e.id === snap.edgeId);
    const edge = edgeIdx >= 0 ? working.edges[edgeIdx] : undefined;
    if (
      edge &&
      working.nodeMap.has(edge.from) &&
      working.nodeMap.has(edge.to)
    ) {
      if (snap.ratio <= ROUTING_EPSILON) return edge.from;
      if (snap.ratio >= 1 - ROUTING_EPSILON) return edge.to;

      const pts = getEdgePoints(edge, working.nodeMap);
      const { firstPts, secondPts } = splitEdgePolyline(
        pts,
        snap.distanceFromStartM,
        snap.point,
      );
      const len1 = Math.max(ROUTING_EPSILON, computePolylineLength3D(firstPts));
      const len2 = Math.max(
        ROUTING_EPSILON,
        computePolylineLength3D(secondPts),
      );
      const originId = working.edgeOriginId.get(edge.id) ?? edge.id;

      const vNode: RoadNode = {
        id: virtualId,
        x: snap.point.x,
        y: snap.point.y,
        z: snap.point.z,
        layerId: edge.layerId,
      };
      working.nodes.push(vNode);
      working.nodeMap.set(virtualId, vNode);

      const e1: RoadEdge = {
        ...edge,
        id: `${edge.id}__${virtualId}_a`,
        to: virtualId,
        lengthM: len1,
        points: firstPts,
      };
      const e2: RoadEdge = {
        ...edge,
        id: `${edge.id}__${virtualId}_b`,
        from: virtualId,
        lengthM: len2,
        points: secondPts,
      };
      working.edges.splice(edgeIdx, 1, e1, e2);
      working.edgeOriginId.set(e1.id, originId);
      working.edgeOriginId.set(e2.id, originId);
      return virtualId;
    }
  }

  const allowedNodes = new Set<string>();
  for (const edge of working.edges) {
    if (isEdgeAllowedForMode(edge, mode)) {
      allowedNodes.add(edge.from);
      allowedNodes.add(edge.to);
    }
  }
  let closestId: string | null = null;
  let closestDist = Number.POSITIVE_INFINITY;
  for (const node of working.nodes) {
    if (allowedNodes.size > 0 && !allowedNodes.has(node.id)) continue;
    const d = distance3D(target, node);
    if (d < closestDist) {
      closestDist = d;
      closestId = node.id;
    }
  }
  return closestId;
}

function splitEdgePolyline(
  pts: readonly WorldPoint[],
  splitDistM: number,
  splitPoint: WorldPoint,
): { firstPts: WorldPoint[]; secondPts: WorldPoint[] } {
  const firstPts: WorldPoint[] = [pts[0]!];
  const secondPts: WorldPoint[] = [splitPoint];
  let cumulative = 0;
  let splitDone = false;

  for (let i = 0; i < pts.length - 1; i += 1) {
    const b = pts[i + 1]!;
    const segLen = distance3D(pts[i]!, b);
    if (!splitDone) {
      if (cumulative + segLen >= splitDistM - ROUTING_EPSILON) {
        if (
          distance3D(firstPts[firstPts.length - 1]!, splitPoint) >
          ROUTING_EPSILON
        ) {
          firstPts.push(splitPoint);
        }
        if (distance3D(splitPoint, b) > ROUTING_EPSILON) secondPts.push(b);
        splitDone = true;
      } else {
        firstPts.push(b);
      }
    } else {
      secondPts.push(b);
    }
    cumulative += segLen;
  }

  if (firstPts.length < 2) firstPts.push(splitPoint);
  if (secondPts.length < 2) secondPts.push(pts[pts.length - 1]!);
  return { firstPts, secondPts };
}

function reconstructRoutePlan(
  goalNodeId: string,
  cameFrom: Map<string, { prevNode: string; via: GuidanceHop }>,
  nodeMap: Map<string, RoadNode>,
  mode: TravelMode,
  totalDurationSec: number,
): RoutePlan {
  const hops: GuidanceHop[] = [];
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
  const segmentEdgeIds: string[] = [];
  const segmentIsTunnel: boolean[] = [];
  let totalDistanceM = 0;

  for (const hop of hops) {
    edgeIds.push(hop.sourceEdgeId);
    totalDistanceM += hop.edge.lengthM;
    const hopTunnel = isEdgeTunnel(hop.edge);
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
      if (points.length > 0) {
        segmentEdgeIds.push(hop.sourceEdgeId);
        segmentIsTunnel.push(hopTunnel);
      }
      points.push(pt);
    }
  }

  const plan: RoutePlan = {
    points,
    nodeIds,
    edgeIds,
    totalDistanceM,
    steps: buildGuidanceStepsFromHops(hops, nodeMap, mode),
    estimatedDurationSec: totalDurationSec,
    travelMode: mode,
    legs: [
      {
        mode,
        points,
        distanceM: totalDistanceM,
        durationSec: totalDurationSec,
      },
    ],
  };
  PLAN_SEGMENT_EDGE_IDS.set(plan, segmentEdgeIds);
  PLAN_SEGMENT_IS_TUNNEL.set(plan, segmentIsTunnel);
  return plan;
}
