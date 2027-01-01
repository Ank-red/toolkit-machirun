import { distance3D, ROUTING_EPSILON } from "./roadGraph.js";
import { snapPositionToRoadGraph } from "./roadSnap.js";
import {
  PLAN_SEGMENT_EDGE_IDS,
  PLAN_SEGMENT_IS_TUNNEL,
} from "./routeGuidance.js";
import { findRoute } from "./routing.js";
export function buildSequentialStopsRoute(roadGraph, stops, options = {}) {
  const mode = options.mode ?? "driving";
  const legs = [];
  const mergeSegments = [];
  const legFindOptions = buildSequentialLegFindOptions(mode, options);
  for (let i = 0; i < stops.length - 1; i += 1) {
    const fromStop = stops[i];
    const toStop = stops[i + 1];
    if (!fromStop.point || !toStop.point) {
      legs.push(null);
      continue;
    }
    const legPlan = findRoute(
      roadGraph,
      fromStop.point,
      toStop.point,
      legFindOptions,
    );
    legs.push(legPlan);
    if (legPlan) {
      mergeSegments.push({
        plan: legPlan,
        departureStopName: fromStop.name,
        arrivalStopName: toStop.name,
      });
    }
  }
  const hasUnresolvedLeg = legs.some((leg) => leg === null);
  return {
    stops,
    legs,
    fullRoute:
      !hasUnresolvedLeg && mergeSegments.length > 0
        ? mergeStopRouteSegments(mergeSegments, mode)
        : null,
    travelMode: mode,
  };
}
export function composeActiveMultiStopRoute(roadGraph, sequential, options) {
  const { stops, legs } = sequential;
  if (stops.length === 0) return null;
  const targetIdx = Math.min(
    stops.length - 1,
    Math.max(0, Math.floor(options.targetStopIndex)),
  );
  const mode = options.mode ?? sequential.travelMode;
  const segments = [];
  if (options.currentPosition) {
    const targetStop = stops[targetIdx];
    const approach = targetStop.point
      ? resolveDynamicApproachPlan({
          roadGraph,
          currentPosition: options.currentPosition,
          targetPoint: targetStop.point,
          mode,
          options,
        })
      : null;
    if (approach) {
      segments.push({
        plan: approach,
        arrivalStopName: targetStop.name,
      });
    } else if (!options.fallbackToRemainingLegs) {
      return null;
    }
  }
  for (let i = targetIdx; i < legs.length; i += 1) {
    const cached = legs[i];
    const fromStop = stops[i];
    const toStop = stops[i + 1];
    if (!cached || !fromStop || !toStop) break;
    segments.push({
      plan: cached,
      departureStopName: fromStop.name,
      arrivalStopName: toStop.name,
    });
  }
  return segments.length > 0 ? mergeStopRouteSegments(segments, mode) : null;
}
function buildSequentialLegFindOptions(mode, options) {
  const startSnapMode = options.startSnapMode ?? options.snapMode;
  const goalSnapMode = options.goalSnapMode ?? options.snapMode;
  return {
    mode,
    ...(options.maxElevationDiffM !== undefined
      ? { maxElevationDiffM: options.maxElevationDiffM }
      : {}),
    ...(startSnapMode !== undefined ? { startSnapMode } : {}),
    ...(goalSnapMode !== undefined ? { goalSnapMode } : {}),
    ...(options.strictElevationDiffM !== undefined
      ? { strictElevationDiffM: options.strictElevationDiffM }
      : {}),
    ...(options.maxSnapDistanceM !== undefined
      ? { maxSnapDistanceM: options.maxSnapDistanceM }
      : {}),
    ...(options.averageSpeedMps !== undefined
      ? { averageSpeedMps: options.averageSpeedMps }
      : {}),
  };
}
function buildApproachFindOptions(mode, options) {
  return {
    mode,
    ...(options.currentYawDeg !== undefined
      ? { startYawDeg: options.currentYawDeg }
      : {}),
    ...(options.maxElevationDiffM !== undefined
      ? { maxElevationDiffM: options.maxElevationDiffM }
      : {}),
    ...(options.startSnapMode !== undefined
      ? { startSnapMode: options.startSnapMode }
      : {}),
    ...(options.goalSnapMode !== undefined
      ? { goalSnapMode: options.goalSnapMode }
      : {}),
    ...(options.strictElevationDiffM !== undefined
      ? { strictElevationDiffM: options.strictElevationDiffM }
      : {}),
    ...(options.maxSnapDistanceM !== undefined
      ? { maxSnapDistanceM: options.maxSnapDistanceM }
      : {}),
    ...(options.currentInTunnelHint !== undefined
      ? { currentInTunnelHint: options.currentInTunnelHint }
      : {}),
    ...(options.averageSpeedMps !== undefined
      ? { averageSpeedMps: options.averageSpeedMps }
      : {}),
  };
}
function resolveDynamicApproachPlan(params) {
  const { roadGraph, currentPosition, targetPoint, mode, options } = params;
  const baseFindOptions = buildApproachFindOptions(mode, options);
  const direct = findRoute(
    roadGraph,
    currentPosition,
    targetPoint,
    baseFindOptions,
  );
  if (direct) return direct;
  const fallbackDist = options.surfaceFallbackMaxDistanceM;
  if (
    typeof fallbackDist !== "number" ||
    !Number.isFinite(fallbackDist) ||
    fallbackDist <= 0
  ) {
    return null;
  }
  const surfaceSnap = snapPositionToRoadGraph(currentPosition, roadGraph, {
    mode,
    snapMode: "2d-surface",
    maxDistanceM: fallbackDist,
    ...(options.currentYawDeg !== undefined
      ? { yawDeg: options.currentYawDeg }
      : {}),
  });
  if (!surfaceSnap) return null;
  return findRoute(roadGraph, surfaceSnap.point, targetPoint, baseFindOptions);
}
function appendPlanPointsToAccumulator(acc, plan) {
  const planSegEdges = plan.segmentEdgeIds ?? PLAN_SEGMENT_EDGE_IDS.get(plan);
  const planSegTunnels =
    plan.segmentIsTunnel ?? PLAN_SEGMENT_IS_TUNNEL.get(plan);
  for (let i = 0; i < plan.points.length; i += 1) {
    const pt = plan.points[i];
    if (acc.points.length > 0 && i === 0) continue;
    if (acc.points.length > 0) {
      const prevIdx = i - 1;
      const fallbackIdx = Math.min(
        prevIdx,
        Math.max(0, plan.edgeIds.length - 1),
      );
      acc.segmentEdgeIds.push(
        planSegEdges?.[prevIdx] ?? plan.edgeIds[fallbackIdx] ?? "",
      );
      acc.segmentIsTunnel.push(planSegTunnels?.[prevIdx] ?? false);
    }
    acc.points.push(pt);
  }
}
function appendPlanNodesAndLegs(acc, plan, travelMode) {
  for (let i = 0; i < plan.nodeIds.length; i += 1) {
    const id = plan.nodeIds[i];
    if (
      acc.nodeIds.length > 0 &&
      i === 0 &&
      acc.nodeIds[acc.nodeIds.length - 1] === id
    ) {
      continue;
    }
    acc.nodeIds.push(id);
  }
  acc.edgeIds.push(...plan.edgeIds);
  if (plan.legs && plan.legs.length > 0) {
    acc.legs.push(...plan.legs);
  } else if (plan.points.length >= 2) {
    acc.legs.push({
      mode: plan.travelMode ?? travelMode,
      points: plan.points,
      distanceM: plan.totalDistanceM,
      durationSec: plan.estimatedDurationSec ?? 0,
    });
  }
}
function appendRemappedSegmentSteps(steps, seg) {
  for (const step of seg.plan.steps) {
    if (step.maneuver === "arrive") {
      steps.push({
        ...step,
        index: steps.length,
        distanceM: 0,
        name: seg.arrivalStopName,
        instruction: `「${seg.arrivalStopName}」に到着します`,
      });
    } else if (step.maneuver === "depart" && seg.departureStopName) {
      steps.push({
        ...step,
        index: steps.length,
        name: seg.departureStopName,
        instruction: `「${seg.departureStopName}」を出発します`,
      });
    } else {
      steps.push({ ...step, index: steps.length });
    }
  }
}
function mergeStopRouteSegments(segments, travelMode) {
  const acc = {
    points: [],
    nodeIds: [],
    edgeIds: [],
    segmentEdgeIds: [],
    segmentIsTunnel: [],
    steps: [],
    legs: [],
    totalDistanceM: 0,
    totalDurationSec: 0,
    hasDuration: false,
  };
  for (const seg of segments) {
    const { plan } = seg;
    if (plan.points.length === 0) continue;
    const firstPt = plan.points[0];
    if (
      acc.points.length > 0 &&
      distance3D(acc.points[acc.points.length - 1], firstPt) >
        Math.max(ROUTING_EPSILON, 0.001)
    ) {
      break;
    }
    acc.totalDistanceM += plan.totalDistanceM;
    if (plan.estimatedDurationSec !== undefined) {
      acc.totalDurationSec += plan.estimatedDurationSec;
      acc.hasDuration = true;
    }
    appendPlanPointsToAccumulator(acc, plan);
    appendPlanNodesAndLegs(acc, plan, travelMode);
    appendRemappedSegmentSteps(acc.steps, seg);
  }
  const merged = {
    points: acc.points,
    nodeIds: acc.nodeIds,
    edgeIds: acc.edgeIds,
    totalDistanceM: acc.totalDistanceM,
    steps: acc.steps,
    ...(acc.hasDuration ? { estimatedDurationSec: acc.totalDurationSec } : {}),
    travelMode,
    legs: acc.legs,
    segmentEdgeIds: acc.segmentEdgeIds,
    segmentIsTunnel: acc.segmentIsTunnel,
  };
  PLAN_SEGMENT_EDGE_IDS.set(merged, acc.segmentEdgeIds);
  PLAN_SEGMENT_IS_TUNNEL.set(merged, acc.segmentIsTunnel);
  return merged;
}
