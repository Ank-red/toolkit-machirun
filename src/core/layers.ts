/**
 * 地図レイヤー・マニフェスト正規化・安全な GeoJSON 検証モジュール
 *
 * プロトタイプ汚染キーや危険なアセット URL を入り口で遮断し、
 * v1 / v2 マニフェストを統一された `MapManifestV2` へ正規化する。
 */

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  CategoryVisualSpec,
  GeoBounds,
  GeoPosition,
  LegacyMapLayerEntry,
  MapFeature,
  MapFeatureCollection,
  MapFeatureProperties,
  MapGeometry,
  MapLayerCategory,
  MapLayerManifestEntry,
  MapManifestV2,
  MapTileManifestEntry,
  WorldCoordinateTransform,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** プロトタイプ汚染防止のために拒否する危険なオブジェクトキー */
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** `data:image/` で許可する安全な非スクリプト系ラスター画像 MIME */
const SAFE_DATA_IMAGE_PATTERN =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,[A-Za-z0-9+/=]+$/i;

/** 制御文字検出パターン */
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

/** 既定の安全上限地物数 */
export const DEFAULT_MAX_FEATURES = 50_000;

/** 既定のカテゴリ描画仕様レジストリ */
export const MAP_CATEGORY_SPECS: Record<MapLayerCategory, CategoryVisualSpec> =
  {
    "bus-route": {
      category: "bus-route",
      label: "路線",
      icon: "route",
      defaultColor: "#1565c0",
      lineWidth: 4,
      pointRadius: 5,
      zIndex: 40,
      defaultVisible: true,
    },
    "bus-stop": {
      category: "bus-stop",
      label: "停留所",
      icon: "directions_bus",
      defaultColor: "#0277bd",
      lineWidth: 2,
      pointRadius: 6,
      zIndex: 80,
      defaultVisible: true,
    },
    road: {
      category: "road",
      label: "道路",
      icon: "add_road",
      defaultColor: "#607d8b",
      lineWidth: 3,
      pointRadius: 4,
      zIndex: 20,
      defaultVisible: true,
    },
    public: {
      category: "public",
      label: "公共施設",
      icon: "account_balance",
      defaultColor: "#2e7d32",
      lineWidth: 2,
      pointRadius: 6,
      zIndex: 60,
      defaultVisible: true,
    },
    tourism: {
      category: "tourism",
      label: "観光スポット",
      icon: "attractions",
      defaultColor: "#ef6c00",
      lineWidth: 2,
      pointRadius: 6,
      zIndex: 65,
      defaultVisible: true,
    },
    shop: {
      category: "shop",
      label: "店舗",
      icon: "storefront",
      defaultColor: "#ad1457",
      lineWidth: 2,
      pointRadius: 5,
      zIndex: 55,
      defaultVisible: true,
    },
    landmark: {
      category: "landmark",
      label: "ランドマーク",
      icon: "location_on",
      defaultColor: "#6a1b9a",
      lineWidth: 2,
      pointRadius: 7,
      zIndex: 75,
      defaultVisible: true,
    },
    custom: {
      category: "custom",
      label: "その他",
      icon: "layers",
      defaultColor: "#455a64",
      lineWidth: 2.5,
      pointRadius: 5,
      zIndex: 30,
      defaultVisible: true,
    },
  };

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** GeoJSON 安全パースのオプション */
export interface ParseGeoJsonOptions {
  /** 許容する最大地物数（既定 `50_000`） */
  readonly maxFeatures?: number;
  /** 座標の経緯度範囲チェックを行うか（ワールド平面座標を使う場合は `false`、既定 `false`） */
  readonly enforceLonLatBounds?: boolean;
}

/** マニフェスト正規化のオプション */
export interface NormalizeManifestOptions {
  /** レガシー v1 レイヤー ID から表示名・カテゴリ・URL 等を補完する任意コールバック */
  readonly resolveLegacyLayerMeta?: (
    layerId: string,
  ) => Partial<MapLayerManifestEntry> | undefined;
  /** URL が欠落したレガシーレイヤーに適用するベースディレクトリ（例: `"/data/"`） */
  readonly legacyBaseUrl?: string;
  /** 相対パス解決の基準となるマニフェスト URL（`https:` 絶対 URL または `/` 始まり） */
  readonly manifestUrl?: string;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 地図アセット・タイル・GeoJSON の URL を安全検証する
 *
 * 許可スキーム:
 * - `https:`（完全 URL）
 * - 同一オリジン相対パス（先頭 `/`、ただしプロトコル相対 `//` は拒否）
 * - `blob:`
 * - `data:image/`（非 SVG ラスター画像の Base64 のみ）
 *
 * @param rawUrl 検証対象の URL 文字列
 * @returns 正規化済み安全 URL（不許可・不正な場合は `null`）
 */
export function validateMapAssetUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return null;
  }

  // プロトコル相対 URL (`//evil.example`) は同一オリジン外への誘導になり得るため拒否
  if (trimmed.startsWith("//")) {
    return null;
  }

  if (trimmed.startsWith("/")) {
    if (trimmed.includes("\\")) return null;
    return trimmed;
  }

  if (trimmed.toLowerCase().startsWith("data:")) {
    return SAFE_DATA_IMAGE_PATTERN.test(trimmed) ? trimmed : null;
  }

  if (trimmed.toLowerCase().startsWith("blob:")) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "blob:" ? trimmed : null;
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * マニフェスト内のアセット URL を安全に検証・解決する
 *
 * 既に `validateMapAssetUrl` を通過する URL はそのまま返し、相対パスの場合は
 * `manifestUrl` を基準に同一オリジン（`https:`）または POSIX 絶対パス（`/` 始まり）へ
 * 解決した上で再検証する。制御文字・バックスラッシュ・スキーム混入・ルート外脱出を拒否する。
 *
 * @param rawUrl マニフェスト内の URL または相対パス
 * @param manifestUrl 相対解決の基準 URL（省略時は相対パス不許可）
 * @returns 解決・検証済みの URL（不正な場合は `null`）
 */
export function resolveManifestAssetUrl(
  rawUrl: string,
  manifestUrl?: string,
): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (
    trimmed.length === 0 ||
    CONTROL_CHAR_PATTERN.test(trimmed) ||
    trimmed.includes("\\")
  ) {
    return null;
  }

  const direct = validateMapAssetUrl(trimmed);
  if (direct) return direct;

  if (!manifestUrl || typeof manifestUrl !== "string") return null;
  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("?") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return null;
  }

  const baseTrimmed = manifestUrl.trim();
  if (
    baseTrimmed.length === 0 ||
    CONTROL_CHAR_PATTERN.test(baseTrimmed) ||
    baseTrimmed.includes("\\") ||
    baseTrimmed.startsWith("//")
  ) {
    return null;
  }

  if (baseTrimmed.startsWith("/")) {
    return resolveRootRelativePath(trimmed, baseTrimmed);
  }

  try {
    const base = new URL(baseTrimmed);
    if (base.protocol !== "https:") return null;
    const resolved = new URL(trimmed, base);
    if (resolved.origin !== base.origin) return null;
    return validateMapAssetUrl(resolved.toString());
  } catch {
    return null;
  }
}

/**
 * 指定文字列が有効な `MapLayerCategory` か判定する
 *
 * @param value 判定対象の値
 * @returns 有効なカテゴリなら `true`
 */
export function isMapLayerCategory(value: unknown): value is MapLayerCategory {
  return typeof value === "string" && Object.hasOwn(MAP_CATEGORY_SPECS, value);
}

/**
 * GeoJSON をプロトタイプ汚染防御・有限値検査付きで安全に解析する
 *
 * @param input JSON 文字列またはパース済みオブジェクト
 * @param options 上限件数・座標範囲チェック設定
 * @returns 検証済みの `MapFeatureCollection`
 * @throws 危険キー混入・不正形式・非有限座標を検出した場合
 */
export function parseSafeGeoJson(
  input: unknown,
  options: ParseGeoJsonOptions = {},
): MapFeatureCollection {
  const maxFeatures = options.maxFeatures ?? DEFAULT_MAX_FEATURES;
  const enforceLonLatBounds = options.enforceLonLatBounds ?? false;

  let root: unknown = input;
  if (typeof input === "string") {
    root = JSON.parse(input, (key, value: unknown) => {
      if (DANGEROUS_KEYS.has(key)) {
        throw new Error(
          `GeoJSON に許可されないキー "${key}" が含まれています。`,
        );
      }
      return value;
    });
  } else {
    assertNoDangerousKeys(root);
  }

  if (!isPlainRecord(root) || root.type !== "FeatureCollection") {
    throw new Error("GeoJSON は FeatureCollection 形式である必要があります。");
  }
  if (!Array.isArray(root.features)) {
    throw new Error("GeoJSON の features は配列である必要があります。");
  }
  if (root.features.length > maxFeatures) {
    throw new Error(`GeoJSON の地物数が上限 (${maxFeatures}) を超えています。`);
  }

  const features: MapFeature[] = [];
  for (let i = 0; i < root.features.length; i += 1) {
    const rawFeature = root.features[i];
    features.push(parseFeature(rawFeature, i, enforceLonLatBounds));
  }

  return { type: "FeatureCollection", features };
}

/**
 * v1 / v2 形式の地図マニフェストを統一 `MapManifestV2` へ正規化する
 *
 * @param raw 入力マニフェスト（JSON 文字列またはオブジェクト）
 * @param options レガシー v1 補完オプション
 * @returns 正規化済みの `MapManifestV2`
 * @throws 危険キー・不正構造・不安全な URL が含まれる場合
 */
export function normalizeMapManifest(
  raw: unknown,
  options: NormalizeManifestOptions = {},
): MapManifestV2 {
  const parsed: unknown =
    typeof raw === "string"
      ? JSON.parse(raw, (key, value: unknown) => {
          if (DANGEROUS_KEYS.has(key)) {
            throw new Error(
              `マニフェストに許可されないキー "${key}" が含まれています。`,
            );
          }
          return value;
        })
      : raw;
  assertNoDangerousKeys(parsed);

  if (!isPlainRecord(parsed) || !Array.isArray(parsed.layers)) {
    throw new Error("マニフェストに layers 配列が存在しません。");
  }

  if (parsed.schemaVersion === 2) {
    return normalizeManifestV2(parsed, options.manifestUrl);
  }

  return normalizeManifestV1(parsed, options);
}

/**
 * レイヤーのカテゴリから描画仕様を解決する
 *
 * @param category 対象カテゴリ（省略または不正時は `"custom"`）
 * @returns 対応する `CategoryVisualSpec`
 */
export function resolveCategorySpec(
  category: MapLayerCategory | string | undefined,
): CategoryVisualSpec {
  if (isMapLayerCategory(category)) {
    return MAP_CATEGORY_SPECS[category];
  }
  return MAP_CATEGORY_SPECS.custom;
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNoDangerousKeys(value: unknown, seen = new WeakSet()): void {
  if (typeof value !== "object" || value === null) return;
  if (seen.has(value)) {
    throw new Error("循環参照を含むデータは解析できません。");
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoDangerousKeys(item, seen);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new Error(`許可されないキー "${key}" が検出されました。`);
    }
    assertNoDangerousKeys((value as Record<string, unknown>)[key], seen);
  }
}

function parseFeature(
  raw: unknown,
  index: number,
  enforceLonLatBounds: boolean,
): MapFeature {
  if (!isPlainRecord(raw) || raw.type !== "Feature") {
    throw new Error(`features[${index}] が Feature 形式ではありません。`);
  }
  const geometry = parseGeometry(raw.geometry, index, enforceLonLatBounds);
  const properties = parseProperties(raw.properties, index);
  const id =
    typeof raw.id === "string" ||
    (typeof raw.id === "number" && Number.isFinite(raw.id))
      ? raw.id
      : undefined;

  return {
    type: "Feature",
    ...(id !== undefined ? { id } : {}),
    geometry,
    properties,
  };
}

function parseProperties(raw: unknown, index: number): MapFeatureProperties {
  if (raw === null || raw === undefined) {
    return {};
  }
  if (!isPlainRecord(raw)) {
    throw new Error(
      `features[${index}].properties がオブジェクトではありません。`,
    );
  }
  const clean = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new Error(
        `features[${index}].properties に危険なキー "${key}" があります。`,
      );
    }
    clean[key] = raw[key];
  }
  const safeObj: Record<string, unknown> = {};
  for (const key of Object.keys(clean)) {
    safeObj[key] = clean[key];
  }
  return safeObj as MapFeatureProperties;
}

function parseGeometry(
  raw: unknown,
  index: number,
  enforceLonLatBounds: boolean,
): MapGeometry {
  if (!isPlainRecord(raw) || typeof raw.type !== "string") {
    throw new Error(`features[${index}].geometry が不正です。`);
  }
  switch (raw.type) {
    case "Point":
      return {
        type: "Point",
        coordinates: parsePosition(raw.coordinates, enforceLonLatBounds),
      };
    case "LineString":
      return {
        type: "LineString",
        coordinates: parsePositionArray(raw.coordinates, enforceLonLatBounds),
      };
    case "MultiLineString": {
      if (!Array.isArray(raw.coordinates)) {
        throw new Error(
          `features[${index}].geometry.coordinates が配列ではありません。`,
        );
      }
      return {
        type: "MultiLineString",
        coordinates: raw.coordinates.map((line) =>
          parsePositionArray(line, enforceLonLatBounds),
        ),
      };
    }
    case "Polygon": {
      if (!Array.isArray(raw.coordinates)) {
        throw new Error(
          `features[${index}].geometry.coordinates が配列ではありません。`,
        );
      }
      return {
        type: "Polygon",
        coordinates: raw.coordinates.map((ring) =>
          parsePositionArray(ring, enforceLonLatBounds),
        ),
      };
    }
    default:
      throw new Error(
        `features[${index}].geometry.type "${raw.type}" は未対応です。`,
      );
  }
}

function parsePositionArray(
  raw: unknown,
  enforceLonLatBounds: boolean,
): readonly GeoPosition[] {
  if (!Array.isArray(raw)) {
    throw new Error("座標列が配列ではありません。");
  }
  return raw.map((pos) => parsePosition(pos, enforceLonLatBounds));
}

function parsePosition(
  raw: unknown,
  enforceLonLatBounds: boolean,
): GeoPosition {
  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error("座標は 2 要素以上の数値配列である必要があります。");
  }
  const lon = raw[0];
  const lat = raw[1];
  const alt = raw[2];
  if (
    typeof lon !== "number" ||
    typeof lat !== "number" ||
    !Number.isFinite(lon) ||
    !Number.isFinite(lat)
  ) {
    throw new Error("座標に非有限値が含まれています。");
  }
  if (
    enforceLonLatBounds &&
    (lon < -180 || lon > 180 || lat < -90 || lat > 90)
  ) {
    throw new Error("経度/緯度が有効範囲外です。");
  }
  if (alt !== undefined) {
    if (typeof alt !== "number" || !Number.isFinite(alt)) {
      throw new Error("標高に非有限値が含まれています。");
    }
    return [lon, lat, alt];
  }
  return [lon, lat];
}

function normalizeManifestV2(
  raw: Record<string, unknown>,
  manifestUrl?: string,
): MapManifestV2 {
  const layersRaw = raw.layers as unknown[];
  const layers = layersRaw.map((entry, idx) =>
    parseLayerEntry(entry, idx, manifestUrl),
  );
  const generatedAt =
    typeof raw.generatedAt === "string" && raw.generatedAt.length > 0
      ? raw.generatedAt
      : new Date().toISOString();

  const result: MapManifestV2 = {
    schemaVersion: 2,
    generatedAt,
    layers,
    ...(typeof raw.dataVersion === "string"
      ? { dataVersion: raw.dataVersion }
      : {}),
    ...(isValidTransform(raw.coordinateTransform)
      ? { coordinateTransform: raw.coordinateTransform }
      : {}),
    ...(isValidGeoBounds(raw.bounds) ? { bounds: raw.bounds } : {}),
    ...(Array.isArray(raw.tiles) ? { tiles: parseTileEntries(raw.tiles) } : {}),
    ...(typeof raw.roadGraphUrl === "string"
      ? {
          roadGraphUrl: assertSafeUrl(
            raw.roadGraphUrl,
            "roadGraphUrl",
            manifestUrl,
          ),
        }
      : {}),
  };
  return result;
}

function normalizeManifestV1(
  raw: Record<string, unknown>,
  options: NormalizeManifestOptions,
): MapManifestV2 {
  const baseUrl = options.legacyBaseUrl ?? "/";
  const layersRaw = raw.layers as unknown[];
  const layers: MapLayerManifestEntry[] = layersRaw.map((item, idx) => {
    const legacy: LegacyMapLayerEntry =
      typeof item === "string"
        ? { id: item }
        : isPlainRecord(item) && typeof item.id === "string"
          ? (item as unknown as LegacyMapLayerEntry)
          : (() => {
              throw new Error(`v1 マニフェストの layers[${idx}] が不正です。`);
            })();

    const meta = options.resolveLegacyLayerMeta?.(legacy.id);
    const category = isMapLayerCategory(legacy.category)
      ? legacy.category
      : isMapLayerCategory(meta?.category)
        ? meta.category
        : "custom";
    const spec = MAP_CATEGORY_SPECS[category];
    const fallbackUrl =
      options.legacyBaseUrl === undefined && options.manifestUrl
        ? `./${encodeURIComponent(legacy.id)}.geojson`
        : `${baseUrl.replace(/\/$/, "")}/${encodeURIComponent(legacy.id)}.geojson`;
    const candidateUrl = legacy.url ?? legacy.file ?? meta?.url ?? fallbackUrl;
    const url = assertSafeUrl(
      candidateUrl,
      `layers[${idx}].url`,
      options.manifestUrl,
    );

    return {
      id: legacy.id,
      name: legacy.name ?? meta?.name ?? legacy.id,
      category,
      url,
      defaultVisible:
        legacy.visible ?? meta?.defaultVisible ?? spec.defaultVisible,
      color: legacy.color ?? meta?.color ?? spec.defaultColor,
      zIndex: meta?.zIndex ?? spec.zIndex,
      ...(meta?.description ? { description: meta.description } : {}),
      ...(meta?.featureCount !== undefined
        ? { featureCount: meta.featureCount }
        : {}),
    };
  });

  return {
    schemaVersion: 2,
    generatedAt:
      typeof raw.generatedAt === "string" && raw.generatedAt.length > 0
        ? raw.generatedAt
        : new Date().toISOString(),
    layers,
  };
}

function parseLayerEntry(
  raw: unknown,
  idx: number,
  manifestUrl?: string,
): MapLayerManifestEntry {
  if (!isPlainRecord(raw)) {
    throw new Error(`layers[${idx}] がオブジェクトではありません。`);
  }
  if (typeof raw.id !== "string" || raw.id.length === 0) {
    throw new Error(`layers[${idx}].id が不正です。`);
  }
  if (typeof raw.name !== "string" || raw.name.length === 0) {
    throw new Error(`layers[${idx}].name が不正です。`);
  }
  if (typeof raw.url !== "string") {
    throw new Error(`layers[${idx}].url が不正です。`);
  }
  const url = assertSafeUrl(raw.url, `layers[${idx}].url`, manifestUrl);
  const category = isMapLayerCategory(raw.category) ? raw.category : "custom";
  const spec = MAP_CATEGORY_SPECS[category];

  return {
    id: raw.id,
    name: raw.name,
    category,
    url,
    defaultVisible:
      typeof raw.defaultVisible === "boolean"
        ? raw.defaultVisible
        : spec.defaultVisible,
    color: typeof raw.color === "string" ? raw.color : spec.defaultColor,
    zIndex:
      typeof raw.zIndex === "number" && Number.isFinite(raw.zIndex)
        ? raw.zIndex
        : spec.zIndex,
    ...(typeof raw.description === "string"
      ? { description: raw.description }
      : {}),
    ...(typeof raw.featureCount === "number" &&
    Number.isFinite(raw.featureCount)
      ? { featureCount: raw.featureCount }
      : {}),
  };
}

function parseTileEntries(
  rawTiles: readonly unknown[],
): readonly MapTileManifestEntry[] {
  return rawTiles.map((item, idx) => {
    if (!isPlainRecord(item)) {
      throw new Error(`tiles[${idx}] がオブジェクトではありません。`);
    }
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.tileUrlTemplate !== "string" ||
      typeof item.minZoom !== "number" ||
      typeof item.maxZoom !== "number"
    ) {
      throw new Error(`tiles[${idx}] の必須フィールドが不足しています。`);
    }
    const safeTemplate = assertSafeUrl(
      item.tileUrlTemplate
        .replaceAll("{z}", "0")
        .replaceAll("{x}", "0")
        .replaceAll("{-y}", "0")
        .replaceAll("{y}", "0"),
      `tiles[${idx}].tileUrlTemplate`,
    );
    void safeTemplate;
    return {
      id: item.id,
      name: item.name,
      tileUrlTemplate: item.tileUrlTemplate.trim(),
      minZoom: Math.max(0, Math.min(22, Math.floor(item.minZoom))),
      maxZoom: Math.max(0, Math.min(22, Math.floor(item.maxZoom))),
      ...(isValidGeoBounds(item.bounds) ? { bounds: item.bounds } : {}),
      ...(typeof item.tileSize === "number" && Number.isFinite(item.tileSize)
        ? { tileSize: item.tileSize }
        : {}),
    };
  });
}

function assertSafeUrl(
  rawUrl: string,
  label: string,
  manifestUrl?: string,
): string {
  const safe = resolveManifestAssetUrl(rawUrl, manifestUrl);
  if (!safe) {
    throw new Error(
      `${label} に許可されない URL スキームまたは不正な値があります。`,
    );
  }
  return safe;
}

function resolveRootRelativePath(
  relative: string,
  baseUrl: string,
): string | null {
  const match = /^([^?#]*)(.*)$/.exec(relative);
  const relPath = match?.[1] ?? "";
  const suffix = match?.[2] ?? "";
  const basePath = (baseUrl.split(/[?#]/, 1)[0] ?? "/").replace(
    /\/[^/]*$/,
    "/",
  );
  const segments = basePath.split("/").filter((s) => s.length > 0);
  for (const part of relPath.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return validateMapAssetUrl(`/${segments.join("/")}${suffix}`);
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

function isValidTransform(raw: unknown): raw is WorldCoordinateTransform {
  if (!isPlainRecord(raw)) return false;
  return (
    typeof raw.originX === "number" &&
    typeof raw.originZ === "number" &&
    typeof raw.originLon === "number" &&
    typeof raw.originLat === "number" &&
    typeof raw.metersPerDegreeLon === "number" &&
    typeof raw.metersPerDegreeLat === "number" &&
    Number.isFinite(raw.originX) &&
    Number.isFinite(raw.originZ) &&
    Number.isFinite(raw.originLon) &&
    Number.isFinite(raw.originLat) &&
    Number.isFinite(raw.metersPerDegreeLon) &&
    Number.isFinite(raw.metersPerDegreeLat) &&
    raw.metersPerDegreeLon > 0 &&
    raw.metersPerDegreeLat > 0
  );
}
