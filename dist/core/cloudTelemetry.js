import { validateMapAssetUrl } from "./layers.js";
import { encryptTelemetryBatch, TelemetryCollector } from "./telemetry.js";
export const DEFAULT_FLUSH_INTERVAL_MS = 300000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
export const DEFAULT_FLUSH_THRESHOLD_COUNT = 1500;
export const DEFAULT_PUBLIC_KEY_CACHE_TTL_MS = 21600000;
const THRESHOLD_FLUSH_FAILURE_COOLDOWN_MS = 60000;
const MAX_RETRY_AFTER_COOLDOWN_MS = 900000;
const MAX_KEEPALIVE_BODY_BYTES = 60000;

export class CloudTelemetrySender {
  #endpointUrl;
  #publicKeyUrl;
  #flushIntervalMs;
  #flushThresholdCount;
  #publicKeyCacheTtlMs;
  #autoFlush;
  #requireEncryption;
  #collector;
  #fetchPubKeyFn;
  #postBatchFn;
  #hasCustomFetchPubKey;
  #hasCustomPostBatch;
  #onBufferChange;
  #onError;
  #enabled = false;
  #suspendedByPeer = false;
  #disposed = false;
  #generation = 0;
  #thresholdFlushCooldownUntilMs = 0;
  #cachedPubKey = null;
  #activeFlushPromise = null;
  #activeAbort = null;
  #timer = null;
  constructor(options = {}) {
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
      1000,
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
  get enabled() {
    return this.#enabled;
  }
  get suspendedByPeer() {
    return this.#suspendedByPeer;
  }
  get bufferedCount() {
    return this.#collector.bufferedCount;
  }
  setEnabled(enabled) {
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
  setSuspendedByPeer(suspended) {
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
  setValidBounds(bounds) {
    this.#collector.setValidBounds(bounds);
  }
  recordSample(sample) {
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
        this.flushWithStatus().then((res) => {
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
  async flushWithStatus(options = {}) {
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
    const isStale = () =>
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
  async #resolveFlushRecipientKey(safePubKeyUrl, signal, isStale) {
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
  async #executeFlushTask(params) {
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
      const status =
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
  async #deliverSerializedBatch(params) {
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
        this.#onError?.(postErr);
        return "rejected";
      }
      throw postErr;
    }
    return isStale() ? "stale" : "sent";
  }
  async flush() {
    const result = await this.flushWithStatus();
    return result.status === "sent";
  }
  dispose() {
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
  #emitBufferChange() {
    this.#onBufferChange?.(this.#collector.bufferedCount);
  }
  #resolveStaleFlushStatus() {
    if (this.#disposed) return "disposed";
    if (!this.#enabled) return "disabled";
    if (this.#suspendedByPeer) return "standby";
    return "disabled";
  }
  #resolveTargetUrl(rawUrl, allowEmptyForCustomFn, label) {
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
  #startTimer() {
    this.#stopTimer();
    this.#timer = setInterval(() => {
      this.flush();
    }, this.#flushIntervalMs);
  }
  #stopTimer() {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }
}
async function serializePendingTelemetryBatch(payload, recipientKey) {
  if (recipientKey) {
    const encrypted = await encryptTelemetryBatch(payload, recipientKey, {
      bucketDurationMs: payload.bucketDurationMs,
    });
    return JSON.stringify(encrypted);
  }
  const plain = {
    schemaVersion: 1,
    mode: "plain-v1",
    payload,
  };
  return JSON.stringify(plain);
}
function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validateHttpsUrl(rawUrl) {
  const safe = validateMapAssetUrl(rawUrl);
  if (!safe) return null;
  try {
    return new URL(safe).protocol === "https:" ? safe : null;
  } catch {
    return null;
  }
}
function extractValidRecipientKey(raw) {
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
  status;
  retryAfterMs;
  constructor(message, status, retryAfterMs) {
    super(message);
    this.name = "TelemetryHttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}
function parseRetryAfterHeaderMs(rawHeader) {
  if (!rawHeader) return;
  const trimmed = rawHeader.trim();
  if (!/^\d+$/.test(trimmed)) return;
  const sec = Number(trimmed);
  if (!Number.isFinite(sec) || sec <= 0) return;
  return Math.min(MAX_RETRY_AFTER_COOLDOWN_MS, sec * 1000);
}
function resolveFailureCooldownMs(err) {
  if (
    err &&
    typeof err === "object" &&
    "retryAfterMs" in err &&
    typeof err.retryAfterMs === "number"
  ) {
    const retryAfterMs = err.retryAfterMs;
    if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      return Math.max(THRESHOLD_FLUSH_FAILURE_COOLDOWN_MS, retryAfterMs);
    }
  }
  return THRESHOLD_FLUSH_FAILURE_COOLDOWN_MS;
}
function isPermanentClientRejection(err) {
  if (
    !err ||
    typeof err !== "object" ||
    !("status" in err) ||
    typeof err.status !== "number"
  ) {
    return false;
  }
  const status = err.status;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}
function createRequestTimeout(
  parentSignal,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
) {
  const controller = new AbortController();
  const onParentAbort = () => {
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
function hasOwnDangerousKey(record) {
  for (const key of Object.keys(record)) {
    if (DANGEROUS_JSON_KEYS.has(key)) return true;
  }
  return false;
}
async function defaultFetchPublicKey(url, parentSignal) {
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
    const data = await response.json();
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
      recipientKey: rawKey === null || rawKey === undefined ? null : rawKey,
    };
  } finally {
    timeout.dispose();
  }
}
async function defaultPostBatch(url, bodyJson, options) {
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
