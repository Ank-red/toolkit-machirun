/** テレメトリ・位置サンプル共通型定義（`types.ts` から再エクスポート） */

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 位置サンプルの入力元種別 */
export type PositionSampleSource = "osc" | "manual" | "gps" | "simulator";

/** テレメトリサンプルの移動手段ヒント（車両または徒歩） */
export type TelemetryMotionHint = "vehicle" | "foot";

/** 単一の位置サンプル */
export interface PositionSample {
  /** 取得時刻（Unix エポックミリ秒） */
  readonly timestampMs: number;
  /** ワールド X 座標（メートル） */
  readonly x: number;
  /** ワールド Y 座標（メートル） */
  readonly y: number;
  /** ワールド Z 座標（メートル） */
  readonly z: number;
  /** 進行方位角（度、0〜360、北=0°・東=90°時計回り、省略可） */
  readonly yawDeg?: number;
  /** カメラピッチ角（度、-180〜180、省略可） */
  readonly pitchDeg?: number;
  /** カメラロール角（度、-180〜180、省略可） */
  readonly rollDeg?: number;
  /** 移動速度（メートル/秒、0 以上、省略可） */
  readonly speedMps?: number;
  /** サンプル入力元 */
  readonly source: PositionSampleSource;
  /** 移動手段ヒント（車両または徒歩、省略可） */
  readonly motionHint?: TelemetryMotionHint;
  /** 補正前の生カメラ／入力ヨー角（度、0〜360、省略可） */
  readonly rawYawDeg?: number;
  /** 30Hz 姿勢窓から算出された車両らしさスコア（0.0〜1.0、省略可） */
  readonly vehicleScore?: number;
}

/** 位置追跡器の最新平滑化スナップショット */
export interface PositionSnapshot {
  /** 最新サンプルの取得時刻（ミリ秒） */
  readonly timestampMs: number;
  /** 現在位置 X（メートル） */
  readonly x: number;
  /** 現在位置 Y（メートル） */
  readonly y: number;
  /** 現在位置 Z（メートル） */
  readonly z: number;
  /** 平滑化済み進行方位角（度、0〜360、未確定時は `undefined`） */
  readonly yawDeg?: number;
  /** カメラピッチ角（度、-180〜180、省略可） */
  readonly pitchDeg?: number;
  /** カメラロール角（度、-180〜180、省略可） */
  readonly rollDeg?: number;
  /** 平滑化済み移動速度（メートル/秒、0 以上） */
  readonly speedMps: number;
  /** 最新サンプル入力元 */
  readonly source: PositionSampleSource;
  /** 累積受信サンプル数 */
  readonly sampleCount: number;
  /** 補正前の入力方位角（度、0〜360、省略可） */
  readonly rawYawDeg?: number;
  /** 自動較正された方位オフセット（度、0〜360、省略可） */
  readonly headingOffsetDeg?: number;
  /** 移動ベクトルから算出された真北基準進行方位角（度、0〜360、省略可） */
  readonly courseOverGroundDeg?: number;
  /** 自動方位補正が 1 回以上確立済みか */
  readonly headingCalibrated?: boolean;
  /** 移動手段ヒント（車両または徒歩、省略可） */
  readonly motionHint?: TelemetryMotionHint;
  /** 30Hz 姿勢窓から算出された車両らしさスコア（0.0〜1.0、省略可） */
  readonly vehicleScore?: number;
}

/** テレメトリ受信側公開鍵設定（P-256 非圧縮 65 バイト Base64URL） */
export interface TelemetryPublicKeyConfig {
  /** 鍵識別子（ローテーション識別用、非空 ASCII 文字列推奨） */
  readonly keyId: string;
  /** ECDH P-256 非圧縮公開鍵（65 バイト Base64URL） */
  readonly publicKeyBase64Url: string;
}

/** 匿名化・時刻丸め済みテレメトリ単一サンプル */
export interface TelemetryBatchSample {
  /** バケット開始時刻からのオフセット（ミリ秒、丸め済み） */
  readonly offsetMs: number;
  /** ワールド X 座標（メートル、小数丸め可） */
  readonly x: number;
  /** ワールド Y 座標（メートル、小数丸め可） */
  readonly y: number;
  /** ワールド Z 座標（メートル、小数丸め可） */
  readonly z: number;
  /** 進行方位角（度、0〜360、省略可） */
  readonly yawDeg?: number;
  /** カメラピッチ角（度、-180〜180、0.1° 丸め、省略可） */
  readonly pitchDeg?: number;
  /** カメラロール角（度、-180〜180、0.1° 丸め、省略可） */
  readonly rollDeg?: number;
  /** 移動速度（メートル/秒、省略可） */
  readonly speedMps?: number;
  /** 移動手段ヒント（車両または徒歩、省略可） */
  readonly motionHint?: TelemetryMotionHint;
  /** 補正前の生カメラ／入力ヨー角（度、0〜360、0.1° 丸め、省略可） */
  readonly rawYawDeg?: number;
  /** 30Hz 姿勢窓から算出された車両らしさスコア（0.0〜1.0、0.01 丸め、省略可） */
  readonly vehicleScore?: number;
}

/** 暗号化前のテレメトリ送信バッチ（プレイヤー名・ワールド ID を含まない） */
export interface TelemetryBatchPayload {
  /** スキーマ版（固定値 `1`） */
  readonly schemaVersion: 1;
  /** ランダム生成された揮発セッション識別子 */
  readonly sessionId: string;
  /** 丸め済み時刻バケット開始時刻（Unix ミリ秒） */
  readonly bucketStartMs: number;
  /** 時刻丸めバケット幅（ミリ秒） */
  readonly bucketDurationMs: number;
  /** 含まれる位置サンプル列 */
  readonly samples: readonly TelemetryBatchSample[];
}

/** WebCrypto E2EE 暗号化済みテレメトリ封筒 */
export interface EncryptedTelemetryEnvelope {
  /** スキーマ版（固定値 `1`） */
  readonly schemaVersion: 1;
  /** 暗号方式識別子 */
  readonly algorithm: "ECDH-P256-HKDF-SHA256-AES-256-GCM";
  /** 使用した受信側公開鍵 ID */
  readonly keyId: string;
  /** エフェメラル P-256 非圧縮公開鍵（65 バイト Base64URL） */
  readonly ephemeralPublicKeyBase64Url: string;
  /** HKDF ソルト（16 バイト Base64URL） */
  readonly saltBase64Url: string;
  /** AES-GCM 初期化ベクトル（12 バイト Base64URL） */
  readonly ivBase64Url: string;
  /** 暗号文＋16 バイト認証タグ（Base64URL） */
  readonly ciphertextBase64Url: string;
  /** 送信時刻を丸めたバケット値（Unix ミリ秒） */
  readonly createdAtBucket: number;
}

/** 受信側公開鍵未設定時に用いる平文テレメトリ送信バッチ（スキーマ版 1、ワールド ID 非保持） */
export interface PlainTelemetryBatchV1 {
  /** スキーマ版（固定値 `1`） */
  readonly schemaVersion: 1;
  /** 送信モード識別子（固定値 `"plain-v1"`） */
  readonly mode: "plain-v1";
  /** 匿名化・時刻丸め済みテレメトリ本体 */
  readonly payload: TelemetryBatchPayload;
}

/** クラウドテレメトリ公開鍵取得 API のレスポンス（ワールド ID 非保持） */
export interface CloudTelemetryPublicKeyResponse {
  /** テレメトリ受信がサーバー側で有効か */
  readonly enabled: boolean;
  /** 暗号化に用いる受信側公開鍵設定（平文受付時または無効時は `null`） */
  readonly recipientKey: TelemetryPublicKeyConfig | null;
}

/** ローカル OSC 受信ポートの解決方式 */
export type OscBindMode = "auto" | "manual";

/** ローカル OSC 受信ランタイムの動作ロール */
export type OscListenerRole =
  "stopped" | "oscquery" | "leader" | "follower" | "conflict";

/** 複数アプリ間で共有可能なローカル OSC 受信設定 */
export interface SharedOscConfig {
  /** ポート解決モード（`"auto"`: OSCQuery 動的空きポート、`"manual"`: 指定固定ポート共有リレー） */
  readonly mode: OscBindMode;
  /** 待受ループバックホスト（`"127.0.0.1"` / `"::1"`） */
  readonly host: string;
  /** `manual` モードまたはフォールバック時に用いる UDP 受信ポート（1〜65535、既定 `9001`） */
  readonly recvPort: number;
}

/** 複数アプリ同時起動時のテレメトリ単一送信オーナー調停ロール */
export type TelemetryOwnerRole = "disabled" | "owner" | "standby";

/** プロセス間テレメトリ単一送信オーナー調停の現在状態 */
export interface TelemetryOwnershipStatus {
  /** 自アプリの送信ロール（`"owner"` のみ実際にクラウド送信を行い、`"standby"` は重複送信を休止する） */
  readonly role: TelemetryOwnerRole;
  /** 現在送信オーナーを担当しているアプリの識別子（不在時は `null`） */
  readonly ownerAppId: string | null;
  /** 現在送信オーナーを担当しているアプリの表示名（不在時は `null`） */
  readonly ownerDisplayName: string | null;
  /** 同時にテレメトリ有効で稼働中の対応アプリ数 */
  readonly activePeerCount: number;
}
