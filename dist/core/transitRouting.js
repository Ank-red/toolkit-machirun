import { MinHeap } from "./minHeap.js";
import {
  computePolylineLength3D,
  distance3D,
  getEdgePoints,
  nodeToPoint,
  ROUTING_EPSILON,
} from "./roadGraph.js";
import {
  attachStopsToLine,
  buildTransitLegs,
  buildTransitSteps,
  extractTransitLines,
  extractTransitStops,
  slicePolylineByDistance,
} from "./transitGraphData.js";
export const TRANSIT_WALKING_SPEED_MPS = 1.35;
export const TRANSIT_LINE_SPEED_MPS = 8.5;
const TRANSIT_WALK_LINK_MAX_M = 90;
const TRANSIT_WALK_LINK_MAX_ELEV_DIFF_M = 8;
const TRANSIT_BOARD_PENALTY_SEC = 75;
const TRANSIT_TRANSFER_PENALTY_SEC = 90;
export function findTransitRoute(params) {
  const { graph, startNodeId, goalNodeId, transitLayers, coordinateTransform } =
    params;
  const stops = extractTransitStops(transitLayers, coordinateTransform);
  const lines = extractTransitLines(transitLayers, coordinateTransform);
  if (stops.length < 2 || lines.length === 0) return null;
  const nodeMap = new Map();
  const allNodes = new Map();
  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
    allNodes.set(node.id, nodeToPoint(node));
  }
  const adjacency = new Map();
  const addEdge = (edge) => {
    const list = adjacency.get(edge.from);
    if (list) list.push(edge);
    else adjacency.set(edge.from, [edge]);
  };
  appendRoadWalkEdges(graph.edges, nodeMap, addEdge);
  const stopNodes = [];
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
      const a = attached[i];
      const b = attached[i + 1];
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
function appendRoadWalkEdges(edges, nodeMap, addEdge) {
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
function collectTunnelOnlyNodeIds(edges) {
  const totalCount = new Map();
  const tunnelCount = new Map();
  for (const edge of edges) {
    const isTunnel = edge.isTunnel === true || edge.structure === "tunnel";
    for (const nodeId of [edge.from, edge.to]) {
      totalCount.set(nodeId, (totalCount.get(nodeId) ?? 0) + 1);
      if (isTunnel) {
        tunnelCount.set(nodeId, (tunnelCount.get(nodeId) ?? 0) + 1);
      }
    }
  }
  const result = new Set();
  for (const [nodeId, total] of totalCount) {
    if (total > 0 && (tunnelCount.get(nodeId) ?? 0) === total) {
      result.add(nodeId);
    }
  }
  return result;
}
function appendWalkLinksAndTransfers(params) {
  const { roadNodes, tunnelOnlyNodeIds, stopNodes, allNodes, addEdge } = params;
  let walkLinkCount = 0;
  for (const roadNode of roadNodes) {
    if (tunnelOnlyNodeIds.has(roadNode.id)) continue;
    const rPt = nodeToPoint(roadNode);
    for (const sNode of stopNodes) {
      const sPt = allNodes.get(sNode.nodeId);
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
      const a = stopNodes[i];
      const b = stopNodes[j];
      if (a.routeKey === b.routeKey) continue;
      const ptA = allNodes.get(a.nodeId);
      const ptB = allNodes.get(b.nodeId);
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
function runTransitAStar(startNodeId, goalNodeId, allNodes, adjacency) {
  const goalPt = allNodes.get(goalNodeId);
  const startPt = allNodes.get(startNodeId);
  if (!goalPt || !startPt) return null;
  const startState = {
    nodeId: startNodeId,
    activeRouteKey: null,
    hasBoarded: false,
  };
  const startKey = stateKey(startState);
  const openHeap = new MinHeap();
  const stateByKey = new Map([[startKey, startState]]);
  const cameFrom = new Map();
  const gScore = new Map([[startKey, 0]]);
  const startF = distance3D(startPt, goalPt) / TRANSIT_LINE_SPEED_MPS;
  openHeap.push(startKey, startF);
  let bestGoalKey = null;
  let bestGoalCost = Number.POSITIVE_INFINITY;
  while (openHeap.size > 0) {
    const popped = openHeap.pop();
    const currentKey = popped.value;
    const bestF = popped.priority;
    if (bestF >= bestGoalCost) break;
    const currentState = stateByKey.get(currentKey);
    const currentG = gScore.get(currentKey) ?? Number.POSITIVE_INFINITY;
    if (
      bestF >
      currentG +
        distance3D(allNodes.get(currentState.nodeId), goalPt) /
          TRANSIT_LINE_SPEED_MPS +
        0.000001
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
      let nextRouteKey = null;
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
      const nextState = {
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
  goalKey,
  cameFrom,
  totalDurationSec,
  goalNodeId,
) {
  const edges = [];
  const nodeIds = [goalNodeId];
  let cursor = goalKey;
  while (cameFrom.has(cursor)) {
    const tr = cameFrom.get(cursor);
    edges.push(tr.edge);
    nodeIds.push(tr.edge.from);
    cursor = tr.prevKey;
  }
  edges.reverse();
  nodeIds.reverse();
  const points = [];
  const edgeIds = [];
  const segmentEdgeIds = [];
  let totalDistanceM = 0;
  for (const edge of edges) {
    edgeIds.push(edge.id);
    totalDistanceM += edge.lengthM;
    for (let i = 0; i < edge.points.length; i += 1) {
      const pt = edge.points[i];
      if (
        points.length > 0 &&
        i === 0 &&
        distance3D(points[points.length - 1], pt) <= ROUTING_EPSILON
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
function stateKey(state) {
  return `${state.nodeId}|${state.activeRouteKey ?? ""}|${state.hasBoarded ? "1" : "0"}`;
}
