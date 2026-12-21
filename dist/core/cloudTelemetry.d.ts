/**
 * オプトイン式クラウドテレメトリ送信アダプタ（`./cloud.ts` から再エクスポート）
 *
 * `enabled === false`（既定）の間はサンプル記録も通信も一切行わず、
 * 無効化・破棄時に定期タイマー停止と未送信バッファ破棄を即時実施する。
 */
import type { TelemetryCollectorOptions } from "./telemetry.js";
import type {
  CloudTelemetryPublicKeyResponse,
  PositionSample,
} from "./types.js";
/** 既定のクラウドテレメトリ送信エンドポイント URL */
export declare const DEFAULT_TELEMETRY_ENDPOINT_URL =
  "https://maps.machirun.ank.red/v1/telemetry";
/** 既定のクラウドテレメトリ公開鍵取得 URL */
export declare const DEFAULT_TELEMETRY_PUBKEY_URL =
  "https://maps.machirun.ank.red/v1/telemetry/public-key";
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
/**
 * オプトイン式クラウドテレメトリ送信クラス（既定無効・Fail-Closed）
 *
 * `enabled === false` の間はサンプル収集も通信も一切行わず、
 * `setEnabled(false)` 時点で定期タイマー停止と未送信バッファ破棄を即時実施する。
 */
export declare class CloudTelemetrySender {
  #private;
  constructor(options?: CloudTelemetrySenderOptions);
  /** 現在のオプトイン送信有効状態 */
  get enabled(): boolean;
  /** 未送信バッファに保持されているサンプル数 */
  get bufferedCount(): number;
  /**
   * 送信の有効／無効を切り替える。無効化時はタイマー停止とバッファ即時破棄を行う
   */
  setEnabled(enabled: boolean): void;
  /**
   * 位置サンプルを記録する。無効時は完全 No-Op として `false` を返す
   */
  recordSample(sample: PositionSample): boolean;
  /**
   * 未送信バッファを公開鍵の有無に応じて E2EE 封筒または `plain-v1` で送信する
   *
   * @returns 送信を実行した場合 `true`、スキップまたは失敗時 `false`
   */
  flush(): Promise<boolean>;
  /**
   * 定期タイマーを解除し、未送信バッファを即時破棄して送信器を終了する
   */
  dispose(): void;
}
