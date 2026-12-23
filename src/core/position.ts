/**
 * 位置追跡・平滑化・進行方向自動方位補正モジュール
 *
 * 外部 OSC / 手動 / GPS / シミュレータ由来の座標入力を受け、
 * 指数移動平均（EMA）による速度・進行方位推定、進行方向ベクトルに基づく
 * 円周 EMA 自動方位補正、および購読通知を提供する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import {
  CameraPoseMotionDetector,
  DEFAULT_POSE_MOTION_MAX_FRAMES,
  DEFAULT_POSE_MOTION_WINDOW_MS,
  DEFAULT_VEHICLE_HYSTERESIS_MS,
} from "./poseMotionDetector.ts";
import { worldToGeo } from "./geo.ts";
import { computeHeadingDeg } from "./routing.ts";
import { normalizeMotionHint } from "./telemetryHelpers.ts";

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  CameraPoseMotionDetectorOptions,
  PoseMotionAssessment,
  RawCameraPoseInput,
} from "./poseMotionDetector.ts";
import type {
  PositionSample,
  PositionSnapshot,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.ts";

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

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 速度 EMA 平滑化の既定係数（0〜1、大きいほど最新値を重視） */
export const DEFAULT_SPEED_SMOOTHING_ALPHA = 0.35;

/** 進行方位 EMA 平滑化の既定係数（0〜1） */
export const DEFAULT_HEADING_SMOOTHING_ALPHA = 0.4;

/** 移動方向から方位を推定する最小速度（メートル/秒） */
export const DEFAULT_MIN_HEADING_SPEED_MPS = 0.25;

/** 自動方位補正を発動する最小移動速度（メートル/秒） */
export const DEFAULT_MIN_CALIBRATION_SPEED_MPS = 1.0;

/** 自動方位補正を発動する最小直線弦長（メートル） */
export const DEFAULT_MIN_CALIBRATION_CHORD_M = 1.8;

/** 自動方位補正を発動する最小直線率（弦長 / 経路長、0〜1） */
export const DEFAULT_MIN_CALIBRATION_STRAIGHTNESS = 0.8;

/** 座標履歴リングバッファの既定最大保持件数 */
export const DEFAULT_MAX_POSITION_HISTORY = 16;

const INITIAL_CALIBRATION_SAMPLES = 3;
const INITIAL_CALIBRATION_ALPHA = 0.55;
const STEADY_CALIBRATION_ALPHA = 0.15;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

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
  /** `coordinateTransform` 未指定時に進行角へ加算する北基準オフセット（度、既定 `0`） */
  readonly northOffsetDeg?: number;
  /** 真北基準 CoG 算出に用いるワールド⇔地理座標変換（省略可） */
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** 自動方位較正を発動する最小速度（m/s、既定 `1.0`） */
  readonly minCalibrationSpeedMps?: number;
  /** 自動方位較正を発動する最小直線弦長（m、既定 `1.8`） */
  readonly minCalibrationChordM?: number;
  /** 自動方位較正を発動する最小直線率（弦長 / 経路長、既定 `0.80`） */
  readonly minCalibrationStraightness?: number;
  /** 内部座標履歴リングバッファの上限件数（既定 `16`、最小 `2`） */
  readonly maxHistory?: number;
}

/** 位置更新購読コールバック */
export type PositionListener = (snapshot: PositionSnapshot | null) => void;

interface HistoryEntry {
  readonly timestampMs: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

// ─── ⑤ 公開クラス ───────────────────────────────────────────

/**
 * 外部座標サンプルを平滑化・自動方位補正・配信する軽量トラッカー
 */
export class PositionTracker {
  readonly #speedAlpha: number;
  readonly #headingAlpha: number;
  readonly #minHeadingSpeedMps: number;
  readonly #minDeltaTimeSec: number;
  readonly #maxDeltaTimeSec: number;
  readonly #northOffsetDeg: number;
  readonly #coordinateTransform: WorldCoordinateTransform | undefined;
  readonly #minCalibrationSpeedMps: number;
  readonly #minCalibrationChordM: number;
  readonly #minCalibrationStraightness: number;
  readonly #maxHistory: number;
  readonly #listeners = new Set<PositionListener>();

  #history: HistoryEntry[] = [];
  #biasCos = 0;
  #biasSin = 0;
  #calibrationCount = 0;
  #headingOffsetDeg: number | undefined = undefined;
  #smoothedCogDeg: number | undefined = undefined;
  #snapshot: PositionSnapshot | null = null;

  constructor(options: PositionTrackerOptions = {}) {
    this.#speedAlpha = clampAlpha(
      options.speedSmoothingAlpha ?? DEFAULT_SPEED_SMOOTHING_ALPHA,
    );
    this.#headingAlpha = clampAlpha(
      options.headingSmoothingAlpha ?? DEFAULT_HEADING_SMOOTHING_ALPHA,
    );
    this.#minHeadingSpeedMps = Math.max(
      0,
      options.minHeadingSpeedMps ?? DEFAULT_MIN_HEADING_SPEED_MPS,
    );
    this.#minDeltaTimeSec = Math.max(0.001, options.minDeltaTimeSec ?? 0.05);
    this.#maxDeltaTimeSec = Math.max(
      this.#minDeltaTimeSec,
      options.maxDeltaTimeSec ?? 10,
    );
    this.#northOffsetDeg = Number.isFinite(options.northOffsetDeg)
      ? (options.northOffsetDeg ?? 0)
      : 0;
    this.#coordinateTransform = options.coordinateTransform;
    this.#minCalibrationSpeedMps = Math.max(
      0,
      options.minCalibrationSpeedMps ?? DEFAULT_MIN_CALIBRATION_SPEED_MPS,
    );
    this.#minCalibrationChordM = Math.max(
      0.01,
      options.minCalibrationChordM ?? DEFAULT_MIN_CALIBRATION_CHORD_M,
    );
    this.#minCalibrationStraightness = Math.min(
      1,
      Math.max(
        0,
        options.minCalibrationStraightness ??
          DEFAULT_MIN_CALIBRATION_STRAIGHTNESS,
      ),
    );
    this.#maxHistory = Math.max(
      2,
      Math.floor(options.maxHistory ?? DEFAULT_MAX_POSITION_HISTORY),
    );
  }

  /**
   * 新しい位置サンプルを投入し、平滑化・方位補正後の最新スナップショットを返す
   *
   * @param sample 入力位置サンプル
   * @returns 更新後のスナップショット
   * @throws 座標または時刻が有限値でない場合
   */
  pushSample(sample: PositionSample): PositionSnapshot {
    if (
      !Number.isFinite(sample.timestampMs) ||
      !Number.isFinite(sample.x) ||
      !Number.isFinite(sample.y) ||
      !Number.isFinite(sample.z)
    ) {
      throw new Error("位置サンプルに非有限値が含まれています。");
    }

    const prev = this.#snapshot;
    if (prev && sample.timestampMs < prev.timestampMs) {
      this.#history = [];
    }

    this.#history.push({
      timestampMs: sample.timestampMs,
      x: sample.x,
      y: sample.y,
      z: sample.z,
    });
    while (this.#history.length > this.#maxHistory) {
      this.#history.shift();
    }

    let rawSpeed =
      sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? sample.speedMps
        : undefined;
    let instantSpeedMps: number | undefined;
    let instantCogDeg: number | undefined;

    if (prev) {
      const dtSec = (sample.timestampMs - prev.timestampMs) / 1000;
      const dist = Math.hypot(sample.x - prev.x, sample.z - prev.z);

      if (dtSec >= this.#minDeltaTimeSec && dtSec <= this.#maxDeltaTimeSec) {
        const computedSpeed = dist / dtSec;
        instantSpeedMps = computedSpeed;
        if (rawSpeed === undefined) {
          rawSpeed = computedSpeed;
        }
        if (computedSpeed >= this.#minHeadingSpeedMps && dist > 1e-4) {
          instantCogDeg = this.#computeCourseOverGroundDeg(prev, sample);
        }
      }
    }

    const speedMps =
      rawSpeed === undefined
        ? (prev?.speedMps ?? 0)
        : prev
          ? prev.speedMps + (rawSpeed - prev.speedMps) * this.#speedAlpha
          : rawSpeed;

    const rawYawDeg =
      sample.yawDeg !== undefined && Number.isFinite(sample.yawDeg)
        ? wrap360(sample.yawDeg)
        : undefined;

    const calibrationWindow = this.#evaluateCalibrationWindow();
    const isMovingForCalibration =
      instantSpeedMps !== undefined &&
      instantSpeedMps >= this.#minCalibrationSpeedMps;
    const courseOverGroundDeg = isMovingForCalibration
      ? (calibrationWindow?.cogDeg ?? instantCogDeg)
      : instantCogDeg;

    if (
      isMovingForCalibration &&
      calibrationWindow &&
      rawYawDeg !== undefined
    ) {
      this.#updateHeadingBias(calibrationWindow.cogDeg, rawYawDeg);
    }

    if (courseOverGroundDeg !== undefined) {
      this.#smoothedCogDeg =
        this.#smoothedCogDeg === undefined
          ? courseOverGroundDeg
          : wrap360(
              this.#smoothedCogDeg +
                wrapAngle180(courseOverGroundDeg - this.#smoothedCogDeg) *
                  this.#headingAlpha,
            );
    }

    let yawDeg: number | undefined;
    if (rawYawDeg !== undefined) {
      if (this.#headingOffsetDeg !== undefined) {
        yawDeg = wrap360(rawYawDeg + this.#headingOffsetDeg);
      } else {
        yawDeg =
          prev?.yawDeg !== undefined
            ? wrap360(
                prev.yawDeg +
                  wrapAngle180(rawYawDeg - prev.yawDeg) * this.#headingAlpha,
              )
            : rawYawDeg;
      }
    } else if (courseOverGroundDeg !== undefined) {
      yawDeg = this.#smoothedCogDeg;
    } else {
      yawDeg = prev?.yawDeg;
    }

    const motionHint = normalizeMotionHint(sample.motionHint);
    const pitchDeg =
      sample.pitchDeg !== undefined && Number.isFinite(sample.pitchDeg)
        ? wrapAngle180(sample.pitchDeg)
        : undefined;
    const rollDeg =
      sample.rollDeg !== undefined && Number.isFinite(sample.rollDeg)
        ? wrapAngle180(sample.rollDeg)
        : undefined;

    const next: PositionSnapshot = {
      timestampMs: sample.timestampMs,
      x: sample.x,
      y: sample.y,
      z: sample.z,
      ...(yawDeg !== undefined ? { yawDeg } : {}),
      ...(pitchDeg !== undefined ? { pitchDeg } : {}),
      ...(rollDeg !== undefined ? { rollDeg } : {}),
      speedMps: Math.max(0, speedMps),
      source: sample.source,
      sampleCount: (prev?.sampleCount ?? 0) + 1,
      ...(rawYawDeg !== undefined ? { rawYawDeg } : {}),
      ...(this.#headingOffsetDeg !== undefined
        ? { headingOffsetDeg: this.#headingOffsetDeg }
        : {}),
      ...(courseOverGroundDeg !== undefined ? { courseOverGroundDeg } : {}),
      headingCalibrated: this.#headingOffsetDeg !== undefined,
      ...(motionHint ? { motionHint } : {}),
    };

    this.#snapshot = next;
    this.#notify();
    return next;
  }

  /**
   * 現在の最新スナップショットを取得する（未受信時は `null`）
   */
  getSnapshot(): PositionSnapshot | null {
    return this.#snapshot;
  }

  /**
   * 位置スナップショット変更の購読を開始する
   *
   * @param listener 通知先コールバック
   * @param emitImmediately 登録直後に現在値を即通知するか（既定 `true`）
   * @returns 購読解除関数
   */
  subscribe(listener: PositionListener, emitImmediately = true): () => void {
    this.#listeners.add(listener);
    if (emitImmediately) {
      listener(this.#snapshot);
    }
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * 内部スナップショット・履歴・較正バイアスを破棄し、購読者へ `null` を通知する
   */
  reset(): void {
    this.#history = [];
    this.#biasCos = 0;
    this.#biasSin = 0;
    this.#calibrationCount = 0;
    this.#headingOffsetDeg = undefined;
    this.#smoothedCogDeg = undefined;
    this.#snapshot = null;
    this.#notify();
  }

  #computeCourseOverGroundDeg(from: WorldPoint, to: WorldPoint): number {
    if (this.#coordinateTransform) {
      const fromGeo = worldToGeo(from, this.#coordinateTransform);
      const toGeo = worldToGeo(to, this.#coordinateTransform);
      const eastM =
        (toGeo.lon - fromGeo.lon) *
        this.#coordinateTransform.metersPerDegreeLon;
      const northM =
        (toGeo.lat - fromGeo.lat) *
        this.#coordinateTransform.metersPerDegreeLat;
      return wrap360(Math.atan2(eastM, northM) * RAD_TO_DEG);
    }
    return wrap360(computeHeadingDeg(from, to) + this.#northOffsetDeg);
  }

  #evaluateCalibrationWindow(): { cogDeg: number } | null {
    const count = this.#history.length;
    if (count < 2) return null;
    const end = this.#history[count - 1]!;
    let pathLength = 0;

    for (let i = count - 2; i >= 0; i -= 1) {
      const curr = this.#history[i]!;
      const next = this.#history[i + 1]!;
      const dtSec = (end.timestampMs - curr.timestampMs) / 1000;
      if (dtSec > this.#maxDeltaTimeSec) break;

      pathLength += Math.hypot(next.x - curr.x, next.z - curr.z);
      if (dtSec < this.#minDeltaTimeSec) continue;

      const chord = Math.hypot(end.x - curr.x, end.z - curr.z);
      if (chord < this.#minCalibrationChordM) continue;

      const speed = chord / dtSec;
      const straightness = pathLength > 1e-6 ? chord / pathLength : 0;
      if (
        speed >= this.#minCalibrationSpeedMps &&
        straightness >= this.#minCalibrationStraightness
      ) {
        return {
          cogDeg: this.#computeCourseOverGroundDeg(curr, end),
        };
      }
    }

    return null;
  }

  #updateHeadingBias(cogDeg: number, rawYawDeg: number): void {
    const deltaRad = wrapAngle180(cogDeg - rawYawDeg) * DEG_TO_RAD;
    const alpha =
      this.#calibrationCount < INITIAL_CALIBRATION_SAMPLES
        ? INITIAL_CALIBRATION_ALPHA
        : STEADY_CALIBRATION_ALPHA;

    this.#biasCos = (1 - alpha) * this.#biasCos + alpha * Math.cos(deltaRad);
    this.#biasSin = (1 - alpha) * this.#biasSin + alpha * Math.sin(deltaRad);
    this.#calibrationCount += 1;

    if (Math.hypot(this.#biasCos, this.#biasSin) > 1e-6) {
      this.#headingOffsetDeg = wrap360(
        Math.atan2(this.#biasSin, this.#biasCos) * RAD_TO_DEG,
      );
    }
  }

  #notify(): void {
    for (const listener of this.#listeners) {
      listener(this.#snapshot);
    }
  }
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function clampAlpha(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPEED_SMOOTHING_ALPHA;
  return Math.min(1, Math.max(0.01, value));
}

function wrap360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function wrapAngle180(deg: number): number {
  return (((deg % 360) + 540) % 360) - 180;
}
