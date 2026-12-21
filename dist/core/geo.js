export const MAX_MERCATOR_LAT = 85.0511287798066;
export const DEFAULT_TILE_SIZE = 256;
export const DEFAULT_MAX_XYZ_TILES = 64;
export const DEFAULT_HIT_THRESHOLD_PX = 12;
export const DEFAULT_WORLD_COORDINATE_TRANSFORM = Object.freeze({
  originX: 0,
  originZ: 0,
  originY: 0,
  originLon: 0,
  originLat: 0,
  metersPerDegreeLon: 111319.49,
  metersPerDegreeLat: 110574.27,
  rotationDeg: 0,
  invertZ: false,
});
const MIN_ZOOM = 0;
const MAX_ZOOM = 22;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
export function worldToGeo(point, transform) {
  assertValidTransform(transform);
  const dx = point.x - transform.originX;
  const dzRaw = point.z - transform.originZ;
  const dz = transform.invertZ ? -dzRaw : dzRaw;
  const rad = (transform.rotationDeg ?? 0) * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rx = dx * cos - dz * sin;
  const rz = dx * sin + dz * cos;
  return {
    lon: transform.originLon + rx / transform.metersPerDegreeLon,
    lat: transform.originLat + rz / transform.metersPerDegreeLat,
    alt: point.y - (transform.originY ?? 0),
  };
}
export function geoToWorld(geo, transform) {
  assertValidTransform(transform);
  const rx = (geo.lon - transform.originLon) * transform.metersPerDegreeLon;
  const rz = (geo.lat - transform.originLat) * transform.metersPerDegreeLat;
  const rad = -(transform.rotationDeg ?? 0) * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = rx * cos - rz * sin;
  const dz = rx * sin + rz * cos;
  const dzWorld = transform.invertZ ? -dz : dz;
  return {
    x: transform.originX + dx,
    y: (geo.alt ?? 0) + (transform.originY ?? 0),
    z: transform.originZ + dzWorld,
  };
}
export function projectGeoToScreen(geo, viewport) {
  const tileSize = viewport.tileSize ?? DEFAULT_TILE_SIZE;
  const scale = tileSize * 2 ** clamp(viewport.zoom, MIN_ZOOM, MAX_ZOOM);
  const centerWorld = lonLatToNormalizedMercator(
    viewport.center.lon,
    viewport.center.lat,
  );
  const targetWorld = lonLatToNormalizedMercator(geo.lon, geo.lat);
  const dx = (targetWorld.x - centerWorld.x) * scale;
  const dy = (targetWorld.y - centerWorld.y) * scale;
  const bearing = viewport.bearingDeg ?? 0;
  if (bearing === 0 || !Number.isFinite(bearing)) {
    return { x: viewport.widthPx * 0.5 + dx, y: viewport.heightPx * 0.5 + dy };
  }
  const rad = -bearing * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: viewport.widthPx * 0.5 + dx * cos - dy * sin,
    y: viewport.heightPx * 0.5 + dx * sin + dy * cos,
  };
}
export function unprojectScreenToGeo(screen, viewport) {
  const tileSize = viewport.tileSize ?? DEFAULT_TILE_SIZE;
  const scale = tileSize * 2 ** clamp(viewport.zoom, MIN_ZOOM, MAX_ZOOM);
  const centerWorld = lonLatToNormalizedMercator(
    viewport.center.lon,
    viewport.center.lat,
  );
  const sx = screen.x - viewport.widthPx * 0.5;
  const sy = screen.y - viewport.heightPx * 0.5;
  const bearing = viewport.bearingDeg ?? 0;
  let dx = sx;
  let dy = sy;
  if (bearing !== 0 && Number.isFinite(bearing)) {
    const rad = bearing * DEG_TO_RAD;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    dx = sx * cos - sy * sin;
    dy = sx * sin + sy * cos;
  }
  return normalizedMercatorToLonLat(
    centerWorld.x + dx / scale,
    centerWorld.y + dy / scale,
  );
}
export function computeGeoBoundsFromFeatures(collections) {
  let minLon = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  const visit = (pos) => {
    const lon = pos[0];
    const lat = pos[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
      return;
    }
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };
  for (const collection of collections) {
    for (const feature of collection.features) {
      visitGeometryPositions(feature.geometry, visit);
    }
  }
  if (!Number.isFinite(minLon)) {
    return null;
  }
  return { minLon, minLat, maxLon, maxLat };
}
export function lonLatToWebMercatorTile(lon, lat, zoom) {
  const z = clampZoom(zoom);
  const count = 2 ** z;
  const norm = lonLatToNormalizedMercator(lon, lat);
  const x = clamp(Math.floor(norm.x * count), 0, count - 1);
  const y = clamp(Math.floor(norm.y * count), 0, count - 1);
  return { z, x, y };
}
export function webMercatorTileToGeoBounds(z, x, y) {
  const safeZ = clampZoom(z);
  const count = 2 ** safeZ;
  const safeX = clamp(Math.floor(x), 0, count - 1);
  const safeY = clamp(Math.floor(y), 0, count - 1);
  const nw = normalizedMercatorToLonLat(safeX / count, safeY / count);
  const se = normalizedMercatorToLonLat(
    (safeX + 1) / count,
    (safeY + 1) / count,
  );
  return {
    minLon: nw.lon,
    maxLon: se.lon,
    minLat: se.lat,
    maxLat: nw.lat,
  };
}
export function computeVisibleXyzTiles(viewport, config) {
  if (
    viewport.widthPx <= 0 ||
    viewport.heightPx <= 0 ||
    !config.tileUrlTemplate
  ) {
    return [];
  }
  const safeMinZoom = clampZoom(config.minZoom);
  const safeMaxZoom = Math.max(safeMinZoom, clampZoom(config.maxZoom));
  const maxTiles = Math.max(
    1,
    Math.floor(config.maxTiles ?? DEFAULT_MAX_XYZ_TILES),
  );
  let targetZoom = clamp(Math.round(viewport.zoom), safeMinZoom, safeMaxZoom);
  const { widthPx: w, heightPx: h } = viewport;
  const corners = [
    unprojectScreenToGeo({ x: 0, y: 0 }, viewport),
    unprojectScreenToGeo({ x: w, y: 0 }, viewport),
    unprojectScreenToGeo({ x: w, y: h }, viewport),
    unprojectScreenToGeo({ x: 0, y: h }, viewport),
  ];
  const lons = corners.map((c) => c.lon);
  const lats = corners.map((c) => c.lat);
  const b = config.bounds;
  const viewMinLon = Math.max(Math.min(...lons), b?.minLon ?? -1 / 0);
  const viewMaxLon = Math.min(Math.max(...lons), b?.maxLon ?? 1 / 0);
  const viewMinLat = Math.max(Math.min(...lats), b?.minLat ?? -1 / 0);
  const viewMaxLat = Math.min(Math.max(...lats), b?.maxLat ?? 1 / 0);
  if (viewMinLon > viewMaxLon || viewMinLat > viewMaxLat) {
    return [];
  }
  let minTile = lonLatToWebMercatorTile(viewMinLon, viewMaxLat, targetZoom);
  let maxTile = lonLatToWebMercatorTile(viewMaxLon, viewMinLat, targetZoom);
  while (targetZoom > safeMinZoom) {
    const count = (maxTile.x - minTile.x + 1) * (maxTile.y - minTile.y + 1);
    if (count <= maxTiles) {
      break;
    }
    targetZoom -= 1;
    minTile = lonLatToWebMercatorTile(viewMinLon, viewMaxLat, targetZoom);
    maxTile = lonLatToWebMercatorTile(viewMaxLon, viewMinLat, targetZoom);
  }
  const results = [];
  for (let y = minTile.y; y <= maxTile.y; y += 1) {
    for (let x = minTile.x; x <= maxTile.x; x += 1) {
      if (results.length >= maxTiles) {
        return results;
      }
      const tileBounds = webMercatorTileToGeoBounds(targetZoom, x, y);
      if (config.bounds && !boundsIntersect(tileBounds, config.bounds)) {
        continue;
      }
      const url = expandTileUrlTemplate(
        config.tileUrlTemplate,
        targetZoom,
        x,
        y,
      );
      results.push({ z: targetZoom, x, y, url, bounds: tileBounds });
    }
  }
  return results;
}
export function boundsIntersect(a, b) {
  return (
    a.minLon <= b.maxLon &&
    a.maxLon >= b.minLon &&
    a.minLat <= b.maxLat &&
    a.maxLat >= b.minLat
  );
}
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
export function isPlanarWorldGeoJson(collection) {
  let foundPlanar = false;
  for (const feature of collection.features) {
    visitGeometryPositions(feature.geometry, (pos) => {
      if (foundPlanar) return;
      if (
        Number.isFinite(pos[0]) &&
        Number.isFinite(pos[1]) &&
        (Math.abs(pos[0]) > 180 || Math.abs(pos[1]) > 90)
      ) {
        foundPlanar = true;
      }
    });
    if (foundPlanar) return true;
  }
  return false;
}
export function convertWorldGeoJsonToCrs84(
  collection,
  transform = DEFAULT_WORLD_COORDINATE_TRANSFORM,
) {
  const convertPos = (pos) => {
    const geo = worldToGeo({ x: pos[0], y: pos[2] ?? 0, z: pos[1] }, transform);
    return pos.length >= 3
      ? [geo.lon, geo.lat, geo.alt ?? 0]
      : [geo.lon, geo.lat];
  };
  return {
    type: "FeatureCollection",
    features: collection.features.map((feature) => ({
      ...feature,
      geometry: convertGeometryPositions(feature.geometry, convertPos),
    })),
  };
}
function assertValidTransform(transform) {
  if (
    !Number.isFinite(transform.originX) ||
    !Number.isFinite(transform.originZ) ||
    !Number.isFinite(transform.originLon) ||
    !Number.isFinite(transform.originLat)
  ) {
    throw new Error("座標変換パラメータの基準点が有限値ではありません。");
  }
  if (
    !Number.isFinite(transform.metersPerDegreeLon) ||
    transform.metersPerDegreeLon <= 0 ||
    !Number.isFinite(transform.metersPerDegreeLat) ||
    transform.metersPerDegreeLat <= 0
  ) {
    throw new Error(
      "座標変換パラメータの縮尺（metersPerDegree）は正の有限値である必要があります。",
    );
  }
}
function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
function clampZoom(zoom) {
  return clamp(Math.floor(zoom), MIN_ZOOM, MAX_ZOOM);
}
function lonLatToNormalizedMercator(lon, lat) {
  const clampedLat = clamp(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const sinLat = Math.sin(clampedLat * DEG_TO_RAD);
  const x = (lon + 180) / 360;
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return { x, y };
}
function normalizedMercatorToLonLat(nx, ny) {
  const lon = normalizeLongitude(nx * 360 - 180);
  const mercN = Math.PI - 2 * Math.PI * clamp(ny, 0, 1);
  const lat = clamp(
    Math.atan(Math.sinh(mercN)) * RAD_TO_DEG,
    -MAX_MERCATOR_LAT,
    MAX_MERCATOR_LAT,
  );
  return { lon, lat };
}
function normalizeLongitude(lon) {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}
function expandTileUrlTemplate(template, z, x, y) {
  const maxY = 2 ** z - 1;
  return template
    .replaceAll("{z}", String(z))
    .replaceAll("{x}", String(x))
    .replaceAll("{-y}", String(maxY - y))
    .replaceAll("{y}", String(y));
}
function visitGeometryPositions(geometry, visit) {
  switch (geometry.type) {
    case "Point":
      visit(geometry.coordinates);
      break;
    case "LineString":
      for (const pos of geometry.coordinates) visit(pos);
      break;
    case "MultiLineString":
      for (const line of geometry.coordinates) {
        for (const pos of line) visit(pos);
      }
      break;
    case "Polygon":
      for (const ring of geometry.coordinates) {
        for (const pos of ring) visit(pos);
      }
      break;
  }
}
function convertGeometryPositions(geometry, convert) {
  switch (geometry.type) {
    case "Point":
      return { type: "Point", coordinates: convert(geometry.coordinates) };
    case "LineString":
      return {
        type: "LineString",
        coordinates: geometry.coordinates.map(convert),
      };
    case "MultiLineString":
      return {
        type: "MultiLineString",
        coordinates: geometry.coordinates.map((line) => line.map(convert)),
      };
    case "Polygon":
      return {
        type: "Polygon",
        coordinates: geometry.coordinates.map((ring) => ring.map(convert)),
      };
  }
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
