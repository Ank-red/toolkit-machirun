/**
 * 公共交通（`transit`）データ抽出・路線停留所紐付け・案内生成ヘルパー
 *
 * `transitRouting.ts` 内部用。
 */
import type {
  MapLayerSource,
  RouteGuidanceStep,
  RouteLeg,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.js";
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
/**
 * レイヤー群から停留所（`bus-stop` 点）を抽出する
 */
export declare function extractTransitStops(
  layers: readonly MapLayerSource[],
  transform?: WorldCoordinateTransform,
): TransitStop[];
/**
 * レイヤー群から路線（`bus-route` 線分）を抽出する
 */
export declare function extractTransitLines(
  layers: readonly MapLayerSource[],
  transform?: WorldCoordinateTransform,
): TransitLine[];
/**
 * 路線へ停留所を紐付け、累積距離順で重複除去して返す
 */
export declare function attachStopsToLine(
  line: TransitLine,
  stops: readonly TransitStop[],
): AttachedStop[];
/**
 * ポリラインを累積距離 `[startM, endM]` で切り出す
 */
export declare function slicePolylineByDistance(
  polyline: readonly WorldPoint[],
  startM: number,
  endM: number,
): WorldPoint[];
/**
 * 探索エッジ列を同一手段・同一路線ごとの `RouteLeg` 群へ集約する
 */
export declare function buildTransitLegs(
  edges: readonly TransitEdge[],
): BuiltLegItem[];
/**
 * 集約済み区間列から日本語の乗降・乗換案内ステップ列を生成する
 */
export declare function buildTransitSteps(
  builtLegs: readonly BuiltLegItem[],
): RouteGuidanceStep[];
