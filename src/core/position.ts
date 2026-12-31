/**
 * 位置追跡・平滑化・進行方向自動方位補正モジュール
 *
 * 外部 OSC / 手動 / GPS / シミュレータ由来の座標入力を受け、 指数移動平均（EMA）による速度・進行方位推定、進行方向ベクトルに基づく 円周
 * EMA 自動方位補正、および購読通知を提供する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { worldToGeo } from "./geo.ts";
import {
  CameraPoseMotionDetector,
  DEFAULT_POSE_MOTION_MAX_FRAMES,
  DEFAULT_POSE_MOTION_WINDOW_MS,
  DEFAULT_VEHICLE_HYSTERESIS_MS,
} from "./poseMotionDetector.ts";
import type {
  CameraPoseMotionDetectorOptions,
  PoseMotionAssessment,
  RawCameraPoseInput,
} from "./poseMotionDetector.ts";
import { computeHeadingDeg } from "./routing.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import { normalizeMotionHint, normalizeUnitScore } from "./telemetryCrypto.ts";
import type {
  PositionSample,
  PositionSnapshot,
  TelemetryMotionHint,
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

/** 自動方位補正を発動する最小移動速度（メートル/秒、`motionHint` 未指定時は車両巡航域） */
export const DEFAULT_MIN_CALIBRATION_SPEED_MPS = 6.2;

/** 自動方位補正を発動する最小直線弦長（メートル、`motionHint` 未指定時は長距離直進） */
export const DEFAULT_MIN_CALIBRATION_CHORD_M = 6.0;

/** 自動方位補正を発動する最小直線率（弦長 / 経路長、0〜1） */
export const DEFAULT_MIN_CALIBRATION_STRAIGHTNESS = 0.88;

/** 座標履歴リングバッファの既定最大保持件数（30Hz で約 4.2 秒） */
export const DEFAULT_MAX_POSITION_HISTORY = 128;

/** 自動方位較正の評価に用いる最大時間窓（秒） */
export const DEFAULT_MAX_CALIBRATION_WINDOW_SEC = 4.0;

/** 車両ヒント確定時に較正を許可する最小平均速度（メートル/秒） */
const VEHICLE_HINT_MIN_CALIBRATION_SPEED_MPS = 2.5;

/** 車両ヒント確定時に較正を許可する最小直線弦長（メートル） */
const VEHICLE_HINT_MIN_CALIBRATION_CHORD_M = 4.0;

/** 速度計算を許容する最小経過時間（秒、既定 0.02 = 50Hz 相当まで対応） */
export const DEFAULT_MIN_DELTA_TIME_SEC = 0.02;

/** マイクロバースト時に履歴弦フォールバックで参照する最大経過時間（秒） */
const FALLBACK_VELOCITY_MAX_DT_SEC = 0.5;

/** 時間正規化 EMA の基準サンプリング間隔（秒 = 10Hz） */
const EMA_REFERENCE_DT_SEC = 0.1;

/** 時間正規化 EMA で許容する最大経過時間（秒） */
const EMA_MAX_DT_SEC = 0.5;

const INITIAL_CALIBRATION_SAMPLES = 3;
const INITIAL_CALIBRATION_ALPHA = 0.55;
const STEADY_CALIBRATION_ALPHA = 0.15;
const MAX_CLOCK_ROLLBACK_CLAMP_MS = 2_000;
const MAX_TELEPORT_DT_SEC = 2.0;
const MAX_TELEPORT_JUMP_M = 25;
const MAX_TELEPORT_SPEED_MPS = 45;
const CALIBRATION_BACKWARD_GUARD_DEG = 105;
const MIN_CALIBRATION_UPDATE_INTERVAL_MS = 500;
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

interface HistoryEntry {
  readonly timestampMs: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly motionHint?: TelemetryMotionHint;
}

// ─── ⑤ 公開クラス ───────────────────────────────────────────

/** 外部座標サンプルを平滑化・自動方位補正・配信する軽量トラッカー */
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
  readonly #hasCustomCalibrationSpeed: boolean;
  readonly #hasCustomCalibrationChord: boolean;
  readonly #maxCalibrationWindowSec: number;
  readonly #maxHistory: number;
  readonly #listeners = new Set<PositionListener>();

  #history: HistoryEntry[] = [];
  #biasCos = 0;
  #biasSin = 0;
  #calibrationCount = 0;
  #lastCalibrationUpdateMs = Number.NEGATIVE_INFINITY;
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
    this.#minDeltaTimeSec = Math.max(
      0.001,
      options.minDeltaTimeSec ?? DEFAULT_MIN_DELTA_TIME_SEC,
    );
    this.#maxDeltaTimeSec = Math.max(
      this.#minDeltaTimeSec,
      options.maxDeltaTimeSec ?? 10,
    );
    this.#northOffsetDeg = Number.isFinite(options.northOffsetDeg)
      ? (options.northOffsetDeg ?? 0)
      : 0;
    this.#coordinateTransform = options.coordinateTransform;
    this.#hasCustomCalibrationSpeed =
      options.minCalibrationSpeedMps !== undefined;
    this.#hasCustomCalibrationChord =
      options.minCalibrationChordM !== undefined;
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
    this.#maxCalibrationWindowSec = Math.max(
      this.#minDeltaTimeSec,
      options.maxCalibrationWindowSec ?? DEFAULT_MAX_CALIBRATION_WINDOW_SEC,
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
  #estimateVelocityAndCourse(
    prev: PositionSnapshot,
    sample: PositionSample,
    effectiveTimestampMs: number,
  ): {
    rawSpeed: number | undefined;
    instantCogDeg: number | undefined;
    effectiveDtSec: number;
  } {
    let rawSpeed =
      sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? sample.speedMps
        : undefined;
    let instantCogDeg: number | undefined;
    const dtSec = (effectiveTimestampMs - prev.timestampMs) / 1000;
    const effectiveDtSec =
      dtSec > 0 && dtSec <= this.#maxDeltaTimeSec
        ? dtSec
        : EMA_REFERENCE_DT_SEC;
    const dist = Math.hypot(sample.x - prev.x, sample.z - prev.z);

    if (dtSec >= this.#minDeltaTimeSec && dtSec <= this.#maxDeltaTimeSec) {
      const computedSpeed = dist / dtSec;
      if (rawSpeed === undefined) rawSpeed = computedSpeed;
      if (computedSpeed >= this.#minHeadingSpeedMps && dist > 1e-4) {
        instantCogDeg = this.#computeCourseOverGroundDeg(prev, sample);
      }
      return { rawSpeed, instantCogDeg, effectiveDtSec };
    }

    if (dtSec > 0 && dtSec < this.#minDeltaTimeSec) {
      const maxFallbackDt = Math.min(
        FALLBACK_VELOCITY_MAX_DT_SEC,
        this.#maxDeltaTimeSec,
      );
      for (let i = this.#history.length - 2; i >= 0; i -= 1) {
        const entry = this.#history[i]!;
        const anchorDtSec = (effectiveTimestampMs - entry.timestampMs) / 1000;
        if (anchorDtSec > maxFallbackDt) break;
        if (anchorDtSec < this.#minDeltaTimeSec) continue;
        const anchorDist = Math.hypot(sample.x - entry.x, sample.z - entry.z);
        const computedSpeed = anchorDist / anchorDtSec;
        if (rawSpeed === undefined) rawSpeed = computedSpeed;
        if (computedSpeed >= this.#minHeadingSpeedMps && anchorDist > 1e-4) {
          instantCogDeg = this.#computeCourseOverGroundDeg(entry, sample);
        }
        break;
      }
    }

    return { rawSpeed, instantCogDeg, effectiveDtSec };
  }

  #resolveSmoothedYaw(
    rawYawDeg: number | undefined,
    courseOverGroundDeg: number | undefined,
    prevYawDeg: number | undefined,
    headingAlpha: number,
  ): number | undefined {
    if (rawYawDeg !== undefined) {
      if (this.#headingOffsetDeg !== undefined) {
        return wrap360(rawYawDeg + this.#headingOffsetDeg);
      }
      return prevYawDeg !== undefined
        ? wrap360(
            prevYawDeg + wrapAngle180(rawYawDeg - prevYawDeg) * headingAlpha,
          )
        : rawYawDeg;
    }
    return courseOverGroundDeg !== undefined
      ? this.#smoothedCogDeg
      : prevYawDeg;
  }

  #normalizeTimestampAndDetectJump(
    prev: PositionSnapshot | null,
    sample: PositionSample,
  ): { effectiveTimestampMs: number; jumped: boolean } {
    let effectiveTimestampMs = sample.timestampMs;
    if (prev && effectiveTimestampMs < prev.timestampMs) {
      if (
        prev.timestampMs - effectiveTimestampMs <=
        MAX_CLOCK_ROLLBACK_CLAMP_MS
      ) {
        effectiveTimestampMs = prev.timestampMs;
      } else {
        this.#history = [];
        this.#smoothedCogDeg = undefined;
        this.#lastCalibrationUpdateMs = Number.NEGATIVE_INFINITY;
      }
    }

    if (!prev || effectiveTimestampMs < prev.timestampMs) {
      return { effectiveTimestampMs, jumped: false };
    }
    const jumpDtSec = (effectiveTimestampMs - prev.timestampMs) / 1000;
    if (jumpDtSec >= MAX_TELEPORT_DT_SEC) {
      return { effectiveTimestampMs, jumped: false };
    }
    const horizDist = Math.hypot(sample.x - prev.x, sample.z - prev.z);
    const jump3D = Math.hypot(
      sample.x - prev.x,
      sample.y - prev.y,
      sample.z - prev.z,
    );
    const instantSpeed = jumpDtSec > 0 ? horizDist / jumpDtSec : 0;
    const jumped =
      jump3D > MAX_TELEPORT_JUMP_M ||
      (jumpDtSec > 0 && instantSpeed > MAX_TELEPORT_SPEED_MPS);
    if (jumped) {
      // テレポート・リスポーン直後のワープ弦で方位較正や速度推定を汚染しないよう履歴を破棄する
      this.#history = [];
      this.#smoothedCogDeg = undefined;
    }
    return { effectiveTimestampMs, jumped };
  }

  #buildNextSnapshot(params: {
    readonly prev: PositionSnapshot | null;
    readonly sample: PositionSample;
    readonly effectiveTimestampMs: number;
    readonly speedMps: number;
    readonly yawDeg: number | undefined;
    readonly rawYawDeg: number | undefined;
    readonly courseOverGroundDeg: number | undefined;
    readonly motionHint: TelemetryMotionHint | undefined;
  }): PositionSnapshot {
    const {
      prev,
      sample,
      effectiveTimestampMs,
      speedMps,
      yawDeg,
      rawYawDeg,
      courseOverGroundDeg,
      motionHint,
    } = params;
    const explicitRawYawDeg =
      sample.rawYawDeg !== undefined && Number.isFinite(sample.rawYawDeg)
        ? wrap360(sample.rawYawDeg)
        : rawYawDeg;
    const vehicleScore = normalizeUnitScore(sample.vehicleScore);
    const pitchDeg =
      sample.pitchDeg !== undefined && Number.isFinite(sample.pitchDeg)
        ? wrapAngle180(sample.pitchDeg)
        : undefined;
    const rollDeg =
      sample.rollDeg !== undefined && Number.isFinite(sample.rollDeg)
        ? wrapAngle180(sample.rollDeg)
        : undefined;
    return {
      timestampMs: effectiveTimestampMs,
      x: sample.x,
      y: sample.y,
      z: sample.z,
      ...(yawDeg !== undefined ? { yawDeg } : {}),
      ...(pitchDeg !== undefined ? { pitchDeg } : {}),
      ...(rollDeg !== undefined ? { rollDeg } : {}),
      speedMps: Math.max(0, speedMps),
      source: sample.source,
      sampleCount: (prev?.sampleCount ?? 0) + 1,
      ...(explicitRawYawDeg !== undefined
        ? { rawYawDeg: explicitRawYawDeg }
        : {}),
      ...(this.#headingOffsetDeg !== undefined
        ? { headingOffsetDeg: this.#headingOffsetDeg }
        : {}),
      ...(courseOverGroundDeg !== undefined ? { courseOverGroundDeg } : {}),
      headingCalibrated: this.#headingOffsetDeg !== undefined,
      ...(motionHint ? { motionHint } : {}),
      ...(vehicleScore !== undefined ? { vehicleScore } : {}),
    };
  }

  #resolveMotionForSample(
    prev: PositionSnapshot | null,
    sample: PositionSample,
    effectiveTimestampMs: number,
    jumped: boolean,
  ): {
    readonly rawSpeed: number | undefined;
    readonly instantCogDeg: number | undefined;
    readonly effectiveDtSec: number;
  } {
    if (prev && !jumped) {
      return this.#estimateVelocityAndCourse(
        prev,
        sample,
        effectiveTimestampMs,
      );
    }
    const rawSpeed =
      sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? sample.speedMps
        : undefined;
    return {
      rawSpeed,
      instantCogDeg: undefined,
      effectiveDtSec: EMA_REFERENCE_DT_SEC,
    };
  }

  #updateSmoothedCog(
    courseOverGroundDeg: number | undefined,
    headingAlpha: number,
  ): void {
    if (courseOverGroundDeg === undefined) return;
    if (this.#smoothedCogDeg === undefined) {
      this.#smoothedCogDeg = courseOverGroundDeg;
      return;
    }
    this.#smoothedCogDeg = wrap360(
      this.#smoothedCogDeg +
        wrapAngle180(courseOverGroundDeg - this.#smoothedCogDeg) * headingAlpha,
    );
  }

  pushSample(sample: PositionSample): PositionSnapshot {
    if (
      !Number.isFinite(sample.timestampMs) ||
      !Number.isFinite(sample.x) ||
      !Number.isFinite(sample.y) ||
      !Number.isFinite(sample.z)
    ) {
      throw new Error("位置サンプルに非有限値が含まれています。");
    }

    const motionHint = normalizeMotionHint(sample.motionHint);
    const prev = this.#snapshot;
    const { effectiveTimestampMs, jumped } =
      this.#normalizeTimestampAndDetectJump(prev, sample);

    this.#history.push({
      timestampMs: effectiveTimestampMs,
      x: sample.x,
      y: sample.y,
      z: sample.z,
      ...(motionHint ? { motionHint } : {}),
    });
    while (this.#history.length > this.#maxHistory) {
      this.#history.shift();
    }

    const motion = this.#resolveMotionForSample(
      prev,
      sample,
      effectiveTimestampMs,
      jumped,
    );
    const speedAlpha = computeTimeNormalizedAlpha(
      this.#speedAlpha,
      motion.effectiveDtSec,
    );
    const headingAlpha = computeTimeNormalizedAlpha(
      this.#headingAlpha,
      motion.effectiveDtSec,
    );
    const speedMps = resolveSmoothedSpeedMps(
      prev,
      motion.rawSpeed,
      speedAlpha,
      jumped,
    );

    const rawYawDeg =
      sample.yawDeg !== undefined && Number.isFinite(sample.yawDeg)
        ? wrap360(sample.yawDeg)
        : undefined;
    const calibrationWindow = jumped
      ? null
      : this.#evaluateCalibrationWindow(motionHint);
    const canCalibrate = motionHint !== "foot" && calibrationWindow !== null;
    const courseOverGroundDeg = canCalibrate
      ? calibrationWindow.cogDeg
      : motion.instantCogDeg;

    if (canCalibrate && rawYawDeg !== undefined) {
      this.#updateHeadingBias(
        calibrationWindow.cogDeg,
        rawYawDeg,
        effectiveTimestampMs,
      );
    }
    this.#updateSmoothedCog(courseOverGroundDeg, headingAlpha);

    const yawDeg = this.#resolveSmoothedYaw(
      rawYawDeg,
      courseOverGroundDeg,
      prev?.yawDeg,
      headingAlpha,
    );
    const next = this.#buildNextSnapshot({
      prev,
      sample,
      effectiveTimestampMs,
      speedMps,
      yawDeg,
      rawYawDeg,
      courseOverGroundDeg,
      motionHint,
    });
    this.#snapshot = next;
    this.#notify();
    return next;
  }

  /** 現在の最新スナップショットを取得する（未受信時は `null`） */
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

  /** 内部スナップショット・履歴・較正バイアスを破棄し、購読者へ `null` を通知する */
  reset(): void {
    this.#history = [];
    this.#biasCos = 0;
    this.#biasSin = 0;
    this.#calibrationCount = 0;
    this.#lastCalibrationUpdateMs = Number.NEGATIVE_INFINITY;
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

  #resolveCalibrationThresholds(latestHint: TelemetryMotionHint | undefined): {
    readonly minSpeed: number;
    readonly minChord: number;
  } {
    const useVehicleSpeed =
      !this.#hasCustomCalibrationSpeed && latestHint === "vehicle";
    const useVehicleChord =
      !this.#hasCustomCalibrationChord && latestHint === "vehicle";
    return {
      minSpeed: useVehicleSpeed
        ? VEHICLE_HINT_MIN_CALIBRATION_SPEED_MPS
        : this.#minCalibrationSpeedMps,
      minChord: useVehicleChord
        ? VEHICLE_HINT_MIN_CALIBRATION_CHORD_M
        : this.#minCalibrationChordM,
    };
  }

  #evaluateCalibrationWindow(
    latestHint: TelemetryMotionHint | undefined,
  ): { cogDeg: number } | null {
    if (latestHint === "foot") return null;
    const count = this.#history.length;
    if (count < 2) return null;
    const end = this.#history[count - 1]!;
    const { minSpeed, minChord } =
      this.#resolveCalibrationThresholds(latestHint);
    let pathLength = 0;

    for (let i = count - 2; i >= 0; i -= 1) {
      const curr = this.#history[i]!;
      if (curr.motionHint === "foot") break;
      const next = this.#history[i + 1]!;
      const dtSec = (end.timestampMs - curr.timestampMs) / 1000;
      if (
        dtSec > this.#maxDeltaTimeSec ||
        dtSec > this.#maxCalibrationWindowSec
      ) {
        break;
      }

      pathLength += Math.hypot(next.x - curr.x, next.z - curr.z);
      if (dtSec < this.#minDeltaTimeSec) continue;

      const chord = Math.hypot(end.x - curr.x, end.z - curr.z);
      if (chord < minChord) continue;

      const speed = chord / dtSec;
      const straightness = pathLength > 1e-6 ? chord / pathLength : 0;
      if (
        speed >= minSpeed &&
        straightness >= this.#minCalibrationStraightness
      ) {
        return {
          cogDeg: this.#computeCourseOverGroundDeg(curr, end),
        };
      }
    }

    return null;
  }

  #updateHeadingBias(
    cogDeg: number,
    rawYawDeg: number,
    timestampMs: number,
  ): void {
    // 較正済み時は自撮り・後ろ向き・後退走行での 180° 逆学習を抑止する
    if (this.#headingOffsetDeg !== undefined) {
      const estimatedHeadingDeg = wrap360(rawYawDeg + this.#headingOffsetDeg);
      if (
        Math.abs(wrapAngle180(cogDeg - estimatedHeadingDeg)) >
        CALIBRATION_BACKWARD_GUARD_DEG
      ) {
        return;
      }
    }
    if (
      timestampMs - this.#lastCalibrationUpdateMs <
      MIN_CALIBRATION_UPDATE_INTERVAL_MS
    ) {
      return;
    }

    const deltaRad = wrapAngle180(cogDeg - rawYawDeg) * DEG_TO_RAD;
    const alpha =
      this.#calibrationCount < INITIAL_CALIBRATION_SAMPLES
        ? INITIAL_CALIBRATION_ALPHA
        : STEADY_CALIBRATION_ALPHA;

    this.#biasCos = (1 - alpha) * this.#biasCos + alpha * Math.cos(deltaRad);
    this.#biasSin = (1 - alpha) * this.#biasSin + alpha * Math.sin(deltaRad);
    this.#calibrationCount += 1;
    this.#lastCalibrationUpdateMs = timestampMs;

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

function resolveSmoothedSpeedMps(
  prev: PositionSnapshot | null,
  rawSpeed: number | undefined,
  speedAlpha: number,
  jumped: boolean,
): number {
  if (jumped) return 0;
  if (rawSpeed === undefined) return prev?.speedMps ?? 0;
  if (!prev) return rawSpeed;
  return prev.speedMps + (rawSpeed - prev.speedMps) * speedAlpha;
}

function clampAlpha(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPEED_SMOOTHING_ALPHA;
  return Math.min(1, Math.max(0.01, value));
}

function computeTimeNormalizedAlpha(baseAlpha: number, dtSec: number): number {
  if (baseAlpha >= 1) return 1;
  const clampedDt = Math.min(EMA_MAX_DT_SEC, Math.max(0.001, dtSec));
  return 1 - (1 - baseAlpha) ** (clampedDt / EMA_REFERENCE_DT_SEC);
}

function wrap360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function wrapAngle180(deg: number): number {
  return (((deg % 360) + 540) % 360) - 180;
}
