/**
 * オプトイン式クラウドテレメトリ送信アダプタ（`./cloud.ts` から再エクスポート）
 *
 * `enabled === false`（既定）の間はサンプル記録も通信も一切行わず、 無効化・破棄時に定期タイマー停止と未送信バッファ破棄を即時実施する。
 * プレイヤー名・ワールド ID は保持・送信しない。
 */
import type { TelemetryCollectorOptions } from "./telemetry.js";
import type {
  CloudTelemetryPublicKeyResponse,
  PositionSample,
  WorldBounds3D,
} from "./types.js";
/** 既定の定期フラッシュ間隔（ミリ秒 = 5 分） */
export declare const DEFAULT_FLUSH_INTERVAL_MS = 300000;
/** 定期タイマーを待たず早期フラッシュを発火する既定未送信件数閾値 */
export declare const DEFAULT_FLUSH_THRESHOLD_COUNT = 1500;
/** 公開鍵レスポンスの既定インメモリキャッシュ有効期間（ミリ秒 = 6 時間） */
export declare const DEFAULT_PUBLIC_KEY_CACHE_TTL_MS = 21600000;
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
/**
 * オプトイン式クラウドテレメトリ送信クラス（既定無効・Fail-Closed）
 *
 * `enabled === false` の間はサンプル収集も通信も一切行わず、 `setEnabled(false)`
 * 時点で定期タイマー停止と未送信バッファ破棄を即時実施する。 プレイヤー名およびワールド ID は一切保持・送信しない。
 */
export declare class CloudTelemetrySender {
  #private;
  constructor(options?: CloudTelemetrySenderOptions);
  /** 現在のオプトイン送信有効状態 */
  get enabled(): boolean;
  /** 他アプリが送信オーナーを担当中のため重複送信を自動休止しているか */
  get suspendedByPeer(): boolean;
  /** 未送信バッファに保持されているサンプル数 */
  get bufferedCount(): number;
  /** 送信の有効／無効を切り替える。無効化時はタイマー停止とバッファ即時破棄を行う */
  setEnabled(enabled: boolean): void;
  /**
   * 他の同時起動アプリが送信オーナーである間の重複収集・送信休止状態を切り替える
   *
   * `true` 時はユーザーのオプトイン状態（`enabled`）を維持したまま未送信バッファをクリアして 記録と定期送信を休止し、`false`
   * に戻った時点で自動的に収集・送信を再開する。
   */
  setSuspendedByPeer(suspended: boolean): void;
  /** 記録許可 3D ワールド空間境界を動的に更新する */
  setValidBounds(bounds: WorldBounds3D | null): void;
  /** 位置サンプルを記録する。無効時または他アプリ送信待機時は完全 No-Op として `false` を返す */
  recordSample(sample: PositionSample): boolean;
  /**
   * 未送信バッファを理由付き結果で非破壊送信する
   *
   * 無効化・待機遷移・破棄で世代番号が進んだ進行中リクエストの送信および `commitBatch` は即座に中断する。 恒久的な HTTP
   * 4xx（`408` / `429` を除く）は毒バッチとして隔離破棄し、後続詰まりを防ぐ。
   */
  flushWithStatus(options?: {
    readonly keepalive?: boolean;
  }): Promise<TelemetryFlushResult>;
  /** 未送信バッファを送信する互換 API（1 件以上送信完了時 `true`） */
  flush(): Promise<boolean>;
  /** 定期タイマーを解除し、未送信バッファを即時破棄して送信器を終了する */
  dispose(): void;
}
