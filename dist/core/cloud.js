import {
  extractNamedRouteEndpoints,
  resolveFeatureNearestRoadNodeId,
  resolveFeatureRouteAnchor,
} from "./cloudEndpoints.js";
import {
  CloudTelemetrySender,
  DEFAULT_FLUSH_INTERVAL_MS,
  DEFAULT_FLUSH_THRESHOLD_COUNT,
  DEFAULT_PUBLIC_KEY_CACHE_TTL_MS,
} from "./cloudTelemetry.js";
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
  DEFAULT_FLUSH_INTERVAL_MS,
  DEFAULT_FLUSH_THRESHOLD_COUNT,
  DEFAULT_PUBLIC_KEY_CACHE_TTL_MS,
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
  if (!isPlainRecord(parsed) || parsed["schemaVersion"] !== 1) {
    throw new Error("地図カタログの schemaVersion は 1 である必要があります。");
  }
  const generatedAt = parsed["generatedAt"];
  if (typeof generatedAt !== "string" || generatedAt.trim().length === 0) {
    throw new Error("地図カタログの generatedAt が不正です。");
  }
  const defaultWorldId = parsed["defaultWorldId"];
  if (
    typeof defaultWorldId !== "string" ||
    defaultWorldId.trim().length === 0
  ) {
    throw new Error("地図カタログの defaultWorldId が不正です。");
  }
  const rawWorlds = parsed["worlds"];
  if (!Array.isArray(rawWorlds) || rawWorlds.length === 0) {
    throw new Error(
      "地図カタログの worlds は 1 件以上の配列である必要があります。",
    );
  }
  const seenIds = new Set();
  const worlds = rawWorlds.map((item, idx) => {
    const entry = parseCatalogWorldEntry(item, idx, catalogUrl);
    if (seenIds.has(entry.id)) {
      throw new Error(
        `地図カタログに重複するワールド ID "${entry.id}" があります。`,
      );
    }
    seenIds.add(entry.id);
    return entry;
  });
  if (!seenIds.has(defaultWorldId)) {
    throw new Error(
      `地図カタログの defaultWorldId "${defaultWorldId}" が worlds 内に存在しません。`,
    );
  }
  return {
    schemaVersion: 1,
    generatedAt,
    defaultWorldId,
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
  const rawId = raw["id"];
  if (typeof rawId !== "string" || rawId.trim().length === 0) {
    throw new Error(`worlds[${idx}].id が不正です。`);
  }
  const rawName = raw["name"];
  if (typeof rawName !== "string" || rawName.trim().length === 0) {
    throw new Error(`worlds[${idx}].name が不正です。`);
  }
  const rawManifestUrl = raw["manifestUrl"];
  if (typeof rawManifestUrl !== "string") {
    throw new Error(`worlds[${idx}].manifestUrl が不正です。`);
  }
  const manifestUrl = resolveManifestAssetUrl(rawManifestUrl, catalogUrl);
  if (!manifestUrl) {
    throw new Error(
      `worlds[${idx}].manifestUrl に許可されない URL があります。`,
    );
  }
  const rawDescription = raw["description"];
  const rawDefaultCenter = raw["defaultCenter"];
  const rawDefaultZoom = raw["defaultZoom"];
  const rawBounds = raw["bounds"];
  const rawUpdatedAt = raw["updatedAt"];
  return {
    id: rawId.trim(),
    name: rawName.trim(),
    manifestUrl,
    ...(typeof rawDescription === "string"
      ? { description: rawDescription }
      : {}),
    ...(isValidGeoPoint(rawDefaultCenter)
      ? { defaultCenter: rawDefaultCenter }
      : {}),
    ...(typeof rawDefaultZoom === "number" && Number.isFinite(rawDefaultZoom)
      ? { defaultZoom: Math.max(0, Math.min(22, rawDefaultZoom)) }
      : {}),
    ...(isValidGeoBounds(rawBounds) ? { bounds: rawBounds } : {}),
    ...(typeof rawUpdatedAt === "string" ? { updatedAt: rawUpdatedAt } : {}),
  };
}
function isValidGeoPoint(raw) {
  if (!isPlainRecord(raw)) return false;
  const lon = raw["lon"];
  const lat = raw["lat"];
  return (
    typeof lon === "number" &&
    typeof lat === "number" &&
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}
function isValidGeoBounds(raw) {
  if (!isPlainRecord(raw)) return false;
  const minLon = raw["minLon"];
  const minLat = raw["minLat"];
  const maxLon = raw["maxLon"];
  const maxLat = raw["maxLat"];
  return (
    typeof minLon === "number" &&
    typeof minLat === "number" &&
    typeof maxLon === "number" &&
    typeof maxLat === "number" &&
    Number.isFinite(minLon) &&
    Number.isFinite(minLat) &&
    Number.isFinite(maxLon) &&
    Number.isFinite(maxLat) &&
    minLon <= maxLon &&
    minLat <= maxLat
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
  if (!isPlainRecord(item)) {
    throw new Error("道路グラフのノード定義が不正です。");
  }
  const id = item["id"];
  const x = item["x"];
  const y = item["y"];
  const z = item["z"];
  const rawLayerId = item["layerId"];
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof z !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    throw new Error("道路グラフのノード定義が不正です。");
  }
  return {
    id,
    x,
    y,
    z,
    layerId: typeof rawLayerId === "string" ? rawLayerId : "road",
  };
}
function isUsableRoadEdgeRecord(item, nodeIds) {
  const from = item["from"];
  const to = item["to"];
  const lengthM = item["lengthM"];
  return (
    typeof from === "string" &&
    typeof to === "string" &&
    from !== to &&
    typeof lengthM === "number" &&
    Number.isFinite(lengthM) &&
    lengthM > 0 &&
    nodeIds.has(from) &&
    nodeIds.has(to)
  );
}
function validateRoadGraph(raw) {
  assertNoDangerousKeys(raw);
  if (!isPlainRecord(raw) || raw["schemaVersion"] !== 1) {
    throw new Error("道路グラフの schemaVersion は 1 である必要があります。");
  }
  const rawNodes = raw["nodes"];
  const rawEdges = raw["edges"];
  if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges)) {
    throw new Error("道路グラフに nodes / edges 配列が存在しません。");
  }
  const nodes = [];
  const nodeIds = new Set();
  for (const item of rawNodes) {
    const node = parseValidatedRoadNode(item);
    nodeIds.add(node.id);
    nodes.push(node);
  }
  const edges = [];
  for (const item of rawEdges) {
    if (!isPlainRecord(item) || typeof item["id"] !== "string") {
      throw new Error("道路グラフのエッジ定義が不正です。");
    }
    if (!isUsableRoadEdgeRecord(item, nodeIds)) {
      continue;
    }
    edges.push(sanitizeRoadEdge(item));
  }
  if (rawEdges.length > 0 && edges.length === 0) {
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
  const rawOneWay = item["oneWay"];
  const oneWay = typeof rawOneWay === "boolean" ? rawOneWay : undefined;
  const widthM = parseFiniteMin(item["widthM"], 0, true);
  const name = parseNonEmptyString(item["name"]);
  const roadClass = parseRoadClass(item["roadClass"]);
  const allowedModes = parseAllowedTravelModes(item["allowedModes"]);
  const speedLimitKmh = parseFiniteMin(item["speedLimitKmh"], 0, false);
  const supportCount = parseFiniteMin(item["supportCount"], 0, true);
  const routeId = parseNonEmptyString(item["routeId"]);
  const routeColor = parseNonEmptyString(item["routeColor"]);
  const tunnelFields = resolveSanitizedTunnelFields(
    parseRoadStructure(item["structure"]),
    item["isTunnel"],
  );
  const points = parseEdgePoints(item["points"]);
  const rawLayerId = item["layerId"];
  return {
    id: item["id"],
    from: item["from"],
    to: item["to"],
    lengthM: item["lengthM"],
    layerId: typeof rawLayerId === "string" ? rawLayerId : "road",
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
    ...(item["junction"] === "roundabout" ? { junction: "roundabout" } : {}),
  };
}
function parseEdgePoints(raw) {
  if (!Array.isArray(raw)) return;
  const pts = [];
  for (const pt of raw) {
    if (!isPlainRecord(pt)) {
      return;
    }
    const x = pt["x"];
    const y = pt["y"];
    const z = pt["z"];
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof z !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      return;
    }
    pts.push({ x, y, z });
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
