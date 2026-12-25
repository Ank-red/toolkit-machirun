/**
 * 生 6DoF カメラポーズ（`/usercamera/Pose`）からの車両／徒歩リアルタイム推定器
 *
 * 間引き・座標丸め前の高頻度（10〜30Hz）ポーズをスライディングウィンドウで評価し、
 * 非ホロノミック拘束（横滑り不在・旋回曲率・慣性加減速）と 6DoF 姿勢応答
 * （ロール・勾配ピッチ・上下微振動）を組み合わせて `motionHint` を算出する。
 */

// ─── ② 型インポート ─────────────────────────────────────────

import type { TelemetryMotionHint } from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 評価ウィンドウの保持時間（ミリ秒） */
export const DEFAULT_POSE_MOTION_WINDOW_MS = 2_500;

/** 評価ウィンドウの最大フレーム保持数（30Hz で約 3.2 秒保持） */
export const DEFAULT_POSE_MOTION_MAX_FRAMES = 96;

/** 信号待ち・一時停止時の車両判定維持ヒステリシス時間（ミリ秒） */
export const DEFAULT_VEHICLE_HYSTERESIS_MS = 3_000;

const MIN_DT_SEC = 0.01;
const MAX_DT_SEC = 1.5;
const MAX_CONTINUOUS_JUMP_M = 25;
const HIGH_SPEED_CRUISE_MIN_MPS = 6.2;
const HIGH_SPEED_CRUISE_MAX_MPS = 75;
const LOW_VEHICLE_SPEED_MIN_MPS = 2.0;
const FOOT_SPEED_MIN_MPS = 0.55;
const FOOT_SPEED_MAX_MPS = 5.8;
const MIN_VEHICLE_CURVE_RADIUS_M = 2.5;
const MAX_VEHICLE_ACCEL_MPS2 = 14;
const STRAFE_MIN_ANGLE_DEG = 45;
const STRAFE_MAX_ANGLE_DEG = 135;
const DISMOUNT_MAX_HORIZONTAL_M = 2.5;
const DISMOUNT_MIN_VERTICAL_M = 1.2;
const ROLL_STD_VEHICLE_MIN_DEG = 0.12;
const ROLL_STD_VEHICLE_MAX_DEG = 20;
const VERTICAL_BOUNCE_MIN_M = 0.015;
const VERTICAL_BOUNCE_MAX_M = 0.25;
const VEHICLE_SCORE_THRESHOLD = 0.6;
const MAX_CLOCK_ROLLBACK_CLAMP_MS = 2_000;
const STEP_DIRECTION_MIN_SPEED_MPS = 1.2;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 間引き前の生 6DoF カメラポーズ入力 */
export interface RawCameraPoseInput {
  /** 受信時刻（Unix エポックミリ秒） */
  readonly timestampMs: number;
  /** ワールド X 座標（メートル） */
  readonly x: number;
  /** ワールド Y 座標（メートル） */
  readonly y: number;
  /** ワールド Z 座標（メートル） */
  readonly z: number;
  /** カメラピッチ角 X 回転（度、-180〜180、省略可） */
  readonly rxDeg?: number;
  /** カメラヨー角 Y 回転（度、省略可） */
  readonly ryDeg?: number;
  /** カメラロール角 Z 回転（度、-180〜180、省略可） */
  readonly rzDeg?: number;
}

/** 移動手段推定結果 */
export interface PoseMotionAssessment {
  /** 判定された移動手段ヒント（初期静止時や判定不能時は `undefined`） */
  readonly motionHint?: TelemetryMotionHint;
  /** 車両らしさスコア（0.0〜1.0） */
  readonly vehicleScore: number;
}

/** `CameraPoseMotionDetector` の調整オプション */
export interface CameraPoseMotionDetectorOptions {
  /** スライディングウィンドウ保持時間（ミリ秒、既定 `2_500`） */
  readonly windowMs?: number;
  /** スライディングウィンドウ最大フレーム数（既定 `96`） */
  readonly maxFrames?: number;
  /** 一時停止・徐行時に車両状態を維持するヒステリシス時間（ミリ秒、既定 `3_000`） */
  readonly vehicleHysteresisMs?: number;
}

interface NormalizedPoseFrame {
  readonly timestampMs: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rxDeg?: number;
  readonly ryDeg?: number;
  readonly rzDeg?: number;
}

interface PoseWindowMetrics {
  readonly speeds: number[];
  readonly accelerations: number[];
  readonly signedAccels: number[];
  readonly curveRadii: number[];
  readonly strafeFlags: boolean[];
  readonly rollValues: number[];
  readonly pitchValues: number[];
  readonly pitchDiffValues: number[];
  readonly verticalResidualValues: number[];
  readonly sharpReversalCount: number;
  readonly headingStepCount: number;
}

// ─── ⑤ 公開クラス ───────────────────────────────────────────

/**
 * 連続 `/usercamera/Pose` フレームから車両運転／徒歩を推定する軽量ステートフル検出器
 */
export class CameraPoseMotionDetector {
  readonly #windowMs: number;
  readonly #maxFrames: number;
  readonly #vehicleHysteresisMs: number;
  #frames: NormalizedPoseFrame[] = [];
  #lastVehicleTimestampMs: number | null = null;

  constructor(options: CameraPoseMotionDetectorOptions = {}) {
    this.#windowMs = Math.max(
      500,
      options.windowMs ?? DEFAULT_POSE_MOTION_WINDOW_MS,
    );
    this.#maxFrames = Math.max(
      6,
      Math.floor(options.maxFrames ?? DEFAULT_POSE_MOTION_MAX_FRAMES),
    );
    this.#vehicleHysteresisMs = Math.max(
      0,
      options.vehicleHysteresisMs ?? DEFAULT_VEHICLE_HYSTERESIS_MS,
    );
  }

  /**
   * 1 フレーム分の生 6DoF ポーズを投入し、現在の車両／徒歩推定を返す
   */
  pushPose(input: RawCameraPoseInput): PoseMotionAssessment {
    if (
      !Number.isFinite(input.timestampMs) ||
      !Number.isFinite(input.x) ||
      !Number.isFinite(input.y) ||
      !Number.isFinite(input.z)
    ) {
      return { vehicleScore: 0 };
    }

    const prev = this.#frames[this.#frames.length - 1];
    let effectiveTimestampMs = input.timestampMs;
    if (prev) {
      if (effectiveTimestampMs < prev.timestampMs) {
        if (
          prev.timestampMs - effectiveTimestampMs <=
          MAX_CLOCK_ROLLBACK_CLAMP_MS
        ) {
          // NTP 等による微小な時刻逆行では履歴を破棄せず直前時刻へ単調非減少クランプする
          effectiveTimestampMs = prev.timestampMs;
        } else {
          this.#frames = [];
          this.#lastVehicleTimestampMs = null;
        }
      }
    }

    const frame: NormalizedPoseFrame = {
      timestampMs: effectiveTimestampMs,
      x: input.x,
      y: input.y,
      z: input.z,
      ...(input.rxDeg !== undefined && Number.isFinite(input.rxDeg)
        ? { rxDeg: wrap180(input.rxDeg) }
        : {}),
      ...(input.ryDeg !== undefined && Number.isFinite(input.ryDeg)
        ? { ryDeg: wrap360(input.ryDeg) }
        : {}),
      ...(input.rzDeg !== undefined && Number.isFinite(input.rzDeg)
        ? { rzDeg: wrap180(input.rzDeg) }
        : {}),
    };

    const currentPrev = this.#frames[this.#frames.length - 1];
    if (currentPrev) {
      const jumpDist = Math.hypot(
        frame.x - currentPrev.x,
        frame.y - currentPrev.y,
        frame.z - currentPrev.z,
      );
      if (jumpDist > MAX_CONTINUOUS_JUMP_M) {
        this.#frames = [];
        this.#lastVehicleTimestampMs = null;
      } else if (detectDismountStep(currentPrev, frame)) {
        this.#lastVehicleTimestampMs = null;
      }
    }

    this.#frames.push(frame);
    const cutoff = frame.timestampMs - this.#windowMs;
    while (this.#frames.length > 0 && this.#frames[0]!.timestampMs < cutoff) {
      this.#frames.shift();
    }
    while (this.#frames.length > this.#maxFrames) {
      this.#frames.shift();
    }

    if (this.#frames.length < 3) {
      return { vehicleScore: 0 };
    }

    return this.#evaluateWindow(frame.timestampMs);
  }

  /**
   * 保持バッファおよびヒステリシス状態を破棄する
   */
  reset(): void {
    this.#frames = [];
    this.#lastVehicleTimestampMs = null;
  }

  #collectWindowMetrics(): PoseWindowMetrics {
    const speeds: number[] = [];
    const accelerations: number[] = [];
    const signedAccels: number[] = [];
    const curveRadii: number[] = [];
    const strafeFlags: boolean[] = [];
    const rollValues: number[] = [];
    const pitchValues: number[] = [];
    const pitchDiffValues: number[] = [];
    const verticalResidualValues: number[] = [];

    let prevHeadingRad: number | null = null;
    let prevSpeed: number | null = null;
    let prevDtSec: number | null = null;
    let sharpReversalCount = 0;
    let headingStepCount = 0;

    for (let i = 1; i < this.#frames.length; i += 1) {
      const a = this.#frames[i - 1]!;
      const b = this.#frames[i]!;
      const dtSec = (b.timestampMs - a.timestampMs) / 1000;
      if (dtSec < MIN_DT_SEC || dtSec > MAX_DT_SEC) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const ds = Math.hypot(dx, dz);
      const speed = ds / dtSec;
      if (!Number.isFinite(speed) || speed > 120) continue;
      speeds.push(speed);
      if (b.rzDeg !== undefined) rollValues.push(b.rzDeg);
      if (b.rxDeg !== undefined) pitchValues.push(b.rxDeg);

      if (prevSpeed !== null && prevDtSec !== null) {
        const dtAvg = 0.5 * (prevDtSec + dtSec);
        if (dtAvg >= MIN_DT_SEC) {
          const signedA = (speed - prevSpeed) / dtAvg;
          signedAccels.push(signedA);
          accelerations.push(Math.abs(signedA));
        }
      }
      prevSpeed = speed;
      prevDtSec = dtSec;

      if (speed >= STEP_DIRECTION_MIN_SPEED_MPS && ds > 1e-4) {
        const moveHeadingDeg = wrap360((Math.atan2(dx, dz) * 180) / Math.PI);
        const headingRad = (moveHeadingDeg * Math.PI) / 180;
        if (b.ryDeg !== undefined) {
          const slipDeg = Math.abs(wrap180(moveHeadingDeg - b.ryDeg));
          strafeFlags.push(
            slipDeg >= STRAFE_MIN_ANGLE_DEG && slipDeg <= STRAFE_MAX_ANGLE_DEG,
          );
        }
        if (prevHeadingRad !== null) {
          const dHeading = Math.abs(wrapRadPi(headingRad - prevHeadingRad));
          headingStepCount += 1;
          if (dHeading >= (120 * Math.PI) / 180) sharpReversalCount += 1;
          const omega = dHeading / dtSec;
          if (omega > 0.05) curveRadii.push(speed / omega);
        }
        prevHeadingRad = headingRad;
        if (b.rxDeg !== undefined) {
          const slopeDeg = (Math.atan2(dy, ds) * 180) / Math.PI;
          pitchDiffValues.push(Math.abs(wrap180(b.rxDeg + slopeDeg)));
        }
      }

      if (i >= 2) {
        const p0 = this.#frames[i - 2]!;
        const span = b.timestampMs - p0.timestampMs;
        if (span > 0) {
          const t = (a.timestampMs - p0.timestampMs) / span;
          const expectedY = p0.y + (b.y - p0.y) * t;
          verticalResidualValues.push(Math.abs(a.y - expectedY));
        }
      }
    }

    return {
      speeds,
      accelerations,
      signedAccels,
      curveRadii,
      strafeFlags,
      rollValues,
      pitchValues,
      pitchDiffValues,
      verticalResidualValues,
      sharpReversalCount,
      headingStepCount,
    };
  }

  #computeVehicleScore(params: {
    readonly metrics: PoseWindowMetrics;
    readonly speedP50: number;
    readonly accelP90: number;
    readonly minCurveRadius: number;
    readonly strafeRatio: number;
    readonly hasReversal: boolean;
  }): number {
    const {
      metrics,
      speedP50,
      accelP90,
      minCurveRadius,
      strafeRatio,
      hasReversal,
    } = params;
    const {
      speeds,
      signedAccels,
      rollValues,
      pitchValues,
      pitchDiffValues,
      verticalResidualValues,
    } = metrics;
    const nonHolonomicOk =
      strafeRatio < 0.2 &&
      !hasReversal &&
      minCurveRadius >= MIN_VEHICLE_CURVE_RADIUS_M &&
      accelP90 <= MAX_VEHICLE_ACCEL_MPS2;

    const rollStdDeg = computeStdDev(rollValues);
    const hasDynamicRoll =
      rollValues.length >= 3 &&
      rollStdDeg >= ROLL_STD_VEHICLE_MIN_DEG &&
      rollStdDeg <= ROLL_STD_VEHICLE_MAX_DEG;
    const pitchAligned =
      pitchDiffValues.length >= 3 && percentile(pitchDiffValues, 0.5) <= 12;
    const medianBounceM =
      verticalResidualValues.length >= 3
        ? percentile(verticalResidualValues, 0.5)
        : 0;
    const hasSuspensionVibration =
      medianBounceM >= VERTICAL_BOUNCE_MIN_M &&
      medianBounceM <= VERTICAL_BOUNCE_MAX_M;
    const isAutoLevelLocked =
      rollValues.length >= 3 &&
      rollValues.every((v) => Math.abs(v) < 0.05) &&
      pitchValues.every((v) => Math.abs(v) < 0.05);
    const speedDelta =
      speeds.length >= 4 ? speeds[speeds.length - 1]! - speeds[0]! : 0;
    const hasSmoothForwardAccel =
      signedAccels.length >= 3 &&
      speedDelta >= 0.3 &&
      accelP90 <= 6.0 &&
      computeStdDev(signedAccels) <= 2.5;

    if (
      speedP50 >= LOW_VEHICLE_SPEED_MIN_MPS &&
      speedP50 < HIGH_SPEED_CRUISE_MIN_MPS &&
      nonHolonomicOk
    ) {
      let score = 0.3;
      if (hasDynamicRoll) score += 0.28;
      if (pitchAligned) score += 0.08;
      if (hasSuspensionVibration) score += 0.18;
      return Math.min(0.95, score);
    }

    if (speedP50 < FOOT_SPEED_MIN_MPS) return 0;

    let score = 0;
    if (!hasReversal && strafeRatio < 0.25) score += 0.15;
    if (hasDynamicRoll) score += 0.25;
    if (hasSuspensionVibration && !hasReversal && strafeRatio < 0.2) {
      score += 0.25;
    }
    if (minCurveRadius >= MIN_VEHICLE_CURVE_RADIUS_M && accelP90 <= 10) {
      score += 0.1;
    }
    if (
      isAutoLevelLocked &&
      hasSuspensionVibration &&
      (hasSmoothForwardAccel || speedP50 >= 1.5) &&
      !hasReversal &&
      strafeRatio < 0.2 &&
      minCurveRadius >= MIN_VEHICLE_CURVE_RADIUS_M
    ) {
      score += 0.12;
    }
    return Math.min(0.95, score);
  }

  #evaluateWindow(nowMs: number): PoseMotionAssessment {
    const metrics = this.#collectWindowMetrics();
    if (metrics.speeds.length === 0) {
      return { vehicleScore: 0 };
    }

    const speedP50 = percentile(metrics.speeds, 0.5);
    const accelP90 =
      metrics.accelerations.length > 0
        ? percentile(metrics.accelerations, 0.9)
        : 0;
    const minCurveRadius =
      metrics.curveRadii.length > 0
        ? percentile(metrics.curveRadii, 0.15)
        : Infinity;
    const strafeRatio =
      metrics.strafeFlags.length > 0
        ? metrics.strafeFlags.filter(Boolean).length /
          metrics.strafeFlags.length
        : 0;
    const hasReversal =
      metrics.headingStepCount > 0 &&
      metrics.sharpReversalCount / metrics.headingStepCount > 0.2;
    const hasRecentVehicle =
      this.#lastVehicleTimestampMs !== null &&
      nowMs - this.#lastVehicleTimestampMs <= this.#vehicleHysteresisMs;

    // 1. 高速巡航判定（ジャンプ・その場反転がない連続高速移動）
    if (
      speedP50 >= HIGH_SPEED_CRUISE_MIN_MPS &&
      speedP50 <= HIGH_SPEED_CRUISE_MAX_MPS &&
      !hasReversal &&
      strafeRatio < 0.45
    ) {
      this.#lastVehicleTimestampMs = nowMs;
      return { motionHint: "vehicle", vehicleScore: 0.96 };
    }

    // 2. 低〜中速時の非ホロノミック拘束＋6DoF 姿勢シグネチャ評価
    const vehicleScore = this.#computeVehicleScore({
      metrics,
      speedP50,
      accelP90,
      minCurveRadius,
      strafeRatio,
      hasReversal,
    });

    if (vehicleScore >= VEHICLE_SCORE_THRESHOLD) {
      this.#lastVehicleTimestampMs = nowMs;
      return { motionHint: "vehicle", vehicleScore };
    }

    // 3. 信号待ち・一時徐行ヒステリシス
    if (hasRecentVehicle && strafeRatio < 0.2 && !hasReversal) {
      return {
        motionHint: "vehicle",
        vehicleScore: Math.max(vehicleScore, 0.58),
      };
    }

    if (speedP50 >= FOOT_SPEED_MIN_MPS && speedP50 < FOOT_SPEED_MAX_MPS) {
      return { motionHint: "foot", vehicleScore };
    }

    return { vehicleScore };
  }
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function detectDismountStep(
  prev: NormalizedPoseFrame,
  curr: NormalizedPoseFrame,
): boolean {
  const horiz = Math.hypot(curr.x - prev.x, curr.z - prev.z);
  const vert = Math.abs(curr.y - prev.y);
  return horiz <= DISMOUNT_MAX_HORIZONTAL_M && vert >= DISMOUNT_MIN_VERTICAL_M;
}

function wrap360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function wrap180(deg: number): number {
  return (((deg % 360) + 540) % 360) - 180;
}

function wrapRadPi(rad: number): number {
  let out = rad;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p)),
  );
  return sorted[idx]!;
}

function computeStdDev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance =
    values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}
