/**
 * 道路グラフ入力レイヤーの GeoJSON 解析・座標変換・エッジ追加・2D 線分交差補助モジュール
 *
 * `roadGraph.ts` 内部用。レイヤー単位の平面ワールド座標／CRS84 判定により、 混在入力時でも他レイヤーの座標変換スキップを防止する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { geoToWorld, isPlanarWorldGeoJson } from "./geo.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type {
  BuildRoadGraphOptions,
  RoadGraphInputLayer,
} from "./roadGraph.ts";
import type {
  GeoPosition,
  MapFeatureProperties,
  MapGeometry,
  RoadEdge,
  RoadStructure,
  TravelMode,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

const EXTRACT_EPSILON = 1e-6;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 抽出済みポリライン中間表現 */
export interface RawPolyline {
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

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

interface FeaturePolylineProps {
  readonly oneWay: boolean;
  readonly widthM?: number;
  readonly name?: string;
  readonly roadClass?: RawPolyline["roadClass"];
  readonly allowedModes?: RawPolyline["allowedModes"];
  readonly speedLimitKmh?: number;
  readonly supportCount?: number;
  readonly routeId?: string;
  readonly routeColor?: string;
  readonly structureInfo: ReturnType<typeof parseRoadStructure>;
  readonly junction?: "roundabout";
}

function parseFinitePositive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function parseNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseFeaturePolylineProps(
  properties: MapFeatureProperties,
  defaultOneWay: boolean,
): FeaturePolylineProps {
  const widthM =
    typeof properties.widthM === "number" && Number.isFinite(properties.widthM)
      ? properties.widthM
      : undefined;
  const supportCount =
    typeof properties.supportCount === "number" &&
    Number.isFinite(properties.supportCount) &&
    properties.supportCount >= 0
      ? properties.supportCount
      : undefined;
  return {
    oneWay:
      typeof properties.oneWay === "boolean"
        ? properties.oneWay
        : defaultOneWay,
    ...(widthM !== undefined ? { widthM } : {}),
    ...(parseNonEmptyString(properties.name)
      ? { name: parseNonEmptyString(properties.name) }
      : {}),
    ...(parseRoadClass(properties.roadClass)
      ? { roadClass: parseRoadClass(properties.roadClass) }
      : {}),
    ...(parseAllowedModes(properties.allowedModes)
      ? { allowedModes: parseAllowedModes(properties.allowedModes) }
      : {}),
    ...(parseFinitePositive(properties.speedLimitKmh) !== undefined
      ? { speedLimitKmh: parseFinitePositive(properties.speedLimitKmh) }
      : {}),
    ...(supportCount !== undefined ? { supportCount } : {}),
    ...((parseNonEmptyString(properties.routeId) ??
    parseNonEmptyString(properties.RouteId))
      ? {
          routeId:
            parseNonEmptyString(properties.routeId) ??
            parseNonEmptyString(properties.RouteId),
        }
      : {}),
    ...((parseNonEmptyString(properties.routeColor) ??
    parseNonEmptyString(properties.color))
      ? {
          routeColor:
            parseNonEmptyString(properties.routeColor) ??
            parseNonEmptyString(properties.color),
        }
      : {}),
    structureInfo: parseRoadStructure(
      properties.structure,
      properties.isTunnel,
    ),
    ...(properties.junction === "roundabout"
      ? { junction: "roundabout" as const }
      : {}),
  };
}

function extractGeometryLineLists(
  geometry: MapGeometry,
): readonly (readonly GeoPosition[])[] {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  return [];
}

function buildRawPolylineItem(
  layerId: string,
  points: WorldPoint[],
  parsed: ReturnType<typeof parseFeaturePolylineProps>,
): RawPolyline {
  const { structureInfo } = parsed;
  return {
    layerId,
    points,
    oneWay: parsed.oneWay,
    isTunnel: structureInfo.isTunnel,
    ...(structureInfo.structure ? { structure: structureInfo.structure } : {}),
    ...(structureInfo.isTunnelOutput !== undefined
      ? { isTunnelOutput: structureInfo.isTunnelOutput }
      : {}),
    ...(parsed.junction ? { junction: parsed.junction } : {}),
    ...(parsed.widthM !== undefined ? { widthM: parsed.widthM } : {}),
    ...(parsed.name ? { name: parsed.name } : {}),
    ...(parsed.roadClass ? { roadClass: parsed.roadClass } : {}),
    ...(parsed.allowedModes ? { allowedModes: parsed.allowedModes } : {}),
    ...(parsed.speedLimitKmh !== undefined
      ? { speedLimitKmh: parsed.speedLimitKmh }
      : {}),
    ...(parsed.supportCount !== undefined
      ? { supportCount: parsed.supportCount }
      : {}),
    ...(parsed.routeId ? { routeId: parsed.routeId } : {}),
    ...(parsed.routeColor ? { routeColor: parsed.routeColor } : {}),
  };
}

/** 入力レイヤー群から道路・歩道ポリラインを抽出する（鉄道レイヤーは除外） */
export function extractPolylines(
  inputs: readonly RoadGraphInputLayer[],
  options: BuildRoadGraphOptions,
  defaultOneWay: boolean,
): RawPolyline[] {
  const result: RawPolyline[] = [];
  for (const input of inputs) {
    // レイヤー単位で平面ワールド座標か CRS84 かを判定し、混在時の他レイヤー変換スキップを防ぐ
    const activeTransform =
      options.coordinateTransform !== undefined &&
      !isPlanarWorldGeoJson(input.collection)
        ? options.coordinateTransform
        : undefined;
    for (const feature of input.collection.features) {
      const { geometry, properties } = feature;
      if (
        properties.category === "railway" ||
        properties.featureKind === "railway"
      ) {
        continue;
      }
      const lineLists = extractGeometryLineLists(geometry);
      if (lineLists.length === 0) continue;
      const parsed = parseFeaturePolylineProps(properties, defaultOneWay);
      for (const line of lineLists) {
        const pts = convertPositionsToWorld(line, activeTransform);
        if (pts.length >= 2) {
          result.push(buildRawPolylineItem(input.layerId, pts, parsed));
        }
      }
    }
  }
  return result;
}

/** `pushEdgeIfValid` の入力パラメータ */
export interface PushEdgeParams {
  readonly edges: RoadEdge[];
  readonly fromId: string;
  readonly toId: string;
  readonly points: readonly WorldPoint[];
  readonly poly: RawPolyline;
  readonly computeLength: (pts: readonly WorldPoint[]) => number;
}

/** 有効長を持つ道路エッジを配列へ追記する */
export function pushEdgeIfValid(params: PushEdgeParams): void {
  const { edges, fromId, toId, points, poly, computeLength } = params;
  if (fromId === toId || points.length < 2) return;
  const lengthM = computeLength(points);
  if (lengthM <= EXTRACT_EPSILON) return;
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

/** 2D 水平面（X-Z）上の 2 線分交点を算出する */
export function intersectSegments2D(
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
  if (Math.abs(denom) <= EXTRACT_EPSILON) return null;
  const rx = b1.x - a1.x;
  const rz = b1.z - a1.z;
  const ta = (rx * dbz - rz * dbx) / denom;
  const tb = (rx * daz - rz * dax) / denom;
  if (
    ta < -EXTRACT_EPSILON ||
    ta > 1 + EXTRACT_EPSILON ||
    tb < -EXTRACT_EPSILON ||
    tb > 1 + EXTRACT_EPSILON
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

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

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
