import { validateMapAssetUrl } from "./layers.js";
import { encryptTelemetryBatch, TelemetryCollector } from "./telemetry.js";
const DEFAULT_FLUSH_INTERVAL_MS = 60000;

export class CloudTelemetrySender {
  #endpointUrl;
  #publicKeyUrl;
  #flushIntervalMs;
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
      const payload = this.#collector.drainPayload();
      if (!payload) return false;
      const keyResponse = await this.#fetchPubKeyFn(safePubKeyUrl);
      if (!this.#enabled || this.#disposed) return false;
      if (keyResponse && keyResponse.enabled === false) return false;
      const recipientKey = extractValidRecipientKey(keyResponse?.recipientKey);
      const bodyJson = recipientKey
        ? JSON.stringify(
            await encryptTelemetryBatch(payload, recipientKey, {
              bucketDurationMs: payload.bucketDurationMs,
            }),
          )
        : JSON.stringify({
            schemaVersion: 1,
            mode: "plain-v1",
            payload,
          });
      if (!this.#enabled || this.#disposed) return false;
      await this.#postBatchFn(safeEndpoint, bodyJson);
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
async function defaultFetchPublicKey(url) {
  const response = await globalThis.fetch(url);
  if (!response.ok) return null;
  const data = await response.json();
  if (!isPlainRecord(data) || typeof data.enabled !== "boolean") return null;
  const key = isPlainRecord(data.recipientKey)
    ? extractValidRecipientKey(data.recipientKey)
    : null;
  return {
    enabled: data.enabled,
    recipientKey: key,
  };
}
async function defaultPostBatch(url, bodyJson) {
  const response = await globalThis.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: bodyJson,
  });
  if (!response.ok) {
    throw new Error(`テレメトリ送信に失敗しました (${response.status})`);
  }
}
