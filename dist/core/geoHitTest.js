import {
  boundsIntersect,
  computeViewportMetersPerPixel,
  projectGeoToScreen,
  unprojectScreenToGeo,
} from "./geo.js";
export const DEFAULT_HIT_THRESHOLD_PX = 12;
export const FOOTWAY_MIN_ZOOM = 14.5;
const MAX_HIT_ROAD_HALF_WIDTH_PX = 36;
const hitBoundsCache = new WeakMap();
export function hitTestMapFeatures(screen, layers, viewport, options = {}) {
  const thresholdPx = options.thresholdPx ?? DEFAULT_HIT_THRESHOLD_PX;
  const includeHidden = options.includeHidden ?? false;
  const selectedFeature = options.selectedFeature ?? null;
  const metersPerPx = computeViewportMetersPerPixel(viewport);
  const queryBounds = computeHitQueryGeoBounds(
    screen,
    Math.max(thresholdPx, MAX_HIT_ROAD_HALF_WIDTH_PX + 4),
    viewport,
  );
  const sortedLayers = [...layers].sort(
    (a, b) => (b.entry.zIndex ?? 0) - (a.entry.zIndex ?? 0),
  );
  const best = { point: null, line: null, polygon: null };
  for (const layer of sortedLayers) {
    if (!includeHidden && !layer.visible) continue;
    const features = layer.collection.features;
    for (let i = features.length - 1; i >= 0; i -= 1) {
      const feature = features[i];
      if (
        !feature ||
        !isFeatureEligibleForHitTest(
          feature,
          viewport.zoom,
          selectedFeature,
          queryBounds,
        )
      ) {
        continue;
      }
      const hit = hitTestSingleFeature({
        screen,
        layerId: layer.entry.id,
        feature,
        viewport,
        thresholdPx,
        metersPerPx,
      });
      if (hit) {
        updateBestHits(best, hit);
      }
    }
  }
  return best.point ?? best.line ?? best.polygon;
}
function isFeatureEligibleForHitTest(
  feature,
  zoom,
  selectedFeature,
  queryBounds,
) {
  if (
    zoom < FOOTWAY_MIN_ZOOM &&
    feature.properties.roadClass === "footway" &&
    !isSameHitFeature(selectedFeature, feature)
  ) {
    return false;
  }
  if (!queryBounds) return true;
  const featureBounds = getHitFeatureBounds(feature);
  return !featureBounds || boundsIntersect(featureBounds, queryBounds);
}
function updateBestHits(best, hit) {
  if (hit.geometryType === "Point") {
    if (!best.point || hit.distancePx < best.point.distancePx) {
      best.point = hit;
    }
    return;
  }
  if (
    hit.geometryType === "LineString" ||
    hit.geometryType === "MultiLineString"
  ) {
    if (!best.line || hit.distancePx < best.line.distancePx) {
      best.line = hit;
    }
    return;
  }
  if (!best.polygon) {
    best.polygon = hit;
  }
}
function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
function isSameHitFeature(a, b) {
  if (!a) return false;
  if (a === b) return true;
  const idA = a.id ?? a.properties.id;
  const idB = b.id ?? b.properties.id;
  return idA !== undefined && idB !== undefined && String(idA) === String(idB);
}
function getHitFeatureBounds(feature) {
  if (hitBoundsCache.has(feature)) {
    return hitBoundsCache.get(feature) ?? null;
  }
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  const visit = (pos) => {
    const lon = pos[0];
    const lat = pos[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };
  const { geometry } = feature;
  if (geometry.type === "Point") {
    visit(geometry.coordinates);
  } else if (geometry.type === "LineString") {
    for (const p of geometry.coordinates) visit(p);
  } else {
    for (const line of geometry.coordinates) {
      for (const p of line) visit(p);
    }
  }
  const bounds = Number.isFinite(minLon)
    ? { minLon, minLat, maxLon, maxLat }
    : null;
  hitBoundsCache.set(feature, bounds);
  return bounds;
}
function computeHitQueryGeoBounds(screen, thresholdPx, viewport) {
  if (viewport.widthPx <= 0 || viewport.heightPx <= 0) return null;
  const pad = Math.max(4, thresholdPx + 4);
  const corners = [
    unprojectScreenToGeo({ x: screen.x - pad, y: screen.y - pad }, viewport),
    unprojectScreenToGeo({ x: screen.x + pad, y: screen.y - pad }, viewport),
    unprojectScreenToGeo({ x: screen.x + pad, y: screen.y + pad }, viewport),
    unprojectScreenToGeo({ x: screen.x - pad, y: screen.y + pad }, viewport),
  ];
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const c of corners) {
    if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) return null;
    if (c.lon < minLon) minLon = c.lon;
    if (c.lon > maxLon) maxLon = c.lon;
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
  }
  if (maxLon - minLon > 180) return null;
  return { minLon, minLat, maxLon, maxLat };
}
function resolveLineHitThresholdPx(feature, baseThresholdPx, metersPerPx) {
  const widthM = feature.properties.widthM;
  if (
    typeof widthM === "number" &&
    Number.isFinite(widthM) &&
    widthM > 0 &&
    Number.isFinite(metersPerPx) &&
    metersPerPx > 0
  ) {
    const halfPx = Math.min(
      MAX_HIT_ROAD_HALF_WIDTH_PX,
      (widthM / metersPerPx) * 0.5,
    );
    return Math.max(baseThresholdPx, halfPx + 4);
  }
  return baseThresholdPx;
}
function hitTestSingleFeature(params) {
  const { screen, layerId, feature, viewport, thresholdPx, metersPerPx } =
    params;
  const { geometry } = feature;
  const lineThresholdPx = resolveLineHitThresholdPx(
    feature,
    thresholdPx,
    metersPerPx,
  );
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
      return dist <= lineThresholdPx
        ? { layerId, feature, distancePx: dist, geometryType: "LineString" }
        : null;
    }
    case "MultiLineString": {
      let minDist = Number.POSITIVE_INFINITY;
      for (const line of geometry.coordinates) {
        const d = minDistanceToLineString(screen, line, viewport);
        if (d < minDist) minDist = d;
      }
      return minDist <= lineThresholdPx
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
        ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y || 1e-12) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}
