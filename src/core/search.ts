/**
 * 地図地物の横断検索・建物ポリゴンからの非表示 POI 逆引きモジュール
 *
 * `./layers.ts` およびルートエントリから再エクスポートして利用する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  DEFAULT_HIT_THRESHOLD_PX,
  hitTestMapFeatures,
  projectGeoToScreen,
} from "./geo.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  CategoryVisualSpec,
  GeoPosition,
  MapFeature,
  MapFeatureHit,
  MapLayerCategory,
  MapLayerSource,
  MapSearchResult,
  MapViewport,
  ScreenPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

const EARTH_RADIUS_M = 6_371_008.8;
const DEG_TO_RAD = Math.PI / 180;
const DEFAULT_PLACE_MAX_DISTANCE_PX = 28;
const NON_POI_CATEGORIES = new Set<MapLayerCategory>([
  "building",
  "road",
  "bus-route",
]);

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** `searchMapFeatures` の検索オプション */
export interface SearchMapFeaturesOptions {
  /** 検索文字列（空または省略時はカテゴリ絞り込み等で全件候補化） */
  readonly query?: string;
  /** 絞り込み対象カテゴリ一覧（省略または空配列時は全カテゴリ対象） */
  readonly categories?: readonly MapLayerCategory[];
  /** 距離計算・同点時距離昇順ソートの基準地理座標（省略可） */
  readonly referencePoint?: GeoPosition;
  /** 返却件数上限（省略時は無制限） */
  readonly limit?: number;
}

/** `findNearestPlaceAtScreenPoint` の検索オプション */
export interface FindNearestPlaceOptions {
  /** クリック位置からの近傍探索最大距離（CSS px、既定 `28`） */
  readonly maxDistancePx?: number;
  /** 可視一致なしまたは建物のみヒット時に非表示 POI を逆引きするか（既定 `true`） */
  readonly includeHiddenPois?: boolean;
}

/** カテゴリ解決コールバック型（循環 import 回避用内部型） */
type CategoryResolver = (
  category: MapLayerCategory | string | undefined,
) => CategoryVisualSpec;

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 表示・非表示を問わず全レイヤー横断で地図地物を検索する
 *
 * 施設名・`RouteName`・`BusStopName`・レイヤー名・カテゴリラベルに対して
 * 完全一致 > 前方一致 > 部分一致でスコアリングし、同点時は基準点距離昇順で整列する。
 *
 * @param layers 検索対象の全レイヤー配列
 * @param resolveCategory カテゴリ仕様解決関数
 * @param options 検索クエリ・カテゴリ・基準座標・上限件数
 * @returns スコア降順の `MapSearchResult` 配列
 */
export function searchMapFeaturesWithResolver(
  layers: readonly MapLayerSource[],
  resolveCategory: CategoryResolver,
  options: SearchMapFeaturesOptions = {},
): MapSearchResult[] {
  const query = normalizeText(options.query ?? "");
  const categoryFilter =
    options.categories && options.categories.length > 0
      ? new Set(options.categories)
      : null;
  const limit =
    options.limit !== undefined &&
    Number.isFinite(options.limit) &&
    options.limit > 0
      ? Math.floor(options.limit)
      : undefined;

  const results: MapSearchResult[] = [];
  for (const layer of layers) {
    const layerName = layer.entry.name;
    const layerNorm = normalizeText(layerName);

    for (const feature of layer.collection.features) {
      const spec = resolveCategory(
        typeof feature.properties.category === "string"
          ? feature.properties.category
          : layer.entry.category,
      );
      if (categoryFilter && !categoryFilter.has(spec.category)) continue;

      const center = extractFeatureCenter(feature);
      if (!center) continue;

      const primaryNames = extractPrimaryNames(feature);
      const score =
        query.length === 0
          ? primaryNames.length > 0
            ? 50
            : 10
          : computeSearchScore(
              query,
              primaryNames,
              layerNorm,
              normalizeText(spec.label),
            );
      if (score <= 0) continue;

      const distanceM = options.referencePoint
        ? haversineDistanceM(options.referencePoint, center)
        : undefined;

      results.push({
        layerId: layer.entry.id,
        layerName,
        category: spec.category,
        feature,
        center,
        ...(distanceM !== undefined ? { distanceM } : {}),
        score,
      });
    }
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.distanceM !== undefined && b.distanceM !== undefined) {
      if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
    } else if (a.distanceM !== undefined) {
      return -1;
    } else if (b.distanceM !== undefined) {
      return 1;
    }
    const nameA = extractPrimaryNames(a.feature)[0] ?? a.layerName;
    const nameB = extractPrimaryNames(b.feature)[0] ?? b.layerName;
    return nameA.localeCompare(nameB, "ja");
  });

  return limit !== undefined ? results.slice(0, limit) : results;
}

/**
 * スクリーンクリック位置の最寄り施設を解決する（建物ポリゴン→非表示 POI 逆引き対応）
 *
 * 可視レイヤーに一致が無い場合や可視の建物ポリゴンのみにヒットした場合、
 * `includeHiddenPois` が有効なら建物内部またはクリック近傍にある非表示 POI の
 * `Point` 地物を逆引きして返す。
 *
 * @param pointPx クリックされたスクリーン座標
 * @param layers 全レイヤー配列（可視・非表示混在可）
 * @param viewport 現在のビューポート（回転角 `bearingDeg` 含む）
 * @param resolveCategory カテゴリ仕様解決関数
 * @param options 許容距離・非表示 POI 逆引きフラグ
 * @returns 解決されたヒット情報（該当なし時は `null`）
 */
export function findNearestPlaceAtScreenPointWithResolver(
  pointPx: ScreenPoint,
  layers: readonly MapLayerSource[],
  viewport: MapViewport,
  resolveCategory: CategoryResolver,
  options: FindNearestPlaceOptions = {},
): MapFeatureHit | null {
  const maxDistancePx = Math.max(
    1,
    options.maxDistancePx ?? DEFAULT_PLACE_MAX_DISTANCE_PX,
  );
  const includeHiddenPois = options.includeHiddenPois ?? true;

  const visibleHit = hitTestMapFeatures(pointPx, layers, viewport, {
    thresholdPx: DEFAULT_HIT_THRESHOLD_PX,
    includeHidden: false,
  });

  if (!includeHiddenPois) {
    return visibleHit;
  }

  const layerById = new Map<string, MapLayerSource>();
  for (const layer of layers) layerById.set(layer.entry.id, layer);

  if (visibleHit) {
    const hitLayer = layerById.get(visibleHit.layerId);
    const hitCat = resolveCategory(
      typeof visibleHit.feature.properties.category === "string"
        ? visibleHit.feature.properties.category
        : hitLayer?.entry.category,
    ).category;
    if (hitCat !== "building") {
      return visibleHit;
    }
  }

  const buildingRings =
    visibleHit && visibleHit.feature.geometry.type === "Polygon"
      ? visibleHit.feature.geometry.coordinates
      : null;

  let bestInside: MapFeatureHit | null = null;
  let bestNearby: MapFeatureHit | null = null;

  for (const layer of layers) {
    if (layer.visible) continue;
    for (const feature of layer.collection.features) {
      if (feature.geometry.type !== "Point") continue;
      const spec = resolveCategory(
        typeof feature.properties.category === "string"
          ? feature.properties.category
          : layer.entry.category,
      );
      if (NON_POI_CATEGORIES.has(spec.category)) continue;

      const coords = feature.geometry.coordinates;
      const screenPt = projectGeoToScreen(
        { lon: coords[0], lat: coords[1] },
        viewport,
      );
      const distPx = Math.hypot(screenPt.x - pointPx.x, screenPt.y - pointPx.y);

      if (
        buildingRings &&
        isScreenPointInPolygonRings(screenPt, buildingRings, viewport)
      ) {
        if (!bestInside || distPx < bestInside.distancePx) {
          bestInside = {
            layerId: layer.entry.id,
            feature,
            distancePx: distPx,
            geometryType: "Point",
          };
        }
      } else if (distPx <= maxDistancePx) {
        if (!bestNearby || distPx < bestNearby.distancePx) {
          bestNearby = {
            layerId: layer.entry.id,
            feature,
            distancePx: distPx,
            geometryType: "Point",
          };
        }
      }
    }
  }

  if (visibleHit) {
    return bestInside ?? visibleHit;
  }
  return bestNearby;
}

/**
 * 地物の代表中心地理座標を抽出する
 *
 * @param feature 対象地物
 * @returns `[lon, lat]` または `[lon, lat, alt]`（抽出不能時は `null`）
 */
export function extractFeatureCenter(feature: MapFeature): GeoPosition | null {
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
      const line = geometry.coordinates.find((item) => item.length > 0);
      return line ? (line[Math.floor(line.length / 2)] ?? null) : null;
    }
    case "Polygon": {
      const ring = geometry.coordinates[0];
      if (!ring || ring.length === 0) return null;
      const first = ring[0]!;
      const last = ring[ring.length - 1]!;
      const count =
        ring.length > 1 && first[0] === last[0] && first[1] === last[1]
          ? ring.length - 1
          : ring.length;
      if (count <= 0) return null;
      let sumLon = 0;
      let sumLat = 0;
      let sumAlt = 0;
      let hasAlt = false;
      for (let i = 0; i < count; i += 1) {
        const p = ring[i]!;
        sumLon += p[0];
        sumLat += p[1];
        if (p[2] !== undefined) {
          sumAlt += p[2];
          hasAlt = true;
        }
      }
      return hasAlt
        ? [sumLon / count, sumLat / count, sumAlt / count]
        : [sumLon / count, sumLat / count];
    }
  }
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function normalizeText(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

function extractPrimaryNames(feature: MapFeature): string[] {
  const props = feature.properties;
  const candidates = [
    props.name,
    props.RouteName,
    props.routeName,
    props.BusStopName,
    props.busStopName,
  ];
  const names: string[] = [];
  for (const item of candidates) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.length > 0) names.push(trimmed);
    }
  }
  return names;
}

function computeSearchScore(
  query: string,
  primaryNames: readonly string[],
  layerNorm: string,
  categoryNorm: string,
): number {
  let best = 0;
  for (const raw of primaryNames) {
    const norm = normalizeText(raw);
    if (norm === query) best = Math.max(best, 1000);
    else if (norm.startsWith(query)) best = Math.max(best, 700);
    else if (norm.includes(query)) best = Math.max(best, 400);
  }
  if (best > 0) return best;

  for (const meta of [layerNorm, categoryNorm]) {
    if (meta === query) best = Math.max(best, 300);
    else if (meta.startsWith(query)) best = Math.max(best, 200);
    else if (meta.includes(query)) best = Math.max(best, 100);
  }
  return best;
}

function haversineDistanceM(a: GeoPosition, b: GeoPosition): number {
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const sinLat = Math.sin(dLat * 0.5);
  const sinLon = Math.sin(dLon * 0.5);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function isScreenPointInPolygonRings(
  point: ScreenPoint,
  rings: readonly (readonly GeoPosition[])[],
  viewport: MapViewport,
): boolean {
  const outer = rings[0];
  if (!outer || outer.length < 3) return false;
  if (!isScreenPointInRing(point, outer, viewport)) return false;
  for (let r = 1; r < rings.length; r += 1) {
    const hole = rings[r];
    if (
      hole &&
      hole.length >= 3 &&
      isScreenPointInRing(point, hole, viewport)
    ) {
      return false;
    }
  }
  return true;
}

function isScreenPointInRing(
  point: ScreenPoint,
  ring: readonly GeoPosition[],
  viewport: MapViewport,
): boolean {
  const projected = ring.map((pos) =>
    projectGeoToScreen({ lon: pos[0], lat: pos[1] }, viewport),
  );
  let inside = false;
  for (let i = 0, j = projected.length - 1; i < projected.length; j = i++) {
    const pi = projected[i];
    const pj = projected[j];
    if (!pi || !pj) continue;
    const intersects =
      pi.y > point.y !== pj.y > point.y &&
      point.x <
        ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y || 1e-12) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}
