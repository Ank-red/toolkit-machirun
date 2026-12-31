import { worldToGeo } from "./geo.js";
import {
  CameraPoseMotionDetector,
  DEFAULT_POSE_MOTION_MAX_FRAMES,
  DEFAULT_POSE_MOTION_WINDOW_MS,
  DEFAULT_VEHICLE_HYSTERESIS_MS,
} from "./poseMotionDetector.js";
import { computeHeadingDeg } from "./routing.js";
import { normalizeMotionHint, normalizeUnitScore } from "./telemetryCrypto.js";

export {
  CameraPoseMotionDetector,
  DEFAULT_POSE_MOTION_MAX_FRAMES,
  DEFAULT_POSE_MOTION_WINDOW_MS,
  DEFAULT_VEHICLE_HYSTERESIS_MS,
};
export const DEFAULT_SPEED_SMOOTHING_ALPHA = 0.35;
export const DEFAULT_HEADING_SMOOTHING_ALPHA = 0.4;
export const DEFAULT_MIN_HEADING_SPEED_MPS = 0.25;
export const DEFAULT_MIN_CALIBRATION_SPEED_MPS = 6.2;
export const DEFAULT_MIN_CALIBRATION_CHORD_M = 6;
export const DEFAULT_MIN_CALIBRATION_STRAIGHTNESS = 0.88;
export const DEFAULT_MAX_POSITION_HISTORY = 128;
export const DEFAULT_MAX_CALIBRATION_WINDOW_SEC = 4;
const VEHICLE_HINT_MIN_CALIBRATION_SPEED_MPS = 2.5;
const VEHICLE_HINT_MIN_CALIBRATION_CHORD_M = 4;
export const DEFAULT_MIN_DELTA_TIME_SEC = 0.02;
const FALLBACK_VELOCITY_MAX_DT_SEC = 0.5;
const EMA_REFERENCE_DT_SEC = 0.1;
const EMA_MAX_DT_SEC = 0.5;
const INITIAL_CALIBRATION_SAMPLES = 3;
const INITIAL_CALIBRATION_ALPHA = 0.55;
const STEADY_CALIBRATION_ALPHA = 0.15;
const MAX_CLOCK_ROLLBACK_CLAMP_MS = 2000;
const MAX_TELEPORT_DT_SEC = 2;
const MAX_TELEPORT_JUMP_M = 25;
const MAX_TELEPORT_SPEED_MPS = 45;
const CALIBRATION_BACKWARD_GUARD_DEG = 105;
const MIN_CALIBRATION_UPDATE_INTERVAL_MS = 500;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export class PositionTracker {
  #speedAlpha;
  #headingAlpha;
  #minHeadingSpeedMps;
  #minDeltaTimeSec;
  #maxDeltaTimeSec;
  #northOffsetDeg;
  #coordinateTransform;
  #minCalibrationSpeedMps;
  #minCalibrationChordM;
  #minCalibrationStraightness;
  #hasCustomCalibrationSpeed;
  #hasCustomCalibrationChord;
  #maxCalibrationWindowSec;
  #maxHistory;
  #listeners = new Set();
  #history = [];
  #biasCos = 0;
  #biasSin = 0;
  #calibrationCount = 0;
  #lastCalibrationUpdateMs = Number.NEGATIVE_INFINITY;
  #headingOffsetDeg = undefined;
  #smoothedCogDeg = undefined;
  #snapshot = null;
  constructor(options = {}) {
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
  #estimateVelocityAndCourse(prev, sample, effectiveTimestampMs) {
    let rawSpeed =
      sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? sample.speedMps
        : undefined;
    let instantCogDeg;
    const dtSec = (effectiveTimestampMs - prev.timestampMs) / 1000;
    const effectiveDtSec =
      dtSec > 0 && dtSec <= this.#maxDeltaTimeSec
        ? dtSec
        : EMA_REFERENCE_DT_SEC;
    const dist = Math.hypot(sample.x - prev.x, sample.z - prev.z);
    if (dtSec >= this.#minDeltaTimeSec && dtSec <= this.#maxDeltaTimeSec) {
      const computedSpeed = dist / dtSec;
      if (rawSpeed === undefined) rawSpeed = computedSpeed;
      if (computedSpeed >= this.#minHeadingSpeedMps && dist > 0.0001) {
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
        const entry = this.#history[i];
        const anchorDtSec = (effectiveTimestampMs - entry.timestampMs) / 1000;
        if (anchorDtSec > maxFallbackDt) break;
        if (anchorDtSec < this.#minDeltaTimeSec) continue;
        const anchorDist = Math.hypot(sample.x - entry.x, sample.z - entry.z);
        const computedSpeed = anchorDist / anchorDtSec;
        if (rawSpeed === undefined) rawSpeed = computedSpeed;
        if (computedSpeed >= this.#minHeadingSpeedMps && anchorDist > 0.0001) {
          instantCogDeg = this.#computeCourseOverGroundDeg(entry, sample);
        }
        break;
      }
    }
    return { rawSpeed, instantCogDeg, effectiveDtSec };
  }
  #resolveSmoothedYaw(
    rawYawDeg,
    courseOverGroundDeg,
    prevYawDeg,
    headingAlpha,
  ) {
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
  #normalizeTimestampAndDetectJump(prev, sample) {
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
      this.#history = [];
      this.#smoothedCogDeg = undefined;
    }
    return { effectiveTimestampMs, jumped };
  }
  #buildNextSnapshot(params) {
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
  #resolveMotionForSample(prev, sample, effectiveTimestampMs, jumped) {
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
  #updateSmoothedCog(courseOverGroundDeg, headingAlpha) {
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
  pushSample(sample) {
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
  getSnapshot() {
    return this.#snapshot;
  }
  subscribe(listener, emitImmediately = true) {
    this.#listeners.add(listener);
    if (emitImmediately) {
      listener(this.#snapshot);
    }
    return () => {
      this.#listeners.delete(listener);
    };
  }
  reset() {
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
  #computeCourseOverGroundDeg(from, to) {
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
  #resolveCalibrationThresholds(latestHint) {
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
  #evaluateCalibrationWindow(latestHint) {
    if (latestHint === "foot") return null;
    const count = this.#history.length;
    if (count < 2) return null;
    const end = this.#history[count - 1];
    const { minSpeed, minChord } =
      this.#resolveCalibrationThresholds(latestHint);
    let pathLength = 0;
    for (let i = count - 2; i >= 0; i -= 1) {
      const curr = this.#history[i];
      if (curr.motionHint === "foot") break;
      const next = this.#history[i + 1];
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
      const straightness = pathLength > 0.000001 ? chord / pathLength : 0;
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
  #updateHeadingBias(cogDeg, rawYawDeg, timestampMs) {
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
    if (Math.hypot(this.#biasCos, this.#biasSin) > 0.000001) {
      this.#headingOffsetDeg = wrap360(
        Math.atan2(this.#biasSin, this.#biasCos) * RAD_TO_DEG,
      );
    }
  }
  #notify() {
    for (const listener of this.#listeners) {
      listener(this.#snapshot);
    }
  }
}
function resolveSmoothedSpeedMps(prev, rawSpeed, speedAlpha, jumped) {
  if (jumped) return 0;
  if (rawSpeed === undefined) return prev?.speedMps ?? 0;
  if (!prev) return rawSpeed;
  return prev.speedMps + (rawSpeed - prev.speedMps) * speedAlpha;
}
function clampAlpha(value) {
  if (!Number.isFinite(value)) return DEFAULT_SPEED_SMOOTHING_ALPHA;
  return Math.min(1, Math.max(0.01, value));
}
function computeTimeNormalizedAlpha(baseAlpha, dtSec) {
  if (baseAlpha >= 1) return 1;
  const clampedDt = Math.min(EMA_MAX_DT_SEC, Math.max(0.001, dtSec));
  return 1 - (1 - baseAlpha) ** (clampedDt / EMA_REFERENCE_DT_SEC);
}
function wrap360(deg) {
  return ((deg % 360) + 360) % 360;
}
function wrapAngle180(deg) {
  return (((deg % 360) + 540) % 360) - 180;
}
