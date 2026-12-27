import { MinHeap } from "./minHeap.js";
import {
  buildRoadGraphFromGeoJson,
  computePolylineLength3D,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_SNAP_TOLERANCE_M,
  distance3D,
  getEdgePoints,
  nodeToPoint,
  ROUTING_EPSILON,
} from "./roadGraph.js";
import {
  DEFAULT_STRICT_ELEVATION_DIFF_M,
  isEdgeAllowedForMode,
  isEdgeTunnel,
  snapPositionToRoadGraph,
} from "./roadSnap.js";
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
} from "./routeGuidance.js";
import {
  findTransitRoute,
  TRANSIT_LINE_SPEED_MPS,
  TRANSIT_WALKING_SPEED_MPS,
} from "./transitRouting.js";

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
const DEFAULT_DRIVING_ARTERIAL_SPEED_MPS = 12.5;
const DEFAULT_DRIVING_STREET_SPEED_MPS = 10;
const START_REVERSAL_PENALTY_M = 60;
const START_REVERSAL_ANGLE_DEG = 120;
function createSinglePointRoutePlan(startNodeId, pt, requestedMode) {
  const plan = {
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
    segmentEdgeIds: [],
    segmentIsTunnel: [],
  };
  PLAN_SEGMENT_EDGE_IDS.set(plan, []);
  PLAN_SEGMENT_IS_TUNNEL.set(plan, []);
  return plan;
}
function runRoadAStar(params) {
  const { working, startNodeId, goalNodeId, effectiveRoadMode, options } =
    params;
  const { adjacency, maxSpeedMps } = buildAdjacency(
    working,
    effectiveRoadMode,
    options.averageSpeedMps,
  );
  const goalNode = working.nodeMap.get(goalNodeId);
  const openHeap = new MinHeap();
  const cameFrom = new Map();
  const gScore = new Map([[startNodeId, 0]]);
  const startF =
    distance3D(working.nodeMap.get(startNodeId), goalNode) / maxSpeedMps;
  openHeap.push(startNodeId, startF);
  while (openHeap.size > 0) {
    const popped = openHeap.pop();
    const current = popped.value;
    if (current === goalNodeId) {
      return reconstructRoutePlan({
        goalNodeId: current,
        cameFrom,
        nodeMap: working.nodeMap,
        mode: effectiveRoadMode,
        totalDurationSec: gScore.get(current) ?? 0,
      });
    }
    const currentG = gScore.get(current) ?? Number.POSITIVE_INFINITY;
    const currentNode = working.nodeMap.get(current);
    if (
      popped.priority >
      currentG + distance3D(currentNode, goalNode) / maxSpeedMps + 0.000001
    ) {
      continue;
    }
    for (const adj of adjacency.get(current) ?? []) {
      const startTurnPenaltySec =
        current === startNodeId &&
        effectiveRoadMode !== "walking" &&
        options.startYawDeg !== undefined
          ? computeStartReversalPenaltySec(
              adj,
              working.nodeMap,
              options.startYawDeg,
              maxSpeedMps,
            )
          : 0;
      const tunnelHintTieBreakSec =
        options.currentInTunnelHint !== undefined &&
        isEdgeTunnel(adj.edge) !== options.currentInTunnelHint
          ? adj.durationSec * 0.0001
          : 0;
      const tentativeG =
        currentG +
        adj.durationSec +
        startTurnPenaltySec +
        tunnelHintTieBreakSec;
      if (tentativeG < (gScore.get(adj.to) ?? Number.POSITIVE_INFINITY)) {
        cameFrom.set(adj.to, { prevNode: current, via: adj });
        gScore.set(adj.to, tentativeG);
        const neighborNode = working.nodeMap.get(adj.to);
        const h = neighborNode
          ? distance3D(neighborNode, goalNode) / maxSpeedMps
          : 0;
        openHeap.push(adj.to, tentativeG + h);
      }
    }
  }
  return null;
}
function resolveSnapElevationDiffLimit(snapMode, options) {
  if (snapMode !== "3d-strict") {
    return options.maxElevationDiffM;
  }
  return (
    options.strictElevationDiffM ??
    options.maxElevationDiffM ??
    DEFAULT_STRICT_ELEVATION_DIFF_M
  );
}
function tryBuildTransitRoutePlan(working, startNodeId, goalNodeId, options) {
  if (!options.transitLayers || options.transitLayers.length === 0) {
    return null;
  }
  const transitResult = findTransitRoute({
    graph: { schemaVersion: 1, nodes: working.nodes, edges: working.edges },
    startNodeId,
    goalNodeId,
    transitLayers: options.transitLayers,
    coordinateTransform: options.coordinateTransform,
  });
  if (!transitResult) return null;
  PLAN_SEGMENT_EDGE_IDS.set(transitResult.plan, transitResult.segmentEdgeIds);
  PLAN_SEGMENT_IS_TUNNEL.set(
    transitResult.plan,
    transitResult.plan.segmentIsTunnel ??
      transitResult.segmentEdgeIds.map(() => false),
  );
  return transitResult.plan;
}
export function findRoute(graph, start, goal, options = {}) {
  if (graph.nodes.length === 0 || graph.edges.length === 0) return null;
  const requestedMode = options.mode ?? "driving";
  const effectiveRoadMode =
    requestedMode === "transit" ? "walking" : requestedMode;
  const working = createWorkingGraph(graph);
  const startNodeId = resolveEndpointWithVirtualSplit({
    target: start,
    working,
    virtualId: "__virtual_start__",
    mode: effectiveRoadMode,
    yawDeg: options.startYawDeg,
    maxElevationDiffM: resolveSnapElevationDiffLimit(
      options.startSnapMode,
      options,
    ),
    snapMode: options.startSnapMode,
    isTunnelHint: options.currentInTunnelHint,
    maxSnapDistanceM: options.maxSnapDistanceM,
  });
  const goalNodeId = resolveEndpointWithVirtualSplit({
    target: goal,
    working,
    virtualId: "__virtual_goal__",
    mode: effectiveRoadMode,
    maxElevationDiffM: resolveSnapElevationDiffLimit(
      options.goalSnapMode,
      options,
    ),
    snapMode: options.goalSnapMode,
    maxSnapDistanceM: options.maxSnapDistanceM,
  });
  if (!startNodeId || !goalNodeId) return null;
  if (startNodeId === goalNodeId) {
    return createSinglePointRoutePlan(
      startNodeId,
      nodeToPoint(working.nodeMap.get(startNodeId)),
      requestedMode,
    );
  }
  if (requestedMode === "transit") {
    const transitPlan = tryBuildTransitRoutePlan(
      working,
      startNodeId,
      goalNodeId,
      options,
    );
    if (transitPlan) return transitPlan;
    if (options.allowTransitWalkFallback === false) return null;
  }
  return runRoadAStar({
    working,
    startNodeId,
    goalNodeId,
    effectiveRoadMode,
    options,
  });
}
function createWorkingGraph(graph) {
  const nodes = [...graph.nodes];
  const edges = [...graph.edges];
  const nodeMap = new Map();
  for (const n of nodes) nodeMap.set(n.id, n);
  const edgeOriginId = new Map();
  for (const e of edges) edgeOriginId.set(e.id, e.id);
  return { nodes, edges, nodeMap, edgeOriginId };
}
function computeStartReversalPenaltySec(
  hop,
  nodeMap,
  startYawDeg,
  maxSpeedMps,
) {
  const pts = getEdgePoints(hop.edge, nodeMap);
  const oriented = hop.reversed ? [...pts].reverse() : pts;
  if (oriented.length < 2) return 0;
  const heading = computeHeadingDeg(oriented[0], oriented[1]);
  const diff = Math.abs(shortestAngleDiffDeg(startYawDeg, heading));
  if (diff <= START_REVERSAL_ANGLE_DEG) return 0;
  return START_REVERSAL_PENALTY_M / Math.max(0.1, maxSpeedMps);
}
function resolveEdgeSpeedMps(edge, mode, overrideSpeedMps) {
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
function buildAdjacency(working, mode, overrideSpeedMps) {
  const adjacency = new Map();
  const add = (from, item) => {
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
function insertVirtualSplitNodeOnSnap(working, snap, virtualId) {
  const edgeIdx = working.edges.findIndex((e) => e.id === snap.edgeId);
  const edge = edgeIdx >= 0 ? working.edges[edgeIdx] : undefined;
  if (
    !edge ||
    !working.nodeMap.has(edge.from) ||
    !working.nodeMap.has(edge.to)
  ) {
    return null;
  }
  if (snap.ratio <= ROUTING_EPSILON) return edge.from;
  if (snap.ratio >= 1 - ROUTING_EPSILON) return edge.to;
  const pts = getEdgePoints(edge, working.nodeMap);
  const { firstPts, secondPts } = splitEdgePolyline(
    pts,
    snap.distanceFromStartM,
    snap.point,
  );
  const len1 = Math.max(ROUTING_EPSILON, computePolylineLength3D(firstPts));
  const len2 = Math.max(ROUTING_EPSILON, computePolylineLength3D(secondPts));
  const originId = working.edgeOriginId.get(edge.id) ?? edge.id;
  const vNode = {
    id: virtualId,
    x: snap.point.x,
    y: snap.point.y,
    z: snap.point.z,
    layerId: edge.layerId,
  };
  working.nodes.push(vNode);
  working.nodeMap.set(virtualId, vNode);
  const e1 = {
    ...edge,
    id: `${edge.id}__${virtualId}_a`,
    to: virtualId,
    lengthM: len1,
    points: firstPts,
  };
  const e2 = {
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
function findClosestAllowedNodeId(working, target, mode) {
  const allowedNodes = new Set();
  for (const edge of working.edges) {
    if (isEdgeAllowedForMode(edge, mode)) {
      allowedNodes.add(edge.from);
      allowedNodes.add(edge.to);
    }
  }
  let closestId = null;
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
function resolveEndpointWithVirtualSplit(params) {
  const {
    target,
    working,
    virtualId,
    mode,
    yawDeg,
    maxElevationDiffM,
    snapMode,
    isTunnelHint,
    maxSnapDistanceM,
  } = params;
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
    working.nodeMap,
  );
  if (snap) {
    const splitNodeId = insertVirtualSplitNodeOnSnap(working, snap, virtualId);
    if (splitNodeId) return splitNodeId;
  }
  if (snapMode === "3d-strict" || maxSnapDistanceM !== undefined) {
    return null;
  }
  return findClosestAllowedNodeId(working, target, mode);
}
function splitEdgePolyline(pts, splitDistM, splitPoint) {
  const firstPts = [pts[0]];
  const secondPts = [splitPoint];
  let cumulative = 0;
  let splitDone = false;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const b = pts[i + 1];
    const segLen = distance3D(pts[i], b);
    if (!splitDone) {
      if (cumulative + segLen >= splitDistM - ROUTING_EPSILON) {
        if (
          distance3D(firstPts[firstPts.length - 1], splitPoint) >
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
  if (secondPts.length < 2) secondPts.push(pts[pts.length - 1]);
  return { firstPts, secondPts };
}
function reconstructRoutePlan(params) {
  const { goalNodeId, cameFrom, nodeMap, mode, totalDurationSec } = params;
  const hops = [];
  const nodeIds = [goalNodeId];
  let cursor = goalNodeId;
  while (cameFrom.has(cursor)) {
    const step = cameFrom.get(cursor);
    hops.push(step.via);
    nodeIds.push(step.prevNode);
    cursor = step.prevNode;
  }
  hops.reverse();
  nodeIds.reverse();
  const points = [];
  const edgeIds = [];
  const segmentEdgeIds = [];
  const segmentIsTunnel = [];
  let totalDistanceM = 0;
  for (const hop of hops) {
    edgeIds.push(hop.sourceEdgeId);
    totalDistanceM += hop.edge.lengthM;
    const hopTunnel = isEdgeTunnel(hop.edge);
    const rawPts = getEdgePoints(hop.edge, nodeMap);
    const oriented = hop.reversed ? [...rawPts].reverse() : rawPts;
    for (let i = 0; i < oriented.length; i += 1) {
      const pt = oriented[i];
      if (
        points.length > 0 &&
        i === 0 &&
        distance3D(points[points.length - 1], pt) <= ROUTING_EPSILON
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
  const plan = {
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
    segmentEdgeIds,
    segmentIsTunnel,
  };
  PLAN_SEGMENT_EDGE_IDS.set(plan, segmentEdgeIds);
  PLAN_SEGMENT_IS_TUNNEL.set(plan, segmentIsTunnel);
  return plan;
}
