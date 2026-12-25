/**
 * 道路グラフ入力レイヤーの GeoJSON 解析・座標変換・エッジ追加・2D 線分交差補助モジュール
 *
 * `roadGraph.ts` 内部用。レイヤー単位の平面ワールド座標／CRS84 判定により、
 * 混在入力時でも他レイヤーの座標変換スキップを防止する。
 */
import type {
  BuildRoadGraphOptions,
  RoadGraphInputLayer,
} from "./roadGraph.js";
import type {
  RoadEdge,
  RoadStructure,
  TravelMode,
  WorldPoint,
} from "./types.js";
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
/**
 * 入力レイヤー群から道路・歩道ポリラインを抽出する（鉄道レイヤーは除外）
 */
export declare function extractPolylines(
  inputs: readonly RoadGraphInputLayer[],
  options: BuildRoadGraphOptions,
  defaultOneWay: boolean,
): RawPolyline[];
/** `pushEdgeIfValid` の入力パラメータ */
export interface PushEdgeParams {
  readonly edges: RoadEdge[];
  readonly fromId: string;
  readonly toId: string;
  readonly points: readonly WorldPoint[];
  readonly poly: RawPolyline;
  readonly computeLength: (pts: readonly WorldPoint[]) => number;
}
/**
 * 有効長を持つ道路エッジを配列へ追記する
 */
export declare function pushEdgeIfValid(params: PushEdgeParams): void;
/**
 * 2D 水平面（X-Z）上の 2 線分交点を算出する
 */
export declare function intersectSegments2D(
  a1: WorldPoint,
  a2: WorldPoint,
  b1: WorldPoint,
  b2: WorldPoint,
): {
  x: number;
  z: number;
  ta: number;
  tb: number;
} | null;
