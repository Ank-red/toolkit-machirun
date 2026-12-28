export const MAX_MERCATOR_LAT = 85.0511287798066;
export const DEFAULT_TILE_SIZE = 256;
export const DEFAULT_MAX_XYZ_TILES = 64;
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
export function computeViewportMetersPerPixel(viewport) {
  const tileSize =
    viewport.tileSize !== undefined &&
    Number.isFinite(viewport.tileSize) &&
    viewport.tileSize > 0
      ? viewport.tileSize
      : DEFAULT_TILE_SIZE;
  const safeLat = clamp(
    viewport.center.lat,
    -MAX_MERCATOR_LAT,
    MAX_MERCATOR_LAT,
  );
  const cosLat = Math.max(0.05, Math.cos(safeLat * DEG_TO_RAD));
  const safeZoom = clamp(viewport.zoom, MIN_ZOOM, MAX_ZOOM);
  return ((156543.03392 * cosLat) / 2 ** safeZoom) * (256 / tileSize);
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
function computeClippedViewportBounds(viewport, clipBounds) {
  const { widthPx: w, heightPx: h } = viewport;
  const corners = [
    unprojectScreenToGeo({ x: 0, y: 0 }, viewport),
    unprojectScreenToGeo({ x: w, y: 0 }, viewport),
    unprojectScreenToGeo({ x: w, y: h }, viewport),
    unprojectScreenToGeo({ x: 0, y: h }, viewport),
  ];
  const lons = corners.map((c) => c.lon);
  const lats = corners.map((c) => c.lat);
  const minLon = Math.max(
    Math.min(...lons),
    clipBounds?.minLon ?? Number.NEGATIVE_INFINITY,
  );
  const maxLon = Math.min(
    Math.max(...lons),
    clipBounds?.maxLon ?? Number.POSITIVE_INFINITY,
  );
  const minLat = Math.max(
    Math.min(...lats),
    clipBounds?.minLat ?? Number.NEGATIVE_INFINITY,
  );
  const maxLat = Math.min(
    Math.max(...lats),
    clipBounds?.maxLat ?? Number.POSITIVE_INFINITY,
  );
  if (minLon > maxLon || minLat > maxLat) {
    return null;
  }
  return { minLon, minLat, maxLon, maxLat };
}
export function computeVisibleXyzTiles(viewport, config) {
  if (
    viewport.widthPx <= 0 ||
    viewport.heightPx <= 0 ||
    !config.tileUrlTemplate
  ) {
    return [];
  }
  const clipped = computeClippedViewportBounds(viewport, config.bounds);
  if (!clipped) {
    return [];
  }
  const safeMinZoom = clampZoom(config.minZoom);
  const safeMaxZoom = Math.max(safeMinZoom, clampZoom(config.maxZoom));
  const maxTiles = Math.max(
    1,
    Math.floor(config.maxTiles ?? DEFAULT_MAX_XYZ_TILES),
  );
  let targetZoom = clamp(Math.round(viewport.zoom), safeMinZoom, safeMaxZoom);
  let minTile = lonLatToWebMercatorTile(
    clipped.minLon,
    clipped.maxLat,
    targetZoom,
  );
  let maxTile = lonLatToWebMercatorTile(
    clipped.maxLon,
    clipped.minLat,
    targetZoom,
  );
  while (targetZoom > safeMinZoom) {
    const count = (maxTile.x - minTile.x + 1) * (maxTile.y - minTile.y + 1);
    if (count <= maxTiles) {
      break;
    }
    targetZoom -= 1;
    minTile = lonLatToWebMercatorTile(
      clipped.minLon,
      clipped.maxLat,
      targetZoom,
    );
    maxTile = lonLatToWebMercatorTile(
      clipped.maxLon,
      clipped.minLat,
      targetZoom,
    );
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
export function expandTileUrlTemplate(template, z, x, y) {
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
