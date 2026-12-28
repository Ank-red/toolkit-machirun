import {
  extractNamedRouteEndpoints,
  resolveFeatureNearestRoadNodeId,
  resolveFeatureRouteAnchor,
} from "./cloudEndpoints.js";
import { CloudTelemetrySender } from "./cloudTelemetry.js";
import {
  computeGeoBoundsFromFeatures,
  convertWorldGeoJsonToCrs84,
  DEFAULT_WORLD_COORDINATE_TRANSFORM,
  isPlanarWorldGeoJson,
} from "./geo.js";
import {
  normalizeMapManifest,
  parseSafeGeoJson,
  resolveCategorySpec,
  resolveManifestAssetUrl,
  validateMapAssetUrl,
} from "./layers.js";
import { buildRoadGraphFromGeoJson } from "./routing.js";

export {
  CloudTelemetrySender,
  extractNamedRouteEndpoints,
  resolveFeatureNearestRoadNodeId,
  resolveFeatureRouteAnchor,
};
const DEFAULT_MAP_CENTER = Object.freeze({ lon: 0, lat: 0 });
const DEFAULT_MAP_ZOOM = 14.5;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ROAD_GRAPH_CATEGORIES = new Set(["road"]);
export function normalizeMapCatalog(raw, catalogUrl) {
  const parsed =
    typeof raw === "string"
      ? JSON.parse(raw, (key, value) => {
          if (DANGEROUS_KEYS.has(key)) {
            throw new Error(
              `カタログに許可されないキー "${key}" が含まれています。`,
            );
          }
          return value;
        })
      : raw;
  assertNoDangerousKeys(parsed);
  if (!isPlainRecord(parsed) || parsed.schemaVersion !== 1) {
    throw new Error("地図カタログの schemaVersion は 1 である必要があります。");
  }
  if (
    typeof parsed.generatedAt !== "string" ||
    parsed.generatedAt.trim().length === 0
  ) {
    throw new Error("地図カタログの generatedAt が不正です。");
  }
  if (
    typeof parsed.defaultWorldId !== "string" ||
    parsed.defaultWorldId.trim().length === 0
  ) {
    throw new Error("地図カタログの defaultWorldId が不正です。");
  }
  if (!Array.isArray(parsed.worlds) || parsed.worlds.length === 0) {
    throw new Error(
      "地図カタログの worlds は 1 件以上の配列である必要があります。",
    );
  }
  const seenIds = new Set();
  const worlds = parsed.worlds.map((item, idx) => {
    const entry = parseCatalogWorldEntry(item, idx, catalogUrl);
    if (seenIds.has(entry.id)) {
      throw new Error(
        `地図カタログに重複するワールド ID "${entry.id}" があります。`,
      );
    }
    seenIds.add(entry.id);
    return entry;
  });
  if (!seenIds.has(parsed.defaultWorldId)) {
    throw new Error(
      `地図カタログの defaultWorldId "${parsed.defaultWorldId}" が worlds 内に存在しません。`,
    );
  }
  return {
    schemaVersion: 1,
    generatedAt: parsed.generatedAt,
    defaultWorldId: parsed.defaultWorldId,
    worlds,
  };
}
export async function fetchCloudMapBundle(options = {}) {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw new Error("この実行環境では fetch API が利用できません。");
  }
  const cacheBuster =
    options.bustCache === true ? String(Date.now()) : undefined;
  const { catalog, world, targetManifestUrl } =
    await resolveBundleManifestTarget(options, fetchFn, cacheBuster);
  const rawManifest = await fetchJson({
    fetchFn,
    rawUrl: targetManifestUrl,
    signal: options.signal,
    cacheBuster,
  });
  const manifest = normalizeMapManifest(rawManifest, {
    manifestUrl: targetManifestUrl,
  });
  const versionToken =
    manifest.dataVersion?.trim() || manifest.generatedAt?.trim() || undefined;
  const coordinateTransform =
    manifest.coordinateTransform ??
    options.defaultCoordinateTransform ??
    DEFAULT_WORLD_COORDINATE_TRANSFORM;
  const layers = await fetchBundleLayers({
    manifest,
    coordinateTransform,
    fetchFn,
    signal: options.signal,
    cacheBuster,
    versionToken,
  });
  const roadGraph = await loadOrBuildBundleRoadGraph({
    manifest,
    layers,
    coordinateTransform,
    fetchFn,
    signal: options.signal,
    cacheBuster,
    versionToken,
  });
  const routeEndpoints = extractNamedRouteEndpoints(
    layers,
    roadGraph,
    coordinateTransform,
    options.maxSnapDistanceM,
  );
  const { center, zoom } = resolveBundleInitialViewport(
    world,
    manifest,
    layers,
  );
  return {
    catalog,
    world,
    manifest,
    coordinateTransform,
    layers,
    roadGraph,
    routeEndpoints,
    center,
    zoom,
  };
}
function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function assertNoDangerousKeys(value, seen = new WeakSet()) {
  if (typeof value !== "object" || value === null) return;
  if (seen.has(value))
    throw new Error("循環参照を含むデータは解析できません。");
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) assertNoDangerousKeys(item, seen);
    return;
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new Error(`許可されないキー "${key}" が検出されました。`);
    }
    assertNoDangerousKeys(value[key], seen);
  }
}
function parseCatalogWorldEntry(raw, idx, catalogUrl) {
  if (!isPlainRecord(raw)) {
    throw new Error(`worlds[${idx}] がオブジェクトではありません。`);
  }
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
    throw new Error(`worlds[${idx}].id が不正です。`);
  }
  if (typeof raw.name !== "string" || raw.name.trim().length === 0) {
    throw new Error(`worlds[${idx}].name が不正です。`);
  }
  if (typeof raw.manifestUrl !== "string") {
    throw new Error(`worlds[${idx}].manifestUrl が不正です。`);
  }
  const manifestUrl = resolveManifestAssetUrl(raw.manifestUrl, catalogUrl);
  if (!manifestUrl) {
    throw new Error(
      `worlds[${idx}].manifestUrl に許可されない URL があります。`,
    );
  }
  return {
    id: raw.id.trim(),
    name: raw.name.trim(),
    manifestUrl,
    ...(typeof raw.description === "string"
      ? { description: raw.description }
      : {}),
    ...(isValidGeoPoint(raw.defaultCenter)
      ? { defaultCenter: raw.defaultCenter }
      : {}),
    ...(typeof raw.defaultZoom === "number" && Number.isFinite(raw.defaultZoom)
      ? { defaultZoom: Math.max(0, Math.min(22, raw.defaultZoom)) }
      : {}),
    ...(isValidGeoBounds(raw.bounds) ? { bounds: raw.bounds } : {}),
    ...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
  };
}
function isValidGeoPoint(raw) {
  if (!isPlainRecord(raw)) return false;
  return (
    typeof raw.lon === "number" &&
    typeof raw.lat === "number" &&
    Number.isFinite(raw.lon) &&
    Number.isFinite(raw.lat) &&
    raw.lon >= -180 &&
    raw.lon <= 180 &&
    raw.lat >= -90 &&
    raw.lat <= 90
  );
}
function isValidGeoBounds(raw) {
  if (!isPlainRecord(raw)) return false;
  return (
    typeof raw.minLon === "number" &&
    typeof raw.minLat === "number" &&
    typeof raw.maxLon === "number" &&
    typeof raw.maxLat === "number" &&
    Number.isFinite(raw.minLon) &&
    Number.isFinite(raw.minLat) &&
    Number.isFinite(raw.maxLon) &&
    Number.isFinite(raw.maxLat) &&
    raw.minLon <= raw.maxLon &&
    raw.minLat <= raw.maxLat
  );
}
async function resolveBundleManifestTarget(options, fetchFn, cacheBuster) {
  if (options.manifestUrl) {
    const safeUrl = validateMapAssetUrl(options.manifestUrl);
    if (!safeUrl) {
      throw new Error("manifestUrl が許可されない URL 形式です。");
    }
    return { catalog: null, world: null, targetManifestUrl: safeUrl };
  }
  if (!options.catalogUrl) {
    throw new Error(
      "catalogUrl または manifestUrl のいずれかを指定してください。",
    );
  }
  const catalogUrl = validateMapAssetUrl(options.catalogUrl);
  if (!catalogUrl) {
    throw new Error("catalogUrl が許可されない URL 形式です。");
  }
  const rawCatalog = await fetchJson({
    fetchFn,
    rawUrl: catalogUrl,
    signal: options.signal,
    cacheBuster,
  });
  const catalog = normalizeMapCatalog(rawCatalog, catalogUrl);
  const targetWorldId = options.worldId ?? catalog.defaultWorldId;
  const world =
    catalog.worlds.find((entry) => entry.id === targetWorldId) ?? null;
  if (!world) {
    throw new Error(
      `指定されたワールド ID "${targetWorldId}" が見つかりません。`,
    );
  }
  return { catalog, world, targetManifestUrl: world.manifestUrl };
}
async function fetchBundleLayers(params) {
  const {
    manifest,
    coordinateTransform,
    fetchFn,
    signal,
    cacheBuster,
    versionToken,
  } = params;
  return Promise.all(
    manifest.layers.map(async (entry) => {
      const rawGeo = await fetchJson({
        fetchFn,
        rawUrl: entry.url,
        signal,
        cacheBuster,
        versionToken,
      });
      const parsed = parseSafeGeoJson(rawGeo);
      const collection = isPlanarWorldGeoJson(parsed)
        ? convertWorldGeoJsonToCrs84(parsed, coordinateTransform)
        : parsed;
      const visible =
        entry.defaultVisible ??
        resolveCategorySpec(entry.category).defaultVisible;
      return { entry, collection, visible };
    }),
  );
}
async function loadOrBuildBundleRoadGraph(params) {
  const {
    manifest,
    layers,
    coordinateTransform,
    fetchFn,
    signal,
    cacheBuster,
    versionToken,
  } = params;
  if (manifest.roadGraphUrl) {
    try {
      const rawGraph = await fetchJson({
        fetchFn,
        rawUrl: manifest.roadGraphUrl,
        signal,
        cacheBuster,
        versionToken,
      });
      return validateRoadGraph(rawGraph);
    } catch {}
  }
  const roadInputs = layers
    .filter((layer) => ROAD_GRAPH_CATEGORIES.has(layer.entry.category))
    .map((layer) => ({
      layerId: layer.entry.id,
      collection: layer.collection,
    }));
  return buildRoadGraphFromGeoJson(roadInputs, { coordinateTransform });
}
function resolveBundleInitialViewport(world, manifest, layers) {
  const bounds =
    world?.bounds ??
    manifest.bounds ??
    computeGeoBoundsFromFeatures(layers.map((layer) => layer.collection));
  const center =
    world?.defaultCenter ??
    (bounds
      ? {
          lon: (bounds.minLon + bounds.maxLon) * 0.5,
          lat: (bounds.minLat + bounds.maxLat) * 0.5,
        }
      : DEFAULT_MAP_CENTER);
  const zoom =
    world?.defaultZoom !== undefined && Number.isFinite(world.defaultZoom)
      ? Math.max(0, Math.min(22, world.defaultZoom))
      : DEFAULT_MAP_ZOOM;
  return { center, zoom };
}
function parseValidatedRoadNode(item) {
  if (
    !isPlainRecord(item) ||
    typeof item.id !== "string" ||
    item.id.length === 0 ||
    typeof item.x !== "number" ||
    typeof item.y !== "number" ||
    typeof item.z !== "number" ||
    !Number.isFinite(item.x) ||
    !Number.isFinite(item.y) ||
    !Number.isFinite(item.z)
  ) {
    throw new Error("道路グラフのノード定義が不正です。");
  }
  return {
    id: item.id,
    x: item.x,
    y: item.y,
    z: item.z,
    layerId: typeof item.layerId === "string" ? item.layerId : "road",
  };
}
function isUsableRoadEdgeRecord(item, nodeIds) {
  return (
    typeof item.from === "string" &&
    typeof item.to === "string" &&
    item.from !== item.to &&
    typeof item.lengthM === "number" &&
    Number.isFinite(item.lengthM) &&
    item.lengthM > 0 &&
    nodeIds.has(item.from) &&
    nodeIds.has(item.to)
  );
}
function validateRoadGraph(raw) {
  assertNoDangerousKeys(raw);
  if (!isPlainRecord(raw) || raw.schemaVersion !== 1) {
    throw new Error("道路グラフの schemaVersion は 1 である必要があります。");
  }
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) {
    throw new Error("道路グラフに nodes / edges 配列が存在しません。");
  }
  const nodes = [];
  const nodeIds = new Set();
  for (const item of raw.nodes) {
    const node = parseValidatedRoadNode(item);
    nodeIds.add(node.id);
    nodes.push(node);
  }
  const edges = [];
  for (const item of raw.edges) {
    if (!isPlainRecord(item) || typeof item.id !== "string") {
      throw new Error("道路グラフのエッジ定義が不正です。");
    }
    if (!isUsableRoadEdgeRecord(item, nodeIds)) {
      continue;
    }
    edges.push(sanitizeRoadEdge(item));
  }
  if (raw.edges.length > 0 && edges.length === 0) {
    throw new Error("道路グラフに有効なエッジが存在しません。");
  }
  return { schemaVersion: 1, nodes, edges };
}
function parseNonEmptyString(raw) {
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}
function parseFiniteMin(raw, min, inclusive) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return;
  return (inclusive ? raw >= min : raw > min) ? raw : undefined;
}
function parseRoadStructure(raw) {
  return raw === "surface" || raw === "bridge" || raw === "tunnel"
    ? raw
    : undefined;
}
function parseRoadClass(raw) {
  return raw === "arterial" ||
    raw === "street" ||
    raw === "footway" ||
    raw === "transit"
    ? raw
    : undefined;
}
function parseAllowedTravelModes(raw) {
  if (!Array.isArray(raw)) return;
  const modes = raw.filter(
    (m) => m === "driving" || m === "transit" || m === "walking",
  );
  return modes.length > 0 ? modes : undefined;
}
function resolveSanitizedTunnelFields(rawStructure, rawIsTunnel) {
  if (rawStructure === "tunnel" || rawIsTunnel === true) {
    return { structure: "tunnel", isTunnel: true };
  }
  return {
    ...(rawStructure ? { structure: rawStructure } : {}),
    ...(rawIsTunnel === false ? { isTunnel: false } : {}),
  };
}
function sanitizeRoadEdge(item) {
  const oneWay = typeof item.oneWay === "boolean" ? item.oneWay : undefined;
  const widthM = parseFiniteMin(item.widthM, 0, true);
  const name = parseNonEmptyString(item.name);
  const roadClass = parseRoadClass(item.roadClass);
  const allowedModes = parseAllowedTravelModes(item.allowedModes);
  const speedLimitKmh = parseFiniteMin(item.speedLimitKmh, 0, false);
  const supportCount = parseFiniteMin(item.supportCount, 0, true);
  const routeId = parseNonEmptyString(item.routeId);
  const routeColor = parseNonEmptyString(item.routeColor);
  const tunnelFields = resolveSanitizedTunnelFields(
    parseRoadStructure(item.structure),
    item.isTunnel,
  );
  const points = parseEdgePoints(item.points);
  return {
    id: item.id,
    from: item.from,
    to: item.to,
    lengthM: item.lengthM,
    layerId: typeof item.layerId === "string" ? item.layerId : "road",
    ...(oneWay !== undefined ? { oneWay } : {}),
    ...(widthM !== undefined ? { widthM } : {}),
    ...(name ? { name } : {}),
    ...(points ? { points } : {}),
    ...(roadClass ? { roadClass } : {}),
    ...(allowedModes ? { allowedModes } : {}),
    ...(speedLimitKmh !== undefined ? { speedLimitKmh } : {}),
    ...(supportCount !== undefined ? { supportCount } : {}),
    ...(routeId ? { routeId } : {}),
    ...(routeColor ? { routeColor } : {}),
    ...tunnelFields,
    ...(item.junction === "roundabout" ? { junction: "roundabout" } : {}),
  };
}
function parseEdgePoints(raw) {
  if (!Array.isArray(raw)) return;
  const pts = [];
  for (const pt of raw) {
    if (
      !isPlainRecord(pt) ||
      typeof pt.x !== "number" ||
      typeof pt.y !== "number" ||
      typeof pt.z !== "number" ||
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y) ||
      !Number.isFinite(pt.z)
    ) {
      return;
    }
    pts.push({ x: pt.x, y: pt.y, z: pt.z });
  }
  return pts.length >= 2 ? pts : undefined;
}
function appendQueryParam(rawUrl, key, value) {
  const hashIdx = rawUrl.indexOf("#");
  const base = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
  return `${base}${base.includes("?") ? "&" : "?"}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hash}`;
}
async function fetchJson(params) {
  const { fetchFn, rawUrl, signal, cacheBuster, versionToken } = params;
  let url = versionToken ? appendQueryParam(rawUrl, "v", versionToken) : rawUrl;
  if (cacheBuster) url = appendQueryParam(url, "_cb", cacheBuster);
  const init =
    signal || cacheBuster
      ? {
          ...(signal ? { signal } : {}),
          ...(cacheBuster ? { cache: "no-store" } : {}),
        }
      : undefined;
  const response = await fetchFn(url, init);
  if (!response.ok) {
    throw new Error(`リソース取得に失敗しました (${response.status}): ${url}`);
  }
  return await response.json();
}
