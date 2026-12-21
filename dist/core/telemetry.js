export const TELEMETRY_ALGORITHM = "ECDH-P256-HKDF-SHA256-AES-256-GCM";
export const TELEMETRY_HKDF_INFO = "ankred-machirun-telemetry-v1";
export const TELEMETRY_AAD_PREFIX = "ankred-telemetry:v1:";
const P256_RAW_PUBLIC_KEY_BYTES = 65;
const SALT_BYTES = 16;
const IV_BYTES = 12;
export const DEFAULT_BUCKET_DURATION_MS = 60000;
export const DEFAULT_SAMPLE_TIME_STEP_MS = 1000;
export const DEFAULT_MIN_DISTANCE_M = 5;
export const DEFAULT_MAX_BUFFER_SIZE = 500;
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
  #bucketStartMs = null;
  #lastRecorded = null;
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
    if (this.#bucketStartMs === null) {
      this.#bucketStartMs =
        Math.floor(sample.timestampMs / this.#bucketDurationMs) *
        this.#bucketDurationMs;
    }
    const rawOffset = Math.max(0, sample.timestampMs - this.#bucketStartMs);
    const offsetMs =
      Math.floor(rawOffset / this.#sampleTimeStepMs) * this.#sampleTimeStepMs;
    const entry = {
      offsetMs,
      x: this.#roundCoord(sample.x),
      y: this.#roundCoord(sample.y),
      z: this.#roundCoord(sample.z),
      ...(sample.yawDeg !== undefined && Number.isFinite(sample.yawDeg)
        ? { yawDeg: Math.round(((sample.yawDeg % 360) + 360) % 360) }
        : {}),
      ...(sample.speedMps !== undefined &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0
        ? { speedMps: Math.round(sample.speedMps * 10) / 10 }
        : {}),
    };
    if (this.#buffer.length >= this.#maxBufferSize) {
      this.#buffer.shift();
    }
    this.#buffer.push(entry);
    this.#lastRecorded = { x: sample.x, y: sample.y, z: sample.z };
    return true;
  }
  drainPayload() {
    if (
      !this.#optedIn ||
      this.#buffer.length === 0 ||
      this.#sessionId === null ||
      this.#bucketStartMs === null
    ) {
      return null;
    }
    const payload = {
      schemaVersion: 1,
      sessionId: this.#sessionId,
      bucketStartMs: this.#bucketStartMs,
      bucketDurationMs: this.#bucketDurationMs,
      samples: [...this.#buffer],
    };
    this.#buffer = [];
    this.#bucketStartMs = null;
    return payload;
  }
  async flush() {
    if (!this.#optedIn || !this.#recipientKey) {
      return null;
    }
    const payload = this.drainPayload();
    if (!payload) {
      return null;
    }
    const envelope = await encryptTelemetryBatch(payload, this.#recipientKey, {
      bucketDurationMs: this.#bucketDurationMs,
    });
    if (this.#onFlush) {
      await this.#onFlush(envelope);
    }
    return envelope;
  }
  clear() {
    this.#buffer = [];
    this.#lastRecorded = null;
    this.#sessionId = null;
    this.#bucketStartMs = null;
  }
  #roundCoord(value) {
    return Math.round(value * this.#coordFactor) / this.#coordFactor;
  }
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
