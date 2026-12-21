/**
 * 連続停留所ルートキャッシュ構築・動的マルチストップ合成モジュール
 *
 * 解決済み停留所列間の静的区間を事前探索・キャッシュし、現在地から目標停留所までの
 * 動的アプローチ区間と残余キャッシュ区間を高速結合して単一の `RoutePlan` を返す。
 */
import type { ResolvedStopWorldPoint } from "./stopMatching.js";
import type { RoadGraph, RoutePlan, TravelMode, WorldPoint } from "./types.js";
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
  /** 所要時間推定用の平均速度（メートル/秒、省略可） */
  readonly averageSpeedMps?: number;
}
/**
 * 解決済み停留所列間の静的区間ルートを事前探索・キャッシュする
 *
 * @param roadGraph 探索対象の道路グラフ
 * @param stops 解決済み停留所配列
 * @param options 移動手段・鉛直差許容・平均速度
 * @returns 区間キャッシュおよび全行程 `RoutePlan`
 */
export declare function buildSequentialStopsRoute(
  roadGraph: RoadGraph,
  stops: readonly ResolvedStopWorldPoint[],
  options?: BuildSequentialStopsRouteOptions,
): SequentialStopsRoute;
/**
 * 現在地から目標停留所までの動的区間と、残余キャッシュ区間を高速結合して
 * 単一の `RoutePlan`（各停留所の到着案内ステップ付き）を合成する
 *
 * @param roadGraph 探索対象の道路グラフ
 * @param sequential 事前構築済みの静的区間キャッシュ
 * @param options 現在位置・目標停留所インデックス等
 * @returns 合成された単一 `RoutePlan`（有効区間がない場合は `null`）
 */
export declare function composeActiveMultiStopRoute(
  roadGraph: RoadGraph,
  sequential: SequentialStopsRoute,
  options: ComposeActiveMultiStopRouteOptions,
): RoutePlan | null;
