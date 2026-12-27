import {
  DEFAULT_GRADE_SEPARATION_M,
  distance3D,
  getEdgePoints,
  projectPointToSegment2D,
  ROUTING_EPSILON,
} from "./roadGraph.js";
export const DEFAULT_OFF_ROUTE_THRESHOLD_M = 15;
export const DEFAULT_ARRIVAL_THRESHOLD_M = 8;
export const PLAN_SEGMENT_EDGE_IDS = new WeakMap();
export const PLAN_SEGMENT_IS_TUNNEL = new WeakMap();
const MICRO_STEP_THRESHOLD_M = 8;
const CONTINUITY_BACK_MARGIN_M = 25;
const CONTINUITY_AHEAD_MARGIN_M = 120;
const CONTINUITY_JUMP_PENALTY_M = 35;
const RAD_TO_DEG = 180 / Math.PI;
export const MANEUVER_LABELS = {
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
function findClosestPointAlongPlan(position, points, prevAlongM) {
  let bestScore = Number.POSITIVE_INFINITY;
  let bestDist2D = Number.POSITIVE_INFINITY;
  let bestPoint = points[0];
  let bestAlong = 0;
  let bestSegIndex = 0;
  let cumulative = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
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
    if (stepOffsets[i] > bestAlong + 0.5) break;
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
function shouldMergeGuidanceStep(params) {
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
export function buildGuidanceStepsFromHops(hops, nodeMap, mode) {
  if (hops.length === 0) return [];
  const firstHop = hops[0];
  const firstPts = getOrientedEdgePoints(firstHop, nodeMap);
  const steps = [
    {
      index: 0,
      maneuver: "depart",
      distanceM: firstHop.edge.lengthM,
      instruction: formatStepInstruction("depart", firstHop.edge.name),
      edgeId: firstHop.sourceEdgeId,
      ...(firstHop.edge.name ? { name: firstHop.edge.name } : {}),
      point: firstPts[0],
      turnAngleDeg: 0,
      travelMode: mode,
    },
  ];
  for (let i = 1; i < hops.length; i += 1) {
    const prev = hops[i - 1];
    const curr = hops[i];
    const prevPts = getOrientedEdgePoints(prev, nodeMap);
    const currPts = getOrientedEdgePoints(curr, nodeMap);
    const exitHeading = resolveExitHeadingDeg(prevPts);
    const entryHeading = resolveEntryHeadingDeg(currPts);
    const turnAngle =
      exitHeading !== null && entryHeading !== null
        ? shortestAngleDiffDeg(exitHeading, entryHeading)
        : 0;
    const maneuver = classifyTurnManeuver(turnAngle);
    const lastStep = steps[steps.length - 1];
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
      point: currPts[0],
      turnAngleDeg: turnAngle,
      travelMode: mode,
    });
  }
  const lastHop = hops[hops.length - 1];
  const lastPts = getOrientedEdgePoints(lastHop, nodeMap);
  steps.push({
    index: steps.length,
    maneuver: "arrive",
    distanceM: 0,
    instruction: MANEUVER_LABELS.arrive,
    edgeId: lastHop.sourceEdgeId,
    ...(lastHop.edge.name ? { name: lastHop.edge.name } : {}),
    point: lastPts[lastPts.length - 1],
    turnAngleDeg: 0,
    travelMode: mode,
  });
  return steps;
}
export function shortestAngleDiffDeg(fromDeg, toDeg) {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}
function resolveSnappedSegmentEdgeId(plan, segIndex, bestAlong, stepOffsets) {
  const mapped = plan.segmentEdgeIds ?? PLAN_SEGMENT_EDGE_IDS.get(plan);
  if (mapped && mapped.length > 0) {
    return mapped[Math.min(segIndex, mapped.length - 1)] ?? null;
  }
  for (let i = stepOffsets.length - 1; i >= 0; i -= 1) {
    if (bestAlong + 0.000001 >= (stepOffsets[i] ?? 0)) {
      const edgeId = plan.steps[i]?.edgeId;
      if (edgeId) return edgeId;
    }
  }
  return (
    plan.edgeIds[Math.min(segIndex, Math.max(0, plan.edgeIds.length - 1))] ??
    null
  );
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
function formatStepInstruction(maneuver, name, enteringTunnel = false) {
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
function isEdgeTunnel(edge) {
  return edge.isTunnel === true || edge.structure === "tunnel";
}
function resolveExitHeadingDeg(pts) {
  for (let i = pts.length - 1; i >= 1; i -= 1) {
    const a = pts[i - 1];
    const b = pts[i];
    if (Math.hypot(b.x - a.x, b.z - a.z) > ROUTING_EPSILON) {
      return computeHeadingDeg(a, b);
    }
  }
  return null;
}
function resolveEntryHeadingDeg(pts) {
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    if (Math.hypot(b.x - a.x, b.z - a.z) > ROUTING_EPSILON) {
      return computeHeadingDeg(a, b);
    }
  }
  return null;
}
function getOrientedEdgePoints(hop, nodeMap) {
  const pts = getEdgePoints(hop.edge, nodeMap);
  return hop.reversed ? [...pts].reverse() : pts;
}
