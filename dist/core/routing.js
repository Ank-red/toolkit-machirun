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
} from "./roadGraph.js";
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
};
const DEFAULT_DRIVING_ARTERIAL_SPEED_MPS = 12.5;
const DEFAULT_DRIVING_STREET_SPEED_MPS = 10;
const DEFAULT_STRICT_ELEVATION_DIFF_M = 3.5;
const TUNNEL_HINT_MISMATCH_PENALTY_M = 25;
export function snapPositionToRoadGraph(position, graph, options = {}) {
  const maxDistanceM = options.maxDistanceM ?? Number.POSITIVE_INFINITY;
  const headingPenaltyM = options.headingPenaltyM ?? 12;
  const nodeMap = new Map();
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
export function findRoute(graph, start, goal, options = {}) {
  if (graph.nodes.length === 0 || graph.edges.length === 0) return null;
  const requestedMode = options.mode ?? "driving";
  const effectiveRoadMode =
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
    const pt = nodeToPoint(working.nodeMap.get(startNodeId));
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
  const goalNode = working.nodeMap.get(goalNodeId);
  const openSet = new Set([startNodeId]);
  const cameFrom = new Map();
  const gScore = new Map([[startNodeId, 0]]);
  const fScore = new Map([
    [
      startNodeId,
      distance3D(working.nodeMap.get(startNodeId), goalNode) / maxSpeedMps,
    ],
  ]);
  while (openSet.size > 0) {
    let current = null;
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
function createWorkingGraph(graph) {
  const nodes = [...graph.nodes];
  const edges = [...graph.edges];
  const nodeMap = new Map();
  for (const n of nodes) nodeMap.set(n.id, n);
  const edgeOriginId = new Map();
  for (const e of edges) edgeOriginId.set(e.id, e.id);
  return { nodes, edges, nodeMap, edgeOriginId };
}
function isEdgeTunnel(edge) {
  return edge.isTunnel === true || edge.structure === "tunnel";
}
function findBestRoadSnap(
  position,
  graph,
  nodeMap,
  maxDistanceM,
  maxElevationDiffM,
  headingPenaltyM,
  options,
  surfaceRescue = false,
) {
  let bestSurface = null;
  let bestSurfaceScore = Number.POSITIVE_INFINITY;
  let bestTunnel = null;
  let bestTunnelScore = Number.POSITIVE_INFINITY;
  for (const edge of graph.edges) {
    if (options.mode && !isEdgeAllowedForMode(edge, options.mode)) continue;
    const isTunnel = isEdgeTunnel(edge);
    const pts = getEdgePoints(edge, nodeMap);
    if (pts.length < 2) continue;
    let cumulative = 0;
    const totalLen = Math.max(ROUTING_EPSILON, computePolylineLength3D(pts));
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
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
        const candidate = {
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
function isEdgeAllowedForMode(edge, mode) {
  if (edge.allowedModes) return edge.allowedModes.includes(mode);
  if (mode === "driving") {
    return edge.roadClass !== "footway" && edge.roadClass !== "transit";
  }
  if (mode === "walking") return edge.roadClass !== "transit";
  return true;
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
function resolveEndpointWithVirtualSplit(
  target,
  working,
  virtualId,
  mode,
  yawDeg,
  maxElevationDiffM,
  snapMode,
  isTunnelHint,
  maxSnapDistanceM,
) {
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
  }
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
function reconstructRoutePlan(
  goalNodeId,
  cameFrom,
  nodeMap,
  mode,
  totalDurationSec,
) {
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
  };
  PLAN_SEGMENT_EDGE_IDS.set(plan, segmentEdgeIds);
  PLAN_SEGMENT_IS_TUNNEL.set(plan, segmentIsTunnel);
  return plan;
}
