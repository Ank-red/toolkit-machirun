import {
  CameraPoseMotionDetector,
  DEFAULT_POSE_MOTION_MAX_FRAMES,
  DEFAULT_POSE_MOTION_WINDOW_MS,
  DEFAULT_VEHICLE_HYSTERESIS_MS,
} from "./poseMotionDetector.js";
import { worldToGeo } from "./geo.js";
import { computeHeadingDeg } from "./routing.js";
import { normalizeMotionHint } from "./telemetryHelpers.js";

export {
  CameraPoseMotionDetector,
  DEFAULT_POSE_MOTION_MAX_FRAMES,
  DEFAULT_POSE_MOTION_WINDOW_MS,
  DEFAULT_VEHICLE_HYSTERESIS_MS,
};
export const DEFAULT_SPEED_SMOOTHING_ALPHA = 0.35;
export const DEFAULT_HEADING_SMOOTHING_ALPHA = 0.4;
export const DEFAULT_MIN_HEADING_SPEED_MPS = 0.25;
export const DEFAULT_MIN_CALIBRATION_SPEED_MPS = 1;
export const DEFAULT_MIN_CALIBRATION_CHORD_M = 1.8;
export const DEFAULT_MIN_CALIBRATION_STRAIGHTNESS = 0.8;
export const DEFAULT_MAX_POSITION_HISTORY = 16;
const INITIAL_CALIBRATION_SAMPLES = 3;
const INITIAL_CALIBRATION_ALPHA = 0.55;
const STEADY_CALIBRATION_ALPHA = 0.15;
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
  #maxHistory;
  #listeners = new Set();
  #history = [];
  #biasCos = 0;
  #biasSin = 0;
  #calibrationCount = 0;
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
  pushSample(sample) {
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
    let instantSpeedMps;
    let instantCogDeg;
    if (prev) {
      const dtSec = (sample.timestampMs - prev.timestampMs) / 1000;
      const dist = Math.hypot(sample.x - prev.x, sample.z - prev.z);
      if (dtSec >= this.#minDeltaTimeSec && dtSec <= this.#maxDeltaTimeSec) {
        const computedSpeed = dist / dtSec;
        instantSpeedMps = computedSpeed;
        if (rawSpeed === undefined) {
          rawSpeed = computedSpeed;
        }
        if (computedSpeed >= this.#minHeadingSpeedMps && dist > 0.0001) {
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
    let yawDeg;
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
    const next = {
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
  #evaluateCalibrationWindow() {
    const count = this.#history.length;
    if (count < 2) return null;
    const end = this.#history[count - 1];
    let pathLength = 0;
    for (let i = count - 2; i >= 0; i -= 1) {
      const curr = this.#history[i];
      const next = this.#history[i + 1];
      const dtSec = (end.timestampMs - curr.timestampMs) / 1000;
      if (dtSec > this.#maxDeltaTimeSec) break;
      pathLength += Math.hypot(next.x - curr.x, next.z - curr.z);
      if (dtSec < this.#minDeltaTimeSec) continue;
      const chord = Math.hypot(end.x - curr.x, end.z - curr.z);
      if (chord < this.#minCalibrationChordM) continue;
      const speed = chord / dtSec;
      const straightness = pathLength > 0.000001 ? chord / pathLength : 0;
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
  #updateHeadingBias(cogDeg, rawYawDeg) {
    const deltaRad = wrapAngle180(cogDeg - rawYawDeg) * DEG_TO_RAD;
    const alpha =
      this.#calibrationCount < INITIAL_CALIBRATION_SAMPLES
        ? INITIAL_CALIBRATION_ALPHA
        : STEADY_CALIBRATION_ALPHA;
    this.#biasCos = (1 - alpha) * this.#biasCos + alpha * Math.cos(deltaRad);
    this.#biasSin = (1 - alpha) * this.#biasSin + alpha * Math.sin(deltaRad);
    this.#calibrationCount += 1;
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
function clampAlpha(value) {
  if (!Number.isFinite(value)) return DEFAULT_SPEED_SMOOTHING_ALPHA;
  return Math.min(1, Math.max(0.01, value));
}
function wrap360(deg) {
  return ((deg % 360) + 360) % 360;
}
function wrapAngle180(deg) {
  return (((deg % 360) + 540) % 360) - 180;
}
