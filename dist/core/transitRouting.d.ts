/**
 * 公共交通（`transit`）動的マルチモーダル経路探索モジュール（`routing.ts` 内部用）
 *
 * `bus-route` 線分レイヤーと `bus-stop` 点レイヤーから動的に停留所・路線エッジを 構築し、道路グラフ上の徒歩区間（`1.35
 * m/s`）およびバス乗車区間（`8.5 m/s`、 初回乗車ペナルティ `75s`・乗換ペナルティ `90s`）を組み合わせた時間最適経路を返す。
 */
import type {
  MapLayerSource,
  RoadGraph,
  RoutePlan,
  WorldCoordinateTransform,
} from "./types.js";
/** 徒歩移動の基準速度（m/s） */
export declare const TRANSIT_WALKING_SPEED_MPS = 1.35;
/** 公共交通路線の基準速度（m/s） */
export declare const TRANSIT_LINE_SPEED_MPS = 8.5;
/** 動的マルチモーダル経路探索結果（内部受け渡し用） */
export interface TransitRouteBuildResult {
  /** 生成された経路計画 */
  readonly plan: RoutePlan;
  /** ポリライン各セグメントが対応するエッジ ID 列 */
  readonly segmentEdgeIds: readonly string[];
}
/**
 * 道路グラフ＋バス路線／停留所レイヤーから時間最適マルチモーダル経路を探索する
 *
 * バス路線または停留所が 1 本の乗車エッジも形成できない場合は `null` を返し、 呼び出し元の道路徒歩フォールバックへ委ねる。
 *
 * @param graph 道路グラフ（起終点仮想ノード分割済み）
 * @param startNodeId 出発ノード ID
 * @param goalNodeId 目的ノード ID
 * @param transitLayers バス路線・停留所を含むレイヤー一覧
 * @param coordinateTransform 座標変換パラメータ（省略時は平面座標扱い）
 * @returns 経路計画とセグメントエッジ対応（構築不可または到達不能時は `null`）
 */
export interface FindTransitRouteParams {
  readonly graph: RoadGraph;
  readonly startNodeId: string;
  readonly goalNodeId: string;
  readonly transitLayers: readonly MapLayerSource[];
  readonly coordinateTransform?: WorldCoordinateTransform;
}
/** 道路グラフ＋バス路線／停留所レイヤーから時間最適マルチモーダル経路を探索する */
export declare function findTransitRoute(
  params: FindTransitRouteParams,
): TransitRouteBuildResult | null;
