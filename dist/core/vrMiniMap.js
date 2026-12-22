import { geoToWorld, worldToGeo } from "./geo.js";
import { renderMapCanvasFrame } from "./mapCanvasRenderer.js";
import { distance3D, projectPointToSegment2D } from "./roadGraph.js";

export { renderMapCanvasFrame };
export const DEFAULT_VR_MINIMAP_THEME = Object.freeze({
  bgSurface: "#0b1220",
  outlineColor: "#334155",
  primaryColor: "#38bdf8",
  onSurfaceColor: "#f8fafc",
});
export const MIN_MINIMAP_ZOOM = 15.2;
export const MAX_MINIMAP_ZOOM = 18.6;
export const DEFAULT_MINIMAP_ZOOM_SMOOTHING = 0.35;
export const DEFAULT_CRUISING_AHEAD_M = 130;
const INTERSECTION_TRANSITION_START_M = 250;
const INTERSECTION_TRANSITION_SPAN_M = 60;
const INTERSECTION_LOOKAHEAD_M = 30;
const ROAD_GRAPH_INTERSECTION_MAX_M = 220;
const ROAD_GRAPH_INTERSECTION_MAX_ELEV_DIFF_M = 4;
const SELF_POSITION_SCREEN_Y_RATIO = 0.7;
const FORWARD_CENTER_SHIFT_RATIO = 0.2;
const TOP_FRAMING_MARGIN_RATIO = 0.08;
const LATERAL_USABLE_HALF_WIDTH_RATIO = 0.41;
const METERS_PER_PX_Z0 = 156543.03392;
const DEFAULT_TILE_SIZE = 256;
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const MAX_CACHED_CANVASES = 8;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const miniMapCanvasCache = new Map();
export function computeAutoZoomMiniMapViewport(options) {
  const { position, coordinateTransform } = options;
  const widthPx = Math.max(1, sanitizeFinite(options.widthPx, 360));
  const heightPx = Math.max(1, sanitizeFinite(options.heightPx, 360));
  const tileSize = Math.max(
    1,
    sanitizeFinite(options.tileSize, DEFAULT_TILE_SIZE),
  );
  const headingUp = options.headingUp ?? true;
  const alpha = clamp(
    options.zoomSmoothingAlpha ?? DEFAULT_MINIMAP_ZOOM_SMOOTHING,
    0.01,
    1,
  );
  const posWorld = {
    x: position.x,
    y: position.y,
    z: position.z,
  };
  const posGeo = worldToGeo(posWorld, coordinateTransform);
  const bearingDeg = resolveBearingDeg(
    headingUp,
    position,
    posWorld,
    coordinateTransform,
    options.routePlan ?? null,
    options.routeProgress ?? null,
  );
  const upcoming = findUpcomingIntersection(
    posWorld,
    posGeo,
    bearingDeg,
    coordinateTransform,
    options.routePlan ?? null,
    options.routeProgress ?? null,
    options.roadGraph ?? null,
  );
  const targetAheadM = computeTargetAheadM(
    upcoming,
    posGeo,
    bearingDeg,
    widthPx,
    heightPx,
    coordinateTransform,
  );
  const rawZoom = clamp(
    aheadDistanceToZoom(targetAheadM, heightPx, posGeo.lat, tileSize),
    MIN_MINIMAP_ZOOM,
    MAX_MINIMAP_ZOOM,
  );
  const zoom =
    options.previousZoom !== undefined && Number.isFinite(options.previousZoom)
      ? clamp(
          options.previousZoom + (rawZoom - options.previousZoom) * alpha,
          MIN_MINIMAP_ZOOM,
          MAX_MINIMAP_ZOOM,
        )
      : rawZoom;
  const metersPerPx = zoomToMetersPerPx(zoom, posGeo.lat, tileSize);
  const visibleHeightM = heightPx * metersPerPx;
  const shiftM = FORWARD_CENTER_SHIFT_RATIO * visibleHeightM;
  const center = offsetGeoAlongBearing(
    posGeo,
    bearingDeg,
    shiftM,
    coordinateTransform,
  );
  return {
    center,
    zoom,
    widthPx,
    heightPx,
    tileSize,
    bearingDeg,
  };
}
export function renderNavigationMiniMapDataUrl(options) {
  const { viewport } = options;
  const width = Math.round(viewport.widthPx);
  const height = Math.round(viewport.heightPx);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const canvas = acquireOffscreenCanvas(width, height);
  if (!canvas) return null;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const nullImage = () => null;
  const renderParams = {
    ctx,
    viewport: { ...viewport, widthPx: width, heightPx: height },
    theme: options.theme ?? DEFAULT_VR_MINIMAP_THEME,
    background: options.background ?? { kind: "none" },
    layers: options.layers,
    selectedFeature: options.selectedFeature ?? null,
    ...(options.highlightedFeatures
      ? { highlightedFeatures: options.highlightedFeatures }
      : {}),
    routePlan: options.routePlan ?? null,
    position: options.position ?? null,
    ...(options.coordinateTransform
      ? { coordinateTransform: options.coordinateTransform }
      : {}),
    getBackgroundImage: options.getBackgroundImage ?? nullImage,
    getTileImage: options.getTileImage ?? nullImage,
  };
  try {
    renderMapCanvasFrame(renderParams);
    const dataUrl = canvas.toDataURL("image/png");
    return dataUrl.startsWith(PNG_DATA_URL_PREFIX) ? dataUrl : null;
  } catch {
    miniMapCanvasCache.delete(`${width}x${height}`);
    return null;
  }
}
export function renderNavigationMiniMapPngBase64(options) {
  const dataUrl = renderNavigationMiniMapDataUrl(options);
  if (!dataUrl || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    return null;
  }
  return dataUrl.slice(PNG_DATA_URL_PREFIX.length);
}
export function clearMiniMapCanvasCache() {
  miniMapCanvasCache.clear();
}
function acquireOffscreenCanvas(width, height) {
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function"
  ) {
    return null;
  }
  const key = `${width}x${height}`;
  const existing = miniMapCanvasCache.get(key);
  if (existing) {
    miniMapCanvasCache.delete(key);
    miniMapCanvasCache.set(key, existing);
    return existing;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  miniMapCanvasCache.set(key, canvas);
  while (miniMapCanvasCache.size > MAX_CACHED_CANVASES) {
    const oldestKey = miniMapCanvasCache.keys().next().value;
    if (oldestKey === undefined) break;
    miniMapCanvasCache.delete(oldestKey);
  }
  return canvas;
}
function resolveBearingDeg(
  headingUp,
  position,
  posWorld,
  transform,
  routePlan,
  routeProgress,
) {
  if (!headingUp) return 0;
  if (position.yawDeg !== undefined && Number.isFinite(position.yawDeg)) {
    return wrap360(position.yawDeg);
  }
  if (routePlan && routePlan.points.length >= 2) {
    const refPoint = routeProgress?.snappedPoint ?? posWorld;
    const tangent = computeRouteTangentBearingDeg(
      refPoint,
      routePlan.points,
      transform,
    );
    if (tangent !== null) return tangent;
  }
  return 0;
}
function computeRouteTangentBearingDeg(refPoint, points, transform) {
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (distance3D(a, b) <= 0.0001) continue;
    const proj = projectPointToSegment2D(refPoint, a, b);
    if (proj.distanceM < bestDist) {
      bestDist = proj.distanceM;
      bestIdx = i;
    }
  }
  const from = points[bestIdx];
  const to = points[bestIdx + 1];
  if (!from || !to || distance3D(from, to) <= 0.0001) return null;
  return computeGeoBearingDeg(
    worldToGeo(from, transform),
    worldToGeo(to, transform),
    transform,
  );
}
function findUpcomingIntersection(
  posWorld,
  posGeo,
  bearingDeg,
  transform,
  routePlan,
  routeProgress,
  roadGraph,
) {
  if (routePlan && routePlan.steps.length > 0) {
    const startIdx = Math.max(0, routeProgress?.nextStepIndex ?? 0);
    const stepOffsets = computeStepDistanceOffsets(routePlan);
    for (let i = startIdx; i < routePlan.steps.length; i += 1) {
      const step = routePlan.steps[i];
      if (step.maneuver === "depart") continue;
      const straightDistM = Math.hypot(
        step.point.x - posWorld.x,
        step.point.z - posWorld.z,
      );
      const distanceM = routeProgress
        ? Math.max(0, (stepOffsets[i] ?? 0) - routeProgress.distanceAlongRouteM)
        : straightDistM;
      const lookaheadPoint = resolveStepLookaheadPoint(
        routePlan,
        i,
        stepOffsets[i],
      );
      return { point: step.point, lookaheadPoint, distanceM };
    }
    return null;
  }
  if (roadGraph && roadGraph.nodes.length > 0 && roadGraph.edges.length > 0) {
    return findUpcomingRoadGraphIntersection(
      posWorld,
      posGeo,
      bearingDeg,
      transform,
      roadGraph,
    );
  }
  return null;
}
function resolveStepLookaheadPoint(routePlan, stepIndex, stepOffsetM) {
  const step = routePlan.steps[stepIndex];
  if (step.maneuver === "arrive") return step.point;
  const pts = routePlan.points;
  if (pts.length >= 2) {
    const startPos =
      stepOffsetM !== undefined && Number.isFinite(stepOffsetM)
        ? findPointAtRouteOffset(pts, stepOffsetM)
        : null;
    if (startPos) {
      let remaining = INTERSECTION_LOOKAHEAD_M;
      let prev = startPos.point;
      for (let i = startPos.nextVertexIndex; i < pts.length; i += 1) {
        const curr = pts[i];
        const segLen = distance3D(prev, curr);
        if (segLen >= remaining && segLen > 0.0001) {
          const t = remaining / segLen;
          return {
            x: prev.x + (curr.x - prev.x) * t,
            y: prev.y + (curr.y - prev.y) * t,
            z: prev.z + (curr.z - prev.z) * t,
          };
        }
        remaining -= segLen;
        prev = curr;
      }
      return pts[pts.length - 1];
    }
  }
  const nextStep = routePlan.steps[stepIndex + 1];
  if (nextStep) {
    const segLen = distance3D(step.point, nextStep.point);
    if (segLen > 0.0001) {
      const t = Math.min(1, INTERSECTION_LOOKAHEAD_M / segLen);
      return {
        x: step.point.x + (nextStep.point.x - step.point.x) * t,
        y: step.point.y + (nextStep.point.y - step.point.y) * t,
        z: step.point.z + (nextStep.point.z - step.point.z) * t,
      };
    }
  }
  return step.point;
}
function findPointAtRouteOffset(pts, targetOffsetM) {
  if (pts.length < 2) return null;
  const clampedTarget = Math.max(0, targetOffsetM);
  let cumulative = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    const segLen = distance3D(a, b);
    if (segLen <= 0.0001) continue;
    if (cumulative + segLen >= clampedTarget - 0.0001) {
      const t = Math.min(1, Math.max(0, (clampedTarget - cumulative) / segLen));
      return {
        point: {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          z: a.z + (b.z - a.z) * t,
        },
        nextVertexIndex: i + 1,
      };
    }
    cumulative += segLen;
  }
  return null;
}
function findUpcomingRoadGraphIntersection(
  posWorld,
  posGeo,
  bearingDeg,
  transform,
  roadGraph,
) {
  const degree = new Map();
  for (const edge of roadGraph.edges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }
  const rad = bearingDeg * DEG_TO_RAD;
  const sinB = Math.sin(rad);
  const cosB = Math.cos(rad);
  let bestNode = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const node of roadGraph.nodes) {
    if ((degree.get(node.id) ?? 0) < 3) continue;
    if (
      Math.abs(node.y - posWorld.y) > ROAD_GRAPH_INTERSECTION_MAX_ELEV_DIFF_M
    ) {
      continue;
    }
    const nodeGeo = worldToGeo({ x: node.x, y: node.y, z: node.z }, transform);
    const eastM = (nodeGeo.lon - posGeo.lon) * transform.metersPerDegreeLon;
    const northM = (nodeGeo.lat - posGeo.lat) * transform.metersPerDegreeLat;
    const forwardM = eastM * sinB + northM * cosB;
    const rightM = eastM * cosB - northM * sinB;
    const distM = Math.hypot(eastM, northM);
    if (
      forwardM <= 0 ||
      distM > ROAD_GRAPH_INTERSECTION_MAX_M ||
      Math.abs(rightM) > Math.max(40, forwardM * 0.85)
    ) {
      continue;
    }
    if (distM < bestDist) {
      bestDist = distM;
      bestNode = node;
    }
  }
  if (!bestNode) return null;
  const nodePoint = {
    x: bestNode.x,
    y: bestNode.y,
    z: bestNode.z,
  };
  const lookaheadGeo = offsetGeoAlongBearing(
    worldToGeo(nodePoint, transform),
    bearingDeg,
    INTERSECTION_LOOKAHEAD_M,
    transform,
  );
  const lookaheadPoint = geoToWorld(lookaheadGeo, transform);
  return { point: nodePoint, lookaheadPoint, distanceM: bestDist };
}
function computeTargetAheadM(
  upcoming,
  posGeo,
  bearingDeg,
  widthPx,
  heightPx,
  transform,
) {
  if (!upcoming || upcoming.distanceM > INTERSECTION_TRANSITION_START_M) {
    return DEFAULT_CRUISING_AHEAD_M;
  }
  const t = clamp(
    (INTERSECTION_TRANSITION_START_M - upcoming.distanceM) /
      INTERSECTION_TRANSITION_SPAN_M,
    0,
    1,
  );
  const baseAheadM = clamp(upcoming.distanceM + 35, 75, 245);
  const requiredAheadM = computeFramingRequiredAheadM(
    [upcoming.point, upcoming.lookaheadPoint],
    posGeo,
    bearingDeg,
    widthPx,
    heightPx,
    transform,
  );
  const framingAheadM = Math.max(baseAheadM, requiredAheadM);
  return (
    DEFAULT_CRUISING_AHEAD_M + (framingAheadM - DEFAULT_CRUISING_AHEAD_M) * t
  );
}
function computeFramingRequiredAheadM(
  targets,
  posGeo,
  bearingDeg,
  widthPx,
  heightPx,
  transform,
) {
  const rad = bearingDeg * DEG_TO_RAD;
  const sinB = Math.sin(rad);
  const cosB = Math.cos(rad);
  const usableForwardRatio =
    SELF_POSITION_SCREEN_Y_RATIO - TOP_FRAMING_MARGIN_RATIO;
  let requiredAheadM = 0;
  for (const target of targets) {
    const targetGeo = worldToGeo(target, transform);
    const eastM = (targetGeo.lon - posGeo.lon) * transform.metersPerDegreeLon;
    const northM = (targetGeo.lat - posGeo.lat) * transform.metersPerDegreeLat;
    const forwardM = eastM * sinB + northM * cosB;
    const rightM = Math.abs(eastM * cosB - northM * sinB);
    if (forwardM > 0) {
      const forwardReq =
        forwardM * (SELF_POSITION_SCREEN_Y_RATIO / usableForwardRatio);
      if (forwardReq > requiredAheadM) requiredAheadM = forwardReq;
    }
    if (rightM > 0) {
      const metersPerPxNeeded =
        rightM / (LATERAL_USABLE_HALF_WIDTH_RATIO * widthPx);
      const lateralReq =
        SELF_POSITION_SCREEN_Y_RATIO * heightPx * metersPerPxNeeded;
      if (lateralReq > requiredAheadM) requiredAheadM = lateralReq;
    }
  }
  return requiredAheadM;
}
function computeStepDistanceOffsets(routePlan) {
  const offsets = [];
  let acc = 0;
  for (const step of routePlan.steps) {
    offsets.push(acc);
    acc += step.distanceM;
  }
  return offsets;
}
function computeGeoBearingDeg(from, to, transform) {
  const eastM = (to.lon - from.lon) * transform.metersPerDegreeLon;
  const northM = (to.lat - from.lat) * transform.metersPerDegreeLat;
  return wrap360(Math.atan2(eastM, northM) * RAD_TO_DEG);
}
function offsetGeoAlongBearing(origin, bearingDeg, distanceM, transform) {
  const rad = bearingDeg * DEG_TO_RAD;
  const eastM = Math.sin(rad) * distanceM;
  const northM = Math.cos(rad) * distanceM;
  return {
    lon: origin.lon + eastM / transform.metersPerDegreeLon,
    lat: origin.lat + northM / transform.metersPerDegreeLat,
    ...(origin.alt !== undefined ? { alt: origin.alt } : {}),
  };
}
function aheadDistanceToZoom(aheadM, heightPx, latDeg, tileSize) {
  const safeAhead = Math.max(1, aheadM);
  const metersPerPx = safeAhead / (SELF_POSITION_SCREEN_Y_RATIO * heightPx);
  const cosLat = Math.max(0.05, Math.cos(latDeg * DEG_TO_RAD));
  return Math.log2(
    (METERS_PER_PX_Z0 * cosLat * (DEFAULT_TILE_SIZE / tileSize)) / metersPerPx,
  );
}
function zoomToMetersPerPx(zoom, latDeg, tileSize) {
  const cosLat = Math.max(0.05, Math.cos(latDeg * DEG_TO_RAD));
  return (
    ((METERS_PER_PX_Z0 * cosLat) / 2 ** zoom) * (DEFAULT_TILE_SIZE / tileSize)
  );
}
function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
function sanitizeFinite(value, fallback) {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}
function wrap360(deg) {
  return ((deg % 360) + 360) % 360;
}
