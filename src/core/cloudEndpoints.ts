/**
 * クラウド地図向け経路端点候補抽出・エッジ投影アンカー解決モジュール
 *
 * `./cloud.ts` から再エクスポートし、`@ankred/toolkit-machirun/cloud` の単一窓口を維持する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { geoToWorld, isPlanarWorldGeoJson } from "./geo.ts";
import { isMapLayerCategory } from "./layers.ts";
import { getEdgePoints, projectPointToSegment2D } from "./roadGraph.ts";
import { SpatialBoxGrid } from "./roadGraphSpatial.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  GeoPosition,
  MapFeature,
  MapLayerCategory,
  MapLayerSource,
  RoadEdge,
  RoadGraph,
  RoadNode,
  RouteEndpointOption,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** スポット→道路エッジ／ノードのスナップ既定許容距離（メートル） */
const DEFAULT_MAX_SNAP_DISTANCE_M = 200;

/** 同一名称・近接重複とみなして統合する水平距離閾値（メートル） */
const DUPLICATE_ENDPOINT_DISTANCE_M = 2.0;

/** 3D 地物がトンネルより上方にある場合の誤吸着抑止ペナルティ（メートル相当） */
const TUNNEL_SURFACE_PENALTY_M = 50;

/** 経路端点候補のカテゴリ優先度（大きいほど優先、未登録カテゴリは除外） */
const ENDPOINT_CATEGORY_PRIORITY: Partial<Record<MapLayerCategory, number>> = {
  "bus-stop": 5,
  public: 4,
  tourism: 3,
  landmark: 2,
  shop: 1,
  building: 0,
};

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 地物から解決された道路上の接続アンカー */
export interface ResolvedFeatureRouteAnchor {
  /** エッジ投影済み（またはノード参照）の 3D 接続座標 */
  readonly point: WorldPoint;
  /** 近傍の参照道路ノード ID（後方互換・補助参照） */
  readonly nodeId: string;
  /** 投影先エッジ ID（エッジ不在のフォールバック時は `undefined`） */
  readonly edgeId?: string;
  /** 地物代表座標から接続点までの水平距離（メートル） */
  readonly distanceM: number;
  /** 元地物が標高情報を持たない 2D 座標由来か */
  readonly is2D: boolean;
}

/** `resolveFeatureRouteAnchor` のオプション */
export interface ResolveEndpointOptions {
  /** 許容する最大水平距離（メートル、既定 `200`） */
  readonly maxSnapDistanceM?: number;
  /** 入力地物を平面ワールド座標として扱うか（省略時は自動判定） */
  readonly isPlanar?: boolean;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 名前付き地物を道路エッジ線分へ投影対応付けし、施設固有 ID を持つ経路端点候補一覧を生成する
 *
 * - 長大エッジの中間沿道施設もエッジ直交投影により漏れなく抽出する。
 * - 同一交差点周辺の複数店舗を破棄せず全件保持し、正規化名称一致かつ 2m 以内の完全重複のみ統合する。
 * - 2D 地物ではトンネル内部エッジを除外し、地上・橋梁エッジへ優先吸着させる。
 */
export function extractNamedRouteEndpoints(
  layers: readonly MapLayerSource[],
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM: number = DEFAULT_MAX_SNAP_DISTANCE_M,
): RouteEndpointOption[] {
  if (roadGraph.nodes.length === 0 && roadGraph.edges.length === 0) return [];
  const limitM =
    Number.isFinite(maxSnapDistanceM) && maxSnapDistanceM > 0
      ? maxSnapDistanceM
      : DEFAULT_MAX_SNAP_DISTANCE_M;
  const nodeMap = buildNodeMap(roadGraph);
  const edgeGrid = buildEdgeSpatialGrid(roadGraph, nodeMap);

  interface CandidateRecord {
    readonly option: RouteEndpointOption;
    readonly anchorPt: WorldPoint;
    readonly normalizedLabel: string;
    readonly priority: number;
    readonly distM: number;
  }

  const accepted: CandidateRecord[] = [];
  const usedIds = new Set<string>();

  for (const layer of layers) {
    const isPlanar = isPlanarWorldGeoJson(layer.collection);
    const features = layer.collection.features;
    for (let idx = 0; idx < features.length; idx += 1) {
      const feature = features[idx];
      if (!feature) continue;
      const rawName = feature.properties.name;
      if (typeof rawName !== "string") continue;
      const label = rawName.trim();
      if (label.length === 0) continue;

      const category = isMapLayerCategory(feature.properties.category)
        ? feature.properties.category
        : layer.entry.category;
      const priority = ENDPOINT_CATEGORY_PRIORITY[category];
      if (priority === undefined) continue;

      const extracted = extractFeatureWorldPoint(feature, transform, isPlanar);
      if (!extracted) continue;
      const anchor = snapWorldPointToRoadGraph({
        worldPt: extracted.worldPt,
        is2D: extracted.is2D,
        roadGraph,
        nodeMap,
        maxSnapDistanceM: limitM,
        edgeGrid,
      });
      if (!anchor) continue;

      const normalizedLabel = label.toLocaleLowerCase("ja");
      const dupIdx = accepted.findIndex(
        (existing) =>
          existing.normalizedLabel === normalizedLabel &&
          Math.hypot(
            existing.anchorPt.x - extracted.worldPt.x,
            existing.anchorPt.z - extracted.worldPt.z,
          ) <= DUPLICATE_ENDPOINT_DISTANCE_M,
      );

      if (dupIdx >= 0) {
        const current = accepted[dupIdx]!;
        if (
          priority > current.priority ||
          (priority === current.priority && anchor.distanceM < current.distM)
        ) {
          accepted[dupIdx] = {
            option: {
              ...current.option,
              label,
              category,
              point: anchor.point,
              nodeId: anchor.nodeId,
              is2D: anchor.is2D,
            },
            anchorPt: extracted.worldPt,
            normalizedLabel,
            priority,
            distM: anchor.distanceM,
          };
        }
        continue;
      }

      const baseId = buildUniquePoiId(layer.entry.id, feature, idx, usedIds);
      accepted.push({
        option: {
          id: baseId,
          label,
          category,
          point: anchor.point,
          nodeId: anchor.nodeId,
          is2D: anchor.is2D,
        },
        anchorPt: extracted.worldPt,
        normalizedLabel,
        priority,
        distM: anchor.distanceM,
      });
    }
  }

  return accepted
    .sort((a, b) =>
      b.priority !== a.priority
        ? b.priority - a.priority
        : a.option.label.localeCompare(b.option.label, "ja"),
    )
    .map((entry) => entry.option);
}

/**
 * 指定地物の代表座標から道路グラフ上の最適接続アンカー（エッジ投影点・参照ノード）を解決する
 */
export function resolveFeatureRouteAnchor(
  feature: MapFeature,
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  optionsOrMaxDist:
    number | ResolveEndpointOptions = DEFAULT_MAX_SNAP_DISTANCE_M,
): ResolvedFeatureRouteAnchor | null {
  const opts: ResolveEndpointOptions =
    typeof optionsOrMaxDist === "number"
      ? { maxSnapDistanceM: optionsOrMaxDist }
      : optionsOrMaxDist;
  const limitM =
    opts.maxSnapDistanceM !== undefined &&
    Number.isFinite(opts.maxSnapDistanceM) &&
    opts.maxSnapDistanceM > 0
      ? opts.maxSnapDistanceM
      : DEFAULT_MAX_SNAP_DISTANCE_M;
  const isPlanar =
    opts.isPlanar ??
    isPlanarWorldGeoJson({
      type: "FeatureCollection",
      features: [feature],
    });
  const extracted = extractFeatureWorldPoint(feature, transform, isPlanar);
  if (!extracted) return null;
  return snapWorldPointToRoadGraph({
    worldPt: extracted.worldPt,
    is2D: extracted.is2D,
    roadGraph,
    nodeMap: buildNodeMap(roadGraph),
    maxSnapDistanceM: limitM,
  });
}

/**
 * 指定地物の代表座標をワールド空間へ変換し、最寄りの道路ノード ID を返す（後方互換ラッパー）
 */
export function resolveFeatureNearestRoadNodeId(
  feature: MapFeature,
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM: number = DEFAULT_MAX_SNAP_DISTANCE_M,
): string | null {
  return (
    resolveFeatureRouteAnchor(feature, roadGraph, transform, maxSnapDistanceM)
      ?.nodeId ?? null
  );
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function buildNodeMap(roadGraph: RoadGraph): Map<string, RoadNode> {
  const map = new Map<string, RoadNode>();
  for (const node of roadGraph.nodes) map.set(node.id, node);
  return map;
}

function isEdgeTunnel(edge: RoadEdge): boolean {
  return edge.isTunnel === true || edge.structure === "tunnel";
}

function buildEdgeSpatialGrid(
  roadGraph: RoadGraph,
  nodeMap: Map<string, RoadNode>,
): SpatialBoxGrid | null {
  if (roadGraph.edges.length === 0) return null;
  const grid = new SpatialBoxGrid(64);
  for (let i = 0; i < roadGraph.edges.length; i += 1) {
    const pts = getEdgePoints(roadGraph.edges[i]!, nodeMap);
    if (pts.length < 2) continue;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (const pt of pts) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.z < minZ) minZ = pt.z;
      if (pt.z > maxZ) maxZ = pt.z;
    }
    grid.insert(i, { minX, maxX, minZ, maxZ });
  }
  return grid;
}

interface SnapWorldPointParams {
  readonly worldPt: WorldPoint;
  readonly is2D: boolean;
  readonly roadGraph: RoadGraph;
  readonly nodeMap: Map<string, RoadNode>;
  readonly maxSnapDistanceM: number;
  readonly edgeGrid?: SpatialBoxGrid | null;
}

function resolveClosestEdgeAnchor(
  params: SnapWorldPointParams,
  edge: RoadEdge,
): {
  anchor: ResolvedFeatureRouteAnchor;
  score: number;
  tunnel: boolean;
} | null {
  const { worldPt, is2D, nodeMap, maxSnapDistanceM } = params;
  const pts = getEdgePoints(edge, nodeMap);
  if (pts.length < 2) return null;
  const tunnel = isEdgeTunnel(edge);
  let bestAnchor: ResolvedFeatureRouteAnchor | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const proj = projectPointToSegment2D(worldPt, a, b);
    if (proj.distanceM > maxSnapDistanceM) continue;
    const interpY = a.y + (b.y - a.y) * proj.t;
    const pt: WorldPoint = { x: proj.x, y: interpY, z: proj.z };
    const nodeId = resolveCloserEdgeNodeId(edge, pt, nodeMap);

    const elevDiff = is2D ? 0 : Math.abs(worldPt.y - interpY);
    const tunnelPenalty =
      !is2D && tunnel && worldPt.y > interpY + 3.0
        ? TUNNEL_SURFACE_PENALTY_M
        : 0;
    const score = proj.distanceM + elevDiff * 1.5 + tunnelPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestAnchor = {
        point: pt,
        nodeId,
        edgeId: edge.id,
        distanceM: proj.distanceM,
        is2D,
      };
    }
  }

  return bestAnchor ? { anchor: bestAnchor, score: bestScore, tunnel } : null;
}

function snapWorldPointToRoadGraph(
  params: SnapWorldPointParams,
): ResolvedFeatureRouteAnchor | null {
  const {
    worldPt,
    is2D,
    roadGraph,
    maxSnapDistanceM,
    edgeGrid = null,
  } = params;
  if (roadGraph.edges.length > 0) {
    const candidateIndices = edgeGrid
      ? edgeGrid.query(
          worldPt.x - maxSnapDistanceM,
          worldPt.x + maxSnapDistanceM,
          worldPt.z - maxSnapDistanceM,
          worldPt.z + maxSnapDistanceM,
        )
      : roadGraph.edges.map((_, idx) => idx);
    let bestSurface: ResolvedFeatureRouteAnchor | null = null;
    let bestSurfaceScore = Number.POSITIVE_INFINITY;
    let bestTunnel: ResolvedFeatureRouteAnchor | null = null;
    let bestTunnelScore = Number.POSITIVE_INFINITY;

    for (const edgeIdx of candidateIndices) {
      const edge = roadGraph.edges[edgeIdx]!;
      const hit = resolveClosestEdgeAnchor(params, edge);
      if (!hit) continue;
      if (hit.tunnel && hit.score < bestTunnelScore) {
        bestTunnelScore = hit.score;
        bestTunnel = hit.anchor;
      } else if (!hit.tunnel && hit.score < bestSurfaceScore) {
        bestSurfaceScore = hit.score;
        bestSurface = hit.anchor;
      }
    }

    if (is2D) {
      return bestSurface ?? bestTunnel;
    }
    if (!bestSurface) return bestTunnel;
    if (!bestTunnel) return bestSurface;
    return bestTunnelScore < bestSurfaceScore ? bestTunnel : bestSurface;
  }

  // エッジ不在時はノードフォールバック
  let bestNode: RoadNode | null = null;
  let bestDist = maxSnapDistanceM;
  for (const node of roadGraph.nodes) {
    const dist = Math.hypot(node.x - worldPt.x, node.z - worldPt.z);
    if (dist <= bestDist) {
      bestDist = dist;
      bestNode = node;
    }
  }
  return bestNode
    ? {
        point: { x: bestNode.x, y: bestNode.y, z: bestNode.z },
        nodeId: bestNode.id,
        distanceM: bestDist,
        is2D,
      }
    : null;
}

function resolveCloserEdgeNodeId(
  edge: RoadEdge,
  pt: WorldPoint,
  nodeMap: ReadonlyMap<string, RoadNode>,
): string {
  const fromNode = nodeMap.get(edge.from);
  const toNode = nodeMap.get(edge.to);
  if (!fromNode || !toNode) return edge.from;
  const fromDist = Math.hypot(fromNode.x - pt.x, fromNode.z - pt.z);
  const toDist = Math.hypot(toNode.x - pt.x, toNode.z - pt.z);
  return fromDist <= toDist ? fromNode.id : toNode.id;
}

function resolveRawPoiToken(feature: MapFeature, index: number): string {
  if (feature.id !== undefined && String(feature.id).trim().length > 0) {
    return String(feature.id).trim();
  }
  if (
    typeof feature.properties.id === "string" &&
    feature.properties.id.trim().length > 0
  ) {
    return feature.properties.id.trim();
  }
  return String(index);
}

function buildUniquePoiId(
  layerId: string,
  feature: MapFeature,
  index: number,
  usedIds: Set<string>,
): string {
  const rawToken = resolveRawPoiToken(feature, index);
  const safeLayer = layerId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeToken = rawToken.replace(/[^a-zA-Z0-9_.:-]/g, "_");
  let id = `poi:${safeLayer}:${safeToken}`;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `poi:${safeLayer}:${safeToken}_${suffix}`;
    suffix += 1;
  }
  usedIds.add(id);
  return id;
}

function extractFeatureWorldPoint(
  feature: MapFeature,
  transform: WorldCoordinateTransform,
  isPlanar: boolean,
): { worldPt: WorldPoint; is2D: boolean } | null {
  const anchor = extractFeatureAnchorPosition(feature);
  if (!anchor) return null;
  const rawAlt = anchor[2];
  const hasFiniteAlt = typeof rawAlt === "number" && Number.isFinite(rawAlt);
  const alt = hasFiniteAlt ? rawAlt : 0;
  const worldPt: WorldPoint = isPlanar
    ? { x: anchor[0], y: alt, z: anchor[1] }
    : geoToWorld({ lon: anchor[0], lat: anchor[1], alt }, transform);
  return { worldPt, is2D: !hasFiniteAlt };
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
        if (pos[2] !== undefined && Number.isFinite(pos[2])) {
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
