/**
 * 連続停留所ルートキャッシュ構築・動的マルチストップ合成モジュール
 *
 * 解決済み停留所列間の静的区間を事前探索・キャッシュし、現在地から目標停留所までの 動的アプローチ区間と残余キャッシュ区間を高速結合して単一の
 * `RoutePlan` を返す。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { distance3D, ROUTING_EPSILON } from "./roadGraph.ts";
import { snapPositionToRoadGraph } from "./roadSnap.ts";
import {
  PLAN_SEGMENT_EDGE_IDS,
  PLAN_SEGMENT_IS_TUNNEL,
} from "./routeGuidance.ts";
import { findRoute } from "./routing.ts";
import type { FindRouteOptions } from "./routing.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type { ResolvedStopWorldPoint } from "./stopMatching.ts";
import type {
  RoadGraph,
  RouteGuidanceStep,
  RouteLeg,
  RoutePlan,
  RouteSnapMode,
  TravelMode,
  WorldPoint,
} from "./types.ts";

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 解決済み停留所列に対する静的区間ルートキャッシュ */
export interface SequentialStopsRoute {
  /** 対象停留所一覧 */
  readonly stops: readonly ResolvedStopWorldPoint[];
  /** 連続区間ルート一覧（長さ `max(0, stops.length - 1)`、到達不能／未解決は `null`） */
  readonly legs: readonly (RoutePlan | null)[];
  /** 全有効区間を連結した全体 `RoutePlan`（有効区間なし時は `null`） */
  readonly fullRoute: RoutePlan | null;
  /** 探索時に適用された移動手段 */
  readonly travelMode: TravelMode;
}

/** `buildSequentialStopsRoute` のオプション */
export interface BuildSequentialStopsRouteOptions {
  /** 移動手段（既定 `"driving"`） */
  readonly mode?: TravelMode;
  /** スナップ許容鉛直差（メートル、省略可） */
  readonly maxElevationDiffM?: number;
  /** 全停留所共通のスナップモード（`startSnapMode` / `goalSnapMode` 未指定時に適用） */
  readonly snapMode?: RouteSnapMode;
  /** 各区間の出発停留所側スナップモード（省略時は `snapMode`） */
  readonly startSnapMode?: RouteSnapMode;
  /** 各区間の到着停留所側スナップモード（省略時は `snapMode`） */
  readonly goalSnapMode?: RouteSnapMode;
  /** `"3d-strict"` 時の許容鉛直差（メートル、省略可） */
  readonly strictElevationDiffM?: number;
  /** 仮想分割スナップ時の最大水平距離（メートル、省略可） */
  readonly maxSnapDistanceM?: number;
  /** 所要時間推定用の平均速度（メートル/秒、省略可） */
  readonly averageSpeedMps?: number;
}

/** `composeActiveMultiStopRoute` のオプション */
export interface ComposeActiveMultiStopRouteOptions {
  /** 現在のワールド座標（指定時は先頭に `currentPosition → stops[targetStopIndex]` を動的探索） */
  readonly currentPosition?: WorldPoint | null;
  /** 現在の進行方位角（度、省略可） */
  readonly currentYawDeg?: number;
  /** 次に目指す停留所のインデックス（0 〜 `stops.length - 1`） */
  readonly targetStopIndex: number;
  /** 動的探索に使う移動手段（省略時はキャッシュ作成時の `travelMode`） */
  readonly mode?: TravelMode;
  /** スナップ許容鉛直差（メートル、省略可） */
  readonly maxElevationDiffM?: number;
  /** 現在地（アプローチ始点）のスナップモード（省略時は従来互換） */
  readonly startSnapMode?: RouteSnapMode;
  /** 目標停留所（アプローチ終点）のスナップモード（省略時は従来互換） */
  readonly goalSnapMode?: RouteSnapMode;
  /** `"3d-strict"` 時の許容鉛直差（メートル、省略可） */
  readonly strictElevationDiffM?: number;
  /** 仮想分割スナップ時の最大水平距離（メートル、省略可） */
  readonly maxSnapDistanceM?: number;
  /** 現在地がトンネル走行中かどうかの継続ヒント（省略可） */
  readonly currentInTunnelHint?: boolean;
  /**
   * 通常アプローチ探索が到達不能だった場合、現在地を `"2d-surface"` で地上道路へ
   * フォールバックスナップして再試行する最大水平距離（メートル、省略時は再試行なし）
   */
  readonly surfaceFallbackMaxDistanceM?: number;
  /**
   * アプローチ区間の探索に失敗した場合でも、`targetStopIndex` 以降の有効な残余キャッシュ区間を 結合して返すかどうか（既定
   * `false`）
   */
  readonly fallbackToRemainingLegs?: boolean;
  /** 所要時間推定用の平均速度（メートル/秒、省略可） */
  readonly averageSpeedMps?: number;
}

interface MergeableRouteSegment {
  readonly plan: RoutePlan;
  readonly arrivalStopName: string;
  readonly departureStopName?: string;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 解決済み停留所列間の静的区間ルートを事前探索・キャッシュする
 *
 * @param roadGraph 探索対象の道路グラフ
 * @param stops 解決済み停留所配列
 * @param options 移動手段・鉛直差許容・平均速度
 * @returns 区間キャッシュおよび全行程 `RoutePlan`
 */
export function buildSequentialStopsRoute(
  roadGraph: RoadGraph,
  stops: readonly ResolvedStopWorldPoint[],
  options: BuildSequentialStopsRouteOptions = {},
): SequentialStopsRoute {
  const mode: TravelMode = options.mode ?? "driving";
  const legs: (RoutePlan | null)[] = [];
  const mergeSegments: MergeableRouteSegment[] = [];

  const legFindOptions = buildSequentialLegFindOptions(mode, options);

  for (let i = 0; i < stops.length - 1; i += 1) {
    const fromStop = stops[i]!;
    const toStop = stops[i + 1]!;
    if (!fromStop.point || !toStop.point) {
      legs.push(null);
      continue;
    }
    const legPlan = findRoute(
      roadGraph,
      fromStop.point,
      toStop.point,
      legFindOptions,
    );
    legs.push(legPlan);
    if (legPlan) {
      mergeSegments.push({
        plan: legPlan,
        departureStopName: fromStop.name,
        arrivalStopName: toStop.name,
      });
    }
  }

  const hasUnresolvedLeg = legs.some((leg) => leg === null);
  return {
    stops,
    legs,
    fullRoute:
      !hasUnresolvedLeg && mergeSegments.length > 0
        ? mergeStopRouteSegments(mergeSegments, mode)
        : null,
    travelMode: mode,
  };
}

/**
 * 現在地から目標停留所までの動的区間と、残余キャッシュ区間を高速結合して 単一の `RoutePlan`（各停留所の到着案内ステップ付き）を合成する
 *
 * @param roadGraph 探索対象の道路グラフ
 * @param sequential 事前構築済みの静的区間キャッシュ
 * @param options 現在位置・目標停留所インデックス等
 * @returns 合成された単一 `RoutePlan`（有効区間がない場合は `null`）
 */
export function composeActiveMultiStopRoute(
  roadGraph: RoadGraph,
  sequential: SequentialStopsRoute,
  options: ComposeActiveMultiStopRouteOptions,
): RoutePlan | null {
  const { stops, legs } = sequential;
  if (stops.length === 0) return null;

  const targetIdx = Math.min(
    stops.length - 1,
    Math.max(0, Math.floor(options.targetStopIndex)),
  );
  const mode: TravelMode = options.mode ?? sequential.travelMode;
  const segments: MergeableRouteSegment[] = [];

  if (options.currentPosition) {
    const targetStop = stops[targetIdx]!;
    const approach = targetStop.point
      ? resolveDynamicApproachPlan({
          roadGraph,
          currentPosition: options.currentPosition,
          targetPoint: targetStop.point,
          mode,
          options,
        })
      : null;
    if (approach) {
      segments.push({
        plan: approach,
        arrivalStopName: targetStop.name,
      });
    } else if (!options.fallbackToRemainingLegs) {
      return null;
    }
  }

  for (let i = targetIdx; i < legs.length; i += 1) {
    const cached = legs[i];
    const fromStop = stops[i];
    const toStop = stops[i + 1];
    // 未解決区間を越えて非連続に結合（ワープ直線化）しないよう先頭連続区間のみ採用
    if (!cached || !fromStop || !toStop) break;
    segments.push({
      plan: cached,
      departureStopName: fromStop.name,
      arrivalStopName: toStop.name,
    });
  }

  return segments.length > 0 ? mergeStopRouteSegments(segments, mode) : null;
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function buildSequentialLegFindOptions(
  mode: TravelMode,
  options: BuildSequentialStopsRouteOptions,
): FindRouteOptions {
  const startSnapMode = options.startSnapMode ?? options.snapMode;
  const goalSnapMode = options.goalSnapMode ?? options.snapMode;
  return {
    mode,
    ...(options.maxElevationDiffM !== undefined
      ? { maxElevationDiffM: options.maxElevationDiffM }
      : {}),
    ...(startSnapMode !== undefined ? { startSnapMode } : {}),
    ...(goalSnapMode !== undefined ? { goalSnapMode } : {}),
    ...(options.strictElevationDiffM !== undefined
      ? { strictElevationDiffM: options.strictElevationDiffM }
      : {}),
    ...(options.maxSnapDistanceM !== undefined
      ? { maxSnapDistanceM: options.maxSnapDistanceM }
      : {}),
    ...(options.averageSpeedMps !== undefined
      ? { averageSpeedMps: options.averageSpeedMps }
      : {}),
  };
}

function buildApproachFindOptions(
  mode: TravelMode,
  options: ComposeActiveMultiStopRouteOptions,
): FindRouteOptions {
  return {
    mode,
    ...(options.currentYawDeg !== undefined
      ? { startYawDeg: options.currentYawDeg }
      : {}),
    ...(options.maxElevationDiffM !== undefined
      ? { maxElevationDiffM: options.maxElevationDiffM }
      : {}),
    ...(options.startSnapMode !== undefined
      ? { startSnapMode: options.startSnapMode }
      : {}),
    ...(options.goalSnapMode !== undefined
      ? { goalSnapMode: options.goalSnapMode }
      : {}),
    ...(options.strictElevationDiffM !== undefined
      ? { strictElevationDiffM: options.strictElevationDiffM }
      : {}),
    ...(options.maxSnapDistanceM !== undefined
      ? { maxSnapDistanceM: options.maxSnapDistanceM }
      : {}),
    ...(options.currentInTunnelHint !== undefined
      ? { currentInTunnelHint: options.currentInTunnelHint }
      : {}),
    ...(options.averageSpeedMps !== undefined
      ? { averageSpeedMps: options.averageSpeedMps }
      : {}),
  };
}

function resolveDynamicApproachPlan(params: {
  readonly roadGraph: RoadGraph;
  readonly currentPosition: WorldPoint;
  readonly targetPoint: WorldPoint;
  readonly mode: TravelMode;
  readonly options: ComposeActiveMultiStopRouteOptions;
}): RoutePlan | null {
  const { roadGraph, currentPosition, targetPoint, mode, options } = params;
  const baseFindOptions = buildApproachFindOptions(mode, options);
  const direct = findRoute(
    roadGraph,
    currentPosition,
    targetPoint,
    baseFindOptions,
  );
  if (direct) return direct;

  const fallbackDist = options.surfaceFallbackMaxDistanceM;
  if (
    typeof fallbackDist !== "number" ||
    !Number.isFinite(fallbackDist) ||
    fallbackDist <= 0
  ) {
    return null;
  }

  const surfaceSnap = snapPositionToRoadGraph(currentPosition, roadGraph, {
    mode,
    snapMode: "2d-surface",
    maxDistanceM: fallbackDist,
    ...(options.currentYawDeg !== undefined
      ? { yawDeg: options.currentYawDeg }
      : {}),
  });
  if (!surfaceSnap) return null;

  return findRoute(roadGraph, surfaceSnap.point, targetPoint, baseFindOptions);
}

interface MergedRouteAccumulator {
  readonly points: WorldPoint[];
  readonly nodeIds: string[];
  readonly edgeIds: string[];
  readonly segmentEdgeIds: string[];
  readonly segmentIsTunnel: boolean[];
  readonly steps: RouteGuidanceStep[];
  readonly legs: RouteLeg[];
  totalDistanceM: number;
  totalDurationSec: number;
  hasDuration: boolean;
}

function appendPlanPointsToAccumulator(
  acc: MergedRouteAccumulator,
  plan: RoutePlan,
): void {
  const planSegEdges = plan.segmentEdgeIds ?? PLAN_SEGMENT_EDGE_IDS.get(plan);
  const planSegTunnels =
    plan.segmentIsTunnel ?? PLAN_SEGMENT_IS_TUNNEL.get(plan);
  for (let i = 0; i < plan.points.length; i += 1) {
    const pt = plan.points[i]!;
    if (acc.points.length > 0 && i === 0) continue;
    if (acc.points.length > 0) {
      const prevIdx = i - 1;
      const fallbackIdx = Math.min(
        prevIdx,
        Math.max(0, plan.edgeIds.length - 1),
      );
      acc.segmentEdgeIds.push(
        planSegEdges?.[prevIdx] ?? plan.edgeIds[fallbackIdx] ?? "",
      );
      acc.segmentIsTunnel.push(planSegTunnels?.[prevIdx] ?? false);
    }
    acc.points.push(pt);
  }
}

function appendPlanNodesAndLegs(
  acc: MergedRouteAccumulator,
  plan: RoutePlan,
  travelMode: TravelMode,
): void {
  for (let i = 0; i < plan.nodeIds.length; i += 1) {
    const id = plan.nodeIds[i]!;
    if (
      acc.nodeIds.length > 0 &&
      i === 0 &&
      acc.nodeIds[acc.nodeIds.length - 1] === id
    ) {
      continue;
    }
    acc.nodeIds.push(id);
  }
  acc.edgeIds.push(...plan.edgeIds);

  if (plan.legs && plan.legs.length > 0) {
    acc.legs.push(...plan.legs);
  } else if (plan.points.length >= 2) {
    acc.legs.push({
      mode: plan.travelMode ?? travelMode,
      points: plan.points,
      distanceM: plan.totalDistanceM,
      durationSec: plan.estimatedDurationSec ?? 0,
    });
  }
}

function appendRemappedSegmentSteps(
  steps: RouteGuidanceStep[],
  seg: MergeableRouteSegment,
): void {
  for (const step of seg.plan.steps) {
    if (step.maneuver === "arrive") {
      steps.push({
        ...step,
        index: steps.length,
        distanceM: 0,
        name: seg.arrivalStopName,
        instruction: `「${seg.arrivalStopName}」に到着します`,
      });
    } else if (step.maneuver === "depart" && seg.departureStopName) {
      steps.push({
        ...step,
        index: steps.length,
        name: seg.departureStopName,
        instruction: `「${seg.departureStopName}」を出発します`,
      });
    } else {
      steps.push({ ...step, index: steps.length });
    }
  }
}

function mergeStopRouteSegments(
  segments: readonly MergeableRouteSegment[],
  travelMode: TravelMode,
): RoutePlan {
  const acc: MergedRouteAccumulator = {
    points: [],
    nodeIds: [],
    edgeIds: [],
    segmentEdgeIds: [],
    segmentIsTunnel: [],
    steps: [],
    legs: [],
    totalDistanceM: 0,
    totalDurationSec: 0,
    hasDuration: false,
  };

  for (const seg of segments) {
    const { plan } = seg;
    if (plan.points.length === 0) continue;
    const firstPt = plan.points[0]!;
    // 直前セグメント終点と接続していない場合はワープ直線連結を防ぐため打ち切る
    if (
      acc.points.length > 0 &&
      distance3D(acc.points[acc.points.length - 1]!, firstPt) >
        Math.max(ROUTING_EPSILON, 1e-3)
    ) {
      break;
    }

    acc.totalDistanceM += plan.totalDistanceM;
    if (plan.estimatedDurationSec !== undefined) {
      acc.totalDurationSec += plan.estimatedDurationSec;
      acc.hasDuration = true;
    }
    appendPlanPointsToAccumulator(acc, plan);
    appendPlanNodesAndLegs(acc, plan, travelMode);
    appendRemappedSegmentSteps(acc.steps, seg);
  }

  const merged: RoutePlan = {
    points: acc.points,
    nodeIds: acc.nodeIds,
    edgeIds: acc.edgeIds,
    totalDistanceM: acc.totalDistanceM,
    steps: acc.steps,
    ...(acc.hasDuration ? { estimatedDurationSec: acc.totalDurationSec } : {}),
    travelMode,
    legs: acc.legs,
    segmentEdgeIds: acc.segmentEdgeIds,
    segmentIsTunnel: acc.segmentIsTunnel,
  };
  PLAN_SEGMENT_EDGE_IDS.set(merged, acc.segmentEdgeIds);
  PLAN_SEGMENT_IS_TUNNEL.set(merged, acc.segmentIsTunnel);
  return merged;
}
