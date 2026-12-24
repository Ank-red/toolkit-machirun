import { validateMapAssetUrl } from "./layers.js";
import { encryptTelemetryBatch, TelemetryCollector } from "./telemetry.js";
const DEFAULT_FLUSH_INTERVAL_MS = 60000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15000;

export class CloudTelemetrySender {
  #endpointUrl;
  #publicKeyUrl;
  #flushIntervalMs;
  #requireEncryption;
  #collector;
  #fetchPubKeyFn;
  #postBatchFn;
  #hasCustomFetchPubKey;
  #hasCustomPostBatch;
  #onError;
  #enabled = false;
  #disposed = false;
  #flushing = false;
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
    this.#requireEncryption = options.requireEncryption !== false;
    this.#collector = new TelemetryCollector({
      ...options.collectorOptions,
      optedIn: false,
    });
    this.#hasCustomFetchPubKey = options.fetchPubKeyFn !== undefined;
    this.#hasCustomPostBatch = options.postBatchFn !== undefined;
    this.#fetchPubKeyFn = options.fetchPubKeyFn ?? defaultFetchPublicKey;
    this.#postBatchFn = options.postBatchFn ?? defaultPostBatch;
    this.#onError = options.onError;
  }
  get enabled() {
    return this.#enabled;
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
      this.#startTimer();
      return;
    }
    this.#enabled = false;
    this.#stopTimer();
    this.#collector.setOptedIn(false);
    this.#collector.clear();
  }
  setValidBounds(bounds) {
    this.#collector.setValidBounds(bounds);
  }
  recordSample(sample) {
    if (!this.#enabled || this.#disposed) {
      return false;
    }
    return this.#collector.recordSample(sample);
  }
  async flush() {
    if (
      !this.#enabled ||
      this.#disposed ||
      this.#flushing ||
      this.#collector.bufferedCount === 0
    ) {
      return false;
    }
    const safeEndpoint = this.#resolveTargetUrl(
      this.#endpointUrl,
      this.#hasCustomPostBatch,
      "テレメトリ送信先 endpointUrl",
    );
    if (safeEndpoint === null) return false;
    const safePubKeyUrl = this.#resolveTargetUrl(
      this.#publicKeyUrl,
      this.#hasCustomFetchPubKey,
      "公開鍵取得先 publicKeyUrl",
    );
    if (safePubKeyUrl === null) return false;
    this.#flushing = true;
    try {
      const batches = this.#collector.peekPendingBatches();
      if (batches.length === 0) return false;
      const keyResponse = await this.#fetchPubKeyFn(safePubKeyUrl);
      if (!this.#enabled || this.#disposed) return false;
      if (!keyResponse) {
        throw new Error("テレメトリ公開鍵レスポンスを取得できませんでした。");
      }
      if (keyResponse.enabled === false) return false;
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
      for (const batch of batches) {
        if (!this.#enabled || this.#disposed) return false;
        const bodyJson = recipientKey
          ? JSON.stringify(
              await encryptTelemetryBatch(batch.payload, recipientKey, {
                bucketDurationMs: batch.payload.bucketDurationMs,
              }),
            )
          : JSON.stringify({
              schemaVersion: 1,
              mode: "plain-v1",
              payload: batch.payload,
            });
        if (!this.#enabled || this.#disposed) return false;
        await this.#postBatchFn(safeEndpoint, bodyJson);
        if (!this.#enabled || this.#disposed) return false;
        this.#collector.commitBatch(batch.consumedCount);
      }
      return true;
    } catch (err) {
      this.#onError?.(err);
      return false;
    } finally {
      this.#flushing = false;
    }
  }
  dispose() {
    this.#enabled = false;
    this.#disposed = true;
    this.#stopTimer();
    this.#collector.setOptedIn(false);
    this.#collector.clear();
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
function createRequestTimeout(timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(
      new Error(`テレメトリ通信がタイムアウトしました (${timeoutMs}ms)`),
    );
  }, timeoutMs);
  return {
    signal: controller.signal,
    dispose: () => clearTimeout(timer),
  };
}
async function defaultFetchPublicKey(url) {
  const timeout = createRequestTimeout();
  try {
    const response = await globalThis.fetch(url, { signal: timeout.signal });
    if (!response.ok) {
      throw new Error(
        `テレメトリ公開鍵の取得に失敗しました (${response.status})`,
      );
    }
    const data = await response.json();
    if (!isPlainRecord(data) || typeof data.enabled !== "boolean") {
      throw new Error("テレメトリ公開鍵レスポンスの形式が不正です。");
    }
    let key = null;
    if (data.recipientKey !== null && data.recipientKey !== undefined) {
      key = isPlainRecord(data.recipientKey)
        ? extractValidRecipientKey(data.recipientKey)
        : null;
      if (!key) {
        throw new Error(
          "テレメトリ公開鍵レスポンスの recipientKey が不正です。",
        );
      }
    }
    return {
      enabled: data.enabled,
      recipientKey: key,
    };
  } finally {
    timeout.dispose();
  }
}
async function defaultPostBatch(url, bodyJson) {
  const timeout = createRequestTimeout();
  try {
    const response = await globalThis.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bodyJson,
      signal: timeout.signal,
    });
    if (!response.ok) {
      throw new Error(`テレメトリ送信に失敗しました (${response.status})`);
    }
  } finally {
    timeout.dispose();
  }
}
