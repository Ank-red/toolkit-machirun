/**
 * 道路グラフ自動構築モジュール（内部共通・`./routing` から再エクスポート）
 *
 * 2D/3D GeoJSON `LineString` / `MultiLineString` 群から端点・T 字・水平交差
 * スナップと立体交差分離（`|Δy| > 2.5m`）を行って `RoadGraph` を構築する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { geoToWorld, isPlanarWorldGeoJson } from "./geo.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  GeoPosition,
  MapFeatureCollection,
  RoadEdge,
  RoadGraph,
  RoadNode,
  RoadStructure,
  TravelMode,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 既定のノード統合スナップ距離（メートル） */
export const DEFAULT_SNAP_TOLERANCE_M = 1.5;

/** 既定の立体交差分離標高差閾値（メートル） */
export const DEFAULT_GRADE_SEPARATION_M = 2.5;

/** 幾何計算の微小許容値 */
export const ROUTING_EPSILON = 1e-6;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 道路グラフ構築入力レイヤー */
export interface RoadGraphInputLayer {
  /** レイヤー ID */
  readonly layerId: string;
  /** 対象 GeoJSON FeatureCollection */
  readonly collection: MapFeatureCollection;
}

/** `buildRoadGraphFromGeoJson` のオプション */
export interface BuildRoadGraphOptions {
  /** 端点・中間スナップ許容距離（メートル、既定 `1.5`） */
  readonly snapToleranceM?: number;
  /** 立体交差として分離する鉛直差閾値（メートル、既定 `2.5`） */
  readonly gradeSeparationM?: number;
  /**
   * 入力座標をワールド `(x, y, z)` へ変換するパラメータ。
   * 入力 GeoJSON 座標が経緯度範囲（`|lon| <= 180 && |lat| <= 90`）かつ指定時は
   * `[lon, lat, alt?]` を `geoToWorld` でメートル空間 `(x, y, z)` へ変換し、
   * 省略時または平面座標入力時は `[x, z, y?]` の平面ワールド座標として扱う。
   */
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** 既定の一方通行フラグ（既定 `false`） */
  readonly defaultOneWay?: boolean;
}

interface MutableNode {
  id: string;
  x: number;
  y: number;
  z: number;
  layerId: string;
}

interface RawPolyline {
  layerId: string;
  points: WorldPoint[];
  oneWay: boolean;
  widthM?: number;
  name?: string;
  roadClass?: "arterial" | "street" | "footway" | "transit";
  allowedModes?: readonly TravelMode[];
  speedLimitKmh?: number;
  supportCount?: number;
  routeId?: string;
  routeColor?: string;
  structure?: RoadStructure;
  isTunnel: boolean;
  isTunnelOutput?: boolean;
  junction?: "roundabout";
}

interface SplitCandidate {
  t: number;
  segIndex: number;
  nodeId: string;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 2D/3D GeoJSON `LineString` / `MultiLineString` 群から道路グラフを自動構築する
 *
 * 端点・T 字・水平交差点をスナップ統合し、鉛直差が `gradeSeparationM`（既定 `2.5m`）を
 * 超える立体交差は結合せずに分離する。
 *
 * @param inputs レイヤー単位の入力 GeoJSON 配列
 * @param options スナップ距離・立体交差閾値・座標変換設定
 * @returns 構築された `RoadGraph`
 */
export function buildRoadGraphFromGeoJson(
  inputs: readonly RoadGraphInputLayer[],
  options: BuildRoadGraphOptions = {},
): RoadGraph {
  const snapToleranceM = Math.max(
    0.01,
    options.snapToleranceM ?? DEFAULT_SNAP_TOLERANCE_M,
  );
  const gradeSeparationM = Math.max(
    0.01,
    options.gradeSeparationM ?? DEFAULT_GRADE_SEPARATION_M,
  );
  const defaultOneWay = options.defaultOneWay ?? false;

  const polylines = extractPolylines(inputs, options, defaultOneWay);
  const nodes: MutableNode[] = [];
  const getOrCreateNode = (
    p: WorldPoint,
    layerId: string,
    allowedNodeIds?: Set<string>,
  ): MutableNode => {
    let best: MutableNode | null = null;
    let bestDist = snapToleranceM;
    for (const node of nodes) {
      if (allowedNodeIds && !allowedNodeIds.has(node.id)) continue;
      if (Math.abs(node.y - p.y) > gradeSeparationM) continue;
      const d = Math.hypot(node.x - p.x, node.z - p.z);
      if (d <= bestDist) {
        bestDist = d;
        best = node;
      }
    }
    if (best) return best;
    const created: MutableNode = {
      id: `n${nodes.length}`,
      x: p.x,
      y: p.y,
      z: p.z,
      layerId,
    };
    nodes.push(created);
    allowedNodeIds?.add(created.id);
    return created;
  };

  const polylineSplits = new Map<number, SplitCandidate[]>();
  const addSplit = (
    polyIdx: number,
    segIndex: number,
    t: number,
    nodeId: string,
  ): void => {
    const list = polylineSplits.get(polyIdx) ?? [];
    if (
      !list.some(
        (item) =>
          item.segIndex === segIndex &&
          (item.nodeId === nodeId || Math.abs(item.t - t) < ROUTING_EPSILON),
      )
    ) {
      list.push({ segIndex, t, nodeId });
      polylineSplits.set(polyIdx, list);
    }
  };

  const tunnelNodeIds = new Set<string>();
  const nonTunnelNodeIds = new Set<string>();
  const endpointNodeIds = polylines.map((poly) => {
    const start = getOrCreateNode(poly.points[0]!, poly.layerId).id;
    const end = getOrCreateNode(
      poly.points[poly.points.length - 1]!,
      poly.layerId,
    ).id;
    const bucket = poly.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    bucket.add(start);
    bucket.add(end);
    return { start, end };
  });

  collectTJunctionSplits(
    polylines,
    nodes,
    tunnelNodeIds,
    nonTunnelNodeIds,
    snapToleranceM,
    gradeSeparationM,
    addSplit,
  );
  collectCrossingSplits(
    polylines,
    tunnelNodeIds,
    nonTunnelNodeIds,
    gradeSeparationM,
    getOrCreateNode,
    addSplit,
  );
  collectIntermediateVertexSnaps(
    polylines,
    endpointNodeIds,
    tunnelNodeIds,
    nonTunnelNodeIds,
    snapToleranceM,
    gradeSeparationM,
    getOrCreateNode,
    addSplit,
  );

  const nodeMap = new Map<string, MutableNode>();
  for (const n of nodes) nodeMap.set(n.id, n);

  const edges = buildEdgesFromPolylines(
    polylines,
    endpointNodeIds,
    polylineSplits,
    nodeMap,
  );

  return {
    schemaVersion: 1,
    nodes: nodes.map((n) => ({
      id: n.id,
      x: n.x,
      z: n.z,
      y: n.y,
      layerId: n.layerId,
    })),
    edges,
  };
}

/** 3D ユークリッド距離を算出する */
export function distance3D(a: WorldPoint, b: WorldPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}

/** 3D 折れ線全長を算出する */
export function computePolylineLength3D(points: readonly WorldPoint[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i += 1) {
    len += distance3D(points[i - 1]!, points[i]!);
  }
  return len;
}

/** ノードを `WorldPoint` へ変換する */
export function nodeToPoint(node: {
  x: number;
  y: number;
  z: number;
}): WorldPoint {
  return { x: node.x, y: node.y, z: node.z };
}

/** エッジの 3D 座標列を解決する */
export function getEdgePoints(
  edge: RoadEdge,
  nodeMap: Map<string, RoadNode>,
): readonly WorldPoint[] {
  if (edge.points && edge.points.length >= 2) {
    return edge.points;
  }
  const from = nodeMap.get(edge.from);
  const to = nodeMap.get(edge.to);
  if (!from || !to) return [];
  return [nodeToPoint(from), nodeToPoint(to)];
}

/** 2D 水平面上の点から線分への最近接投影点を算出する */
export function projectPointToSegment2D(
  p: { x: number; z: number },
  a: WorldPoint,
  b: WorldPoint,
): { x: number; z: number; t: number; distanceM: number } {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= ROUTING_EPSILON) {
    return {
      x: a.x,
      z: a.z,
      t: 0,
      distanceM: Math.hypot(p.x - a.x, p.z - a.z),
    };
  }
  const rawT = ((p.x - a.x) * dx + (p.z - a.z) * dz) / lenSq;
  const t = Math.min(1, Math.max(0, rawT));
  const x = a.x + t * dx;
  const z = a.z + t * dz;
  return { x, z, t, distanceM: Math.hypot(p.x - x, p.z - z) };
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function collectTJunctionSplits(
  polylines: readonly RawPolyline[],
  nodes: readonly MutableNode[],
  tunnelNodeIds: ReadonlySet<string>,
  nonTunnelNodeIds: ReadonlySet<string>,
  snapToleranceM: number,
  gradeSeparationM: number,
  addSplit: (
    polyIdx: number,
    segIdx: number,
    t: number,
    nodeId: string,
  ) => void,
): void {
  for (let pIdx = 0; pIdx < polylines.length; pIdx += 1) {
    const poly = polylines[pIdx]!;
    const allowedNodeIds = poly.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    for (let s = 0; s < poly.points.length - 1; s += 1) {
      const a = poly.points[s]!;
      const b = poly.points[s + 1]!;
      for (const node of nodes) {
        // トンネルと非トンネル間の途中 T 字スナップを防止（共有坑口端点のみ許可）
        if (!allowedNodeIds.has(node.id)) continue;
        const proj = projectPointToSegment2D(node, a, b);
        const normalized = normalizePolylineSplit(
          s,
          proj.t,
          poly.points.length,
        );
        if (!normalized) continue;
        const interpY = a.y + (b.y - a.y) * proj.t;
        if (
          Math.abs(node.y - interpY) <= gradeSeparationM &&
          proj.distanceM <= snapToleranceM
        ) {
          addSplit(pIdx, normalized.segIndex, normalized.t, node.id);
        }
      }
    }
  }
}

function collectCrossingSplits(
  polylines: readonly RawPolyline[],
  tunnelNodeIds: Set<string>,
  nonTunnelNodeIds: Set<string>,
  gradeSeparationM: number,
  getOrCreateScopedNode: (
    p: WorldPoint,
    layerId: string,
    allowedNodeIds: Set<string>,
  ) => MutableNode,
  addSplit: (
    polyIdx: number,
    segIdx: number,
    t: number,
    nodeId: string,
  ) => void,
): void {
  for (let i = 0; i < polylines.length; i += 1) {
    const polyA = polylines[i]!;
    const allowedNodeIds = polyA.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    for (let j = i + 1; j < polylines.length; j += 1) {
      const polyB = polylines[j]!;
      // トンネルと非トンネルの途中交差分割を防止（共有坑口端点は事前統合済み）
      if (polyA.isTunnel !== polyB.isTunnel) continue;
      for (let sa = 0; sa < polyA.points.length - 1; sa += 1) {
        const a1 = polyA.points[sa]!;
        const a2 = polyA.points[sa + 1]!;
        for (let sb = 0; sb < polyB.points.length - 1; sb += 1) {
          const b1 = polyB.points[sb]!;
          const b2 = polyB.points[sb + 1]!;
          const hit = intersectSegments2D(a1, a2, b1, b2);
          if (!hit) continue;
          const yA = a1.y + (a2.y - a1.y) * hit.ta;
          const yB = b1.y + (b2.y - b1.y) * hit.tb;
          if (Math.abs(yA - yB) > gradeSeparationM) {
            // 立体交差は結合しない
            continue;
          }
          const normA = normalizePolylineSplit(sa, hit.ta, polyA.points.length);
          const normB = normalizePolylineSplit(sb, hit.tb, polyB.points.length);
          if (!normA && !normB) continue;
          const node = getOrCreateScopedNode(
            { x: hit.x, y: (yA + yB) * 0.5, z: hit.z },
            polyA.layerId,
            allowedNodeIds,
          );
          if (normA) {
            addSplit(i, normA.segIndex, normA.t, node.id);
          }
          if (normB) {
            addSplit(j, normB.segIndex, normB.t, node.id);
          }
        }
      }
    }
  }
}

function collectIntermediateVertexSnaps(
  polylines: readonly RawPolyline[],
  endpointNodeIds: readonly { start: string; end: string }[],
  tunnelNodeIds: Set<string>,
  nonTunnelNodeIds: Set<string>,
  snapToleranceM: number,
  gradeSeparationM: number,
  getOrCreateScopedNode: (
    p: WorldPoint,
    layerId: string,
    allowedNodeIds: Set<string>,
  ) => MutableNode,
  addSplit: (
    polyIdx: number,
    segIdx: number,
    t: number,
    nodeId: string,
  ) => void,
): void {
  for (let i = 0; i < polylines.length; i += 1) {
    const polyA = polylines[i]!;
    if (polyA.points.length < 3) continue;
    const allowedNodeIds = polyA.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    for (let j = 0; j < polylines.length; j += 1) {
      if (i === j) continue;
      const polyB = polylines[j]!;
      // 同一トンネル属性同士のみ中間頂点近接スナップを補完する
      if (polyA.isTunnel !== polyB.isTunnel) continue;
      for (let va = 1; va < polyA.points.length - 1; va += 1) {
        const pt = polyA.points[va]!;
        for (let sb = 0; sb < polyB.points.length - 1; sb += 1) {
          const b1 = polyB.points[sb]!;
          const b2 = polyB.points[sb + 1]!;
          const proj = projectPointToSegment2D(pt, b1, b2);
          if (proj.distanceM > snapToleranceM) continue;
          const interpY = b1.y + (b2.y - b1.y) * proj.t;
          if (Math.abs(pt.y - interpY) > gradeSeparationM) continue;
          const normB = normalizePolylineSplit(sb, proj.t, polyB.points.length);
          if (!normB) {
            const endNodeId =
              sb === 0 && proj.t <= ROUTING_EPSILON
                ? endpointNodeIds[j]!.start
                : endpointNodeIds[j]!.end;
            addSplit(i, va - 1, 1, endNodeId);
            continue;
          }
          const node = getOrCreateScopedNode(pt, polyA.layerId, allowedNodeIds);
          addSplit(i, va - 1, 1, node.id);
          addSplit(j, normB.segIndex, normB.t, node.id);
        }
      }
    }
  }
}

function normalizePolylineSplit(
  segIndex: number,
  t: number,
  pointCount: number,
): { segIndex: number; t: number } | null {
  const lastSegIndex = pointCount - 2;
  if (segIndex === 0 && t <= ROUTING_EPSILON) return null;
  if (segIndex === lastSegIndex && t >= 1 - ROUTING_EPSILON) return null;
  if (segIndex > 0 && t <= ROUTING_EPSILON) {
    return { segIndex: segIndex - 1, t: 1 };
  }
  if (segIndex < lastSegIndex && t >= 1 - ROUTING_EPSILON) {
    return { segIndex, t: 1 };
  }
  return { segIndex, t };
}

function buildEdgesFromPolylines(
  polylines: readonly RawPolyline[],
  endpointNodeIds: readonly { start: string; end: string }[],
  polylineSplits: Map<number, SplitCandidate[]>,
  nodeMap: Map<string, MutableNode>,
): RoadEdge[] {
  const edges: RoadEdge[] = [];
  for (let pIdx = 0; pIdx < polylines.length; pIdx += 1) {
    const poly = polylines[pIdx]!;
    const endpoints = endpointNodeIds[pIdx]!;
    const splits = (polylineSplits.get(pIdx) ?? []).sort((a, b) =>
      a.segIndex !== b.segIndex ? a.segIndex - b.segIndex : a.t - b.t,
    );

    const startNode = nodeMap.get(endpoints.start)!;
    let currentFromId = startNode.id;
    let currentPoints: WorldPoint[] = [nodeToPoint(startNode)];
    let splitCursor = 0;

    for (let s = 0; s < poly.points.length - 1; s += 1) {
      const b = poly.points[s + 1]!;
      while (
        splitCursor < splits.length &&
        splits[splitCursor]!.segIndex === s
      ) {
        const split = splits[splitCursor]!;
        splitCursor += 1;
        if (split.nodeId === currentFromId) continue;
        const targetNode = nodeMap.get(split.nodeId)!;
        const targetPt = nodeToPoint(targetNode);
        if (
          distance3D(currentPoints[currentPoints.length - 1]!, targetPt) >
          ROUTING_EPSILON
        ) {
          currentPoints.push(targetPt);
        }
        pushEdgeIfValid(
          edges,
          currentFromId,
          targetNode.id,
          currentPoints,
          poly,
        );
        currentFromId = targetNode.id;
        currentPoints = [targetPt];
      }
      if (s < poly.points.length - 2) {
        if (
          distance3D(currentPoints[currentPoints.length - 1]!, b) >
          ROUTING_EPSILON
        ) {
          currentPoints.push(b);
        }
      } else {
        const endNode = nodeMap.get(endpoints.end)!;
        const endPt = nodeToPoint(endNode);
        if (
          distance3D(currentPoints[currentPoints.length - 1]!, endPt) >
          ROUTING_EPSILON
        ) {
          currentPoints.push(endPt);
        }
        pushEdgeIfValid(edges, currentFromId, endNode.id, currentPoints, poly);
      }
    }
  }
  return edges;
}

function extractPolylines(
  inputs: readonly RoadGraphInputLayer[],
  options: BuildRoadGraphOptions,
  defaultOneWay: boolean,
): RawPolyline[] {
  const hasPlanarCoords =
    options.coordinateTransform !== undefined &&
    inputs.some((input) => isPlanarWorldGeoJson(input.collection));
  const activeTransform = hasPlanarCoords
    ? undefined
    : options.coordinateTransform;

  const result: RawPolyline[] = [];
  for (const input of inputs) {
    for (const feature of input.collection.features) {
      const { geometry, properties } = feature;
      if (
        properties.category === "railway" ||
        properties.featureKind === "railway"
      ) {
        continue;
      }
      const oneWay =
        typeof properties.oneWay === "boolean"
          ? properties.oneWay
          : defaultOneWay;
      const widthM =
        typeof properties.widthM === "number" &&
        Number.isFinite(properties.widthM)
          ? properties.widthM
          : undefined;
      const name =
        typeof properties.name === "string" && properties.name.length > 0
          ? properties.name
          : undefined;
      const roadClass = parseRoadClass(properties.roadClass);
      const allowedModes = parseAllowedModes(properties.allowedModes);
      const speedLimitKmh =
        typeof properties.speedLimitKmh === "number" &&
        Number.isFinite(properties.speedLimitKmh) &&
        properties.speedLimitKmh > 0
          ? properties.speedLimitKmh
          : undefined;
      const supportCount =
        typeof properties.supportCount === "number" &&
        Number.isFinite(properties.supportCount) &&
        properties.supportCount >= 0
          ? properties.supportCount
          : undefined;
      const routeId =
        typeof properties.routeId === "string" && properties.routeId.length > 0
          ? properties.routeId
          : typeof properties.RouteId === "string" &&
              properties.RouteId.length > 0
            ? properties.RouteId
            : undefined;
      const routeColor =
        typeof properties.routeColor === "string" &&
        properties.routeColor.length > 0
          ? properties.routeColor
          : typeof properties.color === "string" && properties.color.length > 0
            ? properties.color
            : undefined;
      const structureInfo = parseRoadStructure(
        properties.structure,
        properties.isTunnel,
      );
      const junction =
        properties.junction === "roundabout" ? "roundabout" : undefined;
      const lineLists =
        geometry.type === "LineString"
          ? [geometry.coordinates]
          : geometry.type === "MultiLineString"
            ? geometry.coordinates
            : [];
      for (const line of lineLists) {
        const pts = convertPositionsToWorld(line, activeTransform);
        if (pts.length >= 2) {
          result.push({
            layerId: input.layerId,
            points: pts,
            oneWay,
            isTunnel: structureInfo.isTunnel,
            ...(structureInfo.structure
              ? { structure: structureInfo.structure }
              : {}),
            ...(structureInfo.isTunnelOutput !== undefined
              ? { isTunnelOutput: structureInfo.isTunnelOutput }
              : {}),
            ...(junction ? { junction } : {}),
            ...(widthM !== undefined ? { widthM } : {}),
            ...(name ? { name } : {}),
            ...(roadClass ? { roadClass } : {}),
            ...(allowedModes ? { allowedModes } : {}),
            ...(speedLimitKmh !== undefined ? { speedLimitKmh } : {}),
            ...(supportCount !== undefined ? { supportCount } : {}),
            ...(routeId ? { routeId } : {}),
            ...(routeColor ? { routeColor } : {}),
          });
        }
      }
    }
  }
  return result;
}

function convertPositionsToWorld(
  positions: readonly GeoPosition[],
  transform?: WorldCoordinateTransform,
): WorldPoint[] {
  if (!transform) {
    return positions.map((pos) => ({ x: pos[0], z: pos[1], y: pos[2] ?? 0 }));
  }
  return positions.map((pos) =>
    geoToWorld({ lon: pos[0], lat: pos[1], alt: pos[2] ?? 0 }, transform),
  );
}

function pushEdgeIfValid(
  edges: RoadEdge[],
  fromId: string,
  toId: string,
  points: readonly WorldPoint[],
  poly: RawPolyline,
): void {
  if (fromId === toId || points.length < 2) return;
  const lengthM = computePolylineLength3D(points);
  if (lengthM <= ROUTING_EPSILON) return;
  edges.push({
    id: `e${edges.length}`,
    from: fromId,
    to: toId,
    oneWay: poly.oneWay,
    lengthM,
    layerId: poly.layerId,
    points: [...points],
    ...(poly.widthM !== undefined ? { widthM: poly.widthM } : {}),
    ...(poly.name ? { name: poly.name } : {}),
    ...(poly.roadClass ? { roadClass: poly.roadClass } : {}),
    ...(poly.allowedModes ? { allowedModes: [...poly.allowedModes] } : {}),
    ...(poly.speedLimitKmh !== undefined
      ? { speedLimitKmh: poly.speedLimitKmh }
      : {}),
    ...(poly.supportCount !== undefined
      ? { supportCount: poly.supportCount }
      : {}),
    ...(poly.routeId ? { routeId: poly.routeId } : {}),
    ...(poly.routeColor ? { routeColor: poly.routeColor } : {}),
    ...(poly.structure ? { structure: poly.structure } : {}),
    ...(poly.isTunnelOutput !== undefined
      ? { isTunnel: poly.isTunnelOutput }
      : {}),
    ...(poly.junction ? { junction: poly.junction } : {}),
  });
}

function parseRoadStructure(
  rawStructure: unknown,
  rawIsTunnel: unknown,
): { structure?: RoadStructure; isTunnel: boolean; isTunnelOutput?: boolean } {
  const parsed: RoadStructure | undefined =
    rawStructure === "surface" ||
    rawStructure === "bridge" ||
    rawStructure === "tunnel"
      ? rawStructure
      : undefined;
  if (parsed === "tunnel") {
    return { structure: "tunnel", isTunnel: true, isTunnelOutput: true };
  }
  if (rawIsTunnel === true) {
    return {
      structure: parsed ?? "tunnel",
      isTunnel: true,
      isTunnelOutput: true,
    };
  }
  if (rawIsTunnel === false) {
    return {
      ...(parsed ? { structure: parsed } : {}),
      isTunnel: false,
      isTunnelOutput: false,
    };
  }
  return { ...(parsed ? { structure: parsed } : {}), isTunnel: false };
}

function parseRoadClass(
  raw: unknown,
): "arterial" | "street" | "footway" | "transit" | undefined {
  return raw === "arterial" ||
    raw === "street" ||
    raw === "footway" ||
    raw === "transit"
    ? raw
    : undefined;
}

function parseAllowedModes(raw: unknown): readonly TravelMode[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const modes: TravelMode[] = [];
  for (const item of raw) {
    if (
      (item === "driving" || item === "transit" || item === "walking") &&
      !modes.includes(item)
    ) {
      modes.push(item);
    }
  }
  return modes.length > 0 ? modes : undefined;
}

function intersectSegments2D(
  a1: WorldPoint,
  a2: WorldPoint,
  b1: WorldPoint,
  b2: WorldPoint,
): { x: number; z: number; ta: number; tb: number } | null {
  const dax = a2.x - a1.x;
  const daz = a2.z - a1.z;
  const dbx = b2.x - b1.x;
  const dbz = b2.z - b1.z;
  const denom = dax * dbz - daz * dbx;
  if (Math.abs(denom) <= ROUTING_EPSILON) return null;
  const rx = b1.x - a1.x;
  const rz = b1.z - a1.z;
  const ta = (rx * dbz - rz * dbx) / denom;
  const tb = (rx * daz - rz * dax) / denom;
  if (
    ta < -ROUTING_EPSILON ||
    ta > 1 + ROUTING_EPSILON ||
    tb < -ROUTING_EPSILON ||
    tb > 1 + ROUTING_EPSILON
  ) {
    return null;
  }
  const clampedTa = Math.min(1, Math.max(0, ta));
  const clampedTb = Math.min(1, Math.max(0, tb));
  return {
    x: a1.x + clampedTa * dax,
    z: a1.z + clampedTa * daz,
    ta: clampedTa,
    tb: clampedTb,
  };
}
