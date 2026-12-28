export const VR_MINIMAP_SPEED_BUCKETS_MPS = [0, 6, 13, 22];
export const VR_MINIMAP_MOVE_THRESHOLD_M = 1.5;
export const VR_MINIMAP_YAW_THRESHOLD_DEG = 4;
export const VR_MINIMAP_SYNC_INTERVAL_MS = 450;
export const VR_MINIMAP_RAW_HEADER_BYTES = 8;
export const VR_MINIMAP_MAX_DIMENSION_PX = 1024;
export const VR_PREVIEW_REFRESH_INTERVAL_MS = 1000;
export const VR_MINI_MAP_SIZE_BY_PLACEMENT = {
  wrist: { widthPx: 464, heightPx: 471 },
  headLocked: { widthPx: 472, heightPx: 340 },
};
export const VR_WRIST_MINI_MAP_WITH_TABS_HEIGHT_PX = 417;
const objectRefIds = new WeakMap();
let nextObjectRefId = 1;
function getObjectRefId(obj) {
  const existing = objectRefIds.get(obj);
  if (existing !== undefined) return existing;
  const id = nextObjectRefId++;
  objectRefIds.set(obj, id);
  return id;
}
export function bucketMiniMapSpeedMps(speedMps) {
  if (speedMps === undefined || !Number.isFinite(speedMps) || speedMps < 6) {
    return 0;
  }
  if (speedMps < 13) return 6;
  if (speedMps < 22) return 13;
  return 22;
}
export function resolveVrMiniMapSize(placement, peerCount = 0) {
  if (placement === "wrist") {
    return {
      widthPx: VR_MINI_MAP_SIZE_BY_PLACEMENT.wrist.widthPx,
      heightPx:
        peerCount >= 2
          ? VR_WRIST_MINI_MAP_WITH_TABS_HEIGHT_PX
          : VR_MINI_MAP_SIZE_BY_PLACEMENT.wrist.heightPx,
    };
  }
  return VR_MINI_MAP_SIZE_BY_PLACEMENT[placement];
}
export function buildVrMiniMapContextKey(input) {
  const layerSig = input.layers
    .map(
      (layer) =>
        `${layer.entry.id}:${layer.visible ? 1 : 0}:${getObjectRefId(layer.collection)}:${getObjectRefId(layer.collection.features)}`,
    )
    .join(",");
  const speedBucket = bucketMiniMapSpeedMps(input.currentPosition?.speedMps);
  const routeSig = input.routePlan
    ? `r:${getObjectRefId(input.routePlan)}:${Math.round(input.routePlan.totalDistanceM)}:${input.routeProgress?.nextStepIndex ?? -1}`
    : "r:none";
  const t = input.transform;
  const transformSig = [
    t.originLon.toFixed(5),
    t.originLat.toFixed(5),
    t.metersPerDegreeLon.toFixed(2),
    t.metersPerDegreeLat.toFixed(2),
    (t.rotationDeg ?? 0).toFixed(2),
    t.invertZ ? 1 : 0,
  ].join(",");
  return `${input.placement}|${input.orientationMode}|${input.size.widthPx}x${input.size.heightPx}|s:${speedBucket}|${routeSig}|${layerSig}|${transformSig}`;
}
export function buildVrMiniMapRenderKey(input) {
  const contextKey = buildVrMiniMapContextKey(input);
  const posSig = input.currentPosition
    ? `p:${input.currentPosition.x.toFixed(1)},${input.currentPosition.z.toFixed(1)},${input.orientationMode === "heading-up" ? Math.round(input.currentPosition.yawDeg ?? 0) : 0}`
    : `c:${input.mapCenter.lon.toFixed(5)},${input.mapCenter.lat.toFixed(5)}`;
  return `${contextKey}|${posSig}`;
}
export function createVrMiniMapRenderSnapshot(input) {
  const contextKey = buildVrMiniMapContextKey(input);
  const pos = input.currentPosition;
  if (pos) {
    const yawDeg =
      input.orientationMode === "heading-up" &&
      pos.yawDeg !== undefined &&
      Number.isFinite(pos.yawDeg)
        ? pos.yawDeg
        : null;
    return {
      contextKey,
      x: pos.x,
      z: pos.z,
      yawDeg,
      centerLon: null,
      centerLat: null,
      metersPerDegreeLon: input.transform.metersPerDegreeLon,
      metersPerDegreeLat: input.transform.metersPerDegreeLat,
    };
  }
  return {
    contextKey,
    x: null,
    z: null,
    yawDeg: null,
    centerLon: input.mapCenter.lon,
    centerLat: input.mapCenter.lat,
    metersPerDegreeLon: input.transform.metersPerDegreeLon,
    metersPerDegreeLat: input.transform.metersPerDegreeLat,
  };
}
export function computeAngularDiffDeg(a, b) {
  const diff = Math.abs((((a - b) % 360) + 360) % 360);
  return diff > 180 ? 360 - diff : diff;
}
export function shouldRerenderVrMiniMap(prev, next) {
  if (!prev) return true;
  if (prev.contextKey !== next.contextKey) return true;
  if (next.x !== null && next.z !== null) {
    if (prev.x === null || prev.z === null) return true;
    const moveDistM = Math.hypot(next.x - prev.x, next.z - prev.z);
    if (moveDistM >= VR_MINIMAP_MOVE_THRESHOLD_M) return true;
    if (next.yawDeg !== null || prev.yawDeg !== null) {
      if (next.yawDeg === null || prev.yawDeg === null) return true;
      if (
        computeAngularDiffDeg(next.yawDeg, prev.yawDeg) >=
        VR_MINIMAP_YAW_THRESHOLD_DEG
      ) {
        return true;
      }
    }
    return false;
  }
  if (prev.x !== null || prev.z !== null) return true;
  if (
    prev.centerLon === null ||
    prev.centerLat === null ||
    next.centerLon === null ||
    next.centerLat === null
  ) {
    return true;
  }
  const eastM = (next.centerLon - prev.centerLon) * next.metersPerDegreeLon;
  const northM = (next.centerLat - prev.centerLat) * next.metersPerDegreeLat;
  return Math.hypot(eastM, northM) >= VR_MINIMAP_MOVE_THRESHOLD_M;
}
export function shouldRenderVrMiniMapForState(input) {
  if (input.previewVisible) return true;
  if (!input.status.running || !input.status.steamvrConnected) {
    return false;
  }
  if (input.placement === "headLocked") {
    return true;
  }
  return input.status.visible && input.status.isActivePeer;
}
export function shouldExecuteVrPreviewRefresh(input) {
  if (!input.previewVisible || input.isRenderingPreview) return false;
  if (input.force) return true;
  return input.elapsedMs >= VR_PREVIEW_REFRESH_INTERVAL_MS;
}
export function packMiniMapRawFrame(frame) {
  const width = Math.trunc(frame.width);
  const height = Math.trunc(frame.height);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > VR_MINIMAP_MAX_DIMENSION_PX ||
    height > VR_MINIMAP_MAX_DIMENSION_PX
  ) {
    throw new Error(`ミニマップ寸法が不正です: ${width}x${height}`);
  }
  const expectedLen = width * height * 4;
  if (frame.rgba.byteLength !== expectedLen) {
    throw new Error(
      `ミニマップ RGBA バイト長が不正です (expected=${expectedLen}, actual=${frame.rgba.byteLength})`,
    );
  }
  const payload = new Uint8Array(VR_MINIMAP_RAW_HEADER_BYTES + expectedLen);
  const view = new DataView(payload.buffer);
  view.setUint32(0, width, true);
  view.setUint32(4, height, true);
  payload.set(frame.rgba, VR_MINIMAP_RAW_HEADER_BYTES);
  return payload;
}
export function createMiniMapStreamer(options) {
  const minIntervalMs = Math.max(0, options.minIntervalMs ?? 0);
  const nowFn = options.nowFn ?? Date.now;
  let inFlight = false;
  let hasPending = false;
  let pending;
  let lastSentAtMs = Number.NEGATIVE_INFINITY;
  let timer = null;
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const pump = () => {
    if (inFlight || !hasPending) return;
    const elapsed = nowFn() - lastSentAtMs;
    if (minIntervalMs > 0 && elapsed < minIntervalMs) {
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          pump();
        }, minIntervalMs - elapsed);
      }
      return;
    }
    const payload = pending;
    hasPending = false;
    pending = undefined;
    inFlight = true;
    lastSentAtMs = nowFn();
    Promise.resolve()
      .then(() => options.send(payload))
      .catch((err) => {
        options.onError?.(err);
      })
      .finally(() => {
        inFlight = false;
        if (hasPending) pump();
      });
  };
  return {
    enqueue(payload) {
      pending = payload;
      hasPending = true;
      pump();
    },
    clear() {
      clearTimer();
      hasPending = false;
      pending = undefined;
    },
  };
}

export class VrMiniMapSyncScheduler {
  #minIntervalMs;
  #lastSnapshot = null;
  #lastRenderedAtMs = Number.NEGATIVE_INFINITY;
  constructor(minIntervalMs = VR_MINIMAP_SYNC_INTERVAL_MS) {
    this.#minIntervalMs = Math.max(0, minIntervalMs);
  }
  shouldRender(gate) {
    return this.#minIntervalMs >= 0 && shouldRenderVrMiniMapForState(gate);
  }
  renderPackedFrameIfNeeded(input, render, options = {}) {
    const force = options.force === true;
    const nowMs = options.nowMs ?? Date.now();
    const snapshot = createVrMiniMapRenderSnapshot(input);
    const contextChanged =
      this.#lastSnapshot === null ||
      this.#lastSnapshot.contextKey !== snapshot.contextKey;
    if (!force && !shouldRerenderVrMiniMap(this.#lastSnapshot, snapshot)) {
      return null;
    }
    if (
      !force &&
      !contextChanged &&
      nowMs - this.#lastRenderedAtMs < this.#minIntervalMs
    ) {
      return null;
    }
    const frame = render();
    if (!frame) return null;
    this.#lastSnapshot = snapshot;
    this.#lastRenderedAtMs = nowMs;
    return packMiniMapRawFrame(frame);
  }
  reset() {
    this.#lastSnapshot = null;
    this.#lastRenderedAtMs = Number.NEGATIVE_INFINITY;
  }
}
