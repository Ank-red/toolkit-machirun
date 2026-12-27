export const DEFAULT_POSE_MOTION_WINDOW_MS = 2500;
export const DEFAULT_POSE_MOTION_MAX_FRAMES = 96;
export const DEFAULT_VEHICLE_HYSTERESIS_MS = 3000;
const MIN_DT_SEC = 0.01;
const MAX_DT_SEC = 1.5;
const MAX_CONTINUOUS_JUMP_M = 25;
const HIGH_SPEED_CRUISE_MIN_MPS = 6.2;
const HIGH_SPEED_CRUISE_MAX_MPS = 75;
const LOW_VEHICLE_SPEED_MIN_MPS = 2;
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
const MAX_CLOCK_ROLLBACK_CLAMP_MS = 2000;
const STEP_DIRECTION_MIN_SPEED_MPS = 1.2;

export class CameraPoseMotionDetector {
  #windowMs;
  #maxFrames;
  #vehicleHysteresisMs;
  #frames = [];
  #lastVehicleTimestampMs = null;
  constructor(options = {}) {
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
  pushPose(input) {
    if (
      !Number.isFinite(input.timestampMs) ||
      !Number.isFinite(input.x) ||
      !Number.isFinite(input.y) ||
      !Number.isFinite(input.z)
    ) {
      return { vehicleScore: 0 };
    }
    const effectiveTimestampMs = this.#resolveMonotonicTimestamp(
      input.timestampMs,
    );
    const frame = buildNormalizedPoseFrame(input, effectiveTimestampMs);
    const currentPrev = this.#frames[this.#frames.length - 1];
    if (currentPrev) {
      this.#handlePoseTransition(currentPrev, frame);
    }
    this.#frames.push(frame);
    this.#trimFrameWindow(frame.timestampMs);
    if (this.#frames.length < 3) {
      return { vehicleScore: 0 };
    }
    return this.#evaluateWindow(frame.timestampMs);
  }
  #resolveMonotonicTimestamp(rawTimestampMs) {
    const prev = this.#frames[this.#frames.length - 1];
    if (!prev || rawTimestampMs >= prev.timestampMs) {
      return rawTimestampMs;
    }
    if (prev.timestampMs - rawTimestampMs <= MAX_CLOCK_ROLLBACK_CLAMP_MS) {
      return prev.timestampMs;
    }
    this.#frames = [];
    this.#lastVehicleTimestampMs = null;
    return rawTimestampMs;
  }
  #handlePoseTransition(prev, frame) {
    const jumpDist = Math.hypot(
      frame.x - prev.x,
      frame.y - prev.y,
      frame.z - prev.z,
    );
    if (jumpDist > MAX_CONTINUOUS_JUMP_M) {
      this.#frames = [];
      this.#lastVehicleTimestampMs = null;
    } else if (detectDismountStep(prev, frame)) {
      this.#lastVehicleTimestampMs = null;
    }
  }
  #trimFrameWindow(latestTimestampMs) {
    const cutoff = latestTimestampMs - this.#windowMs;
    while (this.#frames.length > 0 && this.#frames[0].timestampMs < cutoff) {
      this.#frames.shift();
    }
    while (this.#frames.length > this.#maxFrames) {
      this.#frames.shift();
    }
  }
  reset() {
    this.#frames = [];
    this.#lastVehicleTimestampMs = null;
  }
  #collectWindowMetrics() {
    const acc = {
      speeds: [],
      accelerations: [],
      signedAccels: [],
      curveRadii: [],
      strafeFlags: [],
      rollValues: [],
      pitchValues: [],
      pitchDiffValues: [],
      verticalResidualValues: [],
      sharpReversalCount: 0,
      headingStepCount: 0,
    };
    let prevHeadingRad = null;
    let prevSpeed = null;
    let prevDtSec = null;
    for (let i = 1; i < this.#frames.length; i += 1) {
      const a = this.#frames[i - 1];
      const b = this.#frames[i];
      const dtSec = (b.timestampMs - a.timestampMs) / 1000;
      if (dtSec < MIN_DT_SEC || dtSec > MAX_DT_SEC) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const ds = Math.hypot(dx, dz);
      const speed = ds / dtSec;
      if (!Number.isFinite(speed) || speed > 120) continue;
      recordFrameSpeedAndAttitude(acc, b, speed, {
        prevSpeed,
        prevDtSec,
        dtSec,
      });
      prevSpeed = speed;
      prevDtSec = dtSec;
      if (speed >= STEP_DIRECTION_MIN_SPEED_MPS && ds > 0.0001) {
        prevHeadingRad = recordDirectionalStepMetrics(acc, {
          b,
          dx,
          dy,
          dz,
          ds,
          speed,
          dtSec,
          prevHeadingRad,
        });
      }
      if (i >= 2) {
        recordVerticalResidual(
          acc.verticalResidualValues,
          this.#frames[i - 2],
          a,
          b,
        );
      }
    }
    return acc;
  }
  #evaluateWindow(nowMs) {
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
        : 1 / 0;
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
    if (
      speedP50 >= HIGH_SPEED_CRUISE_MIN_MPS &&
      speedP50 <= HIGH_SPEED_CRUISE_MAX_MPS &&
      !hasReversal &&
      strafeRatio < 0.45
    ) {
      this.#lastVehicleTimestampMs = nowMs;
      return { motionHint: "vehicle", vehicleScore: 0.96 };
    }
    const vehicleScore = computeVehicleScore({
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
function buildNormalizedPoseFrame(input, timestampMs) {
  return {
    timestampMs,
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
}
function recordFrameSpeedAndAttitude(acc, b, speed, timing) {
  acc.speeds.push(speed);
  if (b.rzDeg !== undefined) acc.rollValues.push(b.rzDeg);
  if (b.rxDeg !== undefined) acc.pitchValues.push(b.rxDeg);
  if (timing.prevSpeed !== null && timing.prevDtSec !== null) {
    const dtAvg = 0.5 * (timing.prevDtSec + timing.dtSec);
    if (dtAvg >= MIN_DT_SEC) {
      const signedA = (speed - timing.prevSpeed) / dtAvg;
      acc.signedAccels.push(signedA);
      acc.accelerations.push(Math.abs(signedA));
    }
  }
}
function recordDirectionalStepMetrics(acc, step) {
  const { b, dx, dy, dz, ds, speed, dtSec, prevHeadingRad } = step;
  const moveHeadingDeg = wrap360((Math.atan2(dx, dz) * 180) / Math.PI);
  const headingRad = (moveHeadingDeg * Math.PI) / 180;
  if (b.ryDeg !== undefined) {
    const slipDeg = Math.abs(wrap180(moveHeadingDeg - b.ryDeg));
    acc.strafeFlags.push(
      slipDeg >= STRAFE_MIN_ANGLE_DEG && slipDeg <= STRAFE_MAX_ANGLE_DEG,
    );
  }
  if (prevHeadingRad !== null) {
    const dHeading = Math.abs(wrapRadPi(headingRad - prevHeadingRad));
    acc.headingStepCount += 1;
    if (dHeading >= (120 * Math.PI) / 180) acc.sharpReversalCount += 1;
    const omega = dHeading / dtSec;
    if (omega > 0.05) acc.curveRadii.push(speed / omega);
  }
  if (b.rxDeg !== undefined) {
    const slopeDeg = (Math.atan2(dy, ds) * 180) / Math.PI;
    acc.pitchDiffValues.push(Math.abs(wrap180(b.rxDeg + slopeDeg)));
  }
  return headingRad;
}
function recordVerticalResidual(verticalResidualValues, p0, a, b) {
  const span = b.timestampMs - p0.timestampMs;
  if (span <= 0) return;
  const t = (a.timestampMs - p0.timestampMs) / span;
  const expectedY = p0.y + (b.y - p0.y) * t;
  verticalResidualValues.push(Math.abs(a.y - expectedY));
}
function extractAttitudeSignatures(metrics, accelP90) {
  const {
    speeds,
    signedAccels,
    rollValues,
    pitchValues,
    pitchDiffValues,
    verticalResidualValues,
  } = metrics;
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
    speeds.length >= 4 ? speeds[speeds.length - 1] - speeds[0] : 0;
  const hasSmoothForwardAccel =
    signedAccels.length >= 3 &&
    speedDelta >= 0.3 &&
    accelP90 <= 6 &&
    computeStdDev(signedAccels) <= 2.5;
  return {
    hasDynamicRoll,
    pitchAligned,
    hasSuspensionVibration,
    isAutoLevelLocked,
    hasSmoothForwardAccel,
  };
}
function computeMidSpeedVehicleScore(sig) {
  let score = 0.3;
  if (sig.hasDynamicRoll) score += 0.28;
  if (sig.pitchAligned) score += 0.08;
  if (sig.hasSuspensionVibration) score += 0.18;
  return Math.min(0.95, score);
}
function computeLowSpeedVehicleScore(params) {
  const {
    sig,
    nonHolonomicBase,
    speedP50,
    accelP90,
    minCurveRadius,
    strafeRatio,
    hasReversal,
  } = params;
  let score = 0;
  if (!hasReversal && strafeRatio < 0.25) score += 0.15;
  if (sig.hasDynamicRoll) score += 0.25;
  if (sig.hasSuspensionVibration && !hasReversal && strafeRatio < 0.2) {
    score += 0.25;
  }
  if (minCurveRadius >= MIN_VEHICLE_CURVE_RADIUS_M && accelP90 <= 10) {
    score += 0.1;
  }
  const hasAutoLevelVehicleMotion =
    sig.isAutoLevelLocked &&
    sig.hasSuspensionVibration &&
    (sig.hasSmoothForwardAccel || speedP50 >= 1.5);
  if (nonHolonomicBase && hasAutoLevelVehicleMotion) {
    score += 0.12;
  }
  return Math.min(0.95, score);
}
function computeVehicleScore(params) {
  const {
    metrics,
    speedP50,
    accelP90,
    minCurveRadius,
    strafeRatio,
    hasReversal,
  } = params;
  const sig = extractAttitudeSignatures(metrics, accelP90);
  const nonHolonomicBase =
    strafeRatio < 0.2 &&
    !hasReversal &&
    minCurveRadius >= MIN_VEHICLE_CURVE_RADIUS_M;
  if (
    speedP50 >= LOW_VEHICLE_SPEED_MIN_MPS &&
    speedP50 < HIGH_SPEED_CRUISE_MIN_MPS &&
    nonHolonomicBase &&
    accelP90 <= MAX_VEHICLE_ACCEL_MPS2
  ) {
    return computeMidSpeedVehicleScore(sig);
  }
  if (speedP50 < FOOT_SPEED_MIN_MPS) return 0;
  return computeLowSpeedVehicleScore({
    sig,
    nonHolonomicBase,
    speedP50,
    accelP90,
    minCurveRadius,
    strafeRatio,
    hasReversal,
  });
}
function detectDismountStep(prev, curr) {
  const horiz = Math.hypot(curr.x - prev.x, curr.z - prev.z);
  const vert = Math.abs(curr.y - prev.y);
  return horiz <= DISMOUNT_MAX_HORIZONTAL_M && vert >= DISMOUNT_MIN_VERTICAL_M;
}
function wrap360(deg) {
  return ((deg % 360) + 360) % 360;
}
function wrap180(deg) {
  return (((deg % 360) + 540) % 360) - 180;
}
function wrapRadPi(rad) {
  let out = rad;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}
function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p)),
  );
  return sorted[idx];
}
function computeStdDev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance =
    values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}
