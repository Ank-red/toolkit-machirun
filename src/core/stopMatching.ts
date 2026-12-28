/**
 * 停留所名正規化・複数標柱照合モジュール
 *
 * 送り仮名や発着／往復タグの表記ゆれを吸収し、地図レイヤー群から複数標柱を含む 停留所の最適ワールド座標を決定論的に解決する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { geoToWorld, isPlanarWorldGeoJson } from "./geo.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type {
  GeoPosition,
  MapLayerCategory,
  MapLayerSource,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** `location.lon/lat` を有効とみなす基準点からの既定許容差（度） */
export const DEFAULT_STOP_GEO_DELTA_DEG = 1.0;

/** 既定の非ゼロワールド座標判定閾値（`|x| + |z|` メートル） */
const MIN_WORLD_COORD_SUM_M = 0.01;

/** 末尾の括弧補足パターン（NFKC 正規化後） */
const TRAILING_ROLE_PAREN_RE = /\((発|終|中|往|復)\)$/;

/** 末尾括弧補足を繰り返して除去する正規表現 */
const TRAILING_ROLE_PAREN_ALL_RE = /(?:\s*\((?:発|終|中|往|復)\))+$/;

/** 他カテゴリフォールバック照合の優先順位 */
const FALLBACK_POI_PRIORITY: Partial<Record<MapLayerCategory, number>> = {
  public: 4,
  landmark: 3,
  tourism: 2,
  shop: 1,
};

/** 許容する末尾接尾辞 */
const OPTIONAL_STOP_SUFFIXES = ["前", "口"] as const;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 停留所照合時に渡せる任意座標情報 */
export interface StopLocationInput {
  /** ワールド X 座標（メートル、省略可） */
  readonly x?: number;
  /** ワールド Y 座標（メートル、省略時は `0`） */
  readonly y?: number;
  /** ワールド Z 座標（メートル、省略可） */
  readonly z?: number;
  /** 経度（度、-180 〜 180、省略可） */
  readonly lon?: number;
  /** 緯度（度、-90 〜 90、省略可） */
  readonly lat?: number;
}

/** 連続停留所照合の入力エントリ */
export interface StopSequenceInput {
  /** 停留所識別子（省略可） */
  readonly id?: string;
  /** 停留所名称 */
  readonly name: string;
  /** 既知座標（省略可） */
  readonly location?: StopLocationInput;
}

/** 停留所座標の解決元種別 */
export type StopMatchSource =
  | "location-world"
  | "location-geo"
  | "bus-stop-exact"
  | "bus-stop-fuzzy"
  | "fallback-poi"
  | "unresolved";

/** 解決済み停留所ワールド座標 */
export interface ResolvedStopWorldPoint {
  /** 元の停留所配列におけるインデックス（0 始まり） */
  readonly index: number;
  /** 元の停留所識別子（省略可） */
  readonly id?: string;
  /** 元の入力停留所名 */
  readonly name: string;
  /** 正規化済み停留所名 */
  readonly normalizedName: string;
  /** 解決されたワールド座標（未解決時は `null`） */
  readonly point: WorldPoint | null;
  /** 解決方式 */
  readonly matchSource: StopMatchSource;
  /** 一致した地物名称（レイヤー照合時のみ） */
  readonly matchedFeatureName?: string;
  /** 一致したレイヤー ID（レイヤー照合時のみ） */
  readonly matchedLayerId?: string;
  /** 一致した地物カテゴリ（レイヤー照合時のみ） */
  readonly matchedCategory?: MapLayerCategory;
}

/** `resolveStopSequenceWorldPoints` のオプション */
export interface ResolveStopSequenceOptions {
  /** 系統の方向ヒント（複数標柱の優先選定に使用） */
  readonly direction?: "outbound" | "inbound";
  /** `location.lon/lat` 採用時に許容する基準点からの最大差（度、既定 `1.0`） */
  readonly maxGeoDeltaDeg?: number;
}

type PoleRoleTag = "発" | "終" | "中" | "往" | "復";

interface StopCandidateFeature {
  readonly layerId: string;
  readonly category: MapLayerCategory;
  readonly rawName: string;
  readonly normalizedName: string;
  readonly roleTag: PoleRoleTag | null;
  readonly point: WorldPoint;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 停留所名を照合用に正規化する
 *
 * NFKC 正規化・前後空白除去・末尾の括弧補足（`（発）` / `（終）` / `（中）` / `（往）` / `（復）`
 * 等）除去・送り仮名ゆれ（`入り口`→`入口`、`乗り場`→`乗場`） の統一を行う。
 *
 * @param name 元の停留所名
 * @returns 正規化済み停留所名
 */
export function normalizeStopNameForMatch(name: string): string {
  return name
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .replace(TRAILING_ROLE_PAREN_ALL_RE, "")
    .replaceAll("入り口", "入口")
    .replaceAll("乗り場", "乗場")
    .trim();
}

/**
 * 連続停留所リストを地図レイヤーと照合し、各停留所のワールド座標を解決する
 *
 * 優先順位:
 *
 * 1. `location` の非ゼロ有効ワールド座標（`|x| + |z| > 0.01`）または基準点 ±`maxGeoDeltaDeg` 内の
 *    `lon/lat`
 * 2. `category === "bus-stop"` レイヤーの正規化名完全一致
 * 3. `category === "bus-stop"` レイヤーの末尾 `前` / `口` 有無許容一致
 * 4. 他カテゴリ（`public` / `landmark` / `tourism` / `shop`）の Point 地物フォールバック
 *
 * 複数標柱がある場合は始発（`（発）`）・終着（`（終）`）・方向（`outbound`/`inbound`）・
 * 直前確定停留所との距離連続性の順で最適候補を選択する。
 *
 * @param stops 照合対象の停留所配列
 * @param layers 検索対象の地図レイヤー群
 * @param coordinateTransform ワールド⇔CRS84 地理座標変換パラメータ
 * @param options 方向ヒント・地理座標許容範囲
 * @returns 入力順の解決済み停留所配列
 */
export function resolveStopSequenceWorldPoints(
  stops: readonly StopSequenceInput[],
  layers: readonly MapLayerSource[],
  coordinateTransform: WorldCoordinateTransform,
  options: ResolveStopSequenceOptions = {},
): ResolvedStopWorldPoint[] {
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

  const results: ResolvedStopWorldPoint[] = [];
  let prevPoint: WorldPoint | null = null;

  for (let i = 0; i < stops.length; i += 1) {
    const stop = stops[i]!;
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

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function resolveFromLocation(
  location: StopLocationInput | undefined,
  transform: WorldCoordinateTransform,
  maxGeoDeltaDeg: number,
): { point: WorldPoint; source: "location-world" | "location-geo" } | null {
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

function collectCandidates(
  layers: readonly MapLayerSource[],
  transform: WorldCoordinateTransform,
): {
  busStopCandidates: StopCandidateFeature[];
  fallbackCandidates: StopCandidateFeature[];
} {
  const busStopCandidates: StopCandidateFeature[] = [];
  const fallbackCandidates: StopCandidateFeature[] = [];

  for (const layer of layers) {
    // レイヤー単位で平面ワールド座標か CRS84 かを判定する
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

      const candidate: StopCandidateFeature = {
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

interface PickStopCandidateParams {
  readonly candidates: readonly StopCandidateFeature[];
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly isMiddle: boolean;
  readonly direction: "outbound" | "inbound" | undefined;
  readonly prevPoint: WorldPoint | null;
}

function pickBestStopCandidate(
  params: PickStopCandidateParams,
): StopCandidateFeature {
  const { candidates, isFirst, isLast, isMiddle, direction, prevPoint } =
    params;
  let best = candidates[0]!;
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

interface ScorePoleCandidateParams {
  readonly roleTag: PoleRoleTag | null;
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly isMiddle: boolean;
  readonly direction: "outbound" | "inbound" | undefined;
}

function scorePoleCandidate(params: ScorePoleCandidateParams): number {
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

function pickFallbackPoiCandidate(
  candidates: readonly StopCandidateFeature[],
  normalizedName: string,
  prevPoint: WorldPoint | null,
): StopCandidateFeature | null {
  const exact = candidates.filter((c) => c.normalizedName === normalizedName);
  const pool =
    exact.length > 0
      ? exact
      : candidates.filter((c) =>
          matchesSuffixVariant(normalizedName, c.normalizedName),
        );
  if (pool.length === 0) return null;

  let best = pool[0]!;
  let bestPrio = FALLBACK_POI_PRIORITY[best.category] ?? 0;
  let bestDist = prevPoint
    ? Math.hypot(best.point.x - prevPoint.x, best.point.z - prevPoint.z)
    : Number.POSITIVE_INFINITY;

  for (let i = 1; i < pool.length; i += 1) {
    const cand = pool[i]!;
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

function matchesSuffixVariant(target: string, candidate: string): boolean {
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

function extractPoleRoleTag(rawName: string): PoleRoleTag | null {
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

function extractStopCandidateName(
  props: Record<string, unknown>,
): string | null {
  for (const key of ["BusStopName", "busStopName", "name"] as const) {
    const val = props[key];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function resolveFeatureCategory(
  raw: unknown,
  fallback: MapLayerCategory,
): MapLayerCategory {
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

function toWorldPoint(
  pos: GeoPosition,
  transform: WorldCoordinateTransform | undefined,
): WorldPoint {
  if (transform && Math.abs(pos[0]) <= 180 && Math.abs(pos[1]) <= 90) {
    return geoToWorld(
      { lon: pos[0], lat: pos[1], alt: pos[2] ?? 0 },
      transform,
    );
  }
  return { x: pos[0], y: pos[2] ?? 0, z: pos[1] };
}
