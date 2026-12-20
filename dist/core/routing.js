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

export {
  buildRoadGraphFromGeoJson,
  DEFAULT_GRADE_SEPARATION_M,
  DEFAULT_SNAP_TOLERANCE_M,
};
export const DEFAULT_OFF_ROUTE_THRESHOLD_M = 15;
export const DEFAULT_ARRIVAL_THRESHOLD_M = 8;
const RAD_TO_DEG = 180 / Math.PI;
const MANEUVER_LABELS = {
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
export function snapPositionToRoadGraph(position, graph, options = {}) {
  const maxDistanceM = options.maxDistanceM ?? Number.POSITIVE_INFINITY;
  const maxElevationDiffM =
    options.maxElevationDiffM ?? DEFAULT_GRADE_SEPARATION_M;
  const headingPenaltyM = options.headingPenaltyM ?? 12;
  const nodeMap = new Map();
  for (const node of graph.nodes) nodeMap.set(node.id, node);
  let best = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const edge of graph.edges) {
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
export function findRoute(graph, start, goal, options = {}) {
  if (graph.nodes.length === 0 || graph.edges.length === 0) return null;
  const nodeMap = new Map();
  for (const n of graph.nodes) nodeMap.set(n.id, n);
  const edgeMap = new Map();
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
    const pt = nodeToPoint(nodeMap.get(startNodeId));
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
  const goalNode = nodeMap.get(goalNodeId);
  const openSet = new Set([startNodeId]);
  const cameFrom = new Map();
  const gScore = new Map([[startNodeId, 0]]);
  const fScore = new Map([
    [startNodeId, distance3D(nodeMap.get(startNodeId), goalNode)],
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
export function evaluateRouteProgress(position, plan, options = {}) {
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
    const pt = plan.points[0];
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
  let bestPoint = plan.points[0];
  let bestAlong = 0;
  let cumulative = 0;
  for (let i = 0; i < plan.points.length - 1; i += 1) {
    const a = plan.points[i];
    const b = plan.points[i + 1];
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
    if (stepOffsets[i] > bestAlong + 0.5) break;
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
export function computeHeadingDeg(from, to) {
  const deg = Math.atan2(to.x - from.x, to.z - from.z) * RAD_TO_DEG;
  return ((deg % 360) + 360) % 360;
}
export function classifyTurnManeuver(turnAngleDeg) {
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
function buildAdjacency(edges) {
  const map = new Map();
  const add = (from, item) => {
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
  target,
  graph,
  nodeMap,
  edgeMap,
  yawDeg,
  maxElevationDiffM,
) {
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
  let closestId = null;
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
function reconstructRoutePlan(goalNodeId, cameFrom, nodeMap, averageSpeedMps) {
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
  let totalDistanceM = 0;
  for (const hop of hops) {
    edgeIds.push(hop.edge.id);
    totalDistanceM += hop.edge.lengthM;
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
function buildGuidanceSteps(hops, nodeMap) {
  if (hops.length === 0) return [];
  const steps = [];
  const firstPts = getOrientedEdgePoints(hops[0], nodeMap);
  steps.push({
    index: 0,
    maneuver: "depart",
    distanceM: hops[0].edge.lengthM,
    instruction: formatStepInstruction("depart", hops[0].edge.name),
    edgeId: hops[0].edge.id,
    ...(hops[0].edge.name ? { name: hops[0].edge.name } : {}),
    point: firstPts[0],
    turnAngleDeg: 0,
  });
  for (let i = 1; i < hops.length; i += 1) {
    const prev = hops[i - 1];
    const curr = hops[i];
    const prevPts = getOrientedEdgePoints(prev, nodeMap);
    const currPts = getOrientedEdgePoints(curr, nodeMap);
    const turnAngle = shortestAngleDiffDeg(
      computeHeadingDeg(
        prevPts[prevPts.length - 2],
        prevPts[prevPts.length - 1],
      ),
      computeHeadingDeg(currPts[0], currPts[1]),
    );
    const maneuver = classifyTurnManeuver(turnAngle);
    if (maneuver === "straight" && curr.edge.name === prev.edge.name) {
      const last = steps[steps.length - 1];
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
      point: currPts[0],
      turnAngleDeg: turnAngle,
    });
  }
  const lastHop = hops[hops.length - 1];
  const lastPts = getOrientedEdgePoints(lastHop, nodeMap);
  steps.push({
    index: steps.length,
    maneuver: "arrive",
    distanceM: 0,
    instruction: MANEUVER_LABELS.arrive,
    edgeId: lastHop.edge.id,
    ...(lastHop.edge.name ? { name: lastHop.edge.name } : {}),
    point: lastPts[lastPts.length - 1],
    turnAngleDeg: 0,
  });
  return steps;
}
function computeStepOffsets(plan) {
  const offsets = [];
  let acc = 0;
  for (const step of plan.steps) {
    offsets.push(acc);
    acc += step.distanceM;
  }
  return offsets;
}
function formatStepInstruction(maneuver, name) {
  const base = MANEUVER_LABELS[maneuver];
  return name ? `${name}方面へ${base}` : base;
}
function getOrientedEdgePoints(hop, nodeMap) {
  const pts = getEdgePoints(hop.edge, nodeMap);
  return hop.reversed ? [...pts].reverse() : pts;
}
function shortestAngleDiffDeg(fromDeg, toDeg) {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}
