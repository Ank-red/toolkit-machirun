import {
  computePolylineLength3D,
  DEFAULT_GRADE_SEPARATION_M,
  distance3D,
  getEdgePoints,
  projectPointToSegment2D,
  ROUTING_EPSILON,
} from "./roadGraph.js";
import { computeHeadingDeg, shortestAngleDiffDeg } from "./routeGuidance.js";
export const DEFAULT_STRICT_ELEVATION_DIFF_M = 3.5;
const TUNNEL_HINT_MISMATCH_PENALTY_M = 25;
const SURFACE_OVER_TUNNEL_MAX_EXTRA_DIST_M = 25;
export function isEdgeTunnel(edge) {
  return edge.isTunnel === true || edge.structure === "tunnel";
}
export function isEdgeAllowedForMode(edge, mode) {
  if (edge.allowedModes) return edge.allowedModes.includes(mode);
  if (mode === "driving") {
    return edge.roadClass !== "footway" && edge.roadClass !== "transit";
  }
  if (mode === "walking") return edge.roadClass !== "transit";
  return true;
}
export function snapPositionToRoadGraph(
  position,
  graph,
  options = {},
  precomputedNodeMap,
) {
  const maxDistanceM = options.maxDistanceM ?? Number.POSITIVE_INFINITY;
  const headingPenaltyM = options.headingPenaltyM ?? 12;
  const nodeMap = precomputedNodeMap ?? buildNodeMap(graph);
  if (options.snapMode === "2d-surface") {
    return findBestRoadSnap({
      position,
      graph,
      nodeMap,
      maxDistanceM,
      maxElevationDiffM: options.maxElevationDiffM ?? Number.POSITIVE_INFINITY,
      headingPenaltyM,
      options,
      surfacePriority: true,
    });
  }
  const maxElevationDiffM =
    options.snapMode === "3d-strict"
      ? (options.maxElevationDiffM ?? DEFAULT_STRICT_ELEVATION_DIFF_M)
      : (options.maxElevationDiffM ?? DEFAULT_GRADE_SEPARATION_M);
  const match = findBestRoadSnap({
    position,
    graph,
    nodeMap,
    maxDistanceM,
    maxElevationDiffM,
    headingPenaltyM,
    options,
    surfacePriority: false,
  });
  if (match) return match;
  if (
    options.snapMode !== "3d-strict" &&
    options.maxElevationDiffM === undefined &&
    Math.abs(position.y) <= ROUTING_EPSILON
  ) {
    return findBestRoadSnap({
      position,
      graph,
      nodeMap,
      maxDistanceM,
      maxElevationDiffM: Number.POSITIVE_INFINITY,
      headingPenaltyM,
      options,
      surfacePriority: true,
    });
  }
  return null;
}
function buildNodeMap(graph) {
  const nodeMap = new Map();
  for (const node of graph.nodes) nodeMap.set(node.id, node);
  return nodeMap;
}
function computeTunnelSnapPenalty(surfacePriority, isTunnel, posY, interpY) {
  if (surfacePriority || !isTunnel) return 0;
  return posY > interpY + 0.5 ? 15 : 0.5;
}
function evaluateSegmentSnap(input) {
  const { params, edge, a, b, cumulative, totalLen } = input;
  const {
    position,
    maxDistanceM,
    maxElevationDiffM,
    headingPenaltyM,
    options,
    surfacePriority,
  } = params;
  const proj = projectPointToSegment2D(position, a, b);
  const interpY = a.y + (b.y - a.y) * proj.t;
  const elevDiff = Math.abs(position.y - interpY);
  if (proj.distanceM > maxDistanceM || elevDiff > maxElevationDiffM) {
    return null;
  }
  const isTunnel = isEdgeTunnel(edge);
  const edgeHeading = computeHeadingDeg(a, b);
  let penalty = 0;
  if (options.yawDeg !== undefined) {
    const diff = Math.abs(shortestAngleDiffDeg(options.yawDeg, edgeHeading));
    const isOneWayForMode = options.mode !== "walking" && Boolean(edge.oneWay);
    const effectiveDiff = isOneWayForMode ? diff : Math.min(diff, 180 - diff);
    penalty =
      (effectiveDiff / 180) *
      headingPenaltyM *
      (isOneWayForMode && diff > 120 ? 2 : 1);
  }
  const elevWeight = surfacePriority ? 0.05 : 0.8;
  const tunnelPenalty = computeTunnelSnapPenalty(
    surfacePriority,
    isTunnel,
    position.y,
    interpY,
  );
  const tunnelHintPenalty =
    !surfacePriority &&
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
  const distFromStart = cumulative + distance3D(a, b) * proj.t;
  return {
    score,
    result: {
      edgeId: edge.id,
      point: { x: proj.x, y: interpY, z: proj.z },
      distanceM: proj.distanceM,
      elevationDiffM: elevDiff,
      ratio: Math.min(1, Math.max(0, distFromStart / totalLen)),
      distanceFromStartM: distFromStart,
      edgeHeadingDeg: edgeHeading,
    },
  };
}
function findBestRoadSnap(params) {
  const { graph, nodeMap, options, surfacePriority } = params;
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
      const hit = evaluateSegmentSnap({
        params,
        edge,
        a,
        b,
        cumulative,
        totalLen,
      });
      cumulative += distance3D(a, b);
      if (!hit) continue;
      if (isTunnel && hit.score < bestTunnelScore) {
        bestTunnelScore = hit.score;
        bestTunnel = hit.result;
      } else if (!isTunnel && hit.score < bestSurfaceScore) {
        bestSurfaceScore = hit.score;
        bestSurface = hit.result;
      }
    }
  }
  if (surfacePriority) {
    if (
      bestSurface &&
      (!bestTunnel ||
        bestSurface.distanceM <=
          bestTunnel.distanceM + SURFACE_OVER_TUNNEL_MAX_EXTRA_DIST_M)
    ) {
      return bestSurface;
    }
    return bestTunnel ?? bestSurface;
  }
  if (!bestSurface) return bestTunnel;
  if (!bestTunnel) return bestSurface;
  return bestTunnelScore < bestSurfaceScore ? bestTunnel : bestSurface;
}
