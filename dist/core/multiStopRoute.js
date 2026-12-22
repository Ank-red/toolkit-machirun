import { distance3D, ROUTING_EPSILON } from "./roadGraph.js";
import {
  PLAN_SEGMENT_EDGE_IDS,
  PLAN_SEGMENT_IS_TUNNEL,
} from "./routeGuidance.js";
import { findRoute } from "./routing.js";
export function buildSequentialStopsRoute(roadGraph, stops, options = {}) {
  const mode = options.mode ?? "driving";
  const legs = [];
  const mergeSegments = [];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const fromStop = stops[i];
    const toStop = stops[i + 1];
    if (!fromStop.point || !toStop.point) {
      legs.push(null);
      continue;
    }
    const legPlan = findRoute(roadGraph, fromStop.point, toStop.point, {
      mode,
      ...(options.maxElevationDiffM !== undefined
        ? { maxElevationDiffM: options.maxElevationDiffM }
        : {}),
      ...(options.averageSpeedMps !== undefined
        ? { averageSpeedMps: options.averageSpeedMps }
        : {}),
    });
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
    if (!targetStop.point) {
      return null;
    }
    const approach = findRoute(
      roadGraph,
      options.currentPosition,
      targetStop.point,
      {
        mode,
        ...(options.currentYawDeg !== undefined
          ? { startYawDeg: options.currentYawDeg }
          : {}),
        ...(options.maxElevationDiffM !== undefined
          ? { maxElevationDiffM: options.maxElevationDiffM }
          : {}),
        ...(options.averageSpeedMps !== undefined
          ? { averageSpeedMps: options.averageSpeedMps }
          : {}),
      },
    );
    if (!approach) {
      return null;
    }
    segments.push({
      plan: approach,
      arrivalStopName: targetStop.name,
    });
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
function mergeStopRouteSegments(segments, travelMode) {
  const points = [];
  const nodeIds = [];
  const edgeIds = [];
  const segmentEdgeIds = [];
  const segmentIsTunnel = [];
  const steps = [];
  const legs = [];
  let totalDistanceM = 0;
  let totalDurationSec = 0;
  let hasDuration = false;
  for (let sIdx = 0; sIdx < segments.length; sIdx += 1) {
    const seg = segments[sIdx];
    const { plan } = seg;
    if (plan.points.length === 0) continue;
    const firstPt = plan.points[0];
    if (
      points.length > 0 &&
      distance3D(points[points.length - 1], firstPt) >
        Math.max(ROUTING_EPSILON, 0.001)
    ) {
      break;
    }
    const planSegEdges = PLAN_SEGMENT_EDGE_IDS.get(plan);
    const planSegTunnels = PLAN_SEGMENT_IS_TUNNEL.get(plan);
    totalDistanceM += plan.totalDistanceM;
    if (plan.estimatedDurationSec !== undefined) {
      totalDurationSec += plan.estimatedDurationSec;
      hasDuration = true;
    }
    for (let i = 0; i < plan.points.length; i += 1) {
      const pt = plan.points[i];
      if (points.length > 0 && i === 0) {
        continue;
      }
      if (points.length > 0) {
        const prevIdx = i - 1;
        const edgeId =
          planSegEdges?.[prevIdx] ??
          plan.edgeIds[
            Math.min(prevIdx, Math.max(0, plan.edgeIds.length - 1))
          ] ??
          "";
        segmentEdgeIds.push(edgeId);
        segmentIsTunnel.push(planSegTunnels?.[prevIdx] ?? false);
      }
      points.push(pt);
    }
    for (let i = 0; i < plan.nodeIds.length; i += 1) {
      const id = plan.nodeIds[i];
      if (nodeIds.length > 0 && i === 0 && nodeIds[nodeIds.length - 1] === id) {
        continue;
      }
      nodeIds.push(id);
    }
    edgeIds.push(...plan.edgeIds);
    if (plan.legs && plan.legs.length > 0) {
      legs.push(...plan.legs);
    } else if (plan.points.length >= 2) {
      legs.push({
        mode: plan.travelMode ?? travelMode,
        points: plan.points,
        distanceM: plan.totalDistanceM,
        durationSec: plan.estimatedDurationSec ?? 0,
      });
    }
    for (const step of plan.steps) {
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
        steps.push({
          ...step,
          index: steps.length,
        });
      }
    }
  }
  const merged = {
    points,
    nodeIds,
    edgeIds,
    totalDistanceM,
    steps,
    ...(hasDuration ? { estimatedDurationSec: totalDurationSec } : {}),
    travelMode,
    legs,
  };
  PLAN_SEGMENT_EDGE_IDS.set(merged, segmentEdgeIds);
  PLAN_SEGMENT_IS_TUNNEL.set(merged, segmentIsTunnel);
  return merged;
}
