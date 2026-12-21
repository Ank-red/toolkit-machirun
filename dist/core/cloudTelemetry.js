import { validateMapAssetUrl } from "./layers.js";
import { encryptTelemetryBatch, TelemetryCollector } from "./telemetry.js";
export const DEFAULT_TELEMETRY_ENDPOINT_URL =
  "https://maps.machirun.ank.red/v1/telemetry";
export const DEFAULT_TELEMETRY_PUBKEY_URL =
  "https://maps.machirun.ank.red/v1/telemetry/public-key";
const DEFAULT_WORLD_ID = "machibayashi";
const DEFAULT_FLUSH_INTERVAL_MS = 60000;

export class CloudTelemetrySender {
  #worldId;
  #endpointUrl;
  #publicKeyUrl;
  #flushIntervalMs;
  #collector;
  #fetchPubKeyFn;
  #postBatchFn;
  #onError;
  #enabled = false;
  #disposed = false;
  #flushing = false;
  #timer = null;
  constructor(options = {}) {
    this.#worldId =
      typeof options.worldId === "string" && options.worldId.trim().length > 0
        ? options.worldId.trim()
        : DEFAULT_WORLD_ID;
    this.#endpointUrl = options.endpointUrl ?? DEFAULT_TELEMETRY_ENDPOINT_URL;
    this.#publicKeyUrl = options.publicKeyUrl ?? DEFAULT_TELEMETRY_PUBKEY_URL;
    this.#flushIntervalMs = Math.max(
      1000,
      Math.floor(options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS),
    );
    this.#collector = new TelemetryCollector({
      ...options.collectorOptions,
      optedIn: false,
    });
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
    const safeEndpoint = validateHttpsUrl(this.#endpointUrl);
    const safePubKeyUrl = validateHttpsUrl(this.#publicKeyUrl);
    if (!safeEndpoint || !safePubKeyUrl) {
      this.#onError?.(
        new Error("テレメトリ URL は有効な https: である必要があります。"),
      );
      return false;
    }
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
            worldId: this.#worldId,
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
    ...(typeof data.worldId === "string" ? { worldId: data.worldId } : {}),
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
