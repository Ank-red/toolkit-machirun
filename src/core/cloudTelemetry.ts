/**
 * オプトイン式クラウドテレメトリ送信アダプタ（`./cloud.ts` から再エクスポート）
 *
 * `enabled === false`（既定）の間はサンプル記録も通信も一切行わず、
 * 無効化・破棄時に定期タイマー停止と未送信バッファ破棄を即時実施する。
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
  TelemetryPublicKeyConfig,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 既定のクラウドテレメトリ送信エンドポイント URL */
export const DEFAULT_TELEMETRY_ENDPOINT_URL =
  "https://maps.machirun.ank.red/v1/telemetry";

/** 既定のクラウドテレメトリ公開鍵取得 URL */
export const DEFAULT_TELEMETRY_PUBKEY_URL =
  "https://maps.machirun.ank.red/v1/telemetry/public-key";

const DEFAULT_WORLD_ID = "machibayashi";
const DEFAULT_FLUSH_INTERVAL_MS = 60_000;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** `CloudTelemetrySender` の設定オプション */
export interface CloudTelemetrySenderOptions {
  /** 送信対象ワールド識別子（既定 `"machibayashi"`） */
  readonly worldId?: string;
  /** テレメトリ送信先 HTTPS URL（既定 `DEFAULT_TELEMETRY_ENDPOINT_URL`） */
  readonly endpointUrl?: string;
  /** 公開鍵取得 HTTPS URL（既定 `DEFAULT_TELEMETRY_PUBKEY_URL`） */
  readonly publicKeyUrl?: string;
  /** 定期フラッシュ間隔（ミリ秒、既定 `60_000`） */
  readonly flushIntervalMs?: number;
  /** 内部 `TelemetryCollector` へ渡す設定（`optedIn` / `onFlush` は送信器が管理） */
  readonly collectorOptions?: Omit<
    TelemetryCollectorOptions,
    "optedIn" | "onFlush"
  >;
  /** 公開鍵 API 取得関数の差し替え（テスト用、省略時は `fetch`） */
  readonly fetchPubKeyFn?: (
    url: string,
  ) => Promise<CloudTelemetryPublicKeyResponse | null>;
  /** バッチ POST 送信関数の差し替え（テスト用、省略時は `fetch`） */
  readonly postBatchFn?: (url: string, bodyJson: string) => Promise<void>;
  /** 送信・設定検証エラー通知コールバック（省略可） */
  readonly onError?: (err: unknown) => void;
}

// ─── ⑤ 公開クラス ───────────────────────────────────────────

/**
 * オプトイン式クラウドテレメトリ送信クラス（既定無効・Fail-Closed）
 *
 * `enabled === false` の間はサンプル収集も通信も一切行わず、
 * `setEnabled(false)` 時点で定期タイマー停止と未送信バッファ破棄を即時実施する。
 */
export class CloudTelemetrySender {
  readonly #worldId: string;
  readonly #endpointUrl: string;
  readonly #publicKeyUrl: string;
  readonly #flushIntervalMs: number;
  readonly #collector: TelemetryCollector;
  readonly #fetchPubKeyFn: (
    url: string,
  ) => Promise<CloudTelemetryPublicKeyResponse | null>;
  readonly #postBatchFn: (url: string, bodyJson: string) => Promise<void>;
  readonly #onError: ((err: unknown) => void) | undefined;

  #enabled = false;
  #disposed = false;
  #flushing = false;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: CloudTelemetrySenderOptions = {}) {
    this.#worldId =
      typeof options.worldId === "string" && options.worldId.trim().length > 0
        ? options.worldId.trim()
        : DEFAULT_WORLD_ID;
    this.#endpointUrl = options.endpointUrl ?? DEFAULT_TELEMETRY_ENDPOINT_URL;
    this.#publicKeyUrl = options.publicKeyUrl ?? DEFAULT_TELEMETRY_PUBKEY_URL;
    this.#flushIntervalMs = Math.max(
      1_000,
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

  /** 現在のオプトイン送信有効状態 */
  get enabled(): boolean {
    return this.#enabled;
  }

  /** 未送信バッファに保持されているサンプル数 */
  get bufferedCount(): number {
    return this.#collector.bufferedCount;
  }

  /**
   * 送信の有効／無効を切り替える。無効化時はタイマー停止とバッファ即時破棄を行う
   */
  setEnabled(enabled: boolean): void {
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

  /**
   * 位置サンプルを記録する。無効時は完全 No-Op として `false` を返す
   */
  recordSample(sample: PositionSample): boolean {
    if (!this.#enabled || this.#disposed) {
      return false;
    }
    return this.#collector.recordSample(sample);
  }

  /**
   * 未送信バッファを公開鍵の有無に応じて E2EE 封筒または `plain-v1` で送信する
   *
   * @returns 送信を実行した場合 `true`、スキップまたは失敗時 `false`
   */
  async flush(): Promise<boolean> {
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
          } satisfies PlainTelemetryBatchV1);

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

  /**
   * 定期タイマーを解除し、未送信バッファを即時破棄して送信器を終了する
   */
  dispose(): void {
    this.#enabled = false;
    this.#disposed = true;
    this.#stopTimer();
    this.#collector.setOptedIn(false);
    this.#collector.clear();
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

async function defaultFetchPublicKey(
  url: string,
): Promise<CloudTelemetryPublicKeyResponse | null> {
  const response = await globalThis.fetch(url);
  if (!response.ok) return null;
  const data = (await response.json()) as unknown;
  if (!isPlainRecord(data) || typeof data.enabled !== "boolean") return null;
  const key = isPlainRecord(data.recipientKey)
    ? extractValidRecipientKey(
        data.recipientKey as unknown as TelemetryPublicKeyConfig,
      )
    : null;
  return {
    enabled: data.enabled,
    ...(typeof data.worldId === "string" ? { worldId: data.worldId } : {}),
    recipientKey: key,
  };
}

async function defaultPostBatch(url: string, bodyJson: string): Promise<void> {
  const response = await globalThis.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: bodyJson,
  });
  if (!response.ok) {
    throw new Error(`テレメトリ送信に失敗しました (${response.status})`);
  }
}
