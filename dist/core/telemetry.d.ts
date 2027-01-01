/**
 * オプトイン式・WebCrypto E2EE テレメトリ収集／暗号化モジュール
 *
 * 設計方針:
 *
 * - **Fail-Closed**: 既定 `optedIn = false`。未同意時は `recordSample()` も `flush()` も完全
 *   No-Op。
 * - **最小収集**: プレイヤー名・ワールド ID を保持せず、揮発ランダムセッション ID と丸め時刻のみ保持。
 * - **WebCrypto 標準のみ**: Ephemeral ECDH P-256 → HKDF-SHA256 → AES-256-GCM で封筒化する。
 */
import { TELEMETRY_HKDF_INFO } from "./telemetryCrypto.js";
import type {
  EncryptedTelemetryEnvelope,
  PositionSample,
  TelemetryBatchPayload,
  TelemetryPublicKeyConfig,
  WorldBounds3D,
} from "./types.js";
export { TELEMETRY_HKDF_INFO };
/** 暗号方式識別子 */
export declare const TELEMETRY_ALGORITHM: "ECDH-P256-HKDF-SHA256-AES-256-GCM";
/** AES-GCM AAD プレフィックス */
export declare const TELEMETRY_AAD_PREFIX = "ankred-telemetry:v1:";
/** 既定の時刻丸めバケット幅（ミリ秒 = 5 分） */
export declare const DEFAULT_BUCKET_DURATION_MS = 300000;
/** 既定のオフセット丸め粒度（ミリ秒 = 0.1 秒） */
export declare const DEFAULT_SAMPLE_TIME_STEP_MS = 100;
/** 既定の車両・直線時の最大移動距離間引き（メートル） */
export declare const DEFAULT_MIN_DISTANCE_M = 3.5;
/** 既定の徒歩時の最大移動距離間引き（メートル） */
export declare const DEFAULT_FOOT_MIN_DISTANCE_M = 2;
/** 適応型サンプリングで屈曲・方位・段差点を採用する最小ステップ距離（メートル） */
export declare const DEFAULT_ADAPTIVE_MIN_STEP_M = 0.5;
/** オンライン 3D 弦誤差トリガーの既定横ズレ閾値（メートル） */
export declare const DEFAULT_MAX_CROSS_TRACK_ERROR_M = 0.2;
/** 進行方位変化トリガーの既定角度差閾値（度） */
export declare const DEFAULT_MIN_HEADING_CHANGE_DEG = 7;
/** 鉛直段差トリガーの既定高度差閾値（メートル） */
export declare const DEFAULT_MIN_ELEVATION_DELTA_M = 0.25;
/** 徒歩滞留クラスタ記録の既定最小時間間隔（ミリ秒） */
export declare const DEFAULT_FOOT_DWELL_INTERVAL_MS = 3000;
/** 徒歩滞留クラスタあたりの最大記録点数 */
export declare const DEFAULT_FOOT_DWELL_MAX_SAMPLES = 3;
/** 徒歩滞留クラスタとみなす水平半径（メートル） */
export declare const DEFAULT_FOOT_DWELL_RADIUS_M = 2.5;
/** 既定の座標丸め小数桁数（`2` = 0.01m / 1cm 単位） */
export declare const DEFAULT_COORD_PRECISION_DECIMALS = 2;
/** 既定のメモリバッファ最大件数（長時間オフライン走行保護） */
export declare const DEFAULT_MAX_BUFFER_SIZE = 60000;
/** 1 送信バッチあたりの既定最大実サンプル件数（HTTP 413 毒バッチ破棄防止） */
export declare const DEFAULT_MAX_SAMPLES_PER_BATCH = 1500;
/** `generateTelemetryKeyPair` の返り値 */
export interface GeneratedTelemetryKeyPair {
  /** クライアントへ配布する公開鍵設定 */
  readonly publicKeyConfig: TelemetryPublicKeyConfig;
  /** サーバー側でのみ保持する ECDH 復号秘密鍵 */
  readonly privateKey: CryptoKey;
}
/** `encryptTelemetryBatch` のオプション */
export interface EncryptTelemetryOptions {
  /** `createdAtBucket` 丸め幅（ミリ秒、既定 `60_000`） */
  readonly bucketDurationMs?: number;
  /** 現在時刻上書き（テスト用、Unix ミリ秒） */
  readonly nowMs?: number;
}
/** `TelemetryCollector` の設定オプション */
export interface TelemetryCollectorOptions {
  /** 初期同意フラグ（**既定 `false`、Fail-Closed**） */
  readonly optedIn?: boolean;
  /** 受信側公開鍵設定（未設定時は `flush()` が `null` を返す） */
  readonly recipientKey?: TelemetryPublicKeyConfig;
  /** 記録対象とするベース最大移動距離（メートル、既定 `3.5`） */
  readonly minDistanceM?: number;
  /** 徒歩（`motionHint === "foot"`）時の最大移動距離（メートル、既定 `2.0`） */
  readonly footMinDistanceM?: number;
  /** 曲率・方位・鉛直段差・モード遷移・徒歩滞留の適応型サンプリングを有効化するか（既定 `true`） */
  readonly adaptiveSampling?: boolean;
  /** 適応型イベント記録を許可する最小ステップ距離（メートル、既定 `0.5`） */
  readonly adaptiveMinStepM?: number;
  /** オンライン 3D 弦横ズレの許容上限（メートル、既定 `0.2`、`0` で無効） */
  readonly maxCrossTrackErrorM?: number;
  /** 進行方位変化トリガーの最小角差（度、既定 `7`、`0` で無効） */
  readonly minHeadingChangeDeg?: number;
  /** 鉛直段差トリガーの最小高度差（メートル、既定 `0.25`、`0` で無効） */
  readonly minElevationDeltaM?: number;
  /** 徒歩滞留時の記録間隔（ミリ秒、既定 `3_000`、`0` で無効） */
  readonly footDwellIntervalMs?: number;
  /** 徒歩滞留クラスタあたりの最大記録点数（既定 `3`、`1` 以下で無効） */
  readonly footDwellMaxSamples?: number;
  /** 徒歩滞留クラスタとみなす水平半径（メートル、既定 `2.5`） */
  readonly footDwellRadiusM?: number;
  /** 時刻バケット幅（ミリ秒、既定 `300_000`） */
  readonly bucketDurationMs?: number;
  /** バケット内オフセットの丸め粒度（ミリ秒、既定 `100`） */
  readonly sampleTimeStepMs?: number;
  /** 座標の丸め小数桁数（既定 `2` = 0.01m 単位） */
  readonly coordPrecisionDecimals?: number;
  /** メモリバッファ上限件数（既定 `60_000`） */
  readonly maxBufferSize?: number;
  /** 1 バッチあたりの最大実サンプル件数（既定 `1_500`） */
  readonly maxSamplesPerBatch?: number;
  /** 記録を許可する 3D ワールド空間境界（省略時は制限なし、`worldId` は保持しない） */
  readonly validBounds?: WorldBounds3D | null;
  /** `true` のとき `validBounds` 未設定中は記録を Fail-Closed で抑止する（既定 `false`） */
  readonly requireValidBounds?: boolean;
  /** 暗号化済み封筒の送信コールバック（任意） */
  readonly onFlush?: (
    envelope: EncryptedTelemetryEnvelope,
  ) => void | Promise<void>;
}
/** `peekPendingBatches()` が返す未送信バケットと消費件数の組 */
export interface PendingTelemetryBatch {
  /** 匿名化・時刻丸め済みの送信対象バッチ（各サンプルで `0 <= offsetMs < bucketDurationMs`） */
  readonly payload: TelemetryBatchPayload;
  /** 送信成功時に `commitBatch()` で消費する実サンプル件数（境界アンカー複製分を除く） */
  readonly consumedCount: number;
  /** バッチ末尾サンプルの単調増加シーケンス番号（非同期 `shift()` 競合防御用） */
  readonly lastSeq?: number;
}
/**
 * テレメトリ受信用の ECDH P-256 鍵ペアを WebCrypto で生成する
 *
 * @param keyId 鍵識別子（空文字不可）
 * @returns 公開鍵設定（65B 非圧縮 Base64URL）と秘密鍵
 */
export declare function generateTelemetryKeyPair(
  keyId: string,
): Promise<GeneratedTelemetryKeyPair>;
/**
 * テレメトリバッチを Ephemeral ECDH P-256 + HKDF-SHA256 + AES-256-GCM で暗号化する
 *
 * @param payload 暗号化する匿名化バッチ
 * @param recipientKey 受信側 P-256 公開鍵設定
 * @param options 時刻丸め設定
 * @returns 暗号化封筒 `EncryptedTelemetryEnvelope`
 */
export declare function encryptTelemetryBatch(
  payload: TelemetryBatchPayload,
  recipientKey: TelemetryPublicKeyConfig,
  options?: EncryptTelemetryOptions,
): Promise<EncryptedTelemetryEnvelope>;
/**
 * 暗号化済みテレメトリ封筒を ECDH 秘密鍵で復号する
 *
 * @param envelope 復号対象の封筒
 * @param privateKey 受信側 ECDH P-256 秘密鍵
 * @param expectedKeyId 期待する鍵 ID（指定時は不一致を拒否）
 * @returns 復号された `TelemetryBatchPayload`
 */
export declare function decryptTelemetryBatch(
  envelope: EncryptedTelemetryEnvelope,
  privateKey: CryptoKey,
  expectedKeyId?: string,
): Promise<TelemetryBatchPayload>;
/**
 * オプトイン式テレメトリ収集器（既定 `optedIn = false` の Fail-Closed 設計）
 *
 * プレイヤー名やワールド ID を保持せず、最小移動距離で間引いた位置サンプルのみを 時刻丸め・揮発セッション ID
 * 付きでバッファリングし、`flush()` 時に E2EE 封筒化する。
 */
export declare class TelemetryCollector {
  #private;
  constructor(options?: TelemetryCollectorOptions);
  /** 現在のオプトイン同意状態 */
  get optedIn(): boolean;
  /** バッファ内の未送信サンプル数 */
  get bufferedCount(): number;
  /** 同意状態を切り替える。`false` に戻した時点で未送信バッファとセッション ID を即破棄する */
  setOptedIn(enabled: boolean): void;
  /** 受信側公開鍵設定を更新する */
  setRecipientKey(key: TelemetryPublicKeyConfig | undefined): void;
  /** 記録許可 3D 空間境界を動的に更新する（境界変更時は連続アンカーを切断する） */
  setValidBounds(bounds: WorldBounds3D | null): void;
  /**
   * 位置サンプルを記録する。未同意・境界外時は記録せず `false` を返す
   *
   * 適応型サンプリング有効時は、直進時の間引きを維持しつつ、 曲率（3D
   * 弦横ズレ）・進行方位変化・鉛直段差・移動モード遷移・徒歩滞留の各変化点を高密度記録する。
   *
   * @param sample 記録候補の位置サンプル
   * @returns バッファへ 1 件以上採用された場合 `true`、未同意・境界外・間引き時 `false`
   */
  recordSample(sample: PositionSample): boolean;
  /**
   * 内部バッファを `bucketDurationMs` 境界ごとの送信待ちバッチ列として非破壊取得する
   *
   * 各バッチは `0 <= offsetMs < bucketDurationMs` を厳密に満たし、 `bucketStartMs`
   * はそのバケットの実サンプルから算出される。 直前バケット（または送信確定済み最終サンプル）から連続走行している場合は
   * 先頭アンカー点を複製付与し、フラッシュ境界での途切れを防ぐ。
   *
   * @returns バッチと実消費件数 `consumedCount` の配列（未同意または空時は空配列）
   */
  peekPendingBatches(): PendingTelemetryBatch[];
  /**
   * 送信成功したバッチの実サンプル件数をバッファ先頭から確定削除し、境界アンカー元を更新する
   *
   * `upToSeq` 指定時は `seq <= upToSeq` のサンプルのみ削除し、非同期送信中の `shift()`
   * 競合による未送信サンプルの誤削除を防ぐ。
   *
   * @param consumedCount `peekPendingBatches()` が返した
   *   `consumedCount`（アンカー複製分を除く）
   * @param upToSeq 削除上限シーケンス番号（省略時は件数基準削除）
   */
  commitBatch(consumedCount: number, upToSeq?: number): void;
  /**
   * バッファ内の未送信バッチを取り出して内部バッファを空にする（既存互換 API）
   *
   * 未同意・バッファ空の場合は完全 No-Op として `null` を返す。 消費後の最終実サンプルは境界アンカー連続性のため記憶される。
   */
  drainPayload(): TelemetryBatchPayload | null;
  /**
   * バッファ内のサンプルをバケットごとに暗号化封筒化して非破壊送信する
   *
   * `onFlush` が失敗・例外送出したバッチ以降はバッファから削除せず次回リトライに保持する。 未同意・バッファ空・公開鍵未設定の場合は完全
   * No-Op として `null` を返す。
   */
  flush(): Promise<EncryptedTelemetryEnvelope | null>;
  /** バッファ・前回座標・確定済み境界アンカー・揮発セッション ID を即時破棄する */
  clear(): void;
}
