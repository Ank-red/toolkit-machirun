/**
 * ライブナビゲーションの逸脱監視（時間基準自動再探索判定）および表示フォーマット補助
 */

// ─── ② 型インポート ─────────────────────────────────────────

import type { RoutePlan, RouteProgress } from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 自動再探索を発動する経路逸脱距離しきい値（メートル） */
export const AUTO_REROUTE_DEVIATION_THRESHOLD_M = 35;

/** 自動再探索を発動する最小連続逸脱サンプル数 */
export const AUTO_REROUTE_CONSECUTIVE_COUNT = 3;

/** 自動再探索を発動する最小継続逸脱時間（ミリ秒） */
export const AUTO_REROUTE_MIN_SUSTAINED_MS = 2_500;

/** 自動再探索後のクールダウン時間（ミリ秒） */
export const AUTO_REROUTE_COOLDOWN_MS = 10_000;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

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

// ─── ⑤ 公開クラス・関数 ─────────────────────────────────────

/**
 * ルート逸脱が一定時間かつ規定サンプル数連続した際にクールダウン付きで自動再探索を判定するモニタ
 *
 * 30Hz などの高頻度位置更新でも 0.1 秒で誤発動せず、クールダウン中は連続判定を蓄積しない。
 */
export class AutoRerouteMonitor {
  readonly #thresholdM: number;
  readonly #requiredConsecutiveCount: number;
  readonly #minSustainedMs: number;
  readonly #cooldownMs: number;
  #consecutiveOffRouteCount = 0;
  #offRouteSinceMs: number | null = null;
  #lastRerouteAtMs = Number.NEGATIVE_INFINITY;

  constructor(options: AutoRerouteMonitorOptions = {}) {
    this.#thresholdM = options.thresholdM ?? AUTO_REROUTE_DEVIATION_THRESHOLD_M;
    this.#requiredConsecutiveCount = Math.max(
      1,
      Math.floor(
        options.requiredConsecutiveCount ?? AUTO_REROUTE_CONSECUTIVE_COUNT,
      ),
    );
    this.#minSustainedMs = Math.max(
      0,
      Math.floor(options.minSustainedMs ?? AUTO_REROUTE_MIN_SUSTAINED_MS),
    );
    this.#cooldownMs = Math.max(
      0,
      options.cooldownMs ?? AUTO_REROUTE_COOLDOWN_MS,
    );
  }

  /** 現在の連続逸脱サンプル数 */
  get consecutiveCount(): number {
    return this.#consecutiveOffRouteCount;
  }

  /** 連続逸脱状態を初期化する（手動再探索・経路終了時に呼び出す） */
  reset(): void {
    this.#consecutiveOffRouteCount = 0;
    this.#offRouteSinceMs = null;
  }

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
  ): boolean {
    if (!canReroute || progress.isArrived || !Number.isFinite(nowMs)) {
      this.reset();
      return false;
    }

    if (
      !Number.isFinite(progress.deviationM) ||
      progress.deviationM <= this.#thresholdM
    ) {
      this.reset();
      return false;
    }

    // クールダウン期間中は連続逸脱カウンタおよび継続タイマーを蓄積しない
    if (nowMs - this.#lastRerouteAtMs < this.#cooldownMs) {
      this.reset();
      return false;
    }

    if (this.#offRouteSinceMs === null || nowMs < this.#offRouteSinceMs) {
      this.#offRouteSinceMs = nowMs;
    }

    this.#consecutiveOffRouteCount += 1;
    const sustainedMs = nowMs - this.#offRouteSinceMs;
    if (
      this.#consecutiveOffRouteCount < this.#requiredConsecutiveCount ||
      sustainedMs < this.#minSustainedMs
    ) {
      return false;
    }

    this.reset();
    this.#lastRerouteAtMs = nowMs;
    return true;
  }
}

/**
 * 距離（メートル）を日本語 UI 向けの読みやすい文字列へ整形する
 *
 * @param distanceM 距離（メートル）
 * @returns 例: `"120 m"` / `"1.2 km"` / `"--"`
 */
export function formatDistanceM(distanceM: number | null | undefined): string {
  if (
    distanceM === null ||
    distanceM === undefined ||
    !Number.isFinite(distanceM)
  ) {
    return "--";
  }
  const safe = Math.max(0, distanceM);
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(safe >= 10_000 ? 0 : 1)} km`;
  }
  return `${Math.round(safe)} m`;
}

/**
 * 所要時間（秒）を日本語 UI 向けの概算文字列へ整形する
 *
 * @param durationSec 所要時間（秒）
 * @returns 例: `"約 3 分"` / `"1 分未満"` / `"--"`
 */
export function formatDurationSec(
  durationSec: number | null | undefined,
): string {
  if (
    durationSec === null ||
    durationSec === undefined ||
    !Number.isFinite(durationSec)
  ) {
    return "--";
  }
  const safe = Math.max(0, durationSec);
  if (safe < 60) {
    return "1 分未満";
  }
  const totalMinutes = Math.round(safe / 60);
  if (totalMinutes >= 60) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `約 ${hours} 時間 ${minutes} 分` : `約 ${hours} 時間`;
  }
  return `約 ${totalMinutes} 分`;
}

/**
 * 残り距離比率から残り所要時間（秒）を概算する
 *
 * @param plan 現在の経路計画
 * @param progress 現在の進行状況（未取得時は `null`）
 * @returns 残り所要時間（秒、算出不可時は `null`）
 */
export function estimateRemainingDurationSec(
  plan: RoutePlan | null,
  progress: RouteProgress | null,
): number | null {
  if (!plan || plan.estimatedDurationSec === undefined) {
    return null;
  }
  if (!progress) {
    return plan.estimatedDurationSec;
  }
  if (progress.isArrived) {
    return 0;
  }
  if (plan.totalDistanceM <= 0) {
    return plan.estimatedDurationSec;
  }
  const ratio = Math.min(
    1,
    Math.max(0, progress.remainingDistanceM / plan.totalDistanceM),
  );
  return plan.estimatedDurationSec * ratio;
}
