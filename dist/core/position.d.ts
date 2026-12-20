/**
 * 位置追跡・平滑化モジュール
 *
 * 外部 OSC / 手動 / GPS / シミュレータ由来の座標入力を受け、
 * 指数移動平均（EMA）による速度・進行方位推定と購読通知を提供する。
 */
import type { PositionSample, PositionSnapshot } from "./types.js";
/** 速度 EMA 平滑化の既定係数（0〜1、大きいほど最新値を重視） */
export declare const DEFAULT_SPEED_SMOOTHING_ALPHA = 0.35;
/** 進行方位 EMA 平滑化の既定係数（0〜1） */
export declare const DEFAULT_HEADING_SMOOTHING_ALPHA = 0.4;
/** 移動方向から方位を推定する最小速度（メートル/秒） */
export declare const DEFAULT_MIN_HEADING_SPEED_MPS = 0.25;
/** `PositionTracker` の設定オプション */
export interface PositionTrackerOptions {
  /** 速度 EMA の平滑化係数（0 < alpha <= 1、既定 `0.35`） */
  readonly speedSmoothingAlpha?: number;
  /** 進行方位 EMA の平滑化係数（0 < alpha <= 1、既定 `0.4`） */
  readonly headingSmoothingAlpha?: number;
  /** 移動ベクトルから方位角を推定する最小速度（m/s、既定 `0.25`） */
  readonly minHeadingSpeedMps?: number;
  /** 速度計算を許容する最小経過時間（秒、既定 `0.05`） */
  readonly minDeltaTimeSec?: number;
  /** 速度計算を許容する最大経過時間（秒、既定 `10`） */
  readonly maxDeltaTimeSec?: number;
}
/** 位置更新購読コールバック */
export type PositionListener = (snapshot: PositionSnapshot | null) => void;
/**
 * 外部座標サンプルを平滑化・配信する軽量トラッカー
 */
export declare class PositionTracker {
  #private;
  constructor(options?: PositionTrackerOptions);
  /**
   * 新しい位置サンプルを投入し、平滑化後の最新スナップショットを返す
   *
   * @param sample 入力位置サンプル
   * @returns 更新後のスナップショット
   * @throws 座標または時刻が有限値でない場合
   */
  pushSample(sample: PositionSample): PositionSnapshot;
  /**
   * 現在の最新スナップショットを取得する（未受信時は `null`）
   */
  getSnapshot(): PositionSnapshot | null;
  /**
   * 位置スナップショット変更の購読を開始する
   *
   * @param listener 通知先コールバック
   * @param emitImmediately 登録直後に現在値を即通知するか（既定 `true`）
   * @returns 購読解除関数
   */
  subscribe(listener: PositionListener, emitImmediately?: boolean): () => void;
  /**
   * 内部スナップショットを破棄し、購読者へ `null` を通知する
   */
  reset(): void;
}
