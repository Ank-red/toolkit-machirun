import {
  boundsIntersect,
  MAX_MERCATOR_LAT,
  unprojectScreenToGeo,
} from "./geo.js";
export const DEFAULT_VIEWPORT_PAD_PX = 48;
const DEFAULT_TILE_SIZE = 256;
const FULL_WORLD_BOUNDS = Object.freeze({
  minLon: -180,
  minLat: -MAX_MERCATOR_LAT,
  maxLon: 180,
  maxLat: MAX_MERCATOR_LAT,
});
const featureGeoBoundsCache = new WeakMap();
export function getFeatureGeoBounds(feature) {
  if (featureGeoBoundsCache.has(feature)) {
    return featureGeoBoundsCache.get(feature) ?? null;
  }
  const acc = {
    minLon: 1 / 0,
    minLat: 1 / 0,
    maxLon: -1 / 0,
    maxLat: -1 / 0,
  };
  visitGeometryCoords(feature.geometry, acc);
  const bounds = Number.isFinite(acc.minLon)
    ? {
        minLon: acc.minLon,
        minLat: acc.minLat,
        maxLon: acc.maxLon,
        maxLat: acc.maxLat,
      }
    : null;
  featureGeoBoundsCache.set(feature, bounds);
  return bounds;
}
export function computeViewportGeoBounds(
  viewport,
  width,
  height,
  padPx = DEFAULT_VIEWPORT_PAD_PX,
) {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  const pad = Number.isFinite(padPx)
    ? Math.max(0, padPx)
    : DEFAULT_VIEWPORT_PAD_PX;
  const zoom = Number.isFinite(viewport.zoom)
    ? Math.min(22, Math.max(0, viewport.zoom))
    : 0;
  const scale = (viewport.tileSize ?? DEFAULT_TILE_SIZE) * 2 ** zoom;
  if (scale <= 0 || Math.hypot(w + pad * 2, h + pad * 2) / scale >= 0.5) {
    return FULL_WORLD_BOUNDS;
  }
  const vp =
    viewport.widthPx === w && viewport.heightPx === h
      ? viewport
      : { ...viewport, widthPx: w, heightPx: h };
  const nw = unprojectScreenToGeo({ x: -pad, y: -pad }, vp);
  const ne = unprojectScreenToGeo({ x: w + pad, y: -pad }, vp);
  const se = unprojectScreenToGeo({ x: w + pad, y: h + pad }, vp);
  const sw = unprojectScreenToGeo({ x: -pad, y: h + pad }, vp);
  const minLon = Math.min(nw.lon, ne.lon, se.lon, sw.lon);
  const maxLon = Math.max(nw.lon, ne.lon, se.lon, sw.lon);
  const minLat = Math.min(nw.lat, ne.lat, se.lat, sw.lat);
  const maxLat = Math.max(nw.lat, ne.lat, se.lat, sw.lat);
  if (![minLon, maxLon, minLat, maxLat].every(Number.isFinite)) {
    return FULL_WORLD_BOUNDS;
  }
  return maxLon - minLon > 180
    ? { minLon: -180, minLat, maxLon: 180, maxLat }
    : { minLon, minLat, maxLon, maxLat };
}
export function intersectsGeoBounds(a, b) {
  return boundsIntersect(a, b);
}
function extendBounds(acc, pos) {
  const [lon, lat] = pos;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
  if (lon < acc.minLon) acc.minLon = lon;
  if (lon > acc.maxLon) acc.maxLon = lon;
  if (lat < acc.minLat) acc.minLat = lat;
  if (lat > acc.maxLat) acc.maxLat = lat;
}
function visitGeometryCoords(geometry, acc) {
  switch (geometry.type) {
    case "Point":
      extendBounds(acc, geometry.coordinates);
      break;
    case "MultiPoint":
    case "LineString":
      for (const pos of geometry.coordinates) extendBounds(acc, pos);
      break;
    case "MultiLineString":
    case "Polygon":
      for (const ring of geometry.coordinates) {
        for (const pos of ring) extendBounds(acc, pos);
      }
      break;
    case "MultiPolygon":
      for (const polygon of geometry.coordinates) {
        for (const ring of polygon) {
          for (const pos of ring) extendBounds(acc, pos);
        }
      }
      break;
  }
}
