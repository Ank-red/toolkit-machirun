/**
 * クラウド地図カタログ・バンドル取得モジュール
 *
 * ブラウザ／Bun 両対応の純粋 TypeScript で構成し、外部依存を持たない。 テレメトリ送信器（`CloudTelemetrySender`
 * 等）は `./cloudTelemetry.ts` から 再エクスポートし、`@ankred/toolkit-machirun/cloud`
 * の単一窓口を提供する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  extractNamedRouteEndpoints,
  resolveFeatureNearestRoadNodeId,
  resolveFeatureRouteAnchor,
} from "./cloudEndpoints.ts";
import type {
  ResolvedFeatureRouteAnchor,
  ResolveEndpointOptions,
} from "./cloudEndpoints.ts";
import {
  CloudTelemetrySender,
  DEFAULT_FLUSH_INTERVAL_MS,
  DEFAULT_FLUSH_THRESHOLD_COUNT,
  DEFAULT_PUBLIC_KEY_CACHE_TTL_MS,
} from "./cloudTelemetry.ts";
import type {
  CloudTelemetrySenderOptions,
  TelemetryFlushResult,
  TelemetryFlushStatus,
  TelemetryPostOptions,
} from "./cloudTelemetry.ts";
import {
  computeGeoBoundsFromFeatures,
  convertWorldGeoJsonToCrs84,
  DEFAULT_WORLD_COORDINATE_TRANSFORM,
  isPlanarWorldGeoJson,
} from "./geo.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import {
  normalizeMapManifest,
  parseSafeGeoJson,
  resolveCategorySpec,
  resolveManifestAssetUrl,
  validateMapAssetUrl,
} from "./layers.ts";
import { buildRoadGraphFromGeoJson } from "./routing.ts";
import type {
  GeoBounds,
  GeoPoint,
  MapCatalogV1,
  MapCatalogWorldEntry,
  MapLayerCategory,
  MapLayerSource,
  MapManifestV2,
  RoadEdge,
  RoadGraph,
  RoadNode,
  RoadStructure,
  RouteEndpointOption,
  TravelMode,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

export {
  CloudTelemetrySender,
  DEFAULT_FLUSH_INTERVAL_MS,
  DEFAULT_FLUSH_THRESHOLD_COUNT,
  DEFAULT_PUBLIC_KEY_CACHE_TTL_MS,
  extractNamedRouteEndpoints,
  resolveFeatureNearestRoadNodeId,
  resolveFeatureRouteAnchor,
};
export type {
  CloudTelemetrySenderOptions,
  ResolvedFeatureRouteAnchor,
  ResolveEndpointOptions,
  TelemetryFlushResult,
  TelemetryFlushStatus,
  TelemetryPostOptions,
};

const DEFAULT_MAP_CENTER: GeoPoint = Object.freeze({ lon: 0, lat: 0 });
const DEFAULT_MAP_ZOOM = 14.5;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** 自動道路グラフ構築の対象とするレイヤーカテゴリ集合（バス路線は別管理） */
const ROAD_GRAPH_CATEGORIES = new Set<MapLayerCategory>(["road"]);

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** `fetchCloudMapBundle` の取得設定オプション */
export interface FetchCloudMapOptions {
  /** クラウド地図カタログ URL（`manifestUrl` 未指定時は必須） */
  readonly catalogUrl?: string;
  /** マニフェスト URL を直接指定する場合に使用（`catalogUrl` 未指定時は必須） */
  readonly manifestUrl?: string;
  /** カタログから選択するワールド ID（既定 `catalog.defaultWorldId`） */
  readonly worldId?: string;
  /** 通信差し替え用 `fetch` 関数（テスト・カスタム認証用、既定 `globalThis.fetch`） */
  readonly fetchFn?: typeof fetch;
  /** リクエスト中断シグナル（省略可） */
  readonly signal?: AbortSignal;
  /** キャッシュを無視して最新データを再取得するか（`true` で `cache: "no-store"` と `_cb` クエリを付与） */
  readonly bustCache?: boolean;
  /** マニフェストに座標変換が含まれない場合の既定値 */
  readonly defaultCoordinateTransform?: WorldCoordinateTransform;
  /** スポット→最寄り道路ノードのスナップ許容距離（メートル、既定 `200`） */
  readonly maxSnapDistanceM?: number;
}

/** クラウドから一括読込・正規化済みの地図バンドル */
export interface CloudMapBundle {
  /** 取得元カタログ（`manifestUrl` 直接指定時は `null`） */
  readonly catalog: MapCatalogV1 | null;
  /** 選択されたワールド定義（`manifestUrl` 直接指定時は `null`） */
  readonly world: MapCatalogWorldEntry | null;
  /** 正規化済みマニフェスト v2 */
  readonly manifest: MapManifestV2;
  /** 適用されたワールド⇔CRS84 座標変換パラメータ */
  readonly coordinateTransform: WorldCoordinateTransform;
  /** CRS84 正規化済みレイヤー一覧 */
  readonly layers: readonly MapLayerSource[];
  /** 検証済みまたは自動構築済みの道路グラフ */
  readonly roadGraph: RoadGraph;
  /** 道路ノード ID が一意化された経路探索用スポット候補一覧 */
  readonly routeEndpoints: readonly RouteEndpointOption[];
  /** 初期表示の中心地理座標 */
  readonly center: GeoPoint;
  /** 初期表示のズームレベル（0 〜 22） */
  readonly zoom: number;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * クラウド地図カタログ JSON を Fail-Closed で検証・正規化する
 *
 * プロトタイプ汚染キー・重複ワールド ID・不正な `manifestUrl`・ 未存在の `defaultWorldId` を拒否する。
 *
 * @param raw カタログ JSON 文字列またはオブジェクト
 * @param catalogUrl 相対 `manifestUrl` 解決の基準 URL（省略可）
 * @returns 検証済みの `MapCatalogV1`
 */
export function normalizeMapCatalog(
  raw: unknown,
  catalogUrl?: string,
): MapCatalogV1 {
  const parsed: unknown =
    typeof raw === "string"
      ? JSON.parse(raw, (key, value: unknown) => {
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

  const seenIds = new Set<string>();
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

/**
 * クラウド地図カタログ／マニフェスト・全レイヤー・道路グラフを一括取得・正規化する
 *
 * 通常時は `manifest.dataVersion` または `manifest.generatedAt` を `v` クエリとして
 * 道路グラフ・各レイヤー URL に自動付与し、マニフェスト更新直後の古いキャッシュ参照を防ぐ。 `bustCache: true` 指定時は全リクエストに
 * `cache: "no-store"` と `_cb` クエリを付与する （カスタム HTTP ヘッダーは追加せず CORS プリフライトを増やさない）。
 * `roadGraphUrl` が未設定または取得・検証に失敗した場合は、`road` レイヤーから道路グラフを自動構築する。
 *
 * @param options 取得先 URL・対象ワールド・`fetch` 差し替え等のオプション
 * @returns 地図描画・経路探索にそのまま利用できる `CloudMapBundle`
 */
export async function fetchCloudMapBundle(
  options: FetchCloudMapOptions = {},
): Promise<CloudMapBundle> {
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

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNoDangerousKeys(value: unknown, seen = new WeakSet()): void {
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
    assertNoDangerousKeys((value as Record<string, unknown>)[key], seen);
  }
}

function parseCatalogWorldEntry(
  raw: unknown,
  idx: number,
  catalogUrl?: string,
): MapCatalogWorldEntry {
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

function isValidGeoPoint(raw: unknown): raw is GeoPoint {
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

function isValidGeoBounds(raw: unknown): raw is GeoBounds {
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

async function resolveBundleManifestTarget(
  options: FetchCloudMapOptions,
  fetchFn: typeof fetch,
  cacheBuster: string | undefined,
): Promise<{
  readonly catalog: MapCatalogV1 | null;
  readonly world: MapCatalogWorldEntry | null;
  readonly targetManifestUrl: string;
}> {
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

interface BundleLayerFetchParams {
  readonly manifest: MapManifestV2;
  readonly coordinateTransform: WorldCoordinateTransform;
  readonly fetchFn: typeof fetch;
  readonly signal: AbortSignal | undefined;
  readonly cacheBuster: string | undefined;
  readonly versionToken: string | undefined;
}

async function fetchBundleLayers(
  params: BundleLayerFetchParams,
): Promise<MapLayerSource[]> {
  const {
    manifest,
    coordinateTransform,
    fetchFn,
    signal,
    cacheBuster,
    versionToken,
  } = params;
  return Promise.all(
    manifest.layers.map(async (entry): Promise<MapLayerSource> => {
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

async function loadOrBuildBundleRoadGraph(
  params: BundleLayerFetchParams & {
    readonly layers: readonly MapLayerSource[];
  },
): Promise<RoadGraph> {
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
    } catch {
      // 事前計算グラフ取得・検証失敗時は GeoJSON レイヤーからの自動構築へフォールバック
    }
  }
  const roadInputs = layers
    .filter((layer) => ROAD_GRAPH_CATEGORIES.has(layer.entry.category))
    .map((layer) => ({
      layerId: layer.entry.id,
      collection: layer.collection,
    }));
  return buildRoadGraphFromGeoJson(roadInputs, { coordinateTransform });
}

function resolveBundleInitialViewport(
  world: MapCatalogWorldEntry | null,
  manifest: MapManifestV2,
  layers: readonly MapLayerSource[],
): { readonly center: GeoPoint; readonly zoom: number } {
  const bounds =
    world?.bounds ??
    manifest.bounds ??
    computeGeoBoundsFromFeatures(layers.map((layer) => layer.collection));
  const center: GeoPoint =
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

function parseValidatedRoadNode(item: unknown): RoadNode {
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

function isUsableRoadEdgeRecord(
  item: Record<string, unknown>,
  nodeIds: ReadonlySet<string>,
): boolean {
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

function validateRoadGraph(raw: unknown): RoadGraph {
  assertNoDangerousKeys(raw);
  if (!isPlainRecord(raw) || raw["schemaVersion"] !== 1) {
    throw new Error("道路グラフの schemaVersion は 1 である必要があります。");
  }
  const rawNodes = raw["nodes"];
  const rawEdges = raw["edges"];
  if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges)) {
    throw new Error("道路グラフに nodes / edges 配列が存在しません。");
  }
  const nodes: RoadNode[] = [];
  const nodeIds = new Set<string>();
  for (const item of rawNodes) {
    const node = parseValidatedRoadNode(item);
    nodeIds.add(node.id);
    nodes.push(node);
  }
  const edges: RoadEdge[] = [];
  for (const item of rawEdges) {
    if (!isPlainRecord(item) || typeof item["id"] !== "string") {
      throw new Error("道路グラフのエッジ定義が不正です。");
    }
    // 単発の縮退・欠損参照エッジは全体破棄せず個別除外する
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

function parseNonEmptyString(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function parseFiniteMin(
  raw: unknown,
  min: number,
  inclusive: boolean,
): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return (inclusive ? raw >= min : raw > min) ? raw : undefined;
}

function parseRoadStructure(raw: unknown): RoadStructure | undefined {
  return raw === "surface" || raw === "bridge" || raw === "tunnel"
    ? raw
    : undefined;
}

function parseRoadClass(raw: unknown): RoadEdge["roadClass"] {
  return raw === "arterial" ||
    raw === "street" ||
    raw === "footway" ||
    raw === "transit"
    ? raw
    : undefined;
}

function parseAllowedTravelModes(
  raw: unknown,
): readonly TravelMode[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const modes = raw.filter(
    (m): m is TravelMode =>
      m === "driving" || m === "transit" || m === "walking",
  );
  return modes.length > 0 ? modes : undefined;
}

function resolveSanitizedTunnelFields(
  rawStructure: RoadStructure | undefined,
  rawIsTunnel: unknown,
): {
  readonly structure?: RoadStructure;
  readonly isTunnel?: boolean;
} {
  if (rawStructure === "tunnel" || rawIsTunnel === true) {
    return { structure: "tunnel", isTunnel: true };
  }
  return {
    ...(rawStructure ? { structure: rawStructure } : {}),
    ...(rawIsTunnel === false ? { isTunnel: false } : {}),
  };
}

function sanitizeRoadEdge(item: Record<string, unknown>): RoadEdge {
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
    id: item["id"] as string,
    from: item["from"] as string,
    to: item["to"] as string,
    lengthM: item["lengthM"] as number,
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
    ...(item["junction"] === "roundabout"
      ? { junction: "roundabout" as const }
      : {}),
  };
}

function parseEdgePoints(raw: unknown): readonly WorldPoint[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pts: WorldPoint[] = [];
  for (const pt of raw) {
    if (!isPlainRecord(pt)) {
      return undefined;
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
      return undefined;
    }
    pts.push({ x, y, z });
  }
  return pts.length >= 2 ? pts : undefined;
}

function appendQueryParam(rawUrl: string, key: string, value: string): string {
  const hashIdx = rawUrl.indexOf("#");
  const base = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
  return `${base}${base.includes("?") ? "&" : "?"}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hash}`;
}

interface FetchJsonParams {
  readonly fetchFn: typeof fetch;
  readonly rawUrl: string;
  readonly signal?: AbortSignal;
  readonly cacheBuster?: string;
  readonly versionToken?: string;
}

async function fetchJson(params: FetchJsonParams): Promise<unknown> {
  const { fetchFn, rawUrl, signal, cacheBuster, versionToken } = params;
  let url = versionToken ? appendQueryParam(rawUrl, "v", versionToken) : rawUrl;
  if (cacheBuster) url = appendQueryParam(url, "_cb", cacheBuster);
  const init: RequestInit | undefined =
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
  return (await response.json()) as unknown;
}
