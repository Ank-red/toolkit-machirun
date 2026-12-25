import {
  boundsIntersect,
  MAX_MERCATOR_LAT,
  unprojectScreenToGeo,
} from "./geo.js";
export const DEFAULT_VIEWPORT_PAD_PX = 48;
export const DEFAULT_MAX_BOUNDS_PADDING_RATIO = 0.15;
const DYNAMIC_MIN_ZOOM_MARGIN = 0.5;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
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
export function computeEffectiveMinZoom(
  explicitMinZoom,
  maxBounds,
  viewport,
  options = {},
) {
  const { widthPx, heightPx } = viewport;
  const tileSize = options.tileSize ?? DEFAULT_TILE_SIZE;
  const maxZoom = options.maxZoom ?? 20;
  const safeMin = Number.isFinite(explicitMinZoom) ? explicitMinZoom : 0;
  const safeMax = Number.isFinite(maxZoom) ? Math.max(safeMin, maxZoom) : 20;
  if (
    !maxBounds ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    widthPx <= 0 ||
    heightPx <= 0
  ) {
    return Math.min(safeMax, Math.max(0, safeMin));
  }
  const safeTile =
    Number.isFinite(tileSize) && tileSize > 0 ? tileSize : DEFAULT_TILE_SIZE;
  const normW = Math.max(1e-9, (maxBounds.maxLon - maxBounds.minLon) / 360);
  const normH = Math.max(
    1e-9,
    latToNormalizedMercatorY(maxBounds.minLat) -
      latToNormalizedMercatorY(maxBounds.maxLat),
  );
  const fitZoomX = Math.log2(widthPx / (safeTile * normW));
  const fitZoomY = Math.log2(heightPx / (safeTile * normH));
  const fitZoom = Math.min(fitZoomX, fitZoomY);
  if (!Number.isFinite(fitZoom)) {
    return Math.min(safeMax, Math.max(0, safeMin));
  }
  const dynamicMin = Math.max(0, fitZoom - DYNAMIC_MIN_ZOOM_MARGIN);
  return Math.min(safeMax, Math.max(safeMin, dynamicMin));
}
export function clampCenterToMaxBounds(
  center,
  maxBounds,
  paddingRatio = DEFAULT_MAX_BOUNDS_PADDING_RATIO,
) {
  if (!maxBounds) return center;
  const ratio = Number.isFinite(paddingRatio) ? Math.max(0, paddingRatio) : 0;
  const padLon = Math.max(0, (maxBounds.maxLon - maxBounds.minLon) * ratio);
  const padLat = Math.max(0, (maxBounds.maxLat - maxBounds.minLat) * ratio);
  const minLon = Math.max(-180, maxBounds.minLon - padLon);
  const maxLon = Math.min(180, maxBounds.maxLon + padLon);
  const minLat = Math.max(-MAX_MERCATOR_LAT, maxBounds.minLat - padLat);
  const maxLat = Math.min(MAX_MERCATOR_LAT, maxBounds.maxLat + padLat);
  const fallbackLon = (minLon + maxLon) * 0.5;
  const fallbackLat = (minLat + maxLat) * 0.5;
  const lon = Number.isFinite(center.lon)
    ? Math.min(maxLon, Math.max(minLon, center.lon))
    : fallbackLon;
  const lat = Number.isFinite(center.lat)
    ? Math.min(maxLat, Math.max(minLat, center.lat))
    : fallbackLat;
  return { lon, lat, ...(center.alt !== undefined ? { alt: center.alt } : {}) };
}
export function computeFitBoundsViewport(
  bounds,
  widthPx,
  heightPx,
  options = {},
) {
  if (
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    widthPx <= 0 ||
    heightPx <= 0
  ) {
    return null;
  }
  const pad =
    options.paddingPx !== undefined && Number.isFinite(options.paddingPx)
      ? Math.max(0, options.paddingPx)
      : 24;
  const availW = Math.max(1, widthPx - pad * 2);
  const availH = Math.max(1, heightPx - pad * 2);
  const tileSize =
    options.tileSize !== undefined &&
    Number.isFinite(options.tileSize) &&
    options.tileSize > 0
      ? options.tileSize
      : DEFAULT_TILE_SIZE;
  const minZoom = options.minZoom ?? 0;
  const maxZoom = options.maxZoom ?? 20;
  const normMinX = (bounds.minLon + 180) / 360;
  const normMaxX = (bounds.maxLon + 180) / 360;
  const normMinY = latToNormalizedMercatorY(bounds.maxLat);
  const normMaxY = latToNormalizedMercatorY(bounds.minLat);
  const normW = Math.max(1e-9, normMaxX - normMinX);
  const normH = Math.max(1e-9, normMaxY - normMinY);
  const fitZoom = Math.min(
    Math.log2(availW / (tileSize * normW)),
    Math.log2(availH / (tileSize * normH)),
  );
  const zoom = Math.min(
    maxZoom,
    Math.max(minZoom, Number.isFinite(fitZoom) ? fitZoom : minZoom),
  );
  const centerLon = (bounds.minLon + bounds.maxLon) * 0.5;
  const centerNormY = (normMinY + normMaxY) * 0.5;
  const mercN = Math.PI - 2 * Math.PI * Math.min(1, Math.max(0, centerNormY));
  const centerLat = Math.min(
    MAX_MERCATOR_LAT,
    Math.max(-MAX_MERCATOR_LAT, Math.atan(Math.sinh(mercN)) * RAD_TO_DEG),
  );
  return { center: { lon: centerLon, lat: centerLat }, zoom };
}
function latToNormalizedMercatorY(lat) {
  const clamped = Math.min(MAX_MERCATOR_LAT, Math.max(-MAX_MERCATOR_LAT, lat));
  const sinLat = Math.sin(clamped * DEG_TO_RAD);
  return 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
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
