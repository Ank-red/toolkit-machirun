/**
 * オプトイン式・WebCrypto E2EE テレメトリ収集／暗号化モジュール
 *
 * 設計方針:
 * - **Fail-Closed**: 既定 `optedIn = false`。未同意時は `recordSample()` も `flush()` も完全 No-Op。
 * - **最小収集**: プレイヤー名・ワールド ID を保持せず、揮発ランダムセッション ID と丸め時刻のみ保持。
 * - **WebCrypto 標準のみ**: Ephemeral ECDH P-256 → HKDF-SHA256 → AES-256-GCM で封筒化する。
 */

// ─── ② 型インポート ─────────────────────────────────────────

import type {
  EncryptedTelemetryEnvelope,
  PositionSample,
  TelemetryBatchPayload,
  TelemetryBatchSample,
  TelemetryPublicKeyConfig,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 暗号方式識別子 */
export const TELEMETRY_ALGORITHM = "ECDH-P256-HKDF-SHA256-AES-256-GCM" as const;

/** HKDF-SHA256 の info 文字列 */
export const TELEMETRY_HKDF_INFO = "ankred-machirun-telemetry-v1";

/** AES-GCM AAD プレフィックス */
export const TELEMETRY_AAD_PREFIX = "ankred-telemetry:v1:";

/** P-256 非圧縮公開鍵のバイト長（0x04 + X 32B + Y 32B） */
const P256_RAW_PUBLIC_KEY_BYTES = 65;

/** HKDF ソルトのバイト長 */
const SALT_BYTES = 16;

/** AES-GCM 初期化ベクトル（IV）のバイト長 */
const IV_BYTES = 12;

/** 既定の時刻丸めバケット幅（ミリ秒 = 60 秒） */
export const DEFAULT_BUCKET_DURATION_MS = 60_000;

/** 既定のオフセット丸め粒度（ミリ秒 = 1 秒） */
export const DEFAULT_SAMPLE_TIME_STEP_MS = 1_000;

/** 既定の最小移動距離間引き（メートル） */
export const DEFAULT_MIN_DISTANCE_M = 5;

/** 既定のメモリバッファ最大件数 */
export const DEFAULT_MAX_BUFFER_SIZE = 500;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** `generateTelemetryKeyPair` の返り値 */
export interface GeneratedTelemetryKeyPair {
  /** クライアントへ配布する公開鍵設定 */
  readonly publicKeyConfig: TelemetryPublicKeyConfig;
  /** サーバー側でのみ保持する ECDH 復号秘密鍵 */
  readonly privateKey: CryptoKey;
}

/** `encryptTelemetryBatch` のオプション */
export interface EncryptTelemetryOptions {
  /** `createdAtBucket` 丸め幅（ミリ秒、既定 `60_000`） */
  readonly bucketDurationMs?: number;
  /** 現在時刻上書き（テスト用、Unix ミリ秒） */
  readonly nowMs?: number;
}

/** `TelemetryCollector` の設定オプション */
export interface TelemetryCollectorOptions {
  /** 初期同意フラグ（**既定 `false`、Fail-Closed**） */
  readonly optedIn?: boolean;
  /** 受信側公開鍵設定（未設定時は `flush()` が `null` を返す） */
  readonly recipientKey?: TelemetryPublicKeyConfig;
  /** 記録対象とする最小移動距離（メートル、既定 `5`） */
  readonly minDistanceM?: number;
  /** 時刻バケット幅（ミリ秒、既定 `60_000`） */
  readonly bucketDurationMs?: number;
  /** バケット内オフセットの丸め粒度（ミリ秒、既定 `1_000`） */
  readonly sampleTimeStepMs?: number;
  /** 座標の丸め小数桁数（既定 `1` = 0.1m 単位） */
  readonly coordPrecisionDecimals?: number;
  /** メモリバッファ上限件数（既定 `500`） */
  readonly maxBufferSize?: number;
  /** 暗号化済み封筒の送信コールバック（任意） */
  readonly onFlush?: (
    envelope: EncryptedTelemetryEnvelope,
  ) => void | Promise<void>;
}

// ─── ⑤ 公開関数・クラス ─────────────────────────────────────

/**
 * テレメトリ受信用の ECDH P-256 鍵ペアを WebCrypto で生成する
 *
 * @param keyId 鍵識別子（空文字不可）
 * @returns 公開鍵設定（65B 非圧縮 Base64URL）と秘密鍵
 */
export async function generateTelemetryKeyPair(
  keyId: string,
): Promise<GeneratedTelemetryKeyPair> {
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

/**
 * テレメトリバッチを Ephemeral ECDH P-256 + HKDF-SHA256 + AES-256-GCM で暗号化する
 *
 * @param payload 暗号化する匿名化バッチ
 * @param recipientKey 受信側 P-256 公開鍵設定
 * @param options 時刻丸め設定
 * @returns 暗号化封筒 `EncryptedTelemetryEnvelope`
 */
export async function encryptTelemetryBatch(
  payload: TelemetryBatchPayload,
  recipientKey: TelemetryPublicKeyConfig,
  options: EncryptTelemetryOptions = {},
): Promise<EncryptedTelemetryEnvelope> {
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
    1_000,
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

/**
 * 暗号化済みテレメトリ封筒を ECDH 秘密鍵で復号する
 *
 * @param envelope 復号対象の封筒
 * @param privateKey 受信側 ECDH P-256 秘密鍵
 * @param expectedKeyId 期待する鍵 ID（指定時は不一致を拒否）
 * @returns 復号された `TelemetryBatchPayload`
 */
export async function decryptTelemetryBatch(
  envelope: EncryptedTelemetryEnvelope,
  privateKey: CryptoKey,
  expectedKeyId?: string,
): Promise<TelemetryBatchPayload> {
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

  const decoded = JSON.parse(new TextDecoder().decode(plainBuf)) as unknown;
  if (
    typeof decoded !== "object" ||
    decoded === null ||
    (decoded as { schemaVersion?: unknown }).schemaVersion !== 1 ||
    !Array.isArray((decoded as { samples?: unknown }).samples)
  ) {
    throw new Error("復号後のテレメトリペイロード形式が不正です。");
  }
  return decoded as TelemetryBatchPayload;
}

/**
 * オプトイン式テレメトリ収集器（既定 `optedIn = false` の Fail-Closed 設計）
 *
 * プレイヤー名やワールド ID を保持せず、最小移動距離で間引いた位置サンプルのみを
 * 時刻丸め・揮発セッション ID 付きでバッファリングし、`flush()` 時に E2EE 封筒化する。
 */
export class TelemetryCollector {
  #optedIn: boolean;
  #recipientKey: TelemetryPublicKeyConfig | undefined;
  readonly #minDistanceM: number;
  readonly #bucketDurationMs: number;
  readonly #sampleTimeStepMs: number;
  readonly #coordFactor: number;
  readonly #maxBufferSize: number;
  readonly #onFlush: TelemetryCollectorOptions["onFlush"];

  #sessionId: string | null = null;
  #bucketStartMs: number | null = null;
  #lastRecorded: { x: number; y: number; z: number } | null = null;
  #buffer: TelemetryBatchSample[] = [];

  constructor(options: TelemetryCollectorOptions = {}) {
    // 既定は必ず false（Fail-Closed）
    this.#optedIn = options.optedIn === true;
    this.#recipientKey = options.recipientKey;
    this.#minDistanceM = Math.max(
      0,
      options.minDistanceM ?? DEFAULT_MIN_DISTANCE_M,
    );
    this.#bucketDurationMs = Math.max(
      1_000,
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

  /** 現在のオプトイン同意状態 */
  get optedIn(): boolean {
    return this.#optedIn;
  }

  /** バッファ内の未送信サンプル数 */
  get bufferedCount(): number {
    return this.#buffer.length;
  }

  /**
   * 同意状態を切り替える。`false` に戻した時点で未送信バッファとセッション ID を即破棄する
   */
  setOptedIn(enabled: boolean): void {
    this.#optedIn = enabled === true;
    if (!this.#optedIn) {
      this.clear();
    }
  }

  /**
   * 受信側公開鍵設定を更新する
   */
  setRecipientKey(key: TelemetryPublicKeyConfig | undefined): void {
    this.#recipientKey = key;
  }

  /**
   * 位置サンプルを記録する。未同意時は完全 No-Op として `false` を返す
   *
   * @param sample 記録候補の位置サンプル
   * @returns バッファへ採用された場合 `true`、未同意または間引き時 `false`
   */
  recordSample(sample: PositionSample): boolean {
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

    const entry: TelemetryBatchSample = {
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

  /**
   * バッファ内の未送信バッチを取り出して内部バッファを空にする
   *
   * 未同意・バッファ空の場合は完全 No-Op として `null` を返す。
   */
  drainPayload(): TelemetryBatchPayload | null {
    if (
      !this.#optedIn ||
      this.#buffer.length === 0 ||
      this.#sessionId === null ||
      this.#bucketStartMs === null
    ) {
      return null;
    }
    const payload: TelemetryBatchPayload = {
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

  /**
   * バッファ内のサンプルを暗号化封筒化して出力する
   *
   * 未同意・バッファ空・公開鍵未設定の場合は完全 No-Op として `null` を返す。
   */
  async flush(): Promise<EncryptedTelemetryEnvelope | null> {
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

  /**
   * バッファ・前回座標・揮発セッション ID を即時破棄する
   */
  clear(): void {
    this.#buffer = [];
    this.#lastRecorded = null;
    this.#sessionId = null;
    this.#bucketStartMs = null;
  }

  #roundCoord(value: number): number {
    return Math.round(value * this.#coordFactor) / this.#coordFactor;
  }
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("この実行環境では WebCrypto API が利用できません。");
  }
  return subtle;
}

function assertNonEmptyKeyId(keyId: string): void {
  if (typeof keyId !== "string" || keyId.trim().length === 0) {
    throw new Error("テレメトリ鍵 ID が空です。");
  }
}

function assertUncompressedP256PublicKey(bytes: Uint8Array): void {
  if (bytes.byteLength !== P256_RAW_PUBLIC_KEY_BYTES || bytes[0] !== 0x04) {
    throw new Error(
      "テレメトリ公開鍵は 65 バイト非圧縮 P-256 形式（先頭 0x04）である必要があります。",
    );
  }
}

async function deriveAesGcmKey(
  cryptoApi: SubtleCrypto,
  sharedBits: ArrayBuffer,
  salt: Uint8Array,
): Promise<CryptoKey> {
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

function createRandomSessionId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array {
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
