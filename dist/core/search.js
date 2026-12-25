import { projectGeoToScreen } from "./geo.js";
import { DEFAULT_HIT_THRESHOLD_PX, hitTestMapFeatures } from "./geoHitTest.js";
const EARTH_RADIUS_M = 6371008.8;
const DEG_TO_RAD = Math.PI / 180;
const DEFAULT_PLACE_MAX_DISTANCE_PX = 28;
const NON_POI_CATEGORIES = new Set([
  "building",
  "plaza",
  "road",
  "railway",
  "bus-route",
]);
const CATEGORY_SEARCH_BOOST = {
  landmark: 45,
  public: 40,
  railway: 35,
  "bus-stop": 30,
  tourism: 30,
  shop: 15,
  "bus-route": 10,
  building: 0,
  plaza: 0,
  road: 0,
  custom: 0,
};
const MAJOR_FACILITY_SUFFIX_PATTERN =
  /(?:駅|市役所|区役所|町役場|村役場|庁舎|病院|総合病院|診療所|空港|港|ターミナル|操車場|車両基地|車庫|消防署|警察署|図書館|博物館|美術館|大学)$/;
const MAJOR_FACILITY_BOOST = 25;
export function searchMapFeaturesWithResolver(
  layers,
  resolveCategory,
  options = {},
) {
  const query = normalizeSearchText(options.query ?? "");
  const categoryFilter =
    options.categories && options.categories.length > 0
      ? new Set(options.categories)
      : null;
  const limit =
    options.limit !== undefined &&
    Number.isFinite(options.limit) &&
    options.limit > 0
      ? Math.floor(options.limit)
      : undefined;
  const results = [];
  for (const layer of layers) {
    const layerName = layer.entry.name;
    const layerNorm = normalizeSearchText(layerName);
    for (const feature of layer.collection.features) {
      const spec = resolveCategory(
        typeof feature.properties.category === "string"
          ? feature.properties.category
          : layer.entry.category,
      );
      if (categoryFilter && !categoryFilter.has(spec.category)) continue;
      const center = extractFeatureCenter(feature);
      if (!center) continue;
      const primaryNames = extractPrimaryNames(feature);
      const aliases = extractAliases(feature);
      const tags = extractTags(feature);
      const description =
        typeof feature.properties.description === "string"
          ? feature.properties.description
          : "";
      const categoryBoost = computeImportanceBoost(
        spec.category,
        primaryNames,
        tags,
      );
      const score =
        query.length === 0
          ? (primaryNames.length > 0 ? 50 : 10) + categoryBoost
          : computeSearchScore({
              query,
              primaryNames,
              aliases,
              tags,
              descriptionNorm: normalizeSearchText(description),
              layerNorm,
              categoryNorm: normalizeSearchText(spec.label),
              importanceBoost: categoryBoost,
            });
      if (score <= 0) continue;
      const distanceM = options.referencePoint
        ? haversineDistanceM(options.referencePoint, center)
        : undefined;
      results.push({
        layerId: layer.entry.id,
        layerName,
        category: spec.category,
        feature,
        center,
        ...(distanceM !== undefined ? { distanceM } : {}),
        score,
      });
    }
  }
  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.distanceM !== undefined && b.distanceM !== undefined) {
      if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
    } else if (a.distanceM !== undefined) {
      return -1;
    } else if (b.distanceM !== undefined) {
      return 1;
    }
    const nameA = extractPrimaryNames(a.feature)[0] ?? a.layerName;
    const nameB = extractPrimaryNames(b.feature)[0] ?? b.layerName;
    return nameA.localeCompare(nameB, "ja");
  });
  return limit !== undefined ? results.slice(0, limit) : results;
}
export function findNearestPlaceAtScreenPointWithResolver(params) {
  const { pointPx, layers, viewport, resolveCategory, options = {} } = params;
  const maxDistancePx = Math.max(
    1,
    options.maxDistancePx ?? DEFAULT_PLACE_MAX_DISTANCE_PX,
  );
  const includeHiddenPois = options.includeHiddenPois ?? true;
  const visibleHit = hitTestMapFeatures(pointPx, layers, viewport, {
    thresholdPx: DEFAULT_HIT_THRESHOLD_PX,
    includeHidden: false,
  });
  if (!includeHiddenPois) {
    return visibleHit;
  }
  const layerById = new Map();
  for (const layer of layers) layerById.set(layer.entry.id, layer);
  if (visibleHit) {
    const hitLayer = layerById.get(visibleHit.layerId);
    const hitCat = resolveCategory(
      typeof visibleHit.feature.properties.category === "string"
        ? visibleHit.feature.properties.category
        : hitLayer?.entry.category,
    ).category;
    if (hitCat !== "building") {
      return visibleHit;
    }
  }
  const buildingRings =
    visibleHit && visibleHit.feature.geometry.type === "Polygon"
      ? visibleHit.feature.geometry.coordinates
      : null;
  let bestInside = null;
  let bestNearby = null;
  for (const layer of layers) {
    if (layer.visible) continue;
    for (const feature of layer.collection.features) {
      if (feature.geometry.type !== "Point") continue;
      const spec = resolveCategory(
        typeof feature.properties.category === "string"
          ? feature.properties.category
          : layer.entry.category,
      );
      if (NON_POI_CATEGORIES.has(spec.category)) continue;
      const coords = feature.geometry.coordinates;
      const screenPt = projectGeoToScreen(
        { lon: coords[0], lat: coords[1] },
        viewport,
      );
      const distPx = Math.hypot(screenPt.x - pointPx.x, screenPt.y - pointPx.y);
      if (
        buildingRings &&
        isScreenPointInPolygonRings(screenPt, buildingRings, viewport)
      ) {
        if (!bestInside || distPx < bestInside.distancePx) {
          bestInside = {
            layerId: layer.entry.id,
            feature,
            distancePx: distPx,
            geometryType: "Point",
          };
        }
      } else if (distPx <= maxDistancePx) {
        if (!bestNearby || distPx < bestNearby.distancePx) {
          bestNearby = {
            layerId: layer.entry.id,
            feature,
            distancePx: distPx,
            geometryType: "Point",
          };
        }
      }
    }
  }
  if (visibleHit) {
    return bestInside ?? visibleHit;
  }
  return bestNearby;
}
function extractFeatureCenter(feature) {
  const { geometry } = feature;
  switch (geometry.type) {
    case "Point":
      return geometry.coordinates;
    case "LineString":
      return (
        geometry.coordinates[Math.floor(geometry.coordinates.length / 2)] ??
        null
      );
    case "MultiLineString": {
      const line = geometry.coordinates.find((item) => item.length > 0);
      return line ? (line[Math.floor(line.length / 2)] ?? null) : null;
    }
    case "Polygon": {
      const ring = geometry.coordinates[0];
      if (!ring || ring.length === 0) return null;
      const first = ring[0];
      const last = ring[ring.length - 1];
      const count =
        ring.length > 1 && first[0] === last[0] && first[1] === last[1]
          ? ring.length - 1
          : ring.length;
      if (count <= 0) return null;
      let sumLon = 0;
      let sumLat = 0;
      let sumAlt = 0;
      let hasAlt = false;
      for (let i = 0; i < count; i += 1) {
        const p = ring[i];
        sumLon += p[0];
        sumLat += p[1];
        if (p[2] !== undefined) {
          sumAlt += p[2];
          hasAlt = true;
        }
      }
      return hasAlt
        ? [sumLon / count, sumLat / count, sumAlt / count]
        : [sumLon / count, sumLat / count];
    }
  }
}
function normalizeSearchText(value) {
  const nfkc = value.normalize("NFKC").toLowerCase();
  let out = "";
  for (let i = 0; i < nfkc.length; i += 1) {
    const code = nfkc.charCodeAt(i);
    if (code >= 12449 && code <= 12534) {
      out += String.fromCharCode(code - 96);
    } else {
      out += nfkc[i];
    }
  }
  return out.replace(/\s+/g, " ").trim();
}
function extractPrimaryNames(feature) {
  const props = feature.properties;
  const candidates = [
    props.name,
    props.RouteName,
    props.routeName,
    props.BusStopName,
    props.busStopName,
    props.stationName,
    props.title,
  ];
  const names = [];
  for (const item of candidates) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.length > 0) names.push(trimmed);
    }
  }
  return names;
}
function extractAliases(feature) {
  const props = feature.properties;
  const values = [];
  for (const item of [
    props.alias,
    props.altName,
    props.reading,
    props.kana,
    props.furigana,
    props.shortName,
    props.subtitle,
    props.code,
  ]) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.length > 0) values.push(trimmed);
    }
  }
  if (Array.isArray(props.aliases)) {
    for (const item of props.aliases) {
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (trimmed.length > 0) values.push(trimmed);
      }
    }
  }
  return values;
}
function extractTags(feature) {
  const props = feature.properties;
  const values = [];
  if (typeof props.tag === "string" && props.tag.trim().length > 0) {
    values.push(props.tag.trim());
  }
  if (Array.isArray(props.tags)) {
    for (const item of props.tags) {
      if (typeof item === "string" && item.trim().length > 0) {
        values.push(item.trim());
      }
    }
  }
  return values;
}
function computeImportanceBoost(category, primaryNames, tags) {
  let boost = CATEGORY_SEARCH_BOOST[category];
  if (
    primaryNames.some((n) => MAJOR_FACILITY_SUFFIX_PATTERN.test(n)) ||
    tags.some((t) => MAJOR_FACILITY_SUFFIX_PATTERN.test(t))
  ) {
    boost += MAJOR_FACILITY_BOOST;
  }
  return boost;
}
function scoreSingleToken(token, ctx) {
  const {
    primaryNorms,
    aliasNorms,
    tagNorms,
    descriptionNorm,
    layerNorm,
    categoryNorm,
  } = ctx;
  let best = 0;
  for (const norm of primaryNorms) {
    if (norm === token) best = Math.max(best, 1000);
    else if (norm.startsWith(token)) best = Math.max(best, 700);
    else if (norm.includes(token)) best = Math.max(best, 400);
  }
  if (best >= 400) return best;
  for (const norm of aliasNorms) {
    if (norm === token) best = Math.max(best, 850);
    else if (norm.startsWith(token)) best = Math.max(best, 600);
    else if (norm.includes(token)) best = Math.max(best, 350);
  }
  if (best >= 350) return best;
  for (const norm of tagNorms) {
    if (norm === token) best = Math.max(best, 380);
    else if (norm.startsWith(token)) best = Math.max(best, 280);
    else if (norm.includes(token)) best = Math.max(best, 180);
  }
  for (const meta of [layerNorm, categoryNorm]) {
    if (meta === token) best = Math.max(best, 300);
    else if (meta.startsWith(token)) best = Math.max(best, 200);
    else if (meta.includes(token)) best = Math.max(best, 100);
  }
  if (descriptionNorm.length > 0 && descriptionNorm.includes(token)) {
    best = Math.max(best, 120);
  }
  return best;
}
function computeSearchScore(input) {
  const {
    query,
    primaryNames,
    aliases,
    tags,
    descriptionNorm,
    layerNorm,
    categoryNorm,
    importanceBoost,
  } = input;
  const tokens = query.split(" ").filter((t) => t.length > 0);
  if (tokens.length === 0) return 0;
  const primaryNorms = primaryNames.map(normalizeSearchText);
  const aliasNorms = aliases.map(normalizeSearchText);
  const tagNorms = tags.map(normalizeSearchText);
  const tokenCtx = {
    primaryNorms,
    aliasNorms,
    tagNorms,
    descriptionNorm,
    layerNorm,
    categoryNorm,
  };
  let tokenScoreSum = 0;
  for (const token of tokens) {
    const score = scoreSingleToken(token, tokenCtx);
    if (score <= 0) return 0;
    tokenScoreSum += score;
  }
  let baseScore = tokenScoreSum / tokens.length;
  if (tokens.length > 1) {
    for (const norm of primaryNorms) {
      if (norm === query) {
        baseScore = Math.max(baseScore, 1000) + 200;
        break;
      }
      if (norm.startsWith(query)) {
        baseScore = Math.max(baseScore, 700) + 150;
      } else if (norm.includes(query)) {
        baseScore = Math.max(baseScore, 400) + 100;
      }
    }
  }
  return baseScore + importanceBoost;
}
function haversineDistanceM(a, b) {
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const sinLat = Math.sin(dLat * 0.5);
  const sinLon = Math.sin(dLon * 0.5);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
function isScreenPointInPolygonRings(point, rings, viewport) {
  const outer = rings[0];
  if (!outer || outer.length < 3) return false;
  if (!isScreenPointInRing(point, outer, viewport)) return false;
  for (let r = 1; r < rings.length; r += 1) {
    const hole = rings[r];
    if (
      hole &&
      hole.length >= 3 &&
      isScreenPointInRing(point, hole, viewport)
    ) {
      return false;
    }
  }
  return true;
}
function isScreenPointInRing(point, ring, viewport) {
  const projected = ring.map((pos) =>
    projectGeoToScreen({ lon: pos[0], lat: pos[1] }, viewport),
  );
  let inside = false;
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
