/**
 * クラウド地図向け経路端点候補抽出・最寄り道路ノード解決モジュール
 *
 * `./cloud.ts` から再エクスポートし、`@ankred/toolkit-machirun/cloud` の単一窓口を維持する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { geoToWorld, isPlanarWorldGeoJson } from "./geo.ts";
import { isMapLayerCategory } from "./layers.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  GeoPosition,
  MapFeature,
  MapLayerCategory,
  MapLayerSource,
  RoadGraph,
  RouteEndpointOption,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** スポット→最寄り道路ノードのスナップ既定許容距離（メートル） */
export const DEFAULT_MAX_SNAP_DISTANCE_M = 200;

/** 経路端点候補のカテゴリ優先度（大きいほど優先、未登録カテゴリは除外） */
const ENDPOINT_CATEGORY_PRIORITY: Partial<Record<MapLayerCategory, number>> = {
  "bus-stop": 5,
  public: 4,
  tourism: 3,
  landmark: 2,
  shop: 1,
  building: 0,
};

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 名前付き地物を最寄り道路ノードへ対応付け、ID 一意の経路端点候補一覧を生成する
 *
 * カテゴリ優先度は `bus-stop` > `public` > `tourism` > `landmark` > `shop` > `building` とし、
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
    const isPlanar = isPlanarWorldGeoJson(layer.collection);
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
        isPlanar,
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
  const isPlanar = isPlanarWorldGeoJson({
    type: "FeatureCollection",
    features: [feature],
  });
  return (
    findNearestRoadNode(feature, roadGraph, transform, limitM, isPlanar)
      ?.nodeId ?? null
  );
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function findNearestRoadNode(
  feature: MapFeature,
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM: number,
  isPlanar: boolean,
): { nodeId: string; distM: number } | null {
  const anchor = extractFeatureAnchorPosition(feature);
  if (!anchor) return null;
  const worldPt: WorldPoint = isPlanar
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
