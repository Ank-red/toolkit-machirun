import { CloudTelemetrySender } from "./cloudTelemetry.js";
import {
  computeGeoBoundsFromFeatures,
  convertWorldGeoJsonToCrs84,
  DEFAULT_WORLD_COORDINATE_TRANSFORM,
  geoToWorld,
  isPlanarWorldGeoJson,
} from "./geo.js";
import {
  isMapLayerCategory,
  normalizeMapManifest,
  parseSafeGeoJson,
  resolveCategorySpec,
  resolveManifestAssetUrl,
  validateMapAssetUrl,
} from "./layers.js";
import { buildRoadGraphFromGeoJson } from "./routing.js";

export { CloudTelemetrySender };
const DEFAULT_MAP_CENTER = Object.freeze({ lon: 0, lat: 0 });
const DEFAULT_MAP_ZOOM = 14.5;
const DEFAULT_MAX_SNAP_DISTANCE_M = 200;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ENDPOINT_CATEGORY_PRIORITY = {
  "bus-stop": 5,
  public: 4,
  tourism: 3,
  landmark: 2,
  shop: 1,
  building: 0,
};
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
export function extractNamedRouteEndpoints(
  layers,
  roadGraph,
  transform,
  maxSnapDistanceM = DEFAULT_MAX_SNAP_DISTANCE_M,
) {
  if (roadGraph.nodes.length === 0) return [];
  const limitM =
    Number.isFinite(maxSnapDistanceM) && maxSnapDistanceM > 0
      ? maxSnapDistanceM
      : DEFAULT_MAX_SNAP_DISTANCE_M;
  const bestByNodeId = new Map();
  for (const layer of layers) {
    for (const feature of layer.collection.features) {
      const rawName = feature.properties.name;
      if (typeof rawName !== "string") continue;
      const label = rawName.trim();
      if (label.length === 0) continue;
      const category = isMapLayerCategory(feature.properties.category)
        ? feature.properties.category
        : layer.entry.category;
      const priority = ENDPOINT_CATEGORY_PRIORITY[category];
      if (priority === undefined) continue;
      const nearest = findNearestRoadNode(
        feature,
        roadGraph,
        transform,
        limitM,
      );
      if (!nearest) continue;
      const current = bestByNodeId.get(nearest.nodeId);
      if (
        !current ||
        priority > current.priority ||
        (priority === current.priority && nearest.distM < current.distM) ||
        (priority === current.priority &&
          nearest.distM === current.distM &&
          label.localeCompare(current.label, "ja") < 0)
      ) {
        bestByNodeId.set(nearest.nodeId, {
          label,
          category,
          priority,
          distM: nearest.distM,
        });
      }
    }
  }
  return [...bestByNodeId.entries()]
    .sort((a, b) =>
      b[1].priority !== a[1].priority
        ? b[1].priority - a[1].priority
        : a[1].label.localeCompare(b[1].label, "ja"),
    )
    .map(([id, meta]) => ({ id, label: meta.label, category: meta.category }));
}
export function resolveFeatureNearestRoadNodeId(
  feature,
  roadGraph,
  transform,
  maxSnapDistanceM = DEFAULT_MAX_SNAP_DISTANCE_M,
) {
  const limitM =
    Number.isFinite(maxSnapDistanceM) && maxSnapDistanceM > 0
      ? maxSnapDistanceM
      : DEFAULT_MAX_SNAP_DISTANCE_M;
  return (
    findNearestRoadNode(feature, roadGraph, transform, limitM)?.nodeId ?? null
  );
}
export async function fetchCloudMapBundle(options = {}) {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw new Error("この実行環境では fetch API が利用できません。");
  }
  const bustCache = options.bustCache === true;
  const cacheBuster = bustCache ? String(Date.now()) : undefined;
  let catalog = null;
  let world = null;
  let targetManifestUrl;
  if (options.manifestUrl) {
    const safeUrl = validateMapAssetUrl(options.manifestUrl);
    if (!safeUrl) {
      throw new Error("manifestUrl が許可されない URL 形式です。");
    }
    targetManifestUrl = safeUrl;
  } else if (options.catalogUrl) {
    const catalogUrl = validateMapAssetUrl(options.catalogUrl);
    if (!catalogUrl) {
      throw new Error("catalogUrl が許可されない URL 形式です。");
    }
    const rawCatalog = await fetchJson(
      fetchFn,
      catalogUrl,
      options.signal,
      cacheBuster,
    );
    catalog = normalizeMapCatalog(rawCatalog, catalogUrl);
    const targetWorldId = options.worldId ?? catalog.defaultWorldId;
    world = catalog.worlds.find((entry) => entry.id === targetWorldId) ?? null;
    if (!world) {
      throw new Error(
        `指定されたワールド ID "${targetWorldId}" が見つかりません。`,
      );
    }
    targetManifestUrl = world.manifestUrl;
  } else {
    throw new Error(
      "catalogUrl または manifestUrl のいずれかを指定してください。",
    );
  }
  const rawManifest = await fetchJson(
    fetchFn,
    targetManifestUrl,
    options.signal,
    cacheBuster,
  );
  const manifest = normalizeMapManifest(rawManifest, {
    manifestUrl: targetManifestUrl,
  });
  const versionToken =
    manifest.dataVersion?.trim() || manifest.generatedAt?.trim() || undefined;
  const coordinateTransform =
    manifest.coordinateTransform ??
    options.defaultCoordinateTransform ??
    DEFAULT_WORLD_COORDINATE_TRANSFORM;
  const layers = await Promise.all(
    manifest.layers.map(async (entry) => {
      const rawGeo = await fetchJson(
        fetchFn,
        entry.url,
        options.signal,
        cacheBuster,
        versionToken,
      );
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
  let roadGraph = null;
  if (manifest.roadGraphUrl) {
    try {
      const rawGraph = await fetchJson(
        fetchFn,
        manifest.roadGraphUrl,
        options.signal,
        cacheBuster,
        versionToken,
      );
      roadGraph = validateRoadGraph(rawGraph);
    } catch {
      roadGraph = null;
    }
  }
  if (!roadGraph) {
    const roadInputs = layers
      .filter((layer) => ROAD_GRAPH_CATEGORIES.has(layer.entry.category))
      .map((layer) => ({
        layerId: layer.entry.id,
        collection: layer.collection,
      }));
    roadGraph = buildRoadGraphFromGeoJson(roadInputs, { coordinateTransform });
  }
  const routeEndpoints = extractNamedRouteEndpoints(
    layers,
    roadGraph,
    coordinateTransform,
    options.maxSnapDistanceM,
  );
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
    nodeIds.add(item.id);
    nodes.push({
      id: item.id,
      x: item.x,
      y: item.y,
      z: item.z,
      layerId: typeof item.layerId === "string" ? item.layerId : "road",
    });
  }
  const edges = [];
  for (const item of raw.edges) {
    if (
      !isPlainRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.from !== "string" ||
      typeof item.to !== "string" ||
      typeof item.lengthM !== "number" ||
      !Number.isFinite(item.lengthM) ||
      item.lengthM <= 0 ||
      !nodeIds.has(item.from) ||
      !nodeIds.has(item.to)
    ) {
      throw new Error("道路グラフのエッジ定義が不正です。");
    }
    edges.push(sanitizeRoadEdge(item));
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
function sanitizeRoadEdge(item) {
  const oneWay = typeof item.oneWay === "boolean" ? item.oneWay : undefined;
  const widthM = parseFiniteMin(item.widthM, 0, true);
  const name = parseNonEmptyString(item.name);
  const roadClass =
    item.roadClass === "arterial" ||
    item.roadClass === "street" ||
    item.roadClass === "footway" ||
    item.roadClass === "transit"
      ? item.roadClass
      : undefined;
  const allowedModes = Array.isArray(item.allowedModes)
    ? item.allowedModes.filter(
        (m) => m === "driving" || m === "transit" || m === "walking",
      )
    : undefined;
  const speedLimitKmh = parseFiniteMin(item.speedLimitKmh, 0, false);
  const supportCount = parseFiniteMin(item.supportCount, 0, true);
  const routeId = parseNonEmptyString(item.routeId);
  const routeColor = parseNonEmptyString(item.routeColor);
  const structure = parseRoadStructure(item.structure);
  const isTunnel =
    typeof item.isTunnel === "boolean" ? item.isTunnel : undefined;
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
    ...(allowedModes && allowedModes.length > 0 ? { allowedModes } : {}),
    ...(speedLimitKmh !== undefined ? { speedLimitKmh } : {}),
    ...(supportCount !== undefined ? { supportCount } : {}),
    ...(routeId ? { routeId } : {}),
    ...(routeColor ? { routeColor } : {}),
    ...(structure ? { structure } : {}),
    ...(isTunnel !== undefined ? { isTunnel } : {}),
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
function findNearestRoadNode(feature, roadGraph, transform, maxSnapDistanceM) {
  const anchor = extractFeatureAnchorPosition(feature);
  if (!anchor) return null;
  const worldPt =
    Math.abs(anchor[0]) > 180 || Math.abs(anchor[1]) > 90
      ? { x: anchor[0], y: anchor[2] ?? 0, z: anchor[1] }
      : geoToWorld(
          { lon: anchor[0], lat: anchor[1], alt: anchor[2] ?? 0 },
          transform,
        );
  let bestId = null;
  let bestDist = maxSnapDistanceM;
  for (const node of roadGraph.nodes) {
    const dist = Math.hypot(node.x - worldPt.x, node.z - worldPt.z);
    if (dist <= bestDist) {
      bestDist = dist;
      bestId = node.id;
    }
  }
  return bestId !== null ? { nodeId: bestId, distM: bestDist } : null;
}
function extractFeatureAnchorPosition(feature) {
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
      const line = geometry.coordinates.find((l) => l.length > 0);
      return line ? (line[Math.floor(line.length / 2)] ?? null) : null;
    }
    case "Polygon": {
      const ring = geometry.coordinates[0];
      if (!ring || ring.length === 0) return null;
      const lastIdx =
        ring.length > 1 &&
        ring[0][0] === ring[ring.length - 1][0] &&
        ring[0][1] === ring[ring.length - 1][1]
          ? ring.length - 1
          : ring.length;
      let sumLon = 0;
      let sumLat = 0;
      let sumAlt = 0;
      let hasAlt = false;
      for (let i = 0; i < lastIdx; i += 1) {
        const pos = ring[i];
        sumLon += pos[0];
        sumLat += pos[1];
        if (pos[2] !== undefined) {
          sumAlt += pos[2];
          hasAlt = true;
        }
      }
      const count = Math.max(1, lastIdx);
      return hasAlt
        ? [sumLon / count, sumLat / count, sumAlt / count]
        : [sumLon / count, sumLat / count];
    }
  }
}
function appendQueryParam(rawUrl, key, value) {
  const hashIdx = rawUrl.indexOf("#");
  const base = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
  return `${base}${base.includes("?") ? "&" : "?"}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hash}`;
}
async function fetchJson(fetchFn, rawUrl, signal, cacheBuster, versionToken) {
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
