import { computeHeadingDeg } from "./routing.js";
export const DEFAULT_SPEED_SMOOTHING_ALPHA = 0.35;
export const DEFAULT_HEADING_SMOOTHING_ALPHA = 0.4;
export const DEFAULT_MIN_HEADING_SPEED_MPS = 0.25;

export class PositionTracker {
  #speedAlpha;
  #headingAlpha;
  #minHeadingSpeedMps;
  #minDeltaTimeSec;
  #maxDeltaTimeSec;
  #listeners = new Set();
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
    let rawSpeed =
      sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? sample.speedMps
        : undefined;
    let derivedHeading;
    if (prev) {
      const dtSec = (sample.timestampMs - prev.timestampMs) / 1000;
      const dx = sample.x - prev.x;
      const dz = sample.z - prev.z;
      const dist = Math.hypot(dx, dz);
      if (dtSec >= this.#minDeltaTimeSec && dtSec <= this.#maxDeltaTimeSec) {
        const computedSpeed = dist / dtSec;
        if (rawSpeed === undefined) {
          rawSpeed = computedSpeed;
        }
        if (computedSpeed >= this.#minHeadingSpeedMps && dist > 0.0001) {
          derivedHeading = computeHeadingDeg(
            { x: prev.x, y: prev.y, z: prev.z },
            { x: sample.x, y: sample.y, z: sample.z },
          );
        }
      }
    }
    const speedMps =
      rawSpeed === undefined
        ? (prev?.speedMps ?? 0)
        : prev
          ? prev.speedMps + (rawSpeed - prev.speedMps) * this.#speedAlpha
          : rawSpeed;
    const candidateHeading =
      sample.yawDeg !== undefined && Number.isFinite(sample.yawDeg)
        ? normalizeAngleDeg(sample.yawDeg)
        : derivedHeading;
    const yawDeg =
      candidateHeading === undefined
        ? prev?.yawDeg
        : prev?.yawDeg !== undefined
          ? normalizeAngleDeg(
              prev.yawDeg +
                shortestAngleDiffDeg(prev.yawDeg, candidateHeading) *
                  this.#headingAlpha,
            )
          : candidateHeading;
    const next = {
      timestampMs: sample.timestampMs,
      x: sample.x,
      y: sample.y,
      z: sample.z,
      ...(yawDeg !== undefined ? { yawDeg } : {}),
      speedMps: Math.max(0, speedMps),
      source: sample.source,
      sampleCount: (prev?.sampleCount ?? 0) + 1,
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
    this.#snapshot = null;
    this.#notify();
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
function normalizeAngleDeg(deg) {
  return ((deg % 360) + 360) % 360;
}
function shortestAngleDiffDeg(fromDeg, toDeg) {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}
