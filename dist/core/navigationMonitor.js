export const AUTO_REROUTE_DEVIATION_THRESHOLD_M = 35;
export const AUTO_REROUTE_CONSECUTIVE_COUNT = 3;
export const AUTO_REROUTE_MIN_SUSTAINED_MS = 2500;
export const AUTO_REROUTE_COOLDOWN_MS = 1e4;

export class AutoRerouteMonitor {
  #thresholdM;
  #requiredConsecutiveCount;
  #minSustainedMs;
  #cooldownMs;
  #consecutiveOffRouteCount = 0;
  #offRouteSinceMs = null;
  #lastRerouteAtMs = Number.NEGATIVE_INFINITY;
  constructor(options = {}) {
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
  get consecutiveCount() {
    return this.#consecutiveOffRouteCount;
  }
  reset() {
    this.#consecutiveOffRouteCount = 0;
    this.#offRouteSinceMs = null;
  }
  evaluate(progress, nowMs, canReroute) {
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
export function formatDistanceM(distanceM) {
  if (
    distanceM === null ||
    distanceM === undefined ||
    !Number.isFinite(distanceM)
  ) {
    return "--";
  }
  const safe = Math.max(0, distanceM);
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(safe >= 1e4 ? 0 : 1)} km`;
  }
  return `${Math.round(safe)} m`;
}
export function formatDurationSec(durationSec) {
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
export function estimateRemainingDurationSec(plan, progress) {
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
