/**
 * ライブナビゲーションの逸脱監視（時間基準自動再探索判定）および表示フォーマット補助
 */
import type { RoutePlan, RouteProgress } from "./types.js";
/** 自動再探索を発動する経路逸脱距離しきい値（メートル） */
export declare const AUTO_REROUTE_DEVIATION_THRESHOLD_M = 35;
/** 自動再探索を発動する最小連続逸脱サンプル数 */
export declare const AUTO_REROUTE_CONSECUTIVE_COUNT = 3;
/** 自動再探索を発動する最小継続逸脱時間（ミリ秒） */
export declare const AUTO_REROUTE_MIN_SUSTAINED_MS = 2500;
/** 自動再探索後のクールダウン時間（ミリ秒） */
export declare const AUTO_REROUTE_COOLDOWN_MS = 10000;
/** `AutoRerouteMonitor` の設定オプション */
export interface AutoRerouteMonitorOptions {
  /** 逸脱判定距離しきい値（メートル、既定 `35`） */
  readonly thresholdM?: number;
  /** 再探索発動に必要な最小連続逸脱サンプル数（既定 `3`） */
  readonly requiredConsecutiveCount?: number;
  /** 再探索発動に必要な最小継続逸脱時間（ミリ秒、既定 `2_500`） */
  readonly minSustainedMs?: number;
  /** 再探索後のクールダウン時間（ミリ秒、既定 `10_000`） */
  readonly cooldownMs?: number;
}
/**
 * ルート逸脱が一定時間かつ規定サンプル数連続した際にクールダウン付きで自動再探索を判定するモニタ
 *
 * 30Hz などの高頻度位置更新でも 0.1 秒で誤発動せず、クールダウン中は連続判定を蓄積しない。
 */
export declare class AutoRerouteMonitor {
  #private;
  constructor(options?: AutoRerouteMonitorOptions);
  /** 現在の連続逸脱サンプル数 */
  get consecutiveCount(): number;
  /** 連続逸脱状態を初期化する（手動再探索・経路終了時に呼び出す） */
  reset(): void;
  /**
   * 最新進捗から自動再探索を実行すべきか判定する
   *
   * 規定サンプル数以上かつ `minSustainedMs` 以上連続して `deviationM > thresholdM`
   * でクールダウン経過後であれば `true` を返し、状態をリセットして直近発動時刻を更新する。
   *
   * @param progress 最新の経路進行状況
   * @param nowMs 現在時刻（ミリ秒）
   * @param canReroute 再探索が可能な状態か（目的地設定済み等）
   * @returns 自動再探索を発動すべきなら `true`
   */
  evaluate(
    progress: RouteProgress,
    nowMs: number,
    canReroute: boolean,
  ): boolean;
}
/**
 * 距離（メートル）を日本語 UI 向けの読みやすい文字列へ整形する
 *
 * @param distanceM 距離（メートル）
 * @returns 例: `"120 m"` / `"1.2 km"` / `"--"`
 */
export declare function formatDistanceM(
  distanceM: number | null | undefined,
): string;
/**
 * 所要時間（秒）を日本語 UI 向けの概算文字列へ整形する
 *
 * @param durationSec 所要時間（秒）
 * @returns 例: `"約 3 分"` / `"1 分未満"` / `"--"`
 */
export declare function formatDurationSec(
  durationSec: number | null | undefined,
): string;
/**
 * 残り距離比率から残り所要時間（秒）を概算する
 *
 * @param plan 現在の経路計画
 * @param progress 現在の進行状況（未取得時は `null`）
 * @returns 残り所要時間（秒、算出不可時は `null`）
 */
export declare function estimateRemainingDurationSec(
  plan: RoutePlan | null,
  progress: RouteProgress | null,
): number | null;
