/**
 * クラウド地図向け経路端点候補抽出・最寄り道路ノード解決モジュール
 *
 * `./cloud.ts` から再エクスポートし、`@ankred/toolkit-machirun/cloud` の単一窓口を維持する。
 */
import type {
  MapFeature,
  MapLayerSource,
  RoadGraph,
  RouteEndpointOption,
  WorldCoordinateTransform,
} from "./types.js";
/** スポット→最寄り道路ノードのスナップ既定許容距離（メートル） */
export declare const DEFAULT_MAX_SNAP_DISTANCE_M = 200;
/**
 * 名前付き地物を最寄り道路ノードへ対応付け、ID 一意の経路端点候補一覧を生成する
 *
 * カテゴリ優先度は `bus-stop` > `public` > `tourism` > `landmark` > `shop` > `building` とし、
 * 同一 `RoadNode.id` に複数地物が重なった場合は最も優先度が高く距離が近い名称を採用する。
 *
 * @param layers 走査対象の地図レイヤー一覧
 * @param roadGraph スナップ先の道路グラフ
 * @param transform 地理座標→ワールド座標変換パラメータ
 * @param maxSnapDistanceM 許容する最大水平距離（メートル、既定 `200`）
 * @returns `id`（= `RoadNode.id`）が一意な `RouteEndpointOption` 配列
 */
export declare function extractNamedRouteEndpoints(
  layers: readonly MapLayerSource[],
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM?: number,
): RouteEndpointOption[];
/**
 * 指定地物の代表座標をワールド空間へ変換し、最寄りの道路ノード ID を返す
 *
 * @param feature 対象地物
 * @param roadGraph 探索対象の道路グラフ
 * @param transform 地理座標→ワールド座標変換パラメータ
 * @param maxSnapDistanceM 許容する最大水平距離（メートル、既定 `200`）
 * @returns 最寄り `RoadNode.id`（許容範囲内に存在しない場合は `null`）
 */
export declare function resolveFeatureNearestRoadNodeId(
  feature: MapFeature,
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM?: number,
): string | null;
