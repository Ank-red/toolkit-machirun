/**
 * 公共交通（`transit`）動的マルチモーダル経路探索モジュール（`routing.ts` 内部用）
 *
 * `bus-route` 線分レイヤーと `bus-stop` 点レイヤーから動的に停留所・路線エッジを 構築し、道路グラフ上の徒歩区間（`1.35
 * m/s`）およびバス乗車区間（`8.5 m/s`、 初回乗車ペナルティ `75s`・乗換ペナルティ `90s`）を組み合わせた時間最適経路を返す。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { MinHeap } from "./minHeap.ts";
import {
  computePolylineLength3D,
  distance3D,
  getEdgePoints,
  nodeToPoint,
  ROUTING_EPSILON,
} from "./roadGraph.ts";
import {
  attachStopsToLine,
  buildTransitLegs,
  buildTransitSteps,
  extractTransitLines,
  extractTransitStops,
  slicePolylineByDistance,
} from "./transitGraphData.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type { TransitEdge, TransitStop } from "./transitGraphData.ts";
import type {
  MapLayerSource,
  RoadEdge,
  RoadGraph,
  RoadNode,
  RoutePlan,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 徒歩移動の基準速度（m/s） */
export const TRANSIT_WALKING_SPEED_MPS = 1.35;

/** 公共交通路線の基準速度（m/s） */
export const TRANSIT_LINE_SPEED_MPS = 8.5;

/** 道路ノード⇔停留所、および停留所間の徒歩乗換最大水平距離（m） */
const TRANSIT_WALK_LINK_MAX_M = 90;

/** 道路ノード⇔停留所、および停留所間の徒歩リンク最大標高差（m） */
const TRANSIT_WALK_LINK_MAX_ELEV_DIFF_M = 8;

/** 初回乗車ペナルティ（秒） */
const TRANSIT_BOARD_PENALTY_SEC = 75;

/** 別路線乗換ペナルティ（秒） */
const TRANSIT_TRANSFER_PENALTY_SEC = 90;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

interface SearchState {
  readonly nodeId: string;
  readonly activeRouteKey: string | null;
  readonly hasBoarded: boolean;
}

interface SearchTransition {
  readonly prevKey: string;
  readonly edge: TransitEdge;
}

/** 動的マルチモーダル経路探索結果（内部受け渡し用） */
export interface TransitRouteBuildResult {
  /** 生成された経路計画 */
  readonly plan: RoutePlan;
  /** ポリライン各セグメントが対応するエッジ ID 列 */
  readonly segmentEdgeIds: readonly string[];
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 道路グラフ＋バス路線／停留所レイヤーから時間最適マルチモーダル経路を探索する
 *
 * バス路線または停留所が 1 本の乗車エッジも形成できない場合は `null` を返し、 呼び出し元の道路徒歩フォールバックへ委ねる。
 *
 * @param graph 道路グラフ（起終点仮想ノード分割済み）
 * @param startNodeId 出発ノード ID
 * @param goalNodeId 目的ノード ID
 * @param transitLayers バス路線・停留所を含むレイヤー一覧
 * @param coordinateTransform 座標変換パラメータ（省略時は平面座標扱い）
 * @returns 経路計画とセグメントエッジ対応（構築不可または到達不能時は `null`）
 */
export interface FindTransitRouteParams {
  readonly graph: RoadGraph;
  readonly startNodeId: string;
  readonly goalNodeId: string;
  readonly transitLayers: readonly MapLayerSource[];
  readonly coordinateTransform?: WorldCoordinateTransform;
}

/** 道路グラフ＋バス路線／停留所レイヤーから時間最適マルチモーダル経路を探索する */
export function findTransitRoute(
  params: FindTransitRouteParams,
): TransitRouteBuildResult | null {
  const { graph, startNodeId, goalNodeId, transitLayers, coordinateTransform } =
    params;
  const stops = extractTransitStops(transitLayers, coordinateTransform);
  const lines = extractTransitLines(transitLayers, coordinateTransform);
  if (stops.length < 2 || lines.length === 0) return null;

  const nodeMap = new Map<string, RoadNode>();
  const allNodes = new Map<string, WorldPoint>();
  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
    allNodes.set(node.id, nodeToPoint(node));
  }

  const adjacency = new Map<string, TransitEdge[]>();
  const addEdge = (edge: TransitEdge): void => {
    const list = adjacency.get(edge.from);
    if (list) list.push(edge);
    else adjacency.set(edge.from, [edge]);
  };

  appendRoadWalkEdges(graph.edges, nodeMap, addEdge);

  const stopNodes: Array<{
    nodeId: string;
    stop: TransitStop;
    routeKey: string;
  }> = [];
  let transitEdgeCount = 0;

  for (const line of lines) {
    const attached = attachStopsToLine(line, stops);
    if (attached.length < 2) continue;

    for (const item of attached) {
      allNodes.set(item.nodeId, item.pointOnLine);
      stopNodes.push({
        nodeId: item.nodeId,
        stop: item.stop,
        routeKey: line.key,
      });
    }

    for (let i = 0; i < attached.length - 1; i += 1) {
      const a = attached[i]!;
      const b = attached[i + 1]!;
      const subPts = slicePolylineByDistance(line.points, a.alongM, b.alongM);
      const lengthM = Math.max(
        ROUTING_EPSILON,
        computePolylineLength3D(subPts),
      );
      const durationSec = lengthM / TRANSIT_LINE_SPEED_MPS;
      const edgeId = `__transit_${transitEdgeCount++}`;
      addEdge({
        id: edgeId,
        from: a.nodeId,
        to: b.nodeId,
        mode: "transit",
        lengthM,
        durationSec,
        points: subPts,
        routeKey: line.key,
        lineName: line.name,
        color: line.color,
        fromStopName: a.stop.name,
        toStopName: b.stop.name,
      });
      if (!line.oneWay) {
        addEdge({
          id: `${edgeId}_r`,
          from: b.nodeId,
          to: a.nodeId,
          mode: "transit",
          lengthM,
          durationSec,
          points: [...subPts].reverse(),
          routeKey: line.key,
          lineName: line.name,
          color: line.color,
          fromStopName: b.stop.name,
          toStopName: a.stop.name,
        });
      }
    }
  }

  if (transitEdgeCount === 0) return null;
  const tunnelOnlyNodeIds = collectTunnelOnlyNodeIds(graph.edges);
  appendWalkLinksAndTransfers({
    roadNodes: graph.nodes,
    tunnelOnlyNodeIds,
    stopNodes,
    allNodes,
    addEdge,
  });

  return runTransitAStar(startNodeId, goalNodeId, allNodes, adjacency);
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function appendRoadWalkEdges(
  edges: readonly RoadEdge[],
  nodeMap: Map<string, RoadNode>,
  addEdge: (edge: TransitEdge) => void,
): void {
  for (const edge of edges) {
    const walkable = edge.allowedModes
      ? edge.allowedModes.includes("walking")
      : edge.roadClass !== "transit";
    if (!walkable) continue;
    const pts = getEdgePoints(edge, nodeMap);
    if (pts.length < 2) continue;
    const durationSec = edge.lengthM / TRANSIT_WALKING_SPEED_MPS;
    addEdge({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      mode: "walking",
      lengthM: edge.lengthM,
      durationSec,
      points: pts,
    });
    addEdge({
      id: edge.id,
      from: edge.to,
      to: edge.from,
      mode: "walking",
      lengthM: edge.lengthM,
      durationSec,
      points: [...pts].reverse(),
    });
  }
}

function collectTunnelOnlyNodeIds(edges: readonly RoadEdge[]): Set<string> {
  const totalCount = new Map<string, number>();
  const tunnelCount = new Map<string, number>();
  for (const edge of edges) {
    const isTunnel = edge.isTunnel === true || edge.structure === "tunnel";
    for (const nodeId of [edge.from, edge.to]) {
      totalCount.set(nodeId, (totalCount.get(nodeId) ?? 0) + 1);
      if (isTunnel) {
        tunnelCount.set(nodeId, (tunnelCount.get(nodeId) ?? 0) + 1);
      }
    }
  }
  const result = new Set<string>();
  for (const [nodeId, total] of totalCount) {
    if (total > 0 && (tunnelCount.get(nodeId) ?? 0) === total) {
      result.add(nodeId);
    }
  }
  return result;
}

interface AppendWalkLinksParams {
  readonly roadNodes: readonly RoadNode[];
  readonly tunnelOnlyNodeIds: ReadonlySet<string>;
  readonly stopNodes: readonly {
    nodeId: string;
    stop: TransitStop;
    routeKey: string;
  }[];
  readonly allNodes: Map<string, WorldPoint>;
  readonly addEdge: (edge: TransitEdge) => void;
}

function appendWalkLinksAndTransfers(params: AppendWalkLinksParams): void {
  const { roadNodes, tunnelOnlyNodeIds, stopNodes, allNodes, addEdge } = params;
  let walkLinkCount = 0;
  for (const roadNode of roadNodes) {
    // 地下トンネル内部ノードから地上停留所への天井貫通徒歩リンクを除外
    if (tunnelOnlyNodeIds.has(roadNode.id)) continue;
    const rPt = nodeToPoint(roadNode);
    for (const sNode of stopNodes) {
      const sPt = allNodes.get(sNode.nodeId)!;
      if (Math.abs(rPt.y - sPt.y) > TRANSIT_WALK_LINK_MAX_ELEV_DIFF_M) {
        continue;
      }
      if (Math.hypot(rPt.x - sPt.x, rPt.z - sPt.z) > TRANSIT_WALK_LINK_MAX_M) {
        continue;
      }
      const len = Math.max(ROUTING_EPSILON, distance3D(rPt, sPt));
      const dur = len / TRANSIT_WALKING_SPEED_MPS;
      const id = `__walk_link_${walkLinkCount++}`;
      addEdge({
        id,
        from: roadNode.id,
        to: sNode.nodeId,
        mode: "walking",
        lengthM: len,
        durationSec: dur,
        points: [rPt, sPt],
        toStopName: sNode.stop.name,
      });
      addEdge({
        id: `${id}_r`,
        from: sNode.nodeId,
        to: roadNode.id,
        mode: "walking",
        lengthM: len,
        durationSec: dur,
        points: [sPt, rPt],
        fromStopName: sNode.stop.name,
      });
    }
  }

  for (let i = 0; i < stopNodes.length; i += 1) {
    for (let j = i + 1; j < stopNodes.length; j += 1) {
      const a = stopNodes[i]!;
      const b = stopNodes[j]!;
      if (a.routeKey === b.routeKey) continue;
      const ptA = allNodes.get(a.nodeId)!;
      const ptB = allNodes.get(b.nodeId)!;
      if (Math.abs(ptA.y - ptB.y) > TRANSIT_WALK_LINK_MAX_ELEV_DIFF_M) {
        continue;
      }
      if (Math.hypot(ptA.x - ptB.x, ptA.z - ptB.z) > TRANSIT_WALK_LINK_MAX_M) {
        continue;
      }
      const len = Math.max(ROUTING_EPSILON, distance3D(ptA, ptB));
      const dur = len / TRANSIT_WALKING_SPEED_MPS;
      const id = `__transfer_${walkLinkCount++}`;
      addEdge({
        id,
        from: a.nodeId,
        to: b.nodeId,
        mode: "walking",
        lengthM: len,
        durationSec: dur,
        points: [ptA, ptB],
        fromStopName: a.stop.name,
        toStopName: b.stop.name,
      });
      addEdge({
        id: `${id}_r`,
        from: b.nodeId,
        to: a.nodeId,
        mode: "walking",
        lengthM: len,
        durationSec: dur,
        points: [ptB, ptA],
        fromStopName: b.stop.name,
        toStopName: a.stop.name,
      });
    }
  }
}

function runTransitAStar(
  startNodeId: string,
  goalNodeId: string,
  allNodes: Map<string, WorldPoint>,
  adjacency: Map<string, TransitEdge[]>,
): TransitRouteBuildResult | null {
  const goalPt = allNodes.get(goalNodeId);
  const startPt = allNodes.get(startNodeId);
  if (!goalPt || !startPt) return null;

  const startState: SearchState = {
    nodeId: startNodeId,
    activeRouteKey: null,
    hasBoarded: false,
  };
  const startKey = stateKey(startState);
  const openHeap = new MinHeap<string>();
  const stateByKey = new Map<string, SearchState>([[startKey, startState]]);
  const cameFrom = new Map<string, SearchTransition>();
  const gScore = new Map<string, number>([[startKey, 0]]);
  const startF = distance3D(startPt, goalPt) / TRANSIT_LINE_SPEED_MPS;
  openHeap.push(startKey, startF);

  let bestGoalKey: string | null = null;
  let bestGoalCost = Number.POSITIVE_INFINITY;

  while (openHeap.size > 0) {
    const popped = openHeap.pop()!;
    const currentKey = popped.value;
    const bestF = popped.priority;
    if (bestF >= bestGoalCost) break;

    const currentState = stateByKey.get(currentKey)!;
    const currentG = gScore.get(currentKey) ?? Number.POSITIVE_INFINITY;
    if (
      bestF >
      currentG +
        distance3D(allNodes.get(currentState.nodeId)!, goalPt) /
          TRANSIT_LINE_SPEED_MPS +
        1e-6
    ) {
      continue;
    }

    if (currentState.nodeId === goalNodeId) {
      if (currentG < bestGoalCost) {
        bestGoalCost = currentG;
        bestGoalKey = currentKey;
      }
      continue;
    }

    for (const edge of adjacency.get(currentState.nodeId) ?? []) {
      let penaltySec = 0;
      let nextRouteKey: string | null = null;
      let nextHasBoarded = currentState.hasBoarded;
      if (edge.mode === "transit" && edge.routeKey) {
        nextRouteKey = edge.routeKey;
        if (currentState.activeRouteKey !== edge.routeKey) {
          penaltySec = currentState.hasBoarded
            ? TRANSIT_TRANSFER_PENALTY_SEC
            : TRANSIT_BOARD_PENALTY_SEC;
        }
        nextHasBoarded = true;
      }

      const nextState: SearchState = {
        nodeId: edge.to,
        activeRouteKey: nextRouteKey,
        hasBoarded: nextHasBoarded,
      };
      const nextKey = stateKey(nextState);
      const tentativeG = currentG + edge.durationSec + penaltySec;
      if (tentativeG < (gScore.get(nextKey) ?? Number.POSITIVE_INFINITY)) {
        stateByKey.set(nextKey, nextState);
        cameFrom.set(nextKey, { prevKey: currentKey, edge });
        gScore.set(nextKey, tentativeG);
        const toPt = allNodes.get(edge.to);
        const h = toPt ? distance3D(toPt, goalPt) / TRANSIT_LINE_SPEED_MPS : 0;
        openHeap.push(nextKey, tentativeG + h);
      }
    }
  }

  if (!bestGoalKey) return null;
  return reconstructTransitPlan(
    bestGoalKey,
    cameFrom,
    bestGoalCost,
    goalNodeId,
  );
}

function reconstructTransitPlan(
  goalKey: string,
  cameFrom: Map<string, SearchTransition>,
  totalDurationSec: number,
  goalNodeId: string,
): TransitRouteBuildResult {
  const edges: TransitEdge[] = [];
  const nodeIds: string[] = [goalNodeId];
  let cursor = goalKey;
  while (cameFrom.has(cursor)) {
    const tr = cameFrom.get(cursor)!;
    edges.push(tr.edge);
    nodeIds.push(tr.edge.from);
    cursor = tr.prevKey;
  }
  edges.reverse();
  nodeIds.reverse();

  const points: WorldPoint[] = [];
  const edgeIds: string[] = [];
  const segmentEdgeIds: string[] = [];
  let totalDistanceM = 0;
  for (const edge of edges) {
    edgeIds.push(edge.id);
    totalDistanceM += edge.lengthM;
    for (let i = 0; i < edge.points.length; i += 1) {
      const pt = edge.points[i]!;
      if (
        points.length > 0 &&
        i === 0 &&
        distance3D(points[points.length - 1]!, pt) <= ROUTING_EPSILON
      ) {
        continue;
      }
      if (points.length > 0) segmentEdgeIds.push(edge.id);
      points.push(pt);
    }
  }

  const builtLegs = buildTransitLegs(edges);
  const steps = buildTransitSteps(builtLegs);
  const legs = builtLegs.map((item) => item.leg);
  const usedTransit = legs.some((leg) => leg.mode === "transit");

  return {
    plan: {
      points,
      nodeIds,
      edgeIds,
      totalDistanceM,
      steps,
      estimatedDurationSec: totalDurationSec,
      travelMode: usedTransit ? "transit" : "walking",
      legs,
      segmentEdgeIds,
      segmentIsTunnel: segmentEdgeIds.map(() => false),
    },
    segmentEdgeIds,
  };
}

function stateKey(state: SearchState): string {
  return `${state.nodeId}|${state.activeRouteKey ?? ""}|${state.hasBoarded ? "1" : "0"}`;
}
