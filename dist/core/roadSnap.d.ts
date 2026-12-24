/**
 * 道路グラフへの位置スナップ・立体交差／トンネル分離判定モジュール（`routing.ts` 内部・再エクスポート用）
 */
import type {
  RoadEdge,
  RoadGraph,
  RoadNode,
  RouteSnapMode,
  TravelMode,
  WorldPoint,
} from "./types.js";
/** `"3d-strict"` スナップモード時の既定許容鉛直差（メートル） */
export declare const DEFAULT_STRICT_ELEVATION_DIFF_M = 3.5;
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
/**
 * エッジがトンネル区間かどうかを判定する
 */
export declare function isEdgeTunnel(edge: RoadEdge): boolean;
/**
 * 指定移動手段でエッジが通行可能かを判定する
 */
export declare function isEdgeAllowedForMode(
  edge: RoadEdge,
  mode: TravelMode,
): boolean;
/**
 * 現在地 `(x, y, z)` と進行角から道路グラフ上の最適エッジスナップ点を求める
 */
export declare function snapPositionToRoadGraph(
  position: WorldPoint,
  graph: RoadGraph,
  options?: SnapToRoadOptions,
  precomputedNodeMap?: Map<string, RoadNode>,
): RoadSnapResult | null;
