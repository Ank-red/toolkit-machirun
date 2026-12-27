/**
 * 道路グラフへの位置スナップ・立体交差／トンネル分離判定モジュール（`routing.ts` 内部・再エクスポート用）
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  computePolylineLength3D,
  DEFAULT_GRADE_SEPARATION_M,
  distance3D,
  getEdgePoints,
  projectPointToSegment2D,
  ROUTING_EPSILON,
} from "./roadGraph.ts";
import { computeHeadingDeg, shortestAngleDiffDeg } from "./routeGuidance.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  RoadEdge,
  RoadGraph,
  RoadNode,
  RouteSnapMode,
  TravelMode,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** `"3d-strict"` スナップモード時の既定許容鉛直差（メートル） */
export const DEFAULT_STRICT_ELEVATION_DIFF_M = 3.5;

const TUNNEL_HINT_MISMATCH_PENALTY_M = 25;
const SURFACE_OVER_TUNNEL_MAX_EXTRA_DIST_M = 25;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** グラフスナップ結果 */
export interface RoadSnapResult {
  /** スナップ先エッジ ID */
  readonly edgeId: string;
  /** エッジ上の最近接 3D ワールド座標 */
  readonly point: WorldPoint;
  /** 入力座標からの水平距離（メートル） */
  readonly distanceM: number;
  /** 入力座標からの鉛直差絶対値（メートル） */
  readonly elevationDiffM: number;
  /** エッジ折れ線上の正規化位置（0 〜 1） */
  readonly ratio: number;
  /** エッジ始点からの距離（メートル） */
  readonly distanceFromStartM: number;
  /** スナップ先エッジの進行方位角（度、0〜360） */
  readonly edgeHeadingDeg: number;
}

/** `snapPositionToRoadGraph` のオプション */
export interface SnapToRoadOptions {
  /** 現在進行方位角（度、0〜360、指定時は方向一致を優遇） */
  readonly yawDeg?: number;
  /** 許容する最大水平距離（メートル、既定 `Infinity`） */
  readonly maxDistanceM?: number;
  /** 許容する最大鉛直差（メートル、既定 `gradeSeparationM` = `2.5`） */
  readonly maxElevationDiffM?: number;
  /** 進行方向逆行時の追加コスト（メートル相当、既定 `12`） */
  readonly headingPenaltyM?: number;
  /** 対象移動手段でフィルタする場合に指定（省略時は全エッジ対象） */
  readonly mode?: TravelMode;
  /** 端点スナップモード（`"2d-surface"` は地上優先、`"3d-strict"` は厳格立体分離） */
  readonly snapMode?: RouteSnapMode;
  /** 現在地がトンネル走行中かどうかの継続ヒント（不一致エッジにペナルティ） */
  readonly isTunnelHint?: boolean;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * エッジがトンネル区間かどうかを判定する
 */
export function isEdgeTunnel(edge: RoadEdge): boolean {
  return edge.isTunnel === true || edge.structure === "tunnel";
}

/**
 * 指定移動手段でエッジが通行可能かを判定する
 */
export function isEdgeAllowedForMode(
  edge: RoadEdge,
  mode: TravelMode,
): boolean {
  if (edge.allowedModes) return edge.allowedModes.includes(mode);
  if (mode === "driving") {
    return edge.roadClass !== "footway" && edge.roadClass !== "transit";
  }
  if (mode === "walking") return edge.roadClass !== "transit";
  return true;
}

/**
 * 現在地 `(x, y, z)` と進行角から道路グラフ上の最適エッジスナップ点を求める
 */
export function snapPositionToRoadGraph(
  position: WorldPoint,
  graph: RoadGraph,
  options: SnapToRoadOptions = {},
  precomputedNodeMap?: Map<string, RoadNode>,
): RoadSnapResult | null {
  const maxDistanceM = options.maxDistanceM ?? Number.POSITIVE_INFINITY;
  const headingPenaltyM = options.headingPenaltyM ?? 12;
  const nodeMap = precomputedNodeMap ?? buildNodeMap(graph);

  if (options.snapMode === "2d-surface") {
    return findBestRoadSnap({
      position,
      graph,
      nodeMap,
      maxDistanceM,
      maxElevationDiffM: options.maxElevationDiffM ?? Number.POSITIVE_INFINITY,
      headingPenaltyM,
      options,
      surfacePriority: true,
    });
  }

  const maxElevationDiffM =
    options.snapMode === "3d-strict"
      ? (options.maxElevationDiffM ?? DEFAULT_STRICT_ELEVATION_DIFF_M)
      : (options.maxElevationDiffM ?? DEFAULT_GRADE_SEPARATION_M);

  const match = findBestRoadSnap({
    position,
    graph,
    nodeMap,
    maxDistanceM,
    maxElevationDiffM,
    headingPenaltyM,
    options,
    surfacePriority: false,
  });
  if (match) return match;

  // 2D 由来地点（y = 0 等）で標高差制限未指定かつ 3d-strict でない場合のみ高所地上道路を救済する
  if (
    options.snapMode !== "3d-strict" &&
    options.maxElevationDiffM === undefined &&
    Math.abs(position.y) <= ROUTING_EPSILON
  ) {
    return findBestRoadSnap({
      position,
      graph,
      nodeMap,
      maxDistanceM,
      maxElevationDiffM: Number.POSITIVE_INFINITY,
      headingPenaltyM,
      options,
      surfacePriority: true,
    });
  }

  return null;
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function buildNodeMap(graph: RoadGraph): Map<string, RoadNode> {
  const nodeMap = new Map<string, RoadNode>();
  for (const node of graph.nodes) nodeMap.set(node.id, node);
  return nodeMap;
}

interface FindBestRoadSnapParams {
  readonly position: WorldPoint;
  readonly graph: RoadGraph;
  readonly nodeMap: Map<string, RoadNode>;
  readonly maxDistanceM: number;
  readonly maxElevationDiffM: number;
  readonly headingPenaltyM: number;
  readonly options: SnapToRoadOptions;
  readonly surfacePriority: boolean;
}

function computeTunnelSnapPenalty(
  surfacePriority: boolean,
  isTunnel: boolean,
  posY: number,
  interpY: number,
): number {
  if (surfacePriority || !isTunnel) return 0;
  return posY > interpY + 0.5 ? 15 : 0.5;
}

function evaluateSegmentSnap(input: {
  readonly params: FindBestRoadSnapParams;
  readonly edge: RoadEdge;
  readonly a: WorldPoint;
  readonly b: WorldPoint;
  readonly cumulative: number;
  readonly totalLen: number;
}): { result: RoadSnapResult; score: number } | null {
  const { params, edge, a, b, cumulative, totalLen } = input;
  const {
    position,
    maxDistanceM,
    maxElevationDiffM,
    headingPenaltyM,
    options,
    surfacePriority,
  } = params;
  const proj = projectPointToSegment2D(position, a, b);
  const interpY = a.y + (b.y - a.y) * proj.t;
  const elevDiff = Math.abs(position.y - interpY);
  if (proj.distanceM > maxDistanceM || elevDiff > maxElevationDiffM) {
    return null;
  }

  const isTunnel = isEdgeTunnel(edge);
  const edgeHeading = computeHeadingDeg(a, b);
  let penalty = 0;
  if (options.yawDeg !== undefined) {
    const diff = Math.abs(shortestAngleDiffDeg(options.yawDeg, edgeHeading));
    const isOneWayForMode = options.mode !== "walking" && Boolean(edge.oneWay);
    const effectiveDiff = isOneWayForMode ? diff : Math.min(diff, 180 - diff);
    penalty =
      (effectiveDiff / 180) *
      headingPenaltyM *
      (isOneWayForMode && diff > 120 ? 2 : 1);
  }
  const elevWeight = surfacePriority ? 0.05 : 0.8;
  const tunnelPenalty = computeTunnelSnapPenalty(
    surfacePriority,
    isTunnel,
    position.y,
    interpY,
  );
  const tunnelHintPenalty =
    !surfacePriority &&
    options.isTunnelHint !== undefined &&
    isTunnel !== options.isTunnelHint
      ? TUNNEL_HINT_MISMATCH_PENALTY_M
      : 0;
  const score =
    proj.distanceM +
    elevDiff * elevWeight +
    penalty +
    tunnelPenalty +
    tunnelHintPenalty;
  const distFromStart = cumulative + distance3D(a, b) * proj.t;
  return {
    score,
    result: {
      edgeId: edge.id,
      point: { x: proj.x, y: interpY, z: proj.z },
      distanceM: proj.distanceM,
      elevationDiffM: elevDiff,
      ratio: Math.min(1, Math.max(0, distFromStart / totalLen)),
      distanceFromStartM: distFromStart,
      edgeHeadingDeg: edgeHeading,
    },
  };
}

function findBestRoadSnap(
  params: FindBestRoadSnapParams,
): RoadSnapResult | null {
  const { graph, nodeMap, options, surfacePriority } = params;
  let bestSurface: RoadSnapResult | null = null;
  let bestSurfaceScore = Number.POSITIVE_INFINITY;
  let bestTunnel: RoadSnapResult | null = null;
  let bestTunnelScore = Number.POSITIVE_INFINITY;

  for (const edge of graph.edges) {
    if (options.mode && !isEdgeAllowedForMode(edge, options.mode)) continue;
    const isTunnel = isEdgeTunnel(edge);
    const pts = getEdgePoints(edge, nodeMap);
    if (pts.length < 2) continue;

    let cumulative = 0;
    const totalLen = Math.max(ROUTING_EPSILON, computePolylineLength3D(pts));
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const hit = evaluateSegmentSnap({
        params,
        edge,
        a,
        b,
        cumulative,
        totalLen,
      });
      cumulative += distance3D(a, b);
      if (!hit) continue;
      if (isTunnel && hit.score < bestTunnelScore) {
        bestTunnelScore = hit.score;
        bestTunnel = hit.result;
      } else if (!isTunnel && hit.score < bestSurfaceScore) {
        bestSurfaceScore = hit.score;
        bestSurface = hit.result;
      }
    }
  }

  if (surfacePriority) {
    if (
      bestSurface &&
      (!bestTunnel ||
        bestSurface.distanceM <=
          bestTunnel.distanceM + SURFACE_OVER_TUNNEL_MAX_EXTRA_DIST_M)
    ) {
      return bestSurface;
    }
    return bestTunnel ?? bestSurface;
  }
  if (!bestSurface) return bestTunnel;
  if (!bestTunnel) return bestSurface;
  return bestTunnelScore < bestSurfaceScore ? bestTunnel : bestSurface;
}
