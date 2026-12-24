/**
 * オプトイン式クラウドテレメトリ送信アダプタ（`./cloud.ts` から再エクスポート）
 *
 * `enabled === false`（既定）の間はサンプル記録も通信も一切行わず、
 * 無効化・破棄時に定期タイマー停止と未送信バッファ破棄を即時実施する。
 * プレイヤー名・ワールド ID は保持・送信しない。
 */
import type { TelemetryCollectorOptions } from "./telemetry.js";
import type {
  CloudTelemetryPublicKeyResponse,
  PositionSample,
  WorldBounds3D,
} from "./types.js";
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
/**
 * オプトイン式クラウドテレメトリ送信クラス（既定無効・Fail-Closed）
 *
 * `enabled === false` の間はサンプル収集も通信も一切行わず、
 * `setEnabled(false)` 時点で定期タイマー停止と未送信バッファ破棄を即時実施する。
 * プレイヤー名およびワールド ID は一切保持・送信しない。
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
   * 記録許可 3D ワールド空間境界を動的に更新する
   */
  setValidBounds(bounds: WorldBounds3D | null): void;
  /**
   * 位置サンプルを記録する。無効時は完全 No-Op として `false` を返す
   */
  recordSample(sample: PositionSample): boolean;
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
  flush(): Promise<boolean>;
  /**
   * 定期タイマーを解除し、未送信バッファを即時破棄して送信器を終了する
   */
  dispose(): void;
}
