export const TELEMETRY_ALGORITHM = "ECDH-P256-HKDF-SHA256-AES-256-GCM";
export const TELEMETRY_HKDF_INFO = "ankred-machirun-telemetry-v1";
export const TELEMETRY_AAD_PREFIX = "ankred-telemetry:v1:";
const P256_RAW_PUBLIC_KEY_BYTES = 65;
const SALT_BYTES = 16;
const IV_BYTES = 12;
export const DEFAULT_BUCKET_DURATION_MS = 60000;
export const DEFAULT_SAMPLE_TIME_STEP_MS = 1000;
export const DEFAULT_MIN_DISTANCE_M = 5;
export const DEFAULT_MAX_BUFFER_SIZE = 2000;
const MAX_CONTINUITY_GAP_MS = 30000;
const MAX_CONTINUITY_DISTANCE_M = 45;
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
  #bucketDurationMs;
  #sampleTimeStepMs;
  #coordFactor;
  #maxBufferSize;
  #onFlush;
  #sessionId = null;
  #nextSeq = 1;
  #lastRecorded = null;
  #lastCommittedSample = null;
  #buffer = [];
  constructor(options = {}) {
    this.#optedIn = options.optedIn === true;
    this.#recipientKey = options.recipientKey;
    this.#minDistanceM = Math.max(
      0,
      options.minDistanceM ?? DEFAULT_MIN_DISTANCE_M,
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
      Math.min(4, Math.floor(options.coordPrecisionDecimals ?? 1)),
    );
    this.#coordFactor = 10 ** decimals;
    this.#maxBufferSize = Math.max(
      1,
      Math.floor(options.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE),
    );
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
  recordSample(sample) {
    if (!this.#optedIn) {
      return false;
    }
    if (
      !Number.isFinite(sample.timestampMs) ||
      !Number.isFinite(sample.x) ||
      !Number.isFinite(sample.y) ||
      !Number.isFinite(sample.z)
    ) {
      return false;
    }
    if (this.#lastRecorded) {
      const moved = Math.hypot(
        sample.x - this.#lastRecorded.x,
        sample.y - this.#lastRecorded.y,
        sample.z - this.#lastRecorded.z,
      );
      if (moved < this.#minDistanceM) {
        return false;
      }
    }
    if (this.#sessionId === null) {
      this.#sessionId = createRandomSessionId();
    }
    const timestampMs =
      this.#lastRecorded !== null &&
      sample.timestampMs < this.#lastRecorded.timestampMs
        ? this.#lastRecorded.timestampMs
        : sample.timestampMs;
    const entry = {
      seq: this.#nextSeq++,
      timestampMs,
      x: sample.x,
      y: sample.y,
      z: sample.z,
      ...(sample.yawDeg !== undefined && Number.isFinite(sample.yawDeg)
        ? { yawDeg: sample.yawDeg }
        : {}),
      ...(sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? { speedMps: sample.speedMps }
        : {}),
    };
    if (this.#buffer.length >= this.#maxBufferSize) {
      this.#buffer.shift();
    }
    this.#buffer.push(entry);
    this.#lastRecorded = entry;
    return true;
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
    this.#lastRecorded = null;
    this.#lastCommittedSample = null;
    this.#sessionId = null;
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
    return {
      offsetMs,
      x: this.#roundCoord(sample.x),
      y: this.#roundCoord(sample.y),
      z: this.#roundCoord(sample.z),
      ...(sample.yawDeg !== undefined && Number.isFinite(sample.yawDeg)
        ? { yawDeg: Math.round(((sample.yawDeg % 360) + 360) % 360) % 360 }
        : {}),
      ...(sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? { speedMps: Math.round(sample.speedMps * 10) / 10 }
        : {}),
    };
  }
  #roundCoord(value) {
    return Math.round(value * this.#coordFactor) / this.#coordFactor;
  }
}
function isContinuousSample(prev, next) {
  const dt = next.timestampMs - prev.timestampMs;
  if (dt < 0 || dt > MAX_CONTINUITY_GAP_MS) {
    return false;
  }
  const dist = Math.hypot(next.x - prev.x, next.y - prev.y, next.z - prev.z);
  return dist <= MAX_CONTINUITY_DISTANCE_M;
}
function getSubtleCrypto() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("この実行環境では WebCrypto API が利用できません。");
  }
  return subtle;
}
function assertNonEmptyKeyId(keyId) {
  if (typeof keyId !== "string" || keyId.trim().length === 0) {
    throw new Error("テレメトリ鍵 ID が空です。");
  }
}
function assertUncompressedP256PublicKey(bytes) {
  if (bytes.byteLength !== P256_RAW_PUBLIC_KEY_BYTES || bytes[0] !== 4) {
    throw new Error(
      "テレメトリ公開鍵は 65 バイト非圧縮 P-256 形式（先頭 0x04）である必要があります。",
    );
  }
}
async function deriveAesGcmKey(cryptoApi, sharedBits, salt) {
  const hkdfKey = await cryptoApi.importKey("raw", sharedBits, "HKDF", false, [
    "deriveKey",
  ]);
  const info = new TextEncoder().encode(TELEMETRY_HKDF_INFO);
  return cryptoApi.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(info),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
function createRandomSessionId() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}
function toArrayBuffer(bytes) {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
function base64UrlToBytes(input) {
  if (typeof input !== "string" || !/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new Error("不正な Base64URL 文字列です。");
  }
  const padded = input
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(input.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
