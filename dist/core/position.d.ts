/**
 * 位置追跡・平滑化・進行方向自動方位補正モジュール
 *
 * 外部 OSC / 手動 / GPS / シミュレータ由来の座標入力を受け、
 * 指数移動平均（EMA）による速度・進行方位推定、進行方向ベクトルに基づく
 * 円周 EMA 自動方位補正、および購読通知を提供する。
 */
import {
  CameraPoseMotionDetector,
  DEFAULT_POSE_MOTION_MAX_FRAMES,
  DEFAULT_POSE_MOTION_WINDOW_MS,
  DEFAULT_VEHICLE_HYSTERESIS_MS,
} from "./poseMotionDetector.js";
import type {
  CameraPoseMotionDetectorOptions,
  PoseMotionAssessment,
  RawCameraPoseInput,
} from "./poseMotionDetector.js";
import type {
  PositionSample,
  PositionSnapshot,
  WorldCoordinateTransform,
} from "./types.js";
export {
  CameraPoseMotionDetector,
  DEFAULT_POSE_MOTION_MAX_FRAMES,
  DEFAULT_POSE_MOTION_WINDOW_MS,
  DEFAULT_VEHICLE_HYSTERESIS_MS,
};
export type {
  CameraPoseMotionDetectorOptions,
  PoseMotionAssessment,
  RawCameraPoseInput,
};
/** 速度 EMA 平滑化の既定係数（0〜1、大きいほど最新値を重視） */
export declare const DEFAULT_SPEED_SMOOTHING_ALPHA = 0.35;
/** 進行方位 EMA 平滑化の既定係数（0〜1） */
export declare const DEFAULT_HEADING_SMOOTHING_ALPHA = 0.4;
/** 移動方向から方位を推定する最小速度（メートル/秒） */
export declare const DEFAULT_MIN_HEADING_SPEED_MPS = 0.25;
/** 自動方位補正を発動する最小移動速度（メートル/秒、`motionHint` 未指定時は車両巡航域） */
export declare const DEFAULT_MIN_CALIBRATION_SPEED_MPS = 6.2;
/** 自動方位補正を発動する最小直線弦長（メートル、`motionHint` 未指定時は長距離直進） */
export declare const DEFAULT_MIN_CALIBRATION_CHORD_M = 6;
/** 自動方位補正を発動する最小直線率（弦長 / 経路長、0〜1） */
export declare const DEFAULT_MIN_CALIBRATION_STRAIGHTNESS = 0.88;
/** 座標履歴リングバッファの既定最大保持件数（30Hz で約 4.2 秒） */
export declare const DEFAULT_MAX_POSITION_HISTORY = 128;
/** 自動方位較正の評価に用いる最大時間窓（秒） */
export declare const DEFAULT_MAX_CALIBRATION_WINDOW_SEC = 4;
/** 速度計算を許容する最小経過時間（秒、既定 0.02 = 50Hz 相当まで対応） */
export declare const DEFAULT_MIN_DELTA_TIME_SEC = 0.02;
/** `PositionTracker` の設定オプション */
export interface PositionTrackerOptions {
  /** 速度 EMA の平滑化係数（0 < alpha <= 1、既定 `0.35`） */
  readonly speedSmoothingAlpha?: number;
  /** 進行方位 EMA の平滑化係数（0 < alpha <= 1、既定 `0.4`） */
  readonly headingSmoothingAlpha?: number;
  /** 移動ベクトルから方位角を推定する最小速度（m/s、既定 `0.25`） */
  readonly minHeadingSpeedMps?: number;
  /** 速度計算を許容する最小経過時間（秒、既定 `0.02`） */
  readonly minDeltaTimeSec?: number;
  /** 速度計算を許容する最大経過時間（秒、既定 `10`） */
  readonly maxDeltaTimeSec?: number;
  /** `coordinateTransform` 未指定時に進行角へ加算する北基準オフセット（度、既定 `0`） */
  readonly northOffsetDeg?: number;
  /** 真北基準 CoG 算出に用いるワールド⇔地理座標変換（省略可） */
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** 自動方位較正を発動する最小速度（m/s、既定 `6.2`、`vehicle` ヒント時は `2.5`） */
  readonly minCalibrationSpeedMps?: number;
  /** 自動方位較正を発動する最小直線弦長（m、既定 `6.0`、`vehicle` ヒント時は `4.0`） */
  readonly minCalibrationChordM?: number;
  /** 自動方位較正を発動する最小直線率（弦長 / 経路長、既定 `0.88`） */
  readonly minCalibrationStraightness?: number;
  /** 自動方位較正に遡る最大時間窓（秒、既定 `4.0`） */
  readonly maxCalibrationWindowSec?: number;
  /** 内部座標履歴リングバッファの上限件数（既定 `128`、最小 `2`） */
  readonly maxHistory?: number;
}
/** 位置更新購読コールバック */
export type PositionListener = (snapshot: PositionSnapshot | null) => void;
/**
 * 外部座標サンプルを平滑化・自動方位補正・配信する軽量トラッカー
 */
export declare class PositionTracker {
  #private;
  constructor(options?: PositionTrackerOptions);
  /**
   * 新しい位置サンプルを投入し、平滑化・方位補正後の最新スナップショットを返す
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
   * 内部スナップショット・履歴・較正バイアスを破棄し、購読者へ `null` を通知する
   */
  reset(): void;
}
