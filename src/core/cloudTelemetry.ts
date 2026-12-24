/**
 * オプトイン式クラウドテレメトリ送信アダプタ（`./cloud.ts` から再エクスポート）
 *
 * `enabled === false`（既定）の間はサンプル記録も通信も一切行わず、
 * 無効化・破棄時に定期タイマー停止と未送信バッファ破棄を即時実施する。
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
  TelemetryPublicKeyConfig,
  WorldBounds3D,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

const DEFAULT_FLUSH_INTERVAL_MS = 60_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** `CloudTelemetrySender` の設定オプション（送信先 URL は外部注入） */
export interface CloudTelemetrySenderOptions {
  /** テレメトリ送信先 HTTPS URL（外部注入、`postBatchFn` 未指定時は必須） */
  readonly endpointUrl?: string;
  /** 公開鍵取得 HTTPS URL（外部注入、`fetchPubKeyFn` 未指定時は必須） */
  readonly publicKeyUrl?: string;
  /** 定期フラッシュ間隔（ミリ秒、既定 `60_000`） */
  readonly flushIntervalMs?: number;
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
 * プレイヤー名およびワールド ID は一切保持・送信しない。
 */
export class CloudTelemetrySender {
  readonly #endpointUrl: string | undefined;
  readonly #publicKeyUrl: string | undefined;
  readonly #flushIntervalMs: number;
  readonly #requireEncryption: boolean;
  readonly #collector: TelemetryCollector;
  readonly #fetchPubKeyFn: (
    url: string,
  ) => Promise<CloudTelemetryPublicKeyResponse | null>;
  readonly #postBatchFn: (url: string, bodyJson: string) => Promise<void>;
  readonly #hasCustomFetchPubKey: boolean;
  readonly #hasCustomPostBatch: boolean;
  readonly #onError: ((err: unknown) => void) | undefined;

  #enabled = false;
  #disposed = false;
  #flushing = false;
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
   * 記録許可 3D ワールド空間境界を動的に更新する
   */
  setValidBounds(bounds: WorldBounds3D | null): void {
    this.#collector.setValidBounds(bounds);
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
   * 未送信バッファをバケットごとに公開鍵の有無に応じて E2EE 封筒または `plain-v1` で非破壊送信する
   *
   * 各バッチは `postBatchFn` の成功後にのみバッファから消費される。
   * 公開鍵取得の通信障害・非 2xx・不正 JSON、または送信失敗・タイムアウト時は
   * 未送信バッチを破棄せず次回リトライに保持し、`onError` を通知する。
   * サーバーが明示的に `{ enabled: false }` を返した場合もバッファを保持してスキップする。
   *
   * @returns 1 件以上の未送信バッチをすべて送信完了した場合 `true`、スキップまたは失敗時 `false`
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
            } satisfies PlainTelemetryBatchV1);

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

function createRequestTimeout(timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS): {
  signal: AbortSignal;
  dispose: () => void;
} {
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

async function defaultFetchPublicKey(
  url: string,
): Promise<CloudTelemetryPublicKeyResponse> {
  const timeout = createRequestTimeout();
  try {
    const response = await globalThis.fetch(url, { signal: timeout.signal });
    if (!response.ok) {
      throw new Error(
        `テレメトリ公開鍵の取得に失敗しました (${response.status})`,
      );
    }
    const data = (await response.json()) as unknown;
    if (!isPlainRecord(data) || typeof data.enabled !== "boolean") {
      throw new Error("テレメトリ公開鍵レスポンスの形式が不正です。");
    }
    let key: TelemetryPublicKeyConfig | null = null;
    if (data.recipientKey !== null && data.recipientKey !== undefined) {
      key = isPlainRecord(data.recipientKey)
        ? extractValidRecipientKey(
            data.recipientKey as unknown as TelemetryPublicKeyConfig,
          )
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

async function defaultPostBatch(url: string, bodyJson: string): Promise<void> {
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
