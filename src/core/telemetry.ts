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
export const DEFAULT_MAX_BUFFER_SIZE = 2_000;

/** 連続走行とみなして境界アンカー点を共有する最大時間差（ミリ秒） */
const MAX_CONTINUITY_GAP_MS = 30_000;

/** 連続走行とみなして境界アンカー点を共有する最大水平・3D 距離（メートル） */
const MAX_CONTINUITY_DISTANCE_M = 45;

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
  /** メモリバッファ上限件数（既定 `2_000`） */
  readonly maxBufferSize?: number;
  /** 暗号化済み封筒の送信コールバック（任意） */
  readonly onFlush?: (
    envelope: EncryptedTelemetryEnvelope,
  ) => void | Promise<void>;
}

/** `peekPendingBatches()` が返す未送信バケットと消費件数の組 */
export interface PendingTelemetryBatch {
  /** 匿名化・時刻丸め済みの送信対象バッチ（各サンプルで `0 <= offsetMs < bucketDurationMs`） */
  readonly payload: TelemetryBatchPayload;
  /** 送信成功時に `commitBatch()` で消費する実サンプル件数（境界アンカー複製分を除く） */
  readonly consumedCount: number;
  /** バッチ末尾サンプルの単調増加シーケンス番号（非同期 `shift()` 競合防御用） */
  readonly lastSeq?: number;
}

/** 内部バッファに保持する生タイムスタンプ付き位置サンプル */
interface BufferedTelemetrySample {
  readonly seq: number;
  readonly timestampMs: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yawDeg?: number;
  readonly speedMps?: number;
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
  #nextSeq = 1;
  #lastRecorded: BufferedTelemetrySample | null = null;
  #lastCommittedSample: BufferedTelemetrySample | null = null;
  #buffer: BufferedTelemetrySample[] = [];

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

    // 時刻の微小逆行時は直前サンプル時刻へ単調非減少クランプする
    const timestampMs =
      this.#lastRecorded !== null &&
      sample.timestampMs < this.#lastRecorded.timestampMs
        ? this.#lastRecorded.timestampMs
        : sample.timestampMs;

    const entry: BufferedTelemetrySample = {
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

  /**
   * 内部バッファを `bucketDurationMs` 境界ごとの送信待ちバッチ列として非破壊取得する
   *
   * 各バッチは `0 <= offsetMs < bucketDurationMs` を厳密に満たし、
   * `bucketStartMs` はそのバケットの実サンプルから算出される。
   * 直前バケット（または送信確定済み最終サンプル）から連続走行している場合は
   * 先頭アンカー点を複製付与し、フラッシュ境界での途切れを防ぐ。
   *
   * @returns バッチと実消費件数 `consumedCount` の配列（未同意または空時は空配列）
   */
  peekPendingBatches(): PendingTelemetryBatch[] {
    if (
      !this.#optedIn ||
      this.#buffer.length === 0 ||
      this.#sessionId === null
    ) {
      return [];
    }

    const batches: PendingTelemetryBatch[] = [];
    let startIdx = 0;

    while (startIdx < this.#buffer.length) {
      const first = this.#buffer[startIdx]!;
      const bucketStartMs = this.#computeBucketStartMs(first.timestampMs);
      let endIdx = startIdx + 1;
      while (
        endIdx < this.#buffer.length &&
        this.#computeBucketStartMs(this.#buffer[endIdx]!.timestampMs) ===
          bucketStartMs
      ) {
        endIdx += 1;
      }

      const prevTail =
        batches.length === 0
          ? this.#lastCommittedSample
          : (this.#buffer[startIdx - 1] ?? null);
      const samples: TelemetryBatchSample[] = [];
      if (prevTail !== null && isContinuousSample(prevTail, first)) {
        const anchorOffsetMs =
          prevTail.timestampMs < bucketStartMs
            ? 0
            : this.#toBoundedOffsetMs(prevTail.timestampMs, bucketStartMs);
        samples.push(this.#toBatchSample(prevTail, anchorOffsetMs));
      }

      for (let i = startIdx; i < endIdx; i += 1) {
        const sample = this.#buffer[i]!;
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
        lastSeq: this.#buffer[endIdx - 1]!.seq,
      });
      startIdx = endIdx;
    }

    return batches;
  }

  /**
   * 送信成功したバッチの実サンプル件数をバッファ先頭から確定削除し、境界アンカー元を更新する
   *
   * `upToSeq` 指定時は `seq <= upToSeq` のサンプルのみ削除し、非同期送信中の
   * `shift()` 競合による未送信サンプルの誤削除を防ぐ。
   *
   * @param consumedCount `peekPendingBatches()` が返した `consumedCount`（アンカー複製分を除く）
   * @param upToSeq 削除上限シーケンス番号（省略時は件数基準削除）
   */
  commitBatch(consumedCount: number, upToSeq?: number): void {
    let removeCount = 0;
    if (upToSeq !== undefined && Number.isFinite(upToSeq)) {
      while (
        removeCount < this.#buffer.length &&
        this.#buffer[removeCount]!.seq <= upToSeq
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

  /**
   * バッファ内の未送信バッチを取り出して内部バッファを空にする（既存互換 API）
   *
   * 未同意・バッファ空の場合は完全 No-Op として `null` を返す。
   * 消費後の最終実サンプルは境界アンカー連続性のため記憶される。
   */
  drainPayload(): TelemetryBatchPayload | null {
    if (
      !this.#optedIn ||
      this.#buffer.length === 0 ||
      this.#sessionId === null
    ) {
      return null;
    }
    const first = this.#buffer[0]!;
    const bucketStartMs = this.#computeBucketStartMs(first.timestampMs);
    const samples = this.#buffer.map((sample) =>
      this.#toBatchSample(
        sample,
        this.#toRawOffsetMs(sample.timestampMs, bucketStartMs),
      ),
    );
    const payload: TelemetryBatchPayload = {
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

  /**
   * バッファ内のサンプルをバケットごとに暗号化封筒化して非破壊送信する
   *
   * `onFlush` が失敗・例外送出したバッチ以降はバッファから削除せず次回リトライに保持する。
   * 未同意・バッファ空・公開鍵未設定の場合は完全 No-Op として `null` を返す。
   */
  async flush(): Promise<EncryptedTelemetryEnvelope | null> {
    if (!this.#optedIn || !this.#recipientKey) {
      return null;
    }
    const batches = this.peekPendingBatches();
    if (batches.length === 0) {
      return null;
    }

    const activeSessionId = this.#sessionId;
    let lastEnvelope: EncryptedTelemetryEnvelope | null = null;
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

  /**
   * バッファ・前回座標・確定済み境界アンカー・揮発セッション ID を即時破棄する
   */
  clear(): void {
    this.#buffer = [];
    this.#lastRecorded = null;
    this.#lastCommittedSample = null;
    this.#sessionId = null;
  }

  #computeBucketStartMs(timestampMs: number): number {
    return (
      Math.floor(timestampMs / this.#bucketDurationMs) * this.#bucketDurationMs
    );
  }

  #toRawOffsetMs(timestampMs: number, bucketStartMs: number): number {
    const rawOffset = Math.max(0, timestampMs - bucketStartMs);
    return (
      Math.floor(rawOffset / this.#sampleTimeStepMs) * this.#sampleTimeStepMs
    );
  }

  #toBoundedOffsetMs(timestampMs: number, bucketStartMs: number): number {
    const maxOffset = Math.max(
      0,
      this.#bucketDurationMs - this.#sampleTimeStepMs,
    );
    return Math.min(maxOffset, this.#toRawOffsetMs(timestampMs, bucketStartMs));
  }

  #toBatchSample(
    sample: BufferedTelemetrySample,
    offsetMs: number,
  ): TelemetryBatchSample {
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

  #roundCoord(value: number): number {
    return Math.round(value * this.#coordFactor) / this.#coordFactor;
  }
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function isContinuousSample(
  prev: BufferedTelemetrySample,
  next: BufferedTelemetrySample,
): boolean {
  const dt = next.timestampMs - prev.timestampMs;
  if (dt < 0 || dt > MAX_CONTINUITY_GAP_MS) {
    return false;
  }
  const dist = Math.hypot(next.x - prev.x, next.y - prev.y, next.z - prev.z);
  return dist <= MAX_CONTINUITY_DISTANCE_M;
}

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
