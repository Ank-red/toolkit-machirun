/**
 * 道路グラフ自動構築モジュール（内部共通・`./routing` から再エクスポート）
 *
 * 2D/3D GeoJSON `LineString` / `MultiLineString` 群から端点・T 字・水平交差
 * スナップと立体交差分離（`|Δy| > 2.5m`）を行って `RoadGraph` を構築する。
 */
import type {
  MapFeatureCollection,
  RoadEdge,
  RoadGraph,
  RoadNode,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.js";
/** 既定のノード統合スナップ距離（メートル） */
export declare const DEFAULT_SNAP_TOLERANCE_M = 1.5;
/** 既定の立体交差分離標高差閾値（メートル） */
export declare const DEFAULT_GRADE_SEPARATION_M = 2.5;
/** 幾何計算の微小許容値 */
export declare const ROUTING_EPSILON = 0.000001;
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
export declare function buildRoadGraphFromGeoJson(
  inputs: readonly RoadGraphInputLayer[],
  options?: BuildRoadGraphOptions,
): RoadGraph;
/** 3D ユークリッド距離を算出する */
export declare function distance3D(a: WorldPoint, b: WorldPoint): number;
/** 3D 折れ線全長を算出する */
export declare function computePolylineLength3D(
  points: readonly WorldPoint[],
): number;
/** ノードを `WorldPoint` へ変換する */
export declare function nodeToPoint(node: {
  x: number;
  y: number;
  z: number;
}): WorldPoint;
/** エッジの 3D 座標列を解決する */
export declare function getEdgePoints(
  edge: RoadEdge,
  nodeMap: Map<string, RoadNode>,
): readonly WorldPoint[];
/** 2D 水平面上の点から線分への最近接投影点を算出する */
export declare function projectPointToSegment2D(
  p: {
    x: number;
    z: number;
  },
  a: WorldPoint,
  b: WorldPoint,
): {
  x: number;
  z: number;
  t: number;
  distanceM: number;
};
