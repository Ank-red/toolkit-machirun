/**
 * オプトイン式クラウドテレメトリ送信アダプタ（`./cloud.ts` から再エクスポート）
 *
 * `enabled === false`（既定）の間はサンプル記録も通信も一切行わず、 無効化・破棄時に定期タイマー停止と未送信バッファ破棄を即時実施する。
 * プレイヤー名・ワールド ID は保持・送信しない。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { validateMapAssetUrl } from "./layers.ts";
import { encryptTelemetryBatch, TelemetryCollector } from "./telemetry.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type { TelemetryCollectorOptions } from "./telemetry.ts";
import type {
  CloudTelemetryPublicKeyResponse,
  PlainTelemetryBatchV1,
  PositionSample,
  TelemetryBatchPayload,
  TelemetryPublicKeyConfig,
  WorldBounds3D,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 既定の定期フラッシュ間隔（ミリ秒 = 5 分） */
export const DEFAULT_FLUSH_INTERVAL_MS = 300_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/** 定期タイマーを待たず早期フラッシュを発火する既定未送信件数閾値 */
export const DEFAULT_FLUSH_THRESHOLD_COUNT = 1_500;

/** 公開鍵レスポンスの既定インメモリキャッシュ有効期間（ミリ秒 = 6 時間） */
export const DEFAULT_PUBLIC_KEY_CACHE_TTL_MS = 21_600_000;

/** 早期フラッシュ失敗時に連続リトライ嵐を抑止する既定クールダウン間隔（ミリ秒 = 60 秒） */
const THRESHOLD_FLUSH_FAILURE_COOLDOWN_MS = 60_000;
const MAX_RETRY_AFTER_COOLDOWN_MS = 900_000;

/** Chromium の `fetch(..., { keepalive: true })` 64 KiB 上限エラーを回避する本文上限バイト数 */
const MAX_KEEPALIVE_BODY_BYTES = 60_000;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** テレメトリ送信実行結果のステータス */
export type TelemetryFlushStatus =
  | "sent"
  | "disabled"
  | "standby"
  | "disposed"
  | "busy"
  | "empty"
  | "server-disabled"
  | "invalid-config"
  | "rejected"
  | "error";

/** `flushWithStatus()` の構造化実行結果 */
export interface TelemetryFlushResult {
  /** 実行ステータス */
  readonly status: TelemetryFlushStatus;
  /** 正常送信完了したバッチ数 */
  readonly sentBatches: number;
  /** 恒久 4xx 応答により隔離破棄したバッチ数 */
  readonly rejectedBatches: number;
  /** 失敗時のエラー詳細（成功・通常スキップ時は `undefined`） */
  readonly error?: unknown;
}

/** `postBatchFn` へ渡される任意送信オプション */
export interface TelemetryPostOptions {
  /** 無効化・タイムアウト中断シグナル */
  readonly signal?: AbortSignal;
  /** 終了時送信等で `fetch(..., { keepalive: true })` を有効化するか */
  readonly keepalive?: boolean;
}

/** `CloudTelemetrySender` の設定オプション（送信先 URL は外部注入） */
export interface CloudTelemetrySenderOptions {
  /** テレメトリ送信先 HTTPS URL（外部注入、`postBatchFn` 未指定時は必須） */
  readonly endpointUrl?: string;
  /** 公開鍵取得 HTTPS URL（外部注入、`fetchPubKeyFn` 未指定時は必須） */
  readonly publicKeyUrl?: string;
  /** 定期フラッシュ間隔（ミリ秒、既定 `300_000`） */
  readonly flushIntervalMs?: number;
  /** 定期タイマーを待たず早期自動送信を発火する未送信件数閾値（既定 `1_500`、`0` で無効） */
  readonly flushThresholdCount?: number;
  /** 受信側公開鍵のインメモリキャッシュ有効期間（ミリ秒、既定 `21_600_000`、`0` で無効） */
  readonly publicKeyCacheTtlMs?: number;
  /** 有効時に内部定期タイマーを自動起動するか（既定 `true`） */
  readonly autoFlush?: boolean;
  /** 公開鍵未取得時に平文 `plain-v1` フォールバックを禁止する Fail-Closed 制御（既定 `true`） */
  readonly requireEncryption?: boolean;
  /** 内部 `TelemetryCollector` へ渡す設定（`optedIn` / `onFlush` は送信器が管理） */
  readonly collectorOptions?: Omit<
    TelemetryCollectorOptions,
    "optedIn" | "onFlush"
  >;
  /** 公開鍵 API 取得関数の差し替え（テスト用、省略時は `fetch`） */
  readonly fetchPubKeyFn?: (
    url: string,
    signal?: AbortSignal,
  ) => Promise<CloudTelemetryPublicKeyResponse | null>;
  /** バッチ POST 送信関数の差し替え（テスト用、省略時は `fetch`） */
  readonly postBatchFn?: (
    url: string,
    bodyJson: string,
    options?: TelemetryPostOptions,
  ) => Promise<void>;
  /** バッファ件数変化時の通知コールバック（省略可） */
  readonly onBufferChange?: (bufferedCount: number) => void;
  /** 送信・設定検証エラー通知コールバック（省略可） */
  readonly onError?: (err: unknown) => void;
}

// ─── ⑤ 公開クラス ───────────────────────────────────────────

/**
 * オプトイン式クラウドテレメトリ送信クラス（既定無効・Fail-Closed）
 *
 * `enabled === false` の間はサンプル収集も通信も一切行わず、 `setEnabled(false)`
 * 時点で定期タイマー停止と未送信バッファ破棄を即時実施する。 プレイヤー名およびワールド ID は一切保持・送信しない。
 */
export class CloudTelemetrySender {
  readonly #endpointUrl: string | undefined;
  readonly #publicKeyUrl: string | undefined;
  readonly #flushIntervalMs: number;
  readonly #flushThresholdCount: number;
  readonly #publicKeyCacheTtlMs: number;
  readonly #autoFlush: boolean;
  readonly #requireEncryption: boolean;
  readonly #collector: TelemetryCollector;
  readonly #fetchPubKeyFn: (
    url: string,
    signal?: AbortSignal,
  ) => Promise<CloudTelemetryPublicKeyResponse | null>;
  readonly #postBatchFn: (
    url: string,
    bodyJson: string,
    options?: TelemetryPostOptions,
  ) => Promise<void>;
  readonly #hasCustomFetchPubKey: boolean;
  readonly #hasCustomPostBatch: boolean;
  readonly #onBufferChange: ((bufferedCount: number) => void) | undefined;
  readonly #onError: ((err: unknown) => void) | undefined;

  #enabled = false;
  #suspendedByPeer = false;
  #disposed = false;
  #generation = 0;
  #thresholdFlushCooldownUntilMs = 0;
  #cachedPubKey: {
    readonly url: string;
    readonly recipientKey: TelemetryPublicKeyConfig;
    readonly expiresAtMs: number;
  } | null = null;
  #activeFlushPromise: Promise<TelemetryFlushResult> | null = null;
  #activeAbort: AbortController | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: CloudTelemetrySenderOptions = {}) {
    this.#endpointUrl =
      typeof options.endpointUrl === "string" &&
      options.endpointUrl.trim().length > 0
        ? options.endpointUrl.trim()
        : undefined;
    this.#publicKeyUrl =
      typeof options.publicKeyUrl === "string" &&
      options.publicKeyUrl.trim().length > 0
        ? options.publicKeyUrl.trim()
        : undefined;
    this.#flushIntervalMs = Math.max(
      1_000,
      Math.floor(options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS),
    );
    const rawThreshold =
      options.flushThresholdCount ?? DEFAULT_FLUSH_THRESHOLD_COUNT;
    this.#flushThresholdCount =
      Number.isFinite(rawThreshold) && rawThreshold > 0
        ? Math.floor(rawThreshold)
        : 0;
    const rawCacheTtl =
      options.publicKeyCacheTtlMs ?? DEFAULT_PUBLIC_KEY_CACHE_TTL_MS;
    this.#publicKeyCacheTtlMs =
      Number.isFinite(rawCacheTtl) && rawCacheTtl > 0
        ? Math.floor(rawCacheTtl)
        : 0;
    this.#autoFlush = options.autoFlush !== false;
    this.#requireEncryption = options.requireEncryption !== false;
    this.#collector = new TelemetryCollector({
      ...options.collectorOptions,
      optedIn: false,
    });
    this.#hasCustomFetchPubKey = options.fetchPubKeyFn !== undefined;
    this.#hasCustomPostBatch = options.postBatchFn !== undefined;
    this.#fetchPubKeyFn = options.fetchPubKeyFn ?? defaultFetchPublicKey;
    this.#postBatchFn = options.postBatchFn ?? defaultPostBatch;
    this.#onBufferChange = options.onBufferChange;
    this.#onError = options.onError;
  }

  /** 現在のオプトイン送信有効状態 */
  get enabled(): boolean {
    return this.#enabled;
  }

  /** 他アプリが送信オーナーを担当中のため重複送信を自動休止しているか */
  get suspendedByPeer(): boolean {
    return this.#suspendedByPeer;
  }

  /** 未送信バッファに保持されているサンプル数 */
  get bufferedCount(): number {
    return this.#collector.bufferedCount;
  }

  /** 送信の有効／無効を切り替える。無効化時はタイマー停止とバッファ即時破棄を行う */
  setEnabled(enabled: boolean): void {
    if (this.#disposed) return;
    if (enabled === true) {
      if (this.#enabled) return;
      this.#enabled = true;
      this.#collector.setOptedIn(true);
      if (this.#autoFlush && !this.#suspendedByPeer) {
        this.#startTimer();
      }
      return;
    }
    this.#generation += 1;
    this.#enabled = false;
    this.#cachedPubKey = null;
    this.#activeAbort?.abort();
    this.#activeAbort = null;
    this.#activeFlushPromise = null;
    this.#stopTimer();
    this.#collector.setOptedIn(false);
    this.#collector.clear();
    this.#emitBufferChange();
  }

  /**
   * 他の同時起動アプリが送信オーナーである間の重複収集・送信休止状態を切り替える
   *
   * `true` 時はユーザーのオプトイン状態（`enabled`）を維持したまま未送信バッファをクリアして 記録と定期送信を休止し、`false`
   * に戻った時点で自動的に収集・送信を再開する。
   */
  setSuspendedByPeer(suspended: boolean): void {
    if (this.#disposed) return;
    const next = suspended === true;
    if (this.#suspendedByPeer === next) return;
    this.#suspendedByPeer = next;
    if (next) {
      this.#generation += 1;
      this.#activeAbort?.abort();
      this.#activeAbort = null;
      this.#activeFlushPromise = null;
      this.#stopTimer();
      this.#collector.clear();
      this.#emitBufferChange();
      return;
    }
    if (this.#enabled && this.#autoFlush) {
      this.#startTimer();
    }
  }

  /** 記録許可 3D ワールド空間境界を動的に更新する */
  setValidBounds(bounds: WorldBounds3D | null): void {
    this.#collector.setValidBounds(bounds);
  }

  /** 位置サンプルを記録する。無効時または他アプリ送信待機時は完全 No-Op として `false` を返す */
  recordSample(sample: PositionSample): boolean {
    if (!this.#enabled || this.#suspendedByPeer || this.#disposed) {
      return false;
    }
    const recorded = this.#collector.recordSample(sample);
    if (recorded) {
      this.#emitBufferChange();
      if (
        this.#autoFlush &&
        this.#flushThresholdCount > 0 &&
        this.#collector.bufferedCount >= this.#flushThresholdCount &&
        this.#activeFlushPromise === null &&
        Date.now() >= this.#thresholdFlushCooldownUntilMs
      ) {
        void this.flushWithStatus().then((res) => {
          if (res.status === "sent") {
            this.#thresholdFlushCooldownUntilMs = 0;
          } else if (
            res.status === "error" ||
            res.status === "server-disabled" ||
            res.status === "invalid-config"
          ) {
            this.#thresholdFlushCooldownUntilMs =
              Date.now() + resolveFailureCooldownMs(res.error);
          }
        });
      }
    }
    return recorded;
  }

  /**
   * 未送信バッファを理由付き結果で非破壊送信する
   *
   * 無効化・待機遷移・破棄で世代番号が進んだ進行中リクエストの送信および `commitBatch` は即座に中断する。 恒久的な HTTP
   * 4xx（`408` / `429` を除く）は毒バッチとして隔離破棄し、後続詰まりを防ぐ。
   */
  async flushWithStatus(
    options: {
      readonly keepalive?: boolean;
    } = {},
  ): Promise<TelemetryFlushResult> {
    if (this.#disposed) {
      return { status: "disposed", sentBatches: 0, rejectedBatches: 0 };
    }
    if (!this.#enabled) {
      return { status: "disabled", sentBatches: 0, rejectedBatches: 0 };
    }
    if (this.#suspendedByPeer) {
      return { status: "standby", sentBatches: 0, rejectedBatches: 0 };
    }
    if (this.#activeFlushPromise !== null) {
      return { status: "busy", sentBatches: 0, rejectedBatches: 0 };
    }
    if (this.#collector.bufferedCount === 0) {
      return { status: "empty", sentBatches: 0, rejectedBatches: 0 };
    }

    const safeEndpoint = this.#resolveTargetUrl(
      this.#endpointUrl,
      this.#hasCustomPostBatch,
      "テレメトリ送信先 endpointUrl",
    );
    if (safeEndpoint === null) {
      return { status: "invalid-config", sentBatches: 0, rejectedBatches: 0 };
    }

    const safePubKeyUrl = this.#resolveTargetUrl(
      this.#publicKeyUrl,
      this.#hasCustomFetchPubKey,
      "公開鍵取得先 publicKeyUrl",
    );
    if (safePubKeyUrl === null) {
      return { status: "invalid-config", sentBatches: 0, rejectedBatches: 0 };
    }

    const gen = this.#generation;
    const abortController = new AbortController();
    this.#activeAbort = abortController;
    const isStale = (): boolean =>
      this.#disposed ||
      !this.#enabled ||
      this.#suspendedByPeer ||
      gen !== this.#generation;

    const task = this.#executeFlushTask({
      safeEndpoint,
      safePubKeyUrl,
      abortController,
      keepalive: options.keepalive === true,
      isStale,
    });

    this.#activeFlushPromise = task;
    return task;
  }

  async #resolveFlushRecipientKey(
    safePubKeyUrl: string,
    signal: AbortSignal,
    isStale: () => boolean,
  ): Promise<
    | { readonly state: "stale" }
    | { readonly state: "server-disabled" }
    | {
        readonly state: "ready";
        readonly recipientKey: TelemetryPublicKeyConfig | null;
      }
  > {
    const nowMs = Date.now();
    if (
      this.#publicKeyCacheTtlMs > 0 &&
      this.#cachedPubKey !== null &&
      this.#cachedPubKey.url === safePubKeyUrl &&
      nowMs < this.#cachedPubKey.expiresAtMs
    ) {
      return { state: "ready", recipientKey: this.#cachedPubKey.recipientKey };
    }
    const keyResponse = await this.#fetchPubKeyFn(safePubKeyUrl, signal);
    if (isStale()) return { state: "stale" };
    if (!keyResponse) {
      throw new Error("テレメトリ公開鍵レスポンスを取得できませんでした。");
    }
    if (keyResponse.enabled === false) {
      this.#cachedPubKey = null;
      return { state: "server-disabled" };
    }
    const recipientKey = extractValidRecipientKey(keyResponse.recipientKey);
    if (
      keyResponse.recipientKey !== null &&
      keyResponse.recipientKey !== undefined &&
      !recipientKey
    ) {
      throw new Error("テレメトリ受信側公開鍵の形式が不正です。");
    }
    if (!recipientKey && this.#requireEncryption) {
      throw new Error(
        "テレメトリ暗号化用の公開鍵を取得できないため、平文送信を行わずバッファに保持しました。",
      );
    }
    if (recipientKey && this.#publicKeyCacheTtlMs > 0) {
      this.#cachedPubKey = {
        url: safePubKeyUrl,
        recipientKey,
        expiresAtMs: Date.now() + this.#publicKeyCacheTtlMs,
      };
    }
    return { state: "ready", recipientKey };
  }

  async #executeFlushTask(params: {
    readonly safeEndpoint: string;
    readonly safePubKeyUrl: string;
    readonly abortController: AbortController;
    readonly keepalive: boolean;
    readonly isStale: () => boolean;
  }): Promise<TelemetryFlushResult> {
    const { safeEndpoint, safePubKeyUrl, abortController, keepalive, isStale } =
      params;
    let sentBatches = 0;
    let rejectedBatches = 0;
    try {
      const batches = this.#collector.peekPendingBatches();
      if (batches.length === 0) {
        return { status: "empty", sentBatches: 0, rejectedBatches: 0 };
      }

      const keyResult = await this.#resolveFlushRecipientKey(
        safePubKeyUrl,
        abortController.signal,
        isStale,
      );
      if (keyResult.state === "stale") {
        return {
          status: this.#resolveStaleFlushStatus(),
          sentBatches,
          rejectedBatches,
        };
      }
      if (keyResult.state === "server-disabled") {
        return { status: "server-disabled", sentBatches, rejectedBatches };
      }

      for (const batch of batches) {
        if (isStale()) {
          return {
            status: this.#resolveStaleFlushStatus(),
            sentBatches,
            rejectedBatches,
          };
        }
        const bodyJson = await serializePendingTelemetryBatch(
          batch.payload,
          keyResult.recipientKey,
        );
        if (isStale()) {
          return {
            status: this.#resolveStaleFlushStatus(),
            sentBatches,
            rejectedBatches,
          };
        }
        const outcome = await this.#deliverSerializedBatch({
          safeEndpoint,
          bodyJson,
          signal: abortController.signal,
          keepalive,
          isStale,
        });
        if (outcome === "stale") {
          return {
            status: this.#resolveStaleFlushStatus(),
            sentBatches,
            rejectedBatches,
          };
        }
        this.#collector.commitBatch(batch.consumedCount, batch.lastSeq);
        this.#emitBufferChange();
        if (outcome === "rejected") {
          rejectedBatches += 1;
        } else {
          sentBatches += 1;
        }
      }
      const status: TelemetryFlushStatus =
        sentBatches === 0 && rejectedBatches > 0 ? "rejected" : "sent";
      return { status, sentBatches, rejectedBatches };
    } catch (err) {
      if (isStale()) {
        return {
          status: this.#resolveStaleFlushStatus(),
          sentBatches,
          rejectedBatches,
        };
      }
      this.#onError?.(err);
      return { status: "error", sentBatches, rejectedBatches, error: err };
    } finally {
      if (this.#activeAbort === abortController) {
        this.#activeAbort = null;
        this.#activeFlushPromise = null;
      }
    }
  }

  async #deliverSerializedBatch(params: {
    readonly safeEndpoint: string;
    readonly bodyJson: string;
    readonly signal: AbortSignal;
    readonly keepalive: boolean;
    readonly isStale: () => boolean;
  }): Promise<"sent" | "rejected" | "stale"> {
    const { safeEndpoint, bodyJson, signal, keepalive, isStale } = params;
    const canUseKeepalive =
      keepalive &&
      new TextEncoder().encode(bodyJson).byteLength <= MAX_KEEPALIVE_BODY_BYTES;
    try {
      await this.#postBatchFn(safeEndpoint, bodyJson, {
        signal,
        ...(canUseKeepalive ? { keepalive: true } : {}),
      });
    } catch (postErr) {
      if (isStale()) return "stale";
      if (isPermanentClientRejection(postErr)) {
        // 400 / 413 等の恒久 4xx 毒バッチは破棄して後続キューの詰まりを防ぐ
        this.#onError?.(postErr);
        return "rejected";
      }
      throw postErr;
    }
    return isStale() ? "stale" : "sent";
  }

  /** 未送信バッファを送信する互換 API（1 件以上送信完了時 `true`） */
  async flush(): Promise<boolean> {
    const result = await this.flushWithStatus();
    return result.status === "sent";
  }

  /** 定期タイマーを解除し、未送信バッファを即時破棄して送信器を終了する */
  dispose(): void {
    this.#generation += 1;
    this.#enabled = false;
    this.#disposed = true;
    this.#cachedPubKey = null;
    this.#activeAbort?.abort();
    this.#activeAbort = null;
    this.#activeFlushPromise = null;
    this.#stopTimer();
    this.#collector.setOptedIn(false);
    this.#collector.clear();
    this.#emitBufferChange();
  }

  #emitBufferChange(): void {
    this.#onBufferChange?.(this.#collector.bufferedCount);
  }

  #resolveStaleFlushStatus(): TelemetryFlushStatus {
    if (this.#disposed) return "disposed";
    if (!this.#enabled) return "disabled";
    if (this.#suspendedByPeer) return "standby";
    return "disabled";
  }

  #resolveTargetUrl(
    rawUrl: string | undefined,
    allowEmptyForCustomFn: boolean,
    label: string,
  ): string | null {
    if (rawUrl === undefined) {
      if (allowEmptyForCustomFn) return "";
      this.#onError?.(new Error(`${label} が指定されていません。`));
      return null;
    }
    const safe = validateHttpsUrl(rawUrl);
    if (!safe) {
      this.#onError?.(
        new Error(`${label} は有効な https: である必要があります。`),
      );
      return null;
    }
    return safe;
  }

  #startTimer(): void {
    this.#stopTimer();
    this.#timer = setInterval(() => {
      void this.flush();
    }, this.#flushIntervalMs);
  }

  #stopTimer(): void {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

async function serializePendingTelemetryBatch(
  payload: TelemetryBatchPayload,
  recipientKey: TelemetryPublicKeyConfig | null,
): Promise<string> {
  if (recipientKey) {
    const encrypted = await encryptTelemetryBatch(payload, recipientKey, {
      bucketDurationMs: payload.bucketDurationMs,
    });
    return JSON.stringify(encrypted);
  }
  const plain: PlainTelemetryBatchV1 = {
    schemaVersion: 1,
    mode: "plain-v1",
    payload,
  };
  return JSON.stringify(plain);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateHttpsUrl(rawUrl: string): string | null {
  const safe = validateMapAssetUrl(rawUrl);
  if (!safe) return null;
  try {
    return new URL(safe).protocol === "https:" ? safe : null;
  } catch {
    return null;
  }
}

function extractValidRecipientKey(
  raw: TelemetryPublicKeyConfig | null | undefined,
): TelemetryPublicKeyConfig | null {
  if (
    !raw ||
    typeof raw.keyId !== "string" ||
    raw.keyId.trim().length === 0 ||
    typeof raw.publicKeyBase64Url !== "string" ||
    raw.publicKeyBase64Url.trim().length === 0
  ) {
    return null;
  }
  return raw;
}

class TelemetryHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | undefined;

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.name = "TelemetryHttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterHeaderMs(rawHeader: string | null): number | undefined {
  if (!rawHeader) return undefined;
  const trimmed = rawHeader.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const sec = Number(trimmed);
  if (!Number.isFinite(sec) || sec <= 0) return undefined;
  return Math.min(MAX_RETRY_AFTER_COOLDOWN_MS, sec * 1_000);
}

function resolveFailureCooldownMs(err: unknown): number {
  if (
    err &&
    typeof err === "object" &&
    "retryAfterMs" in err &&
    typeof (err as { retryAfterMs?: unknown }).retryAfterMs === "number"
  ) {
    const retryAfterMs = (err as { retryAfterMs: number }).retryAfterMs;
    if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      return Math.max(THRESHOLD_FLUSH_FAILURE_COOLDOWN_MS, retryAfterMs);
    }
  }
  return THRESHOLD_FLUSH_FAILURE_COOLDOWN_MS;
}

function isPermanentClientRejection(err: unknown): boolean {
  if (
    !err ||
    typeof err !== "object" ||
    !("status" in err) ||
    typeof (err as { status?: unknown }).status !== "number"
  ) {
    return false;
  }
  const status = (err as { status: number }).status;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function createRequestTimeout(
  parentSignal?: AbortSignal,
  timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS,
): {
  signal: AbortSignal;
  dispose: () => void;
} {
  const controller = new AbortController();
  const onParentAbort = (): void => {
    controller.abort(parentSignal?.reason);
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    controller.abort(
      new Error(`テレメトリ通信がタイムアウトしました (${timeoutMs}ms)`),
    );
  }, timeoutMs);
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

const DANGEROUS_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasOwnDangerousKey(record: Record<string, unknown>): boolean {
  for (const key of Object.keys(record)) {
    if (DANGEROUS_JSON_KEYS.has(key)) return true;
  }
  return false;
}

async function defaultFetchPublicKey(
  url: string,
  parentSignal?: AbortSignal,
): Promise<CloudTelemetryPublicKeyResponse> {
  const timeout = createRequestTimeout(parentSignal);
  try {
    const response = await globalThis.fetch(url, { signal: timeout.signal });
    if (!response.ok) {
      throw new TelemetryHttpError(
        `テレメトリ公開鍵の取得に失敗しました (${response.status})`,
        response.status,
        parseRetryAfterHeaderMs(response.headers.get("retry-after")),
      );
    }
    const data = (await response.json()) as unknown;
    if (
      !isPlainRecord(data) ||
      hasOwnDangerousKey(data) ||
      typeof data["enabled"] !== "boolean"
    ) {
      throw new Error("テレメトリ公開鍵レスポンスの形式が不正です。");
    }
    const rawKey = data["recipientKey"];
    if (
      rawKey !== null &&
      rawKey !== undefined &&
      (!isPlainRecord(rawKey) || hasOwnDangerousKey(rawKey))
    ) {
      throw new Error("テレメトリ受信側公開鍵の形式が不正です。");
    }
    return {
      enabled: data["enabled"],
      recipientKey:
        rawKey === null || rawKey === undefined
          ? null
          : (rawKey as unknown as TelemetryPublicKeyConfig),
    };
  } finally {
    timeout.dispose();
  }
}

async function defaultPostBatch(
  url: string,
  bodyJson: string,
  options?: TelemetryPostOptions,
): Promise<void> {
  const timeout = createRequestTimeout(options?.signal);
  try {
    const response = await globalThis.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bodyJson,
      signal: timeout.signal,
      ...(options?.keepalive ? { keepalive: true } : {}),
    });
    if (!response.ok) {
      throw new TelemetryHttpError(
        `テレメトリ送信に失敗しました (${response.status})`,
        response.status,
        parseRetryAfterHeaderMs(response.headers.get("retry-after")),
      );
    }
  } finally {
    timeout.dispose();
  }
}
