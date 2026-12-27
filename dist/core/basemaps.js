import { assertSafeMapAssetUrl } from "./assetUrl.js";
const BASEMAP_KINDS = new Set(["vector", "xyz", "image"]);
const ALLOWED_RASTER_EXTENSIONS = new Set([
  ".avif",
  ".webp",
  ".png",
  ".jpg",
  ".jpeg",
]);
export function resolveSafeTileUrlTemplate(rawTemplate, label, manifestUrl) {
  let suffix = "";
  while (rawTemplate.includes(`__ANKTILE${suffix}_`)) suffix += "X";
  const tokens = [
    ["{z}", `__ANKTILE${suffix}_Z__`],
    ["{x}", `__ANKTILE${suffix}_X__`],
    ["{-y}", `__ANKTILE${suffix}_NY__`],
    ["{y}", `__ANKTILE${suffix}_Y__`],
  ];
  let tokenized = rawTemplate;
  for (const [placeholder, token] of tokens) {
    tokenized = tokenized.replaceAll(placeholder, token);
  }
  let resolved = assertSafeMapAssetUrl(tokenized, label, manifestUrl);
  for (const [placeholder, token] of tokens) {
    resolved = resolved.replaceAll(token, placeholder);
  }
  return resolved;
}
function parseOptionalBasemapMetadata(item) {
  const minZoom = clampOptionalZoom(item.minZoom);
  const rawMaxZoom = clampOptionalZoom(item.maxZoom);
  const maxZoom =
    rawMaxZoom !== undefined && minZoom !== undefined
      ? Math.max(minZoom, rawMaxZoom)
      : rawMaxZoom;
  const maxNativeZoom = clampOptionalZoom(item.maxNativeZoom);
  const tileSize =
    typeof item.tileSize === "number" &&
    Number.isFinite(item.tileSize) &&
    item.tileSize > 0
      ? item.tileSize
      : undefined;
  const opacity =
    typeof item.opacity === "number" && Number.isFinite(item.opacity)
      ? Math.max(0, Math.min(1, item.opacity))
      : undefined;
  const attribution =
    typeof item.attribution === "string" && item.attribution.trim().length > 0
      ? item.attribution.trim()
      : undefined;
  return {
    ...(minZoom !== undefined ? { minZoom } : {}),
    ...(maxZoom !== undefined ? { maxZoom } : {}),
    ...(maxNativeZoom !== undefined ? { maxNativeZoom } : {}),
    ...(tileSize !== undefined ? { tileSize } : {}),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(attribution !== undefined ? { attribution } : {}),
    ...(typeof item.isDefault === "boolean"
      ? { isDefault: item.isDefault }
      : {}),
  };
}
function parseSingleBasemapEntry(item, idx, seenIds, manifestUrl) {
  if (!isPlainRecord(item)) {
    throw new Error(`basemaps[${idx}] がオブジェクトではありません。`);
  }
  if (typeof item.id !== "string" || item.id.trim().length === 0) {
    throw new Error(`basemaps[${idx}].id が不正です。`);
  }
  const id = item.id.trim();
  if (seenIds.has(id)) {
    throw new Error(`basemaps に重複する ID "${id}" が含まれています。`);
  }
  seenIds.add(id);
  if (typeof item.label !== "string" || item.label.trim().length === 0) {
    throw new Error(`basemaps[${idx}].label が不正です。`);
  }
  if (typeof item.kind !== "string" || !BASEMAP_KINDS.has(item.kind)) {
    throw new Error(`basemaps[${idx}].kind が不正です。`);
  }
  const kind = item.kind;
  const url = parseBasemapUrl(item.url, kind, idx, manifestUrl);
  const bounds = isValidBasemapGeoBounds(item.bounds) ? item.bounds : undefined;
  if (kind === "image" && !bounds) {
    return null;
  }
  return {
    id,
    label: item.label.trim(),
    kind,
    ...(url !== undefined ? { url } : {}),
    ...(bounds ? { bounds } : {}),
    ...parseOptionalBasemapMetadata(item),
  };
}
export function parseBasemapEntries(rawBasemaps, manifestUrl) {
  const seenIds = new Set();
  const entries = [];
  for (let idx = 0; idx < rawBasemaps.length; idx += 1) {
    const entry = parseSingleBasemapEntry(
      rawBasemaps[idx],
      idx,
      seenIds,
      manifestUrl,
    );
    if (entry) {
      entries.push(entry);
    }
  }
  return entries;
}
export function resolveActiveBasemapId(basemaps, preferredId) {
  if (basemaps.length === 0) return "";
  if (preferredId && basemaps.some((entry) => entry.id === preferredId)) {
    return preferredId;
  }
  const marked = basemaps.find((entry) => entry.isDefault === true);
  return marked ? marked.id : basemaps[0].id;
}
export function basemapToBackgroundConfig(entry) {
  if (!entry || entry.kind === "vector" || !entry.url) {
    return { kind: "none" };
  }
  if (entry.kind === "image") {
    if (!isValidBasemapGeoBounds(entry.bounds)) {
      return { kind: "none" };
    }
    return {
      kind: "image",
      imageUrl: entry.url,
      bounds: entry.bounds,
      ...(entry.opacity !== undefined ? { opacity: entry.opacity } : {}),
    };
  }
  const minZoom = clampOptionalZoom(entry.minZoom) ?? 0;
  const maxZoom = Math.max(minZoom, clampOptionalZoom(entry.maxZoom) ?? 20);
  const maxNativeZoom = clampOptionalZoom(entry.maxNativeZoom);
  return {
    kind: "xyz",
    tileUrlTemplate: entry.url,
    minZoom,
    maxZoom,
    ...(maxNativeZoom !== undefined ? { maxNativeZoom } : {}),
    ...(entry.bounds ? { bounds: entry.bounds } : {}),
    ...(entry.opacity !== undefined ? { opacity: entry.opacity } : {}),
    ...(entry.tileSize !== undefined &&
    Number.isFinite(entry.tileSize) &&
    entry.tileSize > 0
      ? { tileSize: entry.tileSize }
      : {}),
  };
}
export function isValidBasemapGeoBounds(raw) {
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
function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function clampOptionalZoom(raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return;
  return Math.max(0, Math.min(22, Math.floor(raw)));
}
function parseBasemapUrl(rawUrl, kind, idx, manifestUrl) {
  const label = `basemaps[${idx}].url`;
  if (kind === "vector") {
    if (rawUrl === undefined || rawUrl === null || rawUrl === "") {
      return;
    }
    if (typeof rawUrl !== "string") {
      throw new Error(`${label} が文字列ではありません。`);
    }
    return assertSafeMapAssetUrl(rawUrl, label, manifestUrl);
  }
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new Error(`${label} は "${kind}" 背景で必須です。`);
  }
  const trimmed = rawUrl.trim();
  if (kind === "xyz") {
    const resolved = resolveSafeTileUrlTemplate(trimmed, label, manifestUrl);
    if (
      !resolved.includes("{z}") ||
      !resolved.includes("{x}") ||
      (!resolved.includes("{y}") && !resolved.includes("{-y}"))
    ) {
      throw new Error(
        `${label} には {z}, {x}, および {y} または {-y} プレースホルダが必要です。`,
      );
    }
    assertAllowedRasterExtensionIfPresent(resolved, label);
    return resolved;
  }
  const resolved = assertSafeMapAssetUrl(trimmed, label, manifestUrl);
  if (!resolved.startsWith("data:") && !resolved.startsWith("blob:")) {
    assertAllowedRasterExtensionIfPresent(resolved, label);
  }
  return resolved;
}
function assertAllowedRasterExtensionIfPresent(url, label) {
  const pathOnly = url.split(/[?#]/, 1)[0] ?? "";
  const lastSegment = pathOnly.slice(pathOnly.lastIndexOf("/") + 1);
  const dotIdx = lastSegment.lastIndexOf(".");
  if (dotIdx <= 0) return;
  const ext = lastSegment.slice(dotIdx).toLowerCase();
  if (!ALLOWED_RASTER_EXTENSIONS.has(ext)) {
    throw new Error(
      `${label} に許可されない画像拡張子 "${ext}" が含まれています。`,
    );
  }
}
