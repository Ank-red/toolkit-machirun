/**
 * 公共交通（`transit`）データ抽出・路線停留所紐付け・案内生成ヘルパー
 *
 * `transitRouting.ts` 内部用。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { geoToWorld, isPlanarWorldGeoJson } from "./geo.ts";
import {
  distance3D,
  projectPointToSegment2D,
  ROUTING_EPSILON,
} from "./roadGraph.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  GeoPosition,
  MapGeometry,
  MapLayerSource,
  RouteGuidanceStep,
  RouteLeg,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 停留所を路線ポリラインへ自動投影紐付けする最大水平距離（m） */
const TRANSIT_STOP_ATTACH_MAX_M = 25;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 抽出済み停留所データ */
export interface TransitStop {
  readonly id: string;
  readonly name: string;
  readonly point: WorldPoint;
  readonly routeId?: string;
  readonly routeName?: string;
}

/** 抽出済み路線データ */
export interface TransitLine {
  readonly key: string;
  readonly routeId: string;
  readonly name: string;
  readonly color: string;
  readonly oneWay: boolean;
  readonly points: readonly WorldPoint[];
}

/** 路線へ紐付けられた停留所 */
export interface AttachedStop {
  readonly stop: TransitStop;
  readonly nodeId: string;
  readonly alongM: number;
  readonly pointOnLine: WorldPoint;
}

/** マルチモーダルグラフ上の有向エッジ */
export interface TransitEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly mode: "walking" | "transit";
  readonly lengthM: number;
  readonly durationSec: number;
  readonly points: readonly WorldPoint[];
  readonly routeKey?: string;
  readonly lineName?: string;
  readonly color?: string;
  readonly fromStopName?: string;
  readonly toStopName?: string;
}

/** 区間と先頭エッジ ID の組 */
export interface BuiltLegItem {
  readonly leg: RouteLeg;
  readonly firstEdgeId: string;
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * レイヤー群から停留所（`bus-stop` 点）を抽出する
 */
export function extractTransitStops(
  layers: readonly MapLayerSource[],
  transform?: WorldCoordinateTransform,
): TransitStop[] {
  const stops: TransitStop[] = [];
  let idx = 0;
  for (const layer of layers) {
    const activeTransform =
      transform && !isPlanarWorldGeoJson(layer.collection)
        ? transform
        : undefined;
    for (const feature of layer.collection.features) {
      const cat =
        typeof feature.properties.category === "string"
          ? feature.properties.category
          : layer.entry.category;
      if (cat !== "bus-stop" || feature.geometry.type !== "Point") continue;

      const props = feature.properties;
      const name =
        pickString(props.BusStopName) ??
        pickString(props.busStopName) ??
        pickString(props.name) ??
        `停留所 ${idx + 1}`;
      const routeId = pickString(props.routeId) ?? pickString(props.RouteId);
      const routeName =
        pickString(props.routeName) ?? pickString(props.RouteName);
      stops.push({
        id: String(feature.id ?? props.id ?? `stop-${idx}`),
        name,
        point: toWorldPoint(feature.geometry.coordinates, activeTransform),
        ...(routeId ? { routeId } : {}),
        ...(routeName ? { routeName } : {}),
      });
      idx += 1;
    }
  }
  return stops;
}

/**
 * レイヤー群から路線（`bus-route` 線分）を抽出する
 */
export function extractTransitLines(
  layers: readonly MapLayerSource[],
  transform?: WorldCoordinateTransform,
): TransitLine[] {
  const lines: TransitLine[] = [];
  let idx = 0;
  for (const layer of layers) {
    const activeTransform =
      transform && !isPlanarWorldGeoJson(layer.collection)
        ? transform
        : undefined;
    for (const feature of layer.collection.features) {
      const cat =
        typeof feature.properties.category === "string"
          ? feature.properties.category
          : layer.entry.category;
      if (cat !== "bus-route") continue;

      const props = feature.properties;
      const routeId =
        pickString(props.routeId) ??
        pickString(props.RouteId) ??
        String(feature.id ?? props.id ?? `route-${idx}`);
      const name =
        pickString(props.RouteName) ??
        pickString(props.routeName) ??
        pickString(props.name) ??
        layer.entry.name;
      const color =
        pickString(props.routeColor) ??
        pickString(props.color) ??
        layer.entry.color ??
        "#1565c0";
      const oneWay = props.oneWay === true;

      const rawLines = extractTransitGeometryLines(feature.geometry);

      rawLines.forEach((coords, partIdx) => {
        if (coords.length < 2) return;
        lines.push({
          key: `${routeId}#${idx}_${partIdx}`,
          routeId,
          name,
          color,
          oneWay,
          points: coords.map((c) => toWorldPoint(c, activeTransform)),
        });
      });
      idx += 1;
    }
  }
  return lines;
}

/**
 * 路線へ停留所を紐付け、累積距離順で重複除去して返す
 */
export function attachStopsToLine(
  line: TransitLine,
  stops: readonly TransitStop[],
): AttachedStop[] {
  const attached: AttachedStop[] = [];
  for (const stop of stops) {
    const idMatches =
      stop.routeId !== undefined && stop.routeId === line.routeId;
    const nameMatches =
      stop.routeId === undefined &&
      stop.routeName !== undefined &&
      stop.routeName === line.name;
    const proj = projectPointOntoPolyline(stop.point, line.points);
    if (!proj) continue;
    if (
      idMatches ||
      nameMatches ||
      proj.distanceM <= TRANSIT_STOP_ATTACH_MAX_M
    ) {
      attached.push({
        stop,
        nodeId: `__stop_${line.key}_${stop.id}_${attached.length}`,
        alongM: proj.alongM,
        pointOnLine: proj.point,
      });
    }
  }
  attached.sort((a, b) => a.alongM - b.alongM);
  const deduped: AttachedStop[] = [];
  for (const item of attached) {
    const last = deduped[deduped.length - 1];
    if (last && Math.abs(item.alongM - last.alongM) < 0.5) continue;
    deduped.push(item);
  }
  return deduped;
}

/**
 * ポリラインを累積距離 `[startM, endM]` で切り出す
 */
export function slicePolylineByDistance(
  polyline: readonly WorldPoint[],
  startM: number,
  endM: number,
): WorldPoint[] {
  const pts: WorldPoint[] = [];
  const pushUnique = (pt: WorldPoint): void => {
    const last = pts[pts.length - 1];
    if (!last || distance3D(last, pt) > ROUTING_EPSILON) pts.push(pt);
  };
  let cumulative = 0;
  for (let i = 0; i < polyline.length - 1; i += 1) {
    const a = polyline[i]!;
    const b = polyline[i + 1]!;
    const segLen = distance3D(a, b);
    const segEnd = cumulative + segLen;
    if (segEnd >= startM && cumulative <= endM && segLen > ROUTING_EPSILON) {
      const t0 = Math.max(0, Math.min(1, (startM - cumulative) / segLen));
      const t1 = Math.max(0, Math.min(1, (endM - cumulative) / segLen));
      pushUnique(lerpWorld(a, b, t0));
      pushUnique(lerpWorld(a, b, t1));
    }
    cumulative = segEnd;
  }
  return pts.length >= 2 ? pts : [polyline[0]!, polyline[polyline.length - 1]!];
}

/**
 * 探索エッジ列を同一手段・同一路線ごとの `RouteLeg` 群へ集約する
 */
export function buildTransitLegs(
  edges: readonly TransitEdge[],
): BuiltLegItem[] {
  const legs: BuiltLegItem[] = [];
  let i = 0;
  while (i < edges.length) {
    const first = edges[i]!;
    const group: TransitEdge[] = [first];
    i += 1;
    while (i < edges.length) {
      const curr = edges[i]!;
      if (
        curr.mode === first.mode &&
        (first.mode === "walking" || curr.routeKey === first.routeKey)
      ) {
        group.push(curr);
        i += 1;
      } else {
        break;
      }
    }

    const pts: WorldPoint[] = [];
    let dist = 0;
    let dur = 0;
    for (const edge of group) {
      dist += edge.lengthM;
      dur += edge.durationSec;
      for (let k = 0; k < edge.points.length; k += 1) {
        const pt = edge.points[k]!;
        if (
          pts.length > 0 &&
          k === 0 &&
          distance3D(pts[pts.length - 1]!, pt) <= ROUTING_EPSILON
        ) {
          continue;
        }
        pts.push(pt);
      }
    }

    if (first.mode === "transit") {
      const last = group[group.length - 1]!;
      legs.push({
        firstEdgeId: first.id,
        leg: {
          mode: "transit",
          points: pts,
          distanceM: dist,
          durationSec: dur,
          lineName: first.lineName,
          color: first.color,
          departureStopName: first.fromStopName,
          arrivalStopName: last.toStopName,
          stopCount: group.length,
        },
      });
    } else {
      legs.push({
        firstEdgeId: first.id,
        leg: {
          mode: "walking",
          points: pts,
          distanceM: dist,
          durationSec: dur,
        },
      });
    }
  }
  return legs;
}

/**
 * 集約済み区間列から日本語の乗降・乗換案内ステップ列を生成する
 */
export function buildTransitSteps(
  builtLegs: readonly BuiltLegItem[],
): RouteGuidanceStep[] {
  const steps: RouteGuidanceStep[] = [];
  let hasBoarded = false;

  for (let i = 0; i < builtLegs.length; i += 1) {
    const { leg, firstEdgeId } = builtLegs[i]!;
    const startPt = leg.points[0]!;
    const endPt = leg.points[leg.points.length - 1]!;
    if (leg.mode === "walking") {
      const nextLeg = builtLegs[i + 1]?.leg;
      const instruction = formatTransitWalkingInstruction(nextLeg, i);
      steps.push({
        index: steps.length,
        maneuver: i === 0 ? "depart" : "straight",
        distanceM: leg.distanceM,
        instruction,
        point: startPt,
        turnAngleDeg: 0,
        travelMode: "walking",
        edgeId: firstEdgeId,
      });
      continue;
    }

    const dep = leg.departureStopName ?? "停留所";
    const arr = leg.arrivalStopName ?? "停留所";
    const lineName = leg.lineName ?? "路線";
    const isTransfer = hasBoarded;
    hasBoarded = true;
    steps.push({
      index: steps.length,
      maneuver: isTransfer ? "transfer-transit" : "board-transit",
      distanceM: leg.distanceM,
      instruction: isTransfer
        ? `「${dep}」から「${lineName}」に乗り換え`
        : `「${dep}」から「${lineName}」に乗車`,
      point: startPt,
      turnAngleDeg: 0,
      travelMode: "transit",
      transitLineName: lineName,
      transitColor: leg.color,
      departureStopName: dep,
      arrivalStopName: arr,
      stopCount: leg.stopCount,
      edgeId: firstEdgeId,
    });
    steps.push({
      index: steps.length,
      maneuver: "alight-transit",
      distanceM: 0,
      instruction: `「${arr}」で降車`,
      point: endPt,
      turnAngleDeg: 0,
      travelMode: "transit",
      transitLineName: lineName,
      transitColor: leg.color,
      arrivalStopName: arr,
      edgeId: firstEdgeId,
    });
  }

  const lastLeg = builtLegs[builtLegs.length - 1]?.leg;
  const lastPt = lastLeg?.points[lastLeg.points.length - 1] ?? {
    x: 0,
    y: 0,
    z: 0,
  };
  steps.push({
    index: steps.length,
    maneuver: "arrive",
    distanceM: 0,
    instruction: "目的地に到着します",
    point: lastPt,
    turnAngleDeg: 0,
    travelMode: "walking",
    edgeId: builtLegs[builtLegs.length - 1]?.firstEdgeId,
  });
  return steps;
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function extractTransitGeometryLines(
  geometry: MapGeometry,
): readonly (readonly GeoPosition[])[] {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  return [];
}

function formatTransitWalkingInstruction(
  nextLeg: RouteLeg | undefined,
  stepIndex: number,
): string {
  if (nextLeg?.mode === "transit" && nextLeg.departureStopName) {
    return `「${nextLeg.departureStopName}」まで歩きます`;
  }
  return stepIndex === 0 ? "出発します" : "目的地まで歩きます";
}

function projectPointOntoPolyline(
  point: WorldPoint,
  polyline: readonly WorldPoint[],
): { point: WorldPoint; alongM: number; distanceM: number } | null {
  if (polyline.length < 2) return null;
  let best: { point: WorldPoint; alongM: number; distanceM: number } | null =
    null;
  let cumulative = 0;
  for (let i = 0; i < polyline.length - 1; i += 1) {
    const a = polyline[i]!;
    const b = polyline[i + 1]!;
    const segLen = distance3D(a, b);
    const proj = projectPointToSegment2D(point, a, b);
    if (!best || proj.distanceM < best.distanceM) {
      best = {
        point: { x: proj.x, y: a.y + (b.y - a.y) * proj.t, z: proj.z },
        alongM: cumulative + segLen * proj.t,
        distanceM: proj.distanceM,
      };
    }
    cumulative += segLen;
  }
  return best;
}

function toWorldPoint(
  pos: GeoPosition,
  transform?: WorldCoordinateTransform,
): WorldPoint {
  if (transform) {
    return geoToWorld(
      { lon: pos[0], lat: pos[1], alt: pos[2] ?? 0 },
      transform,
    );
  }
  return { x: pos[0], z: pos[1], y: pos[2] ?? 0 };
}

function lerpWorld(a: WorldPoint, b: WorldPoint, t: number): WorldPoint {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

function pickString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}
