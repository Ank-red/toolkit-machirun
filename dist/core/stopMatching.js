import { geoToWorld, isPlanarWorldGeoJson } from "./geo.js";
export const DEFAULT_STOP_GEO_DELTA_DEG = 1;
const MIN_WORLD_COORD_SUM_M = 0.01;
const TRAILING_ROLE_PAREN_RE = /\((発|終|中|往|復)\)$/;
const TRAILING_ROLE_PAREN_ALL_RE = /(?:\s*\((?:発|終|中|往|復)\))+$/;
const FALLBACK_POI_PRIORITY = {
  public: 4,
  landmark: 3,
  tourism: 2,
  shop: 1,
};
const OPTIONAL_STOP_SUFFIXES = ["前", "口"];
export function normalizeStopNameForMatch(name) {
  return name
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .replace(TRAILING_ROLE_PAREN_ALL_RE, "")
    .replaceAll("入り口", "入口")
    .replaceAll("乗り場", "乗場")
    .trim();
}
export function resolveStopSequenceWorldPoints(
  stops,
  layers,
  coordinateTransform,
  options = {},
) {
  const maxGeoDeltaDeg = Math.max(
    0.001,
    Number.isFinite(options.maxGeoDeltaDeg)
      ? (options.maxGeoDeltaDeg ?? DEFAULT_STOP_GEO_DELTA_DEG)
      : DEFAULT_STOP_GEO_DELTA_DEG,
  );
  const { busStopCandidates, fallbackCandidates } = collectCandidates(
    layers,
    coordinateTransform,
  );
  const results = [];
  let prevPoint = null;
  for (let i = 0; i < stops.length; i += 1) {
    const stop = stops[i];
    const normalizedName = normalizeStopNameForMatch(stop.name);
    const baseMeta = {
      index: i,
      ...(stop.id !== undefined ? { id: stop.id } : {}),
      name: stop.name,
      normalizedName,
    };
    const fromLocation = resolveFromLocation(
      stop.location,
      coordinateTransform,
      maxGeoDeltaDeg,
    );
    if (fromLocation) {
      results.push({
        ...baseMeta,
        point: fromLocation.point,
        matchSource: fromLocation.source,
      });
      prevPoint = fromLocation.point;
      continue;
    }
    const isFirst = i === 0;
    const isLast = i === stops.length - 1 && stops.length > 1;
    const isMiddle = !isFirst && !isLast && stops.length > 2;
    const exactBus = busStopCandidates.filter(
      (c) => c.normalizedName === normalizedName,
    );
    if (exactBus.length > 0) {
      const picked = pickBestStopCandidate({
        candidates: exactBus,
        isFirst,
        isLast,
        isMiddle,
        direction: options.direction,
        prevPoint,
      });
      results.push({
        ...baseMeta,
        point: picked.point,
        matchSource: "bus-stop-exact",
        matchedFeatureName: picked.rawName,
        matchedLayerId: picked.layerId,
        matchedCategory: picked.category,
      });
      prevPoint = picked.point;
      continue;
    }
    const fuzzyBus = busStopCandidates.filter((c) =>
      matchesSuffixVariant(normalizedName, c.normalizedName),
    );
    if (fuzzyBus.length > 0) {
      const picked = pickBestStopCandidate({
        candidates: fuzzyBus,
        isFirst,
        isLast,
        isMiddle,
        direction: options.direction,
        prevPoint,
      });
      results.push({
        ...baseMeta,
        point: picked.point,
        matchSource: "bus-stop-fuzzy",
        matchedFeatureName: picked.rawName,
        matchedLayerId: picked.layerId,
        matchedCategory: picked.category,
      });
      prevPoint = picked.point;
      continue;
    }
    const fallback = pickFallbackPoiCandidate(
      fallbackCandidates,
      normalizedName,
      prevPoint,
    );
    if (fallback) {
      results.push({
        ...baseMeta,
        point: fallback.point,
        matchSource: "fallback-poi",
        matchedFeatureName: fallback.rawName,
        matchedLayerId: fallback.layerId,
        matchedCategory: fallback.category,
      });
      prevPoint = fallback.point;
      continue;
    }
    results.push({
      ...baseMeta,
      point: null,
      matchSource: "unresolved",
    });
  }
  return results;
}
function resolveFromLocation(location, transform, maxGeoDeltaDeg) {
  if (!location) return null;
  if (
    location.x !== undefined &&
    location.z !== undefined &&
    Number.isFinite(location.x) &&
    Number.isFinite(location.z) &&
    Math.abs(location.x) + Math.abs(location.z) > MIN_WORLD_COORD_SUM_M
  ) {
    const y =
      location.y !== undefined && Number.isFinite(location.y) ? location.y : 0;
    return {
      point: { x: location.x, y, z: location.z },
      source: "location-world",
    };
  }
  if (
    location.lon !== undefined &&
    location.lat !== undefined &&
    Number.isFinite(location.lon) &&
    Number.isFinite(location.lat) &&
    Math.abs(location.lon - transform.originLon) <= maxGeoDeltaDeg &&
    Math.abs(location.lat - transform.originLat) <= maxGeoDeltaDeg
  ) {
    return {
      point: geoToWorld({ lon: location.lon, lat: location.lat }, transform),
      source: "location-geo",
    };
  }
  return null;
}
function collectCandidates(layers, transform) {
  const busStopCandidates = [];
  const fallbackCandidates = [];
  for (const layer of layers) {
    const layerTransform = isPlanarWorldGeoJson(layer.collection)
      ? undefined
      : transform;
    for (const feature of layer.collection.features) {
      if (feature.geometry.type !== "Point") continue;
      const category = resolveFeatureCategory(
        feature.properties.category,
        layer.entry.category,
      );
      const rawName = extractStopCandidateName(feature.properties);
      if (!rawName) continue;
      const normalizedName = normalizeStopNameForMatch(rawName);
      if (!normalizedName) continue;
      const candidate = {
        layerId: layer.entry.id,
        category,
        rawName,
        normalizedName,
        roleTag: extractPoleRoleTag(rawName),
        point: toWorldPoint(feature.geometry.coordinates, layerTransform),
      };
      if (category === "bus-stop") {
        busStopCandidates.push(candidate);
      } else if (FALLBACK_POI_PRIORITY[category] !== undefined) {
        fallbackCandidates.push(candidate);
      }
    }
  }
  return { busStopCandidates, fallbackCandidates };
}
function pickBestStopCandidate(params) {
  const { candidates, isFirst, isLast, isMiddle, direction, prevPoint } =
    params;
  let best = candidates[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    const score = scorePoleCandidate({
      roleTag: cand.roleTag,
      isFirst,
      isLast,
      isMiddle,
      direction,
    });
    const dist = prevPoint
      ? Math.hypot(cand.point.x - prevPoint.x, cand.point.z - prevPoint.z)
      : Number.POSITIVE_INFINITY;
    if (
      score > bestScore ||
      (score === bestScore && prevPoint !== null && dist < bestDist)
    ) {
      best = cand;
      bestScore = score;
      bestDist = dist;
    }
  }
  return best;
}
function scorePoleCandidate(params) {
  const { roleTag, isFirst, isLast, isMiddle, direction } = params;
  let score = 0;
  if (isFirst) {
    if (roleTag === "発") score += 100;
    else if (roleTag === "終") score -= 40;
  } else if (isLast) {
    if (roleTag === "終") score += 100;
    else if (roleTag === "発") score -= 40;
  } else if (isMiddle && roleTag === "中") {
    score += 40;
  }
  if (direction === "outbound") {
    if (roleTag === "往") score += 80;
    else if (roleTag === "復") score -= 40;
  } else if (direction === "inbound") {
    if (roleTag === "復") score += 80;
    else if (roleTag === "往") score -= 40;
  }
  return score;
}
function pickFallbackPoiCandidate(candidates, normalizedName, prevPoint) {
  const exact = candidates.filter((c) => c.normalizedName === normalizedName);
  const pool =
    exact.length > 0
      ? exact
      : candidates.filter((c) =>
          matchesSuffixVariant(normalizedName, c.normalizedName),
        );
  if (pool.length === 0) return null;
  let best = pool[0];
  let bestPrio = FALLBACK_POI_PRIORITY[best.category] ?? 0;
  let bestDist = prevPoint
    ? Math.hypot(best.point.x - prevPoint.x, best.point.z - prevPoint.z)
    : Number.POSITIVE_INFINITY;
  for (let i = 1; i < pool.length; i += 1) {
    const cand = pool[i];
    const prio = FALLBACK_POI_PRIORITY[cand.category] ?? 0;
    const dist = prevPoint
      ? Math.hypot(cand.point.x - prevPoint.x, cand.point.z - prevPoint.z)
      : Number.POSITIVE_INFINITY;
    if (
      prio > bestPrio ||
      (prio === bestPrio && prevPoint !== null && dist < bestDist)
    ) {
      best = cand;
      bestPrio = prio;
      bestDist = dist;
    }
  }
  return best;
}
function matchesSuffixVariant(target, candidate) {
  if (!target || !candidate) return false;
  for (const suffix of OPTIONAL_STOP_SUFFIXES) {
    if (
      target === `${candidate}${suffix}` ||
      candidate === `${target}${suffix}`
    ) {
      return true;
    }
  }
  return false;
}
function extractPoleRoleTag(rawName) {
  const match = TRAILING_ROLE_PAREN_RE.exec(rawName.normalize("NFKC").trim());
  const tag = match?.[1];
  if (
    tag === "発" ||
    tag === "終" ||
    tag === "中" ||
    tag === "往" ||
    tag === "復"
  ) {
    return tag;
  }
  return null;
}
function extractStopCandidateName(props) {
  for (const key of ["BusStopName", "busStopName", "name"]) {
    const val = props[key];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}
function resolveFeatureCategory(raw, fallback) {
  if (
    raw === "bus-route" ||
    raw === "bus-stop" ||
    raw === "road" ||
    raw === "building" ||
    raw === "public" ||
    raw === "tourism" ||
    raw === "shop" ||
    raw === "landmark" ||
    raw === "custom"
  ) {
    return raw;
  }
  return fallback;
}
function toWorldPoint(pos, transform) {
  if (transform && Math.abs(pos[0]) <= 180 && Math.abs(pos[1]) <= 90) {
    return geoToWorld(
      { lon: pos[0], lat: pos[1], alt: pos[2] ?? 0 },
      transform,
    );
  }
  return { x: pos[0], y: pos[2] ?? 0, z: pos[1] };
}
