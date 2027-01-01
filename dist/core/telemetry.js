import {
  assertNonEmptyKeyId,
  assertUncompressedP256PublicKey,
  base64UrlToBytes,
  bytesToBase64Url,
  createRandomSessionId,
  deriveAesGcmKey,
  getSubtleCrypto,
  isContinuousSample,
  isWithinWorldBounds3D,
  IV_BYTES,
  normalizeMotionHint,
  normalizeTiltAngleDeg,
  normalizeUnitScore,
  normalizeWorldBounds3D,
  normalizeYawAngleDeg,
  SALT_BYTES,
  TELEMETRY_HKDF_INFO,
  toArrayBuffer,
} from "./telemetryCrypto.js";

export { TELEMETRY_HKDF_INFO };
export const TELEMETRY_ALGORITHM = "ECDH-P256-HKDF-SHA256-AES-256-GCM";
export const TELEMETRY_AAD_PREFIX = "ankred-telemetry:v1:";
export const DEFAULT_BUCKET_DURATION_MS = 300000;
export const DEFAULT_SAMPLE_TIME_STEP_MS = 100;
export const DEFAULT_MIN_DISTANCE_M = 3.5;
export const DEFAULT_FOOT_MIN_DISTANCE_M = 2;
export const DEFAULT_ADAPTIVE_MIN_STEP_M = 0.5;
export const DEFAULT_MAX_CROSS_TRACK_ERROR_M = 0.2;
export const DEFAULT_MIN_HEADING_CHANGE_DEG = 7;
export const DEFAULT_MIN_ELEVATION_DELTA_M = 0.25;
export const DEFAULT_FOOT_DWELL_INTERVAL_MS = 3000;
export const DEFAULT_FOOT_DWELL_MAX_SAMPLES = 3;
export const DEFAULT_FOOT_DWELL_RADIUS_M = 2.5;
export const DEFAULT_COORD_PRECISION_DECIMALS = 2;
export const DEFAULT_MAX_BUFFER_SIZE = 60000;
export const DEFAULT_MAX_SAMPLES_PER_BATCH = 1500;
const MAX_SKIPPED_TRAIL_SIZE = 32;
const MIN_SKIPPED_TRAIL_STEP_M = 0.15;
const MIN_HEADING_TRIGGER_HORIZ_M = 0.8;
const MIN_ELEVATION_TRIGGER_HORIZ_M = 0.4;
const MIN_ELEVATION_TRIGGER_3D_M = 0.35;
const MIN_MOVE_DIR_HORIZ_M = 0.4;
const MAX_ADAPTIVE_TELEPORT_M = 45;
const RAD_TO_DEG = 180 / Math.PI;
export async function generateTelemetryKeyPair(keyId) {
  assertNonEmptyKeyId(keyId);
  const cryptoApi = getSubtleCrypto();
  const keyPair = await cryptoApi.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const rawPublic = new Uint8Array(
    await cryptoApi.exportKey("raw", keyPair.publicKey),
  );
  return {
    publicKeyConfig: {
      keyId,
      publicKeyBase64Url: bytesToBase64Url(rawPublic),
    },
    privateKey: keyPair.privateKey,
  };
}
export async function encryptTelemetryBatch(
  payload,
  recipientKey,
  options = {},
) {
  assertNonEmptyKeyId(recipientKey.keyId);
  const recipientRaw = base64UrlToBytes(recipientKey.publicKeyBase64Url);
  assertUncompressedP256PublicKey(recipientRaw);
  const cryptoApi = getSubtleCrypto();
  const recipientCryptoKey = await cryptoApi.importKey(
    "raw",
    toArrayBuffer(recipientRaw),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ephemeralPair = await cryptoApi.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const ephemeralPublicRaw = new Uint8Array(
    await cryptoApi.exportKey("raw", ephemeralPair.publicKey),
  );
  const sharedBits = await cryptoApi.deriveBits(
    { name: "ECDH", public: recipientCryptoKey },
    ephemeralPair.privateKey,
    256,
  );
  const salt = new Uint8Array(SALT_BYTES);
  const iv = new Uint8Array(IV_BYTES);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);
  const aesKey = await deriveAesGcmKey(cryptoApi, sharedBits, salt);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const aad = new TextEncoder().encode(
    `${TELEMETRY_AAD_PREFIX}${recipientKey.keyId}`,
  );
  const ciphertextBuf = await cryptoApi.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    aesKey,
    toArrayBuffer(plaintext),
  );
  const bucketDurationMs = Math.max(
    1000,
    options.bucketDurationMs ?? DEFAULT_BUCKET_DURATION_MS,
  );
  const nowMs = options.nowMs ?? Date.now();
  const createdAtBucket =
    Math.floor(nowMs / bucketDurationMs) * bucketDurationMs;
  return {
    schemaVersion: 1,
    algorithm: TELEMETRY_ALGORITHM,
    keyId: recipientKey.keyId,
    ephemeralPublicKeyBase64Url: bytesToBase64Url(ephemeralPublicRaw),
    saltBase64Url: bytesToBase64Url(salt),
    ivBase64Url: bytesToBase64Url(iv),
    ciphertextBase64Url: bytesToBase64Url(new Uint8Array(ciphertextBuf)),
    createdAtBucket,
  };
}
export async function decryptTelemetryBatch(
  envelope,
  privateKey,
  expectedKeyId,
) {
  if (envelope.schemaVersion !== 1) {
    throw new Error("未対応のテレメトリ封筒スキーマ版です。");
  }
  if (envelope.algorithm !== TELEMETRY_ALGORITHM) {
    throw new Error("未対応のテレメトリ暗号方式です。");
  }
  assertNonEmptyKeyId(envelope.keyId);
  if (expectedKeyId !== undefined && envelope.keyId !== expectedKeyId) {
    throw new Error("テレメトリ鍵 ID が期待値と一致しません。");
  }
  const ephemeralRaw = base64UrlToBytes(envelope.ephemeralPublicKeyBase64Url);
  assertUncompressedP256PublicKey(ephemeralRaw);
  const salt = base64UrlToBytes(envelope.saltBase64Url);
  if (salt.byteLength !== SALT_BYTES) {
    throw new Error("テレメトリ封筒の salt 長が不正です。");
  }
  const iv = base64UrlToBytes(envelope.ivBase64Url);
  if (iv.byteLength !== IV_BYTES) {
    throw new Error("テレメトリ封筒の IV 長が不正です。");
  }
  const ciphertext = base64UrlToBytes(envelope.ciphertextBase64Url);
  if (ciphertext.byteLength < 16) {
    throw new Error("テレメトリ封筒の暗号文が不正です。");
  }
  const cryptoApi = getSubtleCrypto();
  const ephemeralPublicKey = await cryptoApi.importKey(
    "raw",
    toArrayBuffer(ephemeralRaw),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedBits = await cryptoApi.deriveBits(
    { name: "ECDH", public: ephemeralPublicKey },
    privateKey,
    256,
  );
  const aesKey = await deriveAesGcmKey(cryptoApi, sharedBits, salt);
  const aad = new TextEncoder().encode(
    `${TELEMETRY_AAD_PREFIX}${envelope.keyId}`,
  );
  const plainBuf = await cryptoApi.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    aesKey,
    toArrayBuffer(ciphertext),
  );
  const decoded = JSON.parse(new TextDecoder().decode(plainBuf));
  if (
    typeof decoded !== "object" ||
    decoded === null ||
    decoded.schemaVersion !== 1 ||
    !Array.isArray(decoded.samples)
  ) {
    throw new Error("復号後のテレメトリペイロード形式が不正です。");
  }
  return decoded;
}

export class TelemetryCollector {
  #optedIn;
  #recipientKey;
  #minDistanceM;
  #footMinDistanceM;
  #adaptiveSampling;
  #adaptiveMinStepM;
  #maxCrossTrackErrorM;
  #minHeadingChangeDeg;
  #minElevationDeltaM;
  #footDwellIntervalMs;
  #footDwellMaxSamples;
  #footDwellRadiusM;
  #bucketDurationMs;
  #sampleTimeStepMs;
  #coordFactor;
  #maxBufferSize;
  #maxSamplesPerBatch;
  #requireValidBounds;
  #onFlush;
  #validBounds;
  #sessionId = null;
  #nextSeq = 1;
  #lastRecorded = null;
  #lastCommittedSample = null;
  #lastObservedTimestampMs = Number.NEGATIVE_INFINITY;
  #skippedTrail = [];
  #lastMoveDir = null;
  #dwellAnchor = null;
  #dwellCountInCluster = 0;
  #buffer = [];
  constructor(options = {}) {
    this.#optedIn = options.optedIn === true;
    this.#recipientKey = options.recipientKey;
    this.#minDistanceM = Math.max(
      0,
      options.minDistanceM ?? DEFAULT_MIN_DISTANCE_M,
    );
    this.#footMinDistanceM = Math.max(
      0,
      options.footMinDistanceM ??
        Math.min(this.#minDistanceM, DEFAULT_FOOT_MIN_DISTANCE_M),
    );
    this.#adaptiveSampling = options.adaptiveSampling !== false;
    this.#adaptiveMinStepM = Math.max(
      0,
      options.adaptiveMinStepM ?? DEFAULT_ADAPTIVE_MIN_STEP_M,
    );
    this.#maxCrossTrackErrorM = Math.max(
      0,
      options.maxCrossTrackErrorM ?? DEFAULT_MAX_CROSS_TRACK_ERROR_M,
    );
    this.#minHeadingChangeDeg = Math.max(
      0,
      options.minHeadingChangeDeg ?? DEFAULT_MIN_HEADING_CHANGE_DEG,
    );
    this.#minElevationDeltaM = Math.max(
      0,
      options.minElevationDeltaM ?? DEFAULT_MIN_ELEVATION_DELTA_M,
    );
    this.#footDwellIntervalMs = Math.max(
      0,
      options.footDwellIntervalMs ?? DEFAULT_FOOT_DWELL_INTERVAL_MS,
    );
    this.#footDwellMaxSamples = Math.max(
      0,
      Math.floor(options.footDwellMaxSamples ?? DEFAULT_FOOT_DWELL_MAX_SAMPLES),
    );
    this.#footDwellRadiusM = Math.max(
      0,
      options.footDwellRadiusM ?? DEFAULT_FOOT_DWELL_RADIUS_M,
    );
    this.#bucketDurationMs = Math.max(
      1000,
      options.bucketDurationMs ?? DEFAULT_BUCKET_DURATION_MS,
    );
    this.#sampleTimeStepMs = Math.max(
      100,
      options.sampleTimeStepMs ?? DEFAULT_SAMPLE_TIME_STEP_MS,
    );
    const decimals = Math.max(
      0,
      Math.min(
        4,
        Math.floor(
          options.coordPrecisionDecimals ?? DEFAULT_COORD_PRECISION_DECIMALS,
        ),
      ),
    );
    this.#coordFactor = 10 ** decimals;
    this.#maxBufferSize = Math.max(
      1,
      Math.floor(options.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE),
    );
    this.#maxSamplesPerBatch = Math.max(
      1,
      Math.floor(options.maxSamplesPerBatch ?? DEFAULT_MAX_SAMPLES_PER_BATCH),
    );
    this.#validBounds = normalizeWorldBounds3D(options.validBounds);
    this.#requireValidBounds = options.requireValidBounds === true;
    this.#onFlush = options.onFlush;
  }
  get optedIn() {
    return this.#optedIn;
  }
  get bufferedCount() {
    return this.#buffer.length;
  }
  setOptedIn(enabled) {
    this.#optedIn = enabled === true;
    if (!this.#optedIn) {
      this.clear();
    }
  }
  setRecipientKey(key) {
    this.#recipientKey = key;
  }
  setValidBounds(bounds) {
    this.#validBounds = normalizeWorldBounds3D(bounds);
    this.#resetContinuousAnchor();
  }
  #resetContinuousAnchor() {
    this.#lastRecorded = null;
    this.#lastCommittedSample = null;
    this.#skippedTrail = [];
    this.#lastMoveDir = null;
    this.#dwellAnchor = null;
    this.#dwellCountInCluster = 0;
  }
  #checkSampleWithinConfiguredBounds(sample) {
    if (this.#requireValidBounds && !this.#validBounds) {
      this.#resetContinuousAnchor();
      return false;
    }
    if (
      this.#validBounds &&
      !isWithinWorldBounds3D(sample.x, sample.y, sample.z, this.#validBounds)
    ) {
      this.#resetContinuousAnchor();
      return false;
    }
    return true;
  }
  recordSample(sample) {
    if (!this.#optedIn || !hasFiniteSampleCoords(sample)) {
      return false;
    }
    if (!this.#checkSampleWithinConfiguredBounds(sample)) {
      return false;
    }
    const timestampMs =
      Number.isFinite(this.#lastObservedTimestampMs) &&
      sample.timestampMs < this.#lastObservedTimestampMs
        ? this.#lastObservedTimestampMs
        : sample.timestampMs;
    this.#lastObservedTimestampMs = timestampMs;
    const candidate = buildCandidateTelemetrySample(timestampMs, sample);
    if (!this.#lastRecorded) {
      this.#commitCandidate(candidate);
      return true;
    }
    let recordedAny = false;
    if (this.#adaptiveSampling && this.#tryCommitCrossTrackPivot(candidate)) {
      recordedAny = true;
    }
    if (this.#shouldCommitCandidate(this.#lastRecorded, candidate)) {
      this.#commitCandidate(candidate);
      return true;
    }
    if (this.#adaptiveSampling) {
      this.#appendSkippedCandidate(candidate);
    }
    return recordedAny;
  }
  #tryCommitCrossTrackPivot(candidate) {
    const anchor = this.#lastRecorded;
    if (
      !anchor ||
      this.#maxCrossTrackErrorM <= 0 ||
      this.#skippedTrail.length === 0
    ) {
      return false;
    }
    const chordDist = distance3D(anchor, candidate);
    if (chordDist > MAX_ADAPTIVE_TELEPORT_M) {
      this.#skippedTrail = [];
      return false;
    }
    const pivotHit = findMaxCrossTrackPivot(
      anchor,
      candidate,
      this.#skippedTrail,
    );
    if (
      !pivotHit ||
      pivotHit.deviationM < this.#maxCrossTrackErrorM ||
      distance3D(anchor, pivotHit.sample) < this.#adaptiveMinStepM
    ) {
      return false;
    }
    const remainingTrail = this.#skippedTrail.slice(pivotHit.index + 1);
    this.#commitCandidate(pivotHit.sample);
    this.#skippedTrail = remainingTrail;
    return true;
  }
  #shouldCommitCandidate(prev, candidate) {
    const dx = candidate.x - prev.x;
    const dy = candidate.y - prev.y;
    const dz = candidate.z - prev.z;
    const horizDist = Math.hypot(dx, dz);
    const moved3D = Math.hypot(horizDist, dy);
    if (moved3D > MAX_ADAPTIVE_TELEPORT_M) {
      return true;
    }
    const effectiveMaxDist =
      this.#adaptiveSampling && candidate.motionHint === "foot"
        ? this.#footMinDistanceM
        : this.#minDistanceM;
    if (moved3D >= effectiveMaxDist) {
      return true;
    }
    if (!this.#adaptiveSampling) {
      return false;
    }
    if (
      prev.motionHint !== undefined &&
      candidate.motionHint !== undefined &&
      prev.motionHint !== candidate.motionHint
    ) {
      return true;
    }
    if (
      this.#minElevationDeltaM > 0 &&
      Math.abs(dy) >= this.#minElevationDeltaM &&
      (horizDist >= MIN_ELEVATION_TRIGGER_HORIZ_M ||
        moved3D >= MIN_ELEVATION_TRIGGER_3D_M)
    ) {
      return true;
    }
    if (
      this.#minHeadingChangeDeg > 0 &&
      horizDist >= MIN_HEADING_TRIGGER_HORIZ_M &&
      this.#lastMoveDir !== null
    ) {
      const turnDeg = computeDirectionDeltaDeg(
        this.#lastMoveDir,
        dx / horizDist,
        dz / horizDist,
      );
      if (turnDeg >= this.#minHeadingChangeDeg) {
        return true;
      }
    }
    return this.#isFootDwellCommitDue(prev, candidate);
  }
  #isFootDwellCommitDue(prev, candidate) {
    if (
      candidate.motionHint !== "foot" ||
      this.#footDwellIntervalMs <= 0 ||
      this.#footDwellMaxSamples <= 1 ||
      this.#dwellAnchor === null ||
      this.#dwellCountInCluster >= this.#footDwellMaxSamples
    ) {
      return false;
    }
    const distFromAnchor = Math.hypot(
      candidate.x - this.#dwellAnchor.x,
      candidate.z - this.#dwellAnchor.z,
    );
    return (
      distFromAnchor <= this.#footDwellRadiusM &&
      candidate.timestampMs - prev.timestampMs >= this.#footDwellIntervalMs
    );
  }
  #commitCandidate(candidate) {
    if (this.#sessionId === null) {
      this.#sessionId = createRandomSessionId();
    }
    const prev = this.#lastRecorded;
    if (prev) {
      const dx = candidate.x - prev.x;
      const dz = candidate.z - prev.z;
      const horizDist = Math.hypot(dx, dz);
      const moved3D = Math.hypot(horizDist, candidate.y - prev.y);
      if (moved3D > MAX_ADAPTIVE_TELEPORT_M) {
        this.#lastMoveDir = null;
      } else if (horizDist >= MIN_MOVE_DIR_HORIZ_M) {
        this.#lastMoveDir = { ux: dx / horizDist, uz: dz / horizDist };
      }
    }
    this.#updateFootDwellState(candidate);
    this.#skippedTrail = [];
    const entry = {
      seq: this.#nextSeq++,
      ...candidate,
    };
    if (this.#buffer.length >= this.#maxBufferSize) {
      this.#buffer.shift();
    }
    this.#buffer.push(entry);
    this.#lastRecorded = entry;
  }
  #updateFootDwellState(candidate) {
    if (candidate.motionHint !== "foot") {
      this.#dwellAnchor = null;
      this.#dwellCountInCluster = 0;
      return;
    }
    if (
      this.#dwellAnchor !== null &&
      Math.hypot(
        candidate.x - this.#dwellAnchor.x,
        candidate.z - this.#dwellAnchor.z,
      ) <= this.#footDwellRadiusM
    ) {
      this.#dwellCountInCluster += 1;
      return;
    }
    this.#dwellAnchor = { x: candidate.x, z: candidate.z };
    this.#dwellCountInCluster = 1;
  }
  #appendSkippedCandidate(candidate) {
    const tail = this.#skippedTrail[this.#skippedTrail.length - 1];
    if (tail && distance3D(tail, candidate) < MIN_SKIPPED_TRAIL_STEP_M) {
      return;
    }
    if (this.#skippedTrail.length >= MAX_SKIPPED_TRAIL_SIZE) {
      this.#skippedTrail.shift();
    }
    this.#skippedTrail.push(candidate);
  }
  peekPendingBatches() {
    if (
      !this.#optedIn ||
      this.#buffer.length === 0 ||
      this.#sessionId === null
    ) {
      return [];
    }
    const batches = [];
    let startIdx = 0;
    while (startIdx < this.#buffer.length) {
      const first = this.#buffer[startIdx];
      const bucketStartMs = this.#computeBucketStartMs(first.timestampMs);
      let endIdx = startIdx + 1;
      while (
        endIdx < this.#buffer.length &&
        endIdx - startIdx < this.#maxSamplesPerBatch &&
        this.#computeBucketStartMs(this.#buffer[endIdx].timestampMs) ===
          bucketStartMs
      ) {
        endIdx += 1;
      }
      const prevTail =
        batches.length === 0
          ? this.#lastCommittedSample
          : (this.#buffer[startIdx - 1] ?? null);
      const samples = [];
      if (prevTail !== null && isContinuousSample(prevTail, first)) {
        const anchorOffsetMs =
          prevTail.timestampMs < bucketStartMs
            ? 0
            : this.#toBoundedOffsetMs(prevTail.timestampMs, bucketStartMs);
        samples.push(this.#toBatchSample(prevTail, anchorOffsetMs));
      }
      for (let i = startIdx; i < endIdx; i += 1) {
        const sample = this.#buffer[i];
        samples.push(
          this.#toBatchSample(
            sample,
            this.#toBoundedOffsetMs(sample.timestampMs, bucketStartMs),
          ),
        );
      }
      batches.push({
        payload: {
          schemaVersion: 1,
          sessionId: this.#sessionId,
          bucketStartMs,
          bucketDurationMs: this.#bucketDurationMs,
          samples,
        },
        consumedCount: endIdx - startIdx,
        lastSeq: this.#buffer[endIdx - 1].seq,
      });
      startIdx = endIdx;
    }
    return batches;
  }
  commitBatch(consumedCount, upToSeq) {
    let removeCount = 0;
    if (upToSeq !== undefined && Number.isFinite(upToSeq)) {
      while (
        removeCount < this.#buffer.length &&
        this.#buffer[removeCount].seq <= upToSeq
      ) {
        removeCount += 1;
      }
    } else if (Number.isFinite(consumedCount) && consumedCount > 0) {
      removeCount = Math.min(this.#buffer.length, Math.floor(consumedCount));
    }
    if (removeCount <= 0) return;
    const removed = this.#buffer.splice(0, removeCount);
    const tail = removed[removed.length - 1];
    if (tail) this.#lastCommittedSample = tail;
  }
  drainPayload() {
    if (
      !this.#optedIn ||
      this.#buffer.length === 0 ||
      this.#sessionId === null
    ) {
      return null;
    }
    const first = this.#buffer[0];
    const bucketStartMs = this.#computeBucketStartMs(first.timestampMs);
    const samples = this.#buffer.map((sample) =>
      this.#toBatchSample(
        sample,
        this.#toRawOffsetMs(sample.timestampMs, bucketStartMs),
      ),
    );
    const payload = {
      schemaVersion: 1,
      sessionId: this.#sessionId,
      bucketStartMs,
      bucketDurationMs: this.#bucketDurationMs,
      samples,
    };
    this.#lastCommittedSample =
      this.#buffer[this.#buffer.length - 1] ?? this.#lastCommittedSample;
    this.#buffer = [];
    return payload;
  }
  async flush() {
    if (!this.#optedIn || !this.#recipientKey) {
      return null;
    }
    const batches = this.peekPendingBatches();
    if (batches.length === 0) {
      return null;
    }
    const activeSessionId = this.#sessionId;
    let lastEnvelope = null;
    for (const batch of batches) {
      if (
        !this.#optedIn ||
        !this.#recipientKey ||
        this.#sessionId !== activeSessionId
      ) {
        return lastEnvelope;
      }
      const envelope = await encryptTelemetryBatch(
        batch.payload,
        this.#recipientKey,
        { bucketDurationMs: this.#bucketDurationMs },
      );
      if (this.#onFlush) {
        await this.#onFlush(envelope);
      }
      if (!this.#optedIn || this.#sessionId !== activeSessionId) {
        return lastEnvelope;
      }
      this.commitBatch(batch.consumedCount, batch.lastSeq);
      lastEnvelope = envelope;
    }
    return lastEnvelope;
  }
  clear() {
    this.#buffer = [];
    this.#sessionId = null;
    this.#lastObservedTimestampMs = Number.NEGATIVE_INFINITY;
    this.#resetContinuousAnchor();
  }
  #computeBucketStartMs(timestampMs) {
    return (
      Math.floor(timestampMs / this.#bucketDurationMs) * this.#bucketDurationMs
    );
  }
  #toRawOffsetMs(timestampMs, bucketStartMs) {
    const rawOffset = Math.max(0, timestampMs - bucketStartMs);
    return (
      Math.floor(rawOffset / this.#sampleTimeStepMs) * this.#sampleTimeStepMs
    );
  }
  #toBoundedOffsetMs(timestampMs, bucketStartMs) {
    const maxOffset = Math.max(
      0,
      this.#bucketDurationMs - this.#sampleTimeStepMs,
    );
    return Math.min(maxOffset, this.#toRawOffsetMs(timestampMs, bucketStartMs));
  }
  #toBatchSample(sample, offsetMs) {
    const motionHint = normalizeMotionHint(sample.motionHint);
    const yawDeg = normalizeYawAngleDeg(sample.yawDeg);
    const rawYawDeg = normalizeYawAngleDeg(sample.rawYawDeg);
    const pitchDeg = normalizeTiltAngleDeg(sample.pitchDeg);
    const rollDeg = normalizeTiltAngleDeg(sample.rollDeg);
    const vehicleScore = normalizeUnitScore(sample.vehicleScore);
    return {
      offsetMs,
      x: this.#roundCoord(sample.x),
      y: this.#roundCoord(sample.y),
      z: this.#roundCoord(sample.z),
      ...(yawDeg !== undefined ? { yawDeg } : {}),
      ...(rawYawDeg !== undefined ? { rawYawDeg } : {}),
      ...(pitchDeg !== undefined ? { pitchDeg } : {}),
      ...(rollDeg !== undefined ? { rollDeg } : {}),
      ...(sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? { speedMps: Math.round(sample.speedMps * 10) / 10 }
        : {}),
      ...(motionHint ? { motionHint } : {}),
      ...(vehicleScore !== undefined ? { vehicleScore } : {}),
    };
  }
  #roundCoord(value) {
    return Math.round(value * this.#coordFactor) / this.#coordFactor;
  }
}
function hasFiniteSampleCoords(sample) {
  return (
    Number.isFinite(sample.timestampMs) &&
    Number.isFinite(sample.x) &&
    Number.isFinite(sample.y) &&
    Number.isFinite(sample.z)
  );
}
function buildCandidateTelemetrySample(timestampMs, sample) {
  const motionHint = normalizeMotionHint(sample.motionHint);
  const pitchDeg = normalizeTiltAngleDeg(sample.pitchDeg);
  const rollDeg = normalizeTiltAngleDeg(sample.rollDeg);
  const vehicleScore = normalizeUnitScore(sample.vehicleScore);
  return {
    timestampMs,
    x: sample.x,
    y: sample.y,
    z: sample.z,
    ...(sample.yawDeg !== undefined && Number.isFinite(sample.yawDeg)
      ? { yawDeg: sample.yawDeg }
      : {}),
    ...(sample.rawYawDeg !== undefined && Number.isFinite(sample.rawYawDeg)
      ? { rawYawDeg: sample.rawYawDeg }
      : {}),
    ...(pitchDeg !== undefined ? { pitchDeg } : {}),
    ...(rollDeg !== undefined ? { rollDeg } : {}),
    ...(sample.speedMps !== undefined &&
    Number.isFinite(sample.speedMps) &&
    sample.speedMps >= 0
      ? { speedMps: sample.speedMps }
      : {}),
    ...(motionHint ? { motionHint } : {}),
    ...(vehicleScore !== undefined ? { vehicleScore } : {}),
  };
}
function distance3D(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}
function pointToSegmentDistance3D(p, a, b) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq <= 1e-10) {
    return distance3D(p, a);
  }
  const apx = p.x - a.x;
  const apy = p.y - a.y;
  const apz = p.z - a.z;
  const t = Math.max(
    0,
    Math.min(1, (apx * abx + apy * aby + apz * abz) / lenSq),
  );
  return Math.hypot(
    p.x - (a.x + abx * t),
    p.y - (a.y + aby * t),
    p.z - (a.z + abz * t),
  );
}
function findMaxCrossTrackPivot(start, end, trail) {
  let bestIdx = -1;
  let bestDist = -1;
  for (let i = 0; i < trail.length; i += 1) {
    const pt = trail[i];
    const dev = pointToSegmentDistance3D(pt, start, end);
    if (dev > bestDist) {
      bestDist = dev;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return null;
  return {
    index: bestIdx,
    sample: trail[bestIdx],
    deviationM: bestDist,
  };
}
function computeDirectionDeltaDeg(prevDir, ux, uz) {
  const dot = Math.max(-1, Math.min(1, prevDir.ux * ux + prevDir.uz * uz));
  return Math.acos(dot) * RAD_TO_DEG;
}
