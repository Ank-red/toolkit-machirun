/**
 * オプトイン式・WebCrypto E2EE テレメトリ収集／暗号化モジュール
 *
 * 設計方針:
 *
 * - **Fail-Closed**: 既定 `optedIn = false`。未同意時は `recordSample()` も `flush()` も完全
 *   No-Op。
 * - **最小収集**: プレイヤー名・ワールド ID を保持せず、揮発ランダムセッション ID と丸め時刻のみ保持。
 * - **WebCrypto 標準のみ**: Ephemeral ECDH P-256 → HKDF-SHA256 → AES-256-GCM で封筒化する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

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
} from "./telemetryCrypto.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type { BufferedTelemetrySample } from "./telemetryCrypto.ts";
import type {
  EncryptedTelemetryEnvelope,
  PositionSample,
  TelemetryBatchPayload,
  TelemetryBatchSample,
  TelemetryPublicKeyConfig,
  WorldBounds3D,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

export { TELEMETRY_HKDF_INFO };

/** 暗号方式識別子 */
export const TELEMETRY_ALGORITHM = "ECDH-P256-HKDF-SHA256-AES-256-GCM" as const;

/** AES-GCM AAD プレフィックス */
export const TELEMETRY_AAD_PREFIX = "ankred-telemetry:v1:";

/** 既定の時刻丸めバケット幅（ミリ秒 = 5 分） */
export const DEFAULT_BUCKET_DURATION_MS = 300_000;

/** 既定のオフセット丸め粒度（ミリ秒 = 0.1 秒） */
export const DEFAULT_SAMPLE_TIME_STEP_MS = 100;

/** 既定の車両・直線時の最大移動距離間引き（メートル） */
export const DEFAULT_MIN_DISTANCE_M = 3.5;

/** 既定の徒歩時の最大移動距離間引き（メートル） */
export const DEFAULT_FOOT_MIN_DISTANCE_M = 2.0;

/** 適応型サンプリングで屈曲・方位・段差点を採用する最小ステップ距離（メートル） */
export const DEFAULT_ADAPTIVE_MIN_STEP_M = 0.5;

/** オンライン 3D 弦誤差トリガーの既定横ズレ閾値（メートル） */
export const DEFAULT_MAX_CROSS_TRACK_ERROR_M = 0.2;

/** 進行方位変化トリガーの既定角度差閾値（度） */
export const DEFAULT_MIN_HEADING_CHANGE_DEG = 7;

/** 鉛直段差トリガーの既定高度差閾値（メートル） */
export const DEFAULT_MIN_ELEVATION_DELTA_M = 0.25;

/** 徒歩滞留クラスタ記録の既定最小時間間隔（ミリ秒） */
export const DEFAULT_FOOT_DWELL_INTERVAL_MS = 3_000;

/** 徒歩滞留クラスタあたりの最大記録点数 */
export const DEFAULT_FOOT_DWELL_MAX_SAMPLES = 3;

/** 徒歩滞留クラスタとみなす水平半径（メートル） */
export const DEFAULT_FOOT_DWELL_RADIUS_M = 2.5;

/** 既定の座標丸め小数桁数（`2` = 0.01m / 1cm 単位） */
export const DEFAULT_COORD_PRECISION_DECIMALS = 2;

/** 既定のメモリバッファ最大件数（長時間オフライン走行保護） */
export const DEFAULT_MAX_BUFFER_SIZE = 60_000;

/** 1 送信バッチあたりの既定最大実サンプル件数（HTTP 413 毒バッチ破棄防止） */
export const DEFAULT_MAX_SAMPLES_PER_BATCH = 1_500;

const MAX_SKIPPED_TRAIL_SIZE = 32;
const MIN_SKIPPED_TRAIL_STEP_M = 0.15;
const MIN_HEADING_TRIGGER_HORIZ_M = 0.8;
const MIN_ELEVATION_TRIGGER_HORIZ_M = 0.4;
const MIN_ELEVATION_TRIGGER_3D_M = 0.35;
const MIN_MOVE_DIR_HORIZ_M = 0.4;
const MAX_ADAPTIVE_TELEPORT_M = 45;
const RAD_TO_DEG = 180 / Math.PI;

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
  /** 記録対象とするベース最大移動距離（メートル、既定 `3.5`） */
  readonly minDistanceM?: number;
  /** 徒歩（`motionHint === "foot"`）時の最大移動距離（メートル、既定 `2.0`） */
  readonly footMinDistanceM?: number;
  /** 曲率・方位・鉛直段差・モード遷移・徒歩滞留の適応型サンプリングを有効化するか（既定 `true`） */
  readonly adaptiveSampling?: boolean;
  /** 適応型イベント記録を許可する最小ステップ距離（メートル、既定 `0.5`） */
  readonly adaptiveMinStepM?: number;
  /** オンライン 3D 弦横ズレの許容上限（メートル、既定 `0.2`、`0` で無効） */
  readonly maxCrossTrackErrorM?: number;
  /** 進行方位変化トリガーの最小角差（度、既定 `7`、`0` で無効） */
  readonly minHeadingChangeDeg?: number;
  /** 鉛直段差トリガーの最小高度差（メートル、既定 `0.25`、`0` で無効） */
  readonly minElevationDeltaM?: number;
  /** 徒歩滞留時の記録間隔（ミリ秒、既定 `3_000`、`0` で無効） */
  readonly footDwellIntervalMs?: number;
  /** 徒歩滞留クラスタあたりの最大記録点数（既定 `3`、`1` 以下で無効） */
  readonly footDwellMaxSamples?: number;
  /** 徒歩滞留クラスタとみなす水平半径（メートル、既定 `2.5`） */
  readonly footDwellRadiusM?: number;
  /** 時刻バケット幅（ミリ秒、既定 `300_000`） */
  readonly bucketDurationMs?: number;
  /** バケット内オフセットの丸め粒度（ミリ秒、既定 `100`） */
  readonly sampleTimeStepMs?: number;
  /** 座標の丸め小数桁数（既定 `2` = 0.01m 単位） */
  readonly coordPrecisionDecimals?: number;
  /** メモリバッファ上限件数（既定 `60_000`） */
  readonly maxBufferSize?: number;
  /** 1 バッチあたりの最大実サンプル件数（既定 `1_500`） */
  readonly maxSamplesPerBatch?: number;
  /** 記録を許可する 3D ワールド空間境界（省略時は制限なし、`worldId` は保持しない） */
  readonly validBounds?: WorldBounds3D | null;
  /** `true` のとき `validBounds` 未設定中は記録を Fail-Closed で抑止する（既定 `false`） */
  readonly requireValidBounds?: boolean;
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
 * プレイヤー名やワールド ID を保持せず、最小移動距離で間引いた位置サンプルのみを 時刻丸め・揮発セッション ID
 * 付きでバッファリングし、`flush()` 時に E2EE 封筒化する。
 */
export class TelemetryCollector {
  #optedIn: boolean;
  #recipientKey: TelemetryPublicKeyConfig | undefined;
  readonly #minDistanceM: number;
  readonly #footMinDistanceM: number;
  readonly #adaptiveSampling: boolean;
  readonly #adaptiveMinStepM: number;
  readonly #maxCrossTrackErrorM: number;
  readonly #minHeadingChangeDeg: number;
  readonly #minElevationDeltaM: number;
  readonly #footDwellIntervalMs: number;
  readonly #footDwellMaxSamples: number;
  readonly #footDwellRadiusM: number;
  readonly #bucketDurationMs: number;
  readonly #sampleTimeStepMs: number;
  readonly #coordFactor: number;
  readonly #maxBufferSize: number;
  readonly #maxSamplesPerBatch: number;
  readonly #requireValidBounds: boolean;
  readonly #onFlush: TelemetryCollectorOptions["onFlush"];

  #validBounds: WorldBounds3D | null;
  #sessionId: string | null = null;
  #nextSeq = 1;
  #lastRecorded: BufferedTelemetrySample | null = null;
  #lastCommittedSample: BufferedTelemetrySample | null = null;
  #lastObservedTimestampMs = Number.NEGATIVE_INFINITY;
  #skippedTrail: CandidateTelemetrySample[] = [];
  #lastMoveDir: { readonly ux: number; readonly uz: number } | null = null;
  #dwellAnchor: { readonly x: number; readonly z: number } | null = null;
  #dwellCountInCluster = 0;
  #buffer: BufferedTelemetrySample[] = [];

  constructor(options: TelemetryCollectorOptions = {}) {
    // 既定は必ず false（Fail-Closed）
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
      1_000,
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

  /** 現在のオプトイン同意状態 */
  get optedIn(): boolean {
    return this.#optedIn;
  }

  /** バッファ内の未送信サンプル数 */
  get bufferedCount(): number {
    return this.#buffer.length;
  }

  /** 同意状態を切り替える。`false` に戻した時点で未送信バッファとセッション ID を即破棄する */
  setOptedIn(enabled: boolean): void {
    this.#optedIn = enabled === true;
    if (!this.#optedIn) {
      this.clear();
    }
  }

  /** 受信側公開鍵設定を更新する */
  setRecipientKey(key: TelemetryPublicKeyConfig | undefined): void {
    this.#recipientKey = key;
  }

  /** 記録許可 3D 空間境界を動的に更新する（境界変更時は連続アンカーを切断する） */
  setValidBounds(bounds: WorldBounds3D | null): void {
    this.#validBounds = normalizeWorldBounds3D(bounds);
    this.#resetContinuousAnchor();
  }

  #resetContinuousAnchor(): void {
    this.#lastRecorded = null;
    this.#lastCommittedSample = null;
    this.#skippedTrail = [];
    this.#lastMoveDir = null;
    this.#dwellAnchor = null;
    this.#dwellCountInCluster = 0;
  }

  #checkSampleWithinConfiguredBounds(sample: PositionSample): boolean {
    if (this.#requireValidBounds && !this.#validBounds) {
      this.#resetContinuousAnchor();
      return false;
    }
    if (
      this.#validBounds &&
      !isWithinWorldBounds3D(sample.x, sample.y, sample.z, this.#validBounds)
    ) {
      // 範囲外滞在の前後を同一連続線分として繋がないようアンカーを切断
      this.#resetContinuousAnchor();
      return false;
    }
    return true;
  }

  /**
   * 位置サンプルを記録する。未同意・境界外時は記録せず `false` を返す
   *
   * 適応型サンプリング有効時は、直進時の間引きを維持しつつ、 曲率（3D
   * 弦横ズレ）・進行方位変化・鉛直段差・移動モード遷移・徒歩滞留の各変化点を高密度記録する。
   *
   * @param sample 記録候補の位置サンプル
   * @returns バッファへ 1 件以上採用された場合 `true`、未同意・境界外・間引き時 `false`
   */
  recordSample(sample: PositionSample): boolean {
    if (!this.#optedIn || !hasFiniteSampleCoords(sample)) {
      return false;
    }
    if (!this.#checkSampleWithinConfiguredBounds(sample)) {
      return false;
    }

    // 時刻の微小逆行時は直前観測時刻へ単調非減少クランプする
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

  #tryCommitCrossTrackPivot(candidate: CandidateTelemetrySample): boolean {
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

  #shouldCommitCandidate(
    prev: BufferedTelemetrySample,
    candidate: CandidateTelemetrySample,
  ): boolean {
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

  #isFootDwellCommitDue(
    prev: BufferedTelemetrySample,
    candidate: CandidateTelemetrySample,
  ): boolean {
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

  #commitCandidate(candidate: CandidateTelemetrySample): void {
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

    const entry: BufferedTelemetrySample = {
      seq: this.#nextSeq++,
      ...candidate,
    };
    if (this.#buffer.length >= this.#maxBufferSize) {
      this.#buffer.shift();
    }
    this.#buffer.push(entry);
    this.#lastRecorded = entry;
  }

  #updateFootDwellState(candidate: CandidateTelemetrySample): void {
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

  #appendSkippedCandidate(candidate: CandidateTelemetrySample): void {
    const tail = this.#skippedTrail[this.#skippedTrail.length - 1];
    if (tail && distance3D(tail, candidate) < MIN_SKIPPED_TRAIL_STEP_M) {
      return;
    }
    if (this.#skippedTrail.length >= MAX_SKIPPED_TRAIL_SIZE) {
      this.#skippedTrail.shift();
    }
    this.#skippedTrail.push(candidate);
  }

  /**
   * 内部バッファを `bucketDurationMs` 境界ごとの送信待ちバッチ列として非破壊取得する
   *
   * 各バッチは `0 <= offsetMs < bucketDurationMs` を厳密に満たし、 `bucketStartMs`
   * はそのバケットの実サンプルから算出される。 直前バケット（または送信確定済み最終サンプル）から連続走行している場合は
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
        endIdx - startIdx < this.#maxSamplesPerBatch &&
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
   * `upToSeq` 指定時は `seq <= upToSeq` のサンプルのみ削除し、非同期送信中の `shift()`
   * 競合による未送信サンプルの誤削除を防ぐ。
   *
   * @param consumedCount `peekPendingBatches()` が返した
   *   `consumedCount`（アンカー複製分を除く）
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
   * 未同意・バッファ空の場合は完全 No-Op として `null` を返す。 消費後の最終実サンプルは境界アンカー連続性のため記憶される。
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
   * `onFlush` が失敗・例外送出したバッチ以降はバッファから削除せず次回リトライに保持する。 未同意・バッファ空・公開鍵未設定の場合は完全
   * No-Op として `null` を返す。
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

  /** バッファ・前回座標・確定済み境界アンカー・揮発セッション ID を即時破棄する */
  clear(): void {
    this.#buffer = [];
    this.#sessionId = null;
    this.#lastObservedTimestampMs = Number.NEGATIVE_INFINITY;
    this.#resetContinuousAnchor();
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

  #roundCoord(value: number): number {
    return Math.round(value * this.#coordFactor) / this.#coordFactor;
  }
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

type CandidateTelemetrySample = Omit<BufferedTelemetrySample, "seq">;

interface Point3DLike {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function hasFiniteSampleCoords(sample: PositionSample): boolean {
  return (
    Number.isFinite(sample.timestampMs) &&
    Number.isFinite(sample.x) &&
    Number.isFinite(sample.y) &&
    Number.isFinite(sample.z)
  );
}

function buildCandidateTelemetrySample(
  timestampMs: number,
  sample: PositionSample,
): CandidateTelemetrySample {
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

function distance3D(a: Point3DLike, b: Point3DLike): number {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}

function pointToSegmentDistance3D(
  p: Point3DLike,
  a: Point3DLike,
  b: Point3DLike,
): number {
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

function findMaxCrossTrackPivot(
  start: Point3DLike,
  end: Point3DLike,
  trail: readonly CandidateTelemetrySample[],
): {
  readonly index: number;
  readonly sample: CandidateTelemetrySample;
  readonly deviationM: number;
} | null {
  let bestIdx = -1;
  let bestDist = -1;
  for (let i = 0; i < trail.length; i += 1) {
    const pt = trail[i]!;
    const dev = pointToSegmentDistance3D(pt, start, end);
    if (dev > bestDist) {
      bestDist = dev;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return null;
  return {
    index: bestIdx,
    sample: trail[bestIdx]!,
    deviationM: bestDist,
  };
}

function computeDirectionDeltaDeg(
  prevDir: { readonly ux: number; readonly uz: number },
  ux: number,
  uz: number,
): number {
  const dot = Math.max(-1, Math.min(1, prevDir.ux * ux + prevDir.uz * uz));
  return Math.acos(dot) * RAD_TO_DEG;
}
