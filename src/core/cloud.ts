/**
 * クラウド地図カタログ・バンドル取得モジュール
 *
 * ブラウザ／Bun 両対応の純粋 TypeScript で構成し、外部依存を持たない。
 * テレメトリ送信器（`CloudTelemetrySender` 等）は `./cloudTelemetry.ts` から
 * 再エクスポートし、`@ankred/toolkit-machirun/cloud` の単一窓口を提供する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { CloudTelemetrySender } from "./cloudTelemetry.ts";
import {
  computeGeoBoundsFromFeatures,
  convertWorldGeoJsonToCrs84,
  DEFAULT_WORLD_COORDINATE_TRANSFORM,
  geoToWorld,
  isPlanarWorldGeoJson,
} from "./geo.ts";
import {
  isMapLayerCategory,
  normalizeMapManifest,
  parseSafeGeoJson,
  resolveCategorySpec,
  resolveManifestAssetUrl,
  validateMapAssetUrl,
} from "./layers.ts";
import { buildRoadGraphFromGeoJson } from "./routing.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type { CloudTelemetrySenderOptions } from "./cloudTelemetry.ts";
import type {
  GeoBounds,
  GeoPoint,
  GeoPosition,
  MapCatalogV1,
  MapCatalogWorldEntry,
  MapFeature,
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

export { CloudTelemetrySender };
export type { CloudTelemetrySenderOptions };

const DEFAULT_MAP_CENTER: GeoPoint = Object.freeze({ lon: 0, lat: 0 });
const DEFAULT_MAP_ZOOM = 14.5;
const DEFAULT_MAX_SNAP_DISTANCE_M = 200;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** 経路端点候補のカテゴリ優先度（大きいほど優先、未登録カテゴリは除外） */
const ENDPOINT_CATEGORY_PRIORITY: Partial<Record<MapLayerCategory, number>> = {
  "bus-stop": 5,
  public: 4,
  tourism: 3,
  landmark: 2,
  shop: 1,
  building: 0,
};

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
 * プロトタイプ汚染キー・重複ワールド ID・不正な `manifestUrl`・
 * 未存在の `defaultWorldId` を拒否する。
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

  const seenIds = new Set<string>();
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

/**
 * 名前付き地物を最寄り道路ノードへ対応付け、ID 一意の経路端点候補一覧を生成する
 *
 * カテゴリ優先度は `bus-stop` > `public` > `tourism` > `landmark` > `shop` とし、
 * 同一 `RoadNode.id` に複数地物が重なった場合は最も優先度が高く距離が近い名称を採用する。
 *
 * @param layers 走査対象の地図レイヤー一覧
 * @param roadGraph スナップ先の道路グラフ
 * @param transform 地理座標→ワールド座標変換パラメータ
 * @param maxSnapDistanceM 許容する最大水平距離（メートル、既定 `200`）
 * @returns `id`（= `RoadNode.id`）が一意な `RouteEndpointOption` 配列
 */
export function extractNamedRouteEndpoints(
  layers: readonly MapLayerSource[],
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM: number = DEFAULT_MAX_SNAP_DISTANCE_M,
): RouteEndpointOption[] {
  if (roadGraph.nodes.length === 0) return [];
  const limitM =
    Number.isFinite(maxSnapDistanceM) && maxSnapDistanceM > 0
      ? maxSnapDistanceM
      : DEFAULT_MAX_SNAP_DISTANCE_M;

  const bestByNodeId = new Map<
    string,
    {
      label: string;
      category: MapLayerCategory;
      priority: number;
      distM: number;
    }
  >();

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

/**
 * 指定地物の代表座標をワールド空間へ変換し、最寄りの道路ノード ID を返す
 *
 * @param feature 対象地物
 * @param roadGraph 探索対象の道路グラフ
 * @param transform 地理座標→ワールド座標変換パラメータ
 * @param maxSnapDistanceM 許容する最大水平距離（メートル、既定 `200`）
 * @returns 最寄り `RoadNode.id`（許容範囲内に存在しない場合は `null`）
 */
export function resolveFeatureNearestRoadNodeId(
  feature: MapFeature,
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM: number = DEFAULT_MAX_SNAP_DISTANCE_M,
): string | null {
  const limitM =
    Number.isFinite(maxSnapDistanceM) && maxSnapDistanceM > 0
      ? maxSnapDistanceM
      : DEFAULT_MAX_SNAP_DISTANCE_M;
  return (
    findNearestRoadNode(feature, roadGraph, transform, limitM)?.nodeId ?? null
  );
}

/**
 * クラウド地図カタログ／マニフェスト・全レイヤー・道路グラフを一括取得・正規化する
 *
 * 通常時は `manifest.dataVersion` または `manifest.generatedAt` を `v` クエリとして
 * 道路グラフ・各レイヤー URL に自動付与し、マニフェスト更新直後の古いキャッシュ参照を防ぐ。
 * `bustCache: true` 指定時は全リクエストに `cache: "no-store"` と `_cb` クエリを付与する
 * （カスタム HTTP ヘッダーは追加せず CORS プリフライトを増やさない）。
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
  const bustCache = options.bustCache === true;
  const cacheBuster = bustCache ? String(Date.now()) : undefined;

  let catalog: MapCatalogV1 | null = null;
  let world: MapCatalogWorldEntry | null = null;
  let targetManifestUrl: string;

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
    manifest.layers.map(async (entry): Promise<MapLayerSource> => {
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

  let roadGraph: RoadGraph | null = null;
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

function isValidGeoPoint(raw: unknown): raw is GeoPoint {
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

function isValidGeoBounds(raw: unknown): raw is GeoBounds {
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

function validateRoadGraph(raw: unknown): RoadGraph {
  assertNoDangerousKeys(raw);
  if (!isPlainRecord(raw) || raw.schemaVersion !== 1) {
    throw new Error("道路グラフの schemaVersion は 1 である必要があります。");
  }
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) {
    throw new Error("道路グラフに nodes / edges 配列が存在しません。");
  }
  const nodes: RoadNode[] = [];
  const nodeIds = new Set<string>();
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
  const edges: RoadEdge[] = [];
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

function sanitizeRoadEdge(item: Record<string, unknown>): RoadEdge {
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
        (m): m is TravelMode =>
          m === "driving" || m === "transit" || m === "walking",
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
    id: item.id as string,
    from: item.from as string,
    to: item.to as string,
    lengthM: item.lengthM as number,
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

function parseEdgePoints(raw: unknown): readonly WorldPoint[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pts: WorldPoint[] = [];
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
      return undefined;
    }
    pts.push({ x: pt.x, y: pt.y, z: pt.z });
  }
  return pts.length >= 2 ? pts : undefined;
}

function findNearestRoadNode(
  feature: MapFeature,
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM: number,
): { nodeId: string; distM: number } | null {
  const anchor = extractFeatureAnchorPosition(feature);
  if (!anchor) return null;
  const worldPt: WorldPoint =
    Math.abs(anchor[0]) > 180 || Math.abs(anchor[1]) > 90
      ? { x: anchor[0], y: anchor[2] ?? 0, z: anchor[1] }
      : geoToWorld(
          { lon: anchor[0], lat: anchor[1], alt: anchor[2] ?? 0 },
          transform,
        );

  let bestId: string | null = null;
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

function extractFeatureAnchorPosition(feature: MapFeature): GeoPosition | null {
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
        ring[0]![0] === ring[ring.length - 1]![0] &&
        ring[0]![1] === ring[ring.length - 1]![1]
          ? ring.length - 1
          : ring.length;
      let sumLon = 0;
      let sumLat = 0;
      let sumAlt = 0;
      let hasAlt = false;
      for (let i = 0; i < lastIdx; i += 1) {
        const pos = ring[i]!;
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

function appendQueryParam(rawUrl: string, key: string, value: string): string {
  const hashIdx = rawUrl.indexOf("#");
  const base = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const hash = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
  return `${base}${base.includes("?") ? "&" : "?"}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hash}`;
}

async function fetchJson(
  fetchFn: typeof fetch,
  rawUrl: string,
  signal?: AbortSignal,
  cacheBuster?: string,
  versionToken?: string,
): Promise<unknown> {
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
