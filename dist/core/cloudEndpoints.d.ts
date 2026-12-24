/**
 * クラウド地図向け経路端点候補抽出・エッジ投影アンカー解決モジュール
 *
 * `./cloud.ts` から再エクスポートし、`@ankred/toolkit-machirun/cloud` の単一窓口を維持する。
 */
import type {
  MapFeature,
  MapLayerSource,
  RoadGraph,
  RouteEndpointOption,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.js";
/** スポット→道路エッジ／ノードのスナップ既定許容距離（メートル） */
export declare const DEFAULT_MAX_SNAP_DISTANCE_M = 200;
/** 地物から解決された道路上の接続アンカー */
export interface ResolvedFeatureRouteAnchor {
  /** エッジ投影済み（またはノード参照）の 3D 接続座標 */
  readonly point: WorldPoint;
  /** 近傍の参照道路ノード ID（後方互換・補助参照） */
  readonly nodeId: string;
  /** 投影先エッジ ID（エッジ不在のフォールバック時は `undefined`） */
  readonly edgeId?: string;
  /** 地物代表座標から接続点までの水平距離（メートル） */
  readonly distanceM: number;
  /** 元地物が標高情報を持たない 2D 座標由来か */
  readonly is2D: boolean;
}
/** `resolveFeatureRouteAnchor` のオプション */
export interface ResolveEndpointOptions {
  /** 許容する最大水平距離（メートル、既定 `200`） */
  readonly maxSnapDistanceM?: number;
  /** 入力地物を平面ワールド座標として扱うか（省略時は自動判定） */
  readonly isPlanar?: boolean;
}
/**
 * 名前付き地物を道路エッジ線分へ投影対応付けし、施設固有 ID を持つ経路端点候補一覧を生成する
 *
 * - 長大エッジの中間沿道施設もエッジ直交投影により漏れなく抽出する。
 * - 同一交差点周辺の複数店舗を破棄せず全件保持し、正規化名称一致かつ 2m 以内の完全重複のみ統合する。
 * - 2D 地物ではトンネル内部エッジを除外し、地上・橋梁エッジへ優先吸着させる。
 */
export declare function extractNamedRouteEndpoints(
  layers: readonly MapLayerSource[],
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM?: number,
): RouteEndpointOption[];
/**
 * 指定地物の代表座標から道路グラフ上の最適接続アンカー（エッジ投影点・参照ノード）を解決する
 */
export declare function resolveFeatureRouteAnchor(
  feature: MapFeature,
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  optionsOrMaxDist?: number | ResolveEndpointOptions,
): ResolvedFeatureRouteAnchor | null;
/**
 * 指定地物の代表座標をワールド空間へ変換し、最寄りの道路ノード ID を返す（後方互換ラッパー）
 */
export declare function resolveFeatureNearestRoadNodeId(
  feature: MapFeature,
  roadGraph: RoadGraph,
  transform: WorldCoordinateTransform,
  maxSnapDistanceM?: number,
): string | null;
