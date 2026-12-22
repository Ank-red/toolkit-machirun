import { projectGeoToScreen } from "./geo.js";
export const DEFAULT_HIT_THRESHOLD_PX = 12;
export function hitTestMapFeatures(screen, layers, viewport, options = {}) {
  const thresholdPx = options.thresholdPx ?? DEFAULT_HIT_THRESHOLD_PX;
  const includeHidden = options.includeHidden ?? false;
  const sortedLayers = [...layers].sort(
    (a, b) => (b.entry.zIndex ?? 0) - (a.entry.zIndex ?? 0),
  );
  let bestPoint = null;
  let bestLine = null;
  let bestPolygon = null;
  for (const layer of sortedLayers) {
    if (!includeHidden && !layer.visible) {
      continue;
    }
    const features = layer.collection.features;
    for (let i = features.length - 1; i >= 0; i -= 1) {
      const feature = features[i];
      if (!feature) continue;
      const hit = hitTestSingleFeature(
        screen,
        layer.entry.id,
        feature,
        viewport,
        thresholdPx,
      );
      if (!hit) continue;
      if (hit.geometryType === "Point") {
        if (!bestPoint || hit.distancePx < bestPoint.distancePx) {
          bestPoint = hit;
        }
      } else if (
        hit.geometryType === "LineString" ||
        hit.geometryType === "MultiLineString"
      ) {
        if (!bestLine || hit.distancePx < bestLine.distancePx) {
          bestLine = hit;
        }
      } else if (!bestPolygon) {
        bestPolygon = hit;
      }
    }
  }
  return bestPoint ?? bestLine ?? bestPolygon;
}
function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
function hitTestSingleFeature(screen, layerId, feature, viewport, thresholdPx) {
  const { geometry } = feature;
  switch (geometry.type) {
    case "Point": {
      const p = projectGeoToScreen(
        { lon: geometry.coordinates[0], lat: geometry.coordinates[1] },
        viewport,
      );
      const dist = Math.hypot(screen.x - p.x, screen.y - p.y);
      return dist <= thresholdPx
        ? { layerId, feature, distancePx: dist, geometryType: "Point" }
        : null;
    }
    case "LineString": {
      const dist = minDistanceToLineString(
        screen,
        geometry.coordinates,
        viewport,
      );
      return dist <= thresholdPx
        ? { layerId, feature, distancePx: dist, geometryType: "LineString" }
        : null;
    }
    case "MultiLineString": {
      let minDist = Number.POSITIVE_INFINITY;
      for (const line of geometry.coordinates) {
        const d = minDistanceToLineString(screen, line, viewport);
        if (d < minDist) minDist = d;
      }
      return minDist <= thresholdPx
        ? {
            layerId,
            feature,
            distancePx: minDist,
            geometryType: "MultiLineString",
          }
        : null;
    }
    case "Polygon": {
      if (isPointInPolygonRings(screen, geometry.coordinates, viewport)) {
        return { layerId, feature, distancePx: 0, geometryType: "Polygon" };
      }
      return null;
    }
  }
}
function minDistanceToLineString(point, coords, viewport) {
  if (coords.length < 2) {
    const only = coords[0];
    if (!only) return Number.POSITIVE_INFINITY;
    const projected = projectGeoToScreen(
      { lon: only[0], lat: only[1] },
      viewport,
    );
    return Math.hypot(point.x - projected.x, point.y - projected.y);
  }
  let minDist = Number.POSITIVE_INFINITY;
  let prev = projectGeoToScreen(
    { lon: coords[0][0], lat: coords[0][1] },
    viewport,
  );
  for (let i = 1; i < coords.length; i += 1) {
    const currPos = coords[i];
    if (!currPos) continue;
    const curr = projectGeoToScreen(
      { lon: currPos[0], lat: currPos[1] },
      viewport,
    );
    const d = distancePointToSegment(point, prev, curr);
    if (d < minDist) minDist = d;
    prev = curr;
  }
  return minDist;
}
function distancePointToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
function isPointInPolygonRings(point, rings, viewport) {
  const outer = rings[0];
  if (!outer || outer.length < 3) return false;
  if (!isPointInRing(point, outer, viewport)) return false;
  for (let r = 1; r < rings.length; r += 1) {
    const hole = rings[r];
    if (hole && hole.length >= 3 && isPointInRing(point, hole, viewport)) {
      return false;
    }
  }
  return true;
}
function isPointInRing(point, ring, viewport) {
  let inside = false;
  const projected = ring.map((pos) =>
    projectGeoToScreen({ lon: pos[0], lat: pos[1] }, viewport),
  );
  for (let i = 0, j = projected.length - 1; i < projected.length; j = i++) {
    const pi = projected[i];
    const pj = projected[j];
    if (!pi || !pj) continue;
    const intersects =
      pi.y > point.y !== pj.y > point.y &&
      point.x <
        ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y || 0.000000000001) +
          pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}
