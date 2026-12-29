/**
 * 地図背景レイヤー定義（`MapBasemapEntry`）の検証・正規化・変換モジュール
 *
 * `{z}/{x}/{y}`・`{-y}` タイルテンプレート検証、`.avif` / `.webp` / `.png` / `.jpg` /
 * `.jpeg` 画像拡張子チェック、危険スキーム遮断を一元管理する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { assertSafeMapAssetUrl } from "./assetUrl.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type {
  GeoBounds,
  MapBackgroundConfig,
  MapBasemapEntry,
  MapBasemapKind,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

const BASEMAP_KINDS = new Set<MapBasemapKind>(["vector", "xyz", "image"]);
const ALLOWED_RASTER_EXTENSIONS = new Set([
  ".avif",
  ".webp",
  ".png",
  ".jpg",
  ".jpeg",
]);

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * タイル URL テンプレートのプレースホルダを退避して安全検証・相対解決を行う
 *
 * @param rawTemplate `{z}`, `{x}`, `{y}` / `{-y}` を含むテンプレート文字列
 * @param label エラー表示用ラベル
 * @param manifestUrl 相対パス解決の基準 URL（省略可）
 * @returns 検証・解決済みのテンプレート文字列
 * @throws 不安全な URL スキームや相対脱出が検出された場合
 */
export function resolveSafeTileUrlTemplate(
  rawTemplate: string,
  label: string,
  manifestUrl?: string,
): string {
  // プレースホルダを URL エンコードされない一時トークンへ退避して検証・相対解決する
  let suffix = "";
  while (rawTemplate.includes(`__ANKTILE${suffix}_`)) suffix += "X";
  const tokens: readonly (readonly [string, string])[] = [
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

function parseOptionalBasemapMetadata(
  item: Record<string, unknown>,
): Omit<MapBasemapEntry, "id" | "label" | "kind" | "url" | "bounds"> {
  const minZoom = clampOptionalZoom(item["minZoom"]);
  const rawMaxZoom = clampOptionalZoom(item["maxZoom"]);
  const maxZoom =
    rawMaxZoom !== undefined && minZoom !== undefined
      ? Math.max(minZoom, rawMaxZoom)
      : rawMaxZoom;
  const maxNativeZoom = clampOptionalZoom(item["maxNativeZoom"]);
  const rawTileSize = item["tileSize"];
  const tileSize =
    typeof rawTileSize === "number" &&
    Number.isFinite(rawTileSize) &&
    rawTileSize > 0
      ? rawTileSize
      : undefined;
  const rawOpacity = item["opacity"];
  const opacity =
    typeof rawOpacity === "number" && Number.isFinite(rawOpacity)
      ? Math.max(0, Math.min(1, rawOpacity))
      : undefined;
  const rawAttribution = item["attribution"];
  const attribution =
    typeof rawAttribution === "string" && rawAttribution.trim().length > 0
      ? rawAttribution.trim()
      : undefined;
  const rawIsDefault = item["isDefault"];

  return {
    ...(minZoom !== undefined ? { minZoom } : {}),
    ...(maxZoom !== undefined ? { maxZoom } : {}),
    ...(maxNativeZoom !== undefined ? { maxNativeZoom } : {}),
    ...(tileSize !== undefined ? { tileSize } : {}),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(attribution !== undefined ? { attribution } : {}),
    ...(typeof rawIsDefault === "boolean" ? { isDefault: rawIsDefault } : {}),
  };
}

function parseSingleBasemapEntry(
  item: unknown,
  idx: number,
  seenIds: Set<string>,
  manifestUrl?: string,
): MapBasemapEntry | null {
  if (!isPlainRecord(item)) {
    throw new Error(`basemaps[${idx}] がオブジェクトではありません。`);
  }
  const rawId = item["id"];
  if (typeof rawId !== "string" || rawId.trim().length === 0) {
    throw new Error(`basemaps[${idx}].id が不正です。`);
  }
  const id = rawId.trim();
  if (seenIds.has(id)) {
    throw new Error(`basemaps に重複する ID "${id}" が含まれています。`);
  }
  seenIds.add(id);

  const rawLabel = item["label"];
  if (typeof rawLabel !== "string" || rawLabel.trim().length === 0) {
    throw new Error(`basemaps[${idx}].label が不正です。`);
  }
  const rawKind = item["kind"];
  if (
    typeof rawKind !== "string" ||
    !BASEMAP_KINDS.has(rawKind as MapBasemapKind)
  ) {
    throw new Error(`basemaps[${idx}].kind が不正です。`);
  }
  const kind = rawKind as MapBasemapKind;
  const url = parseBasemapUrl(item["url"], kind, idx, manifestUrl);
  const rawBounds = item["bounds"];
  const bounds = isValidBasemapGeoBounds(rawBounds) ? rawBounds : undefined;
  // 単一画像背景は有効な bounds が必須（Fail-Closed: 全世界範囲を当てず除外）
  if (kind === "image" && !bounds) {
    return null;
  }

  return {
    id,
    label: rawLabel.trim(),
    kind,
    ...(url !== undefined ? { url } : {}),
    ...(bounds ? { bounds } : {}),
    ...parseOptionalBasemapMetadata(item),
  };
}

/**
 * マニフェストの `basemaps` 配列を安全に検証・正規化する
 *
 * @param rawBasemaps 未検証の背景レイヤー配列
 * @param manifestUrl 相対 URL 解決基準（省略可）
 * @returns 正規化済みの `MapBasemapEntry` 配列
 * @throws 必須項目不足・重複 ID・不正な URL または拡張子・不正な種別が含まれる場合
 */
export function parseBasemapEntries(
  rawBasemaps: readonly unknown[],
  manifestUrl?: string,
): readonly MapBasemapEntry[] {
  const seenIds = new Set<string>();
  const entries: MapBasemapEntry[] = [];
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

/**
 * 背景レイヤー一覧と希望 ID から実際に選択すべき背景 ID を解決する
 *
 * 優先順位: `preferredId` 一致 → `isDefault: true` → 先頭要素。
 *
 * @param basemaps 背景レイヤー一覧
 * @param preferredId 明示選択 ID または `defaultBasemapId`
 * @returns 解決された背景 ID（一覧が空の場合は `""`）
 */
export function resolveActiveBasemapId(
  basemaps: readonly MapBasemapEntry[],
  preferredId?: string,
): string {
  if (basemaps.length === 0) return "";
  if (preferredId && basemaps.some((entry) => entry.id === preferredId)) {
    return preferredId;
  }
  const marked = basemaps.find((entry) => entry.isDefault === true);
  return marked ? marked.id : basemaps[0]!.id;
}

/**
 * `MapBasemapEntry` を描画用の `MapBackgroundConfig` へ変換する
 *
 * @param entry 変換元の背景レイヤー定義
 * @returns 対応する `MapBackgroundConfig`（未設定・URL 欠落時は `{ kind: "none" }`）
 */
export function basemapToBackgroundConfig(
  entry: MapBasemapEntry | undefined | null,
): MapBackgroundConfig {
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

/** `GeoBounds` が有限かつ逆転していないか検証する */
export function isValidBasemapGeoBounds(raw: unknown): raw is GeoBounds {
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

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampOptionalZoom(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return Math.max(0, Math.min(22, Math.floor(raw)));
}

function parseBasemapUrl(
  rawUrl: unknown,
  kind: MapBasemapKind,
  idx: number,
  manifestUrl?: string,
): string | undefined {
  const label = `basemaps[${idx}].url`;
  if (kind === "vector") {
    if (rawUrl === undefined || rawUrl === null || rawUrl === "") {
      return undefined;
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

function assertAllowedRasterExtensionIfPresent(
  url: string,
  label: string,
): void {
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
