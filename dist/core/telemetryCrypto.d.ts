/** テレメトリ検証・丸め・WebCrypto 変換補助モジュール（`telemetry.ts` 内部用） */
import type { TelemetryMotionHint, WorldBounds3D } from "./types.js";
/** HKDF-SHA256 の info 文字列 */
export declare const TELEMETRY_HKDF_INFO = "ankred-machirun-telemetry-v1";
/** HKDF ソルトのバイト長 */
export declare const SALT_BYTES = 16;
/** AES-GCM 初期化ベクトル（IV）のバイト長 */
export declare const IV_BYTES = 12;
/** 内部バッファに保持する生タイムスタンプ付き位置サンプル */
export interface BufferedTelemetrySample {
  readonly seq: number;
  readonly timestampMs: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yawDeg?: number;
  readonly rawYawDeg?: number;
  readonly pitchDeg?: number;
  readonly rollDeg?: number;
  readonly speedMps?: number;
  readonly motionHint?: TelemetryMotionHint;
  readonly vehicleScore?: number;
}
/** 角度を `-180..180` へ正規化し `0.1°` 単位へ丸める（非有限値は `undefined`） */
export declare function normalizeTiltAngleDeg(
  value: unknown,
): number | undefined;
/** ヨー角を `0..360`（360 未満）へ正規化し `0.1°` 単位へ丸める（非有限値は `undefined`） */
export declare function normalizeYawAngleDeg(
  value: unknown,
): number | undefined;
/** `0.0..1.0` の連続スコアをクランプし `0.01` 単位へ丸める（非有限値は `undefined`） */
export declare function normalizeUnitScore(value: unknown): number | undefined;
/** 座標 `(x, y, z)` が有効な 3D 空間境界ボックス内にあるか検証する */
export declare function isWithinWorldBounds3D(
  x: number,
  y: number,
  z: number,
  bounds: WorldBounds3D,
): boolean;
/** `WorldBounds3D` の各値が有限かつ `min <= max` か検証する */
export declare function normalizeWorldBounds3D(
  bounds: WorldBounds3D | null | undefined,
): WorldBounds3D | null;
/** 移動手段ヒントが有効な `"vehicle"` / `"foot"` のときのみ返す */
export declare function normalizeMotionHint(
  value: unknown,
): TelemetryMotionHint | undefined;
/** 2 つのサンプルが連続走行区間に属するか判定する */
export declare function isContinuousSample(
  prev: BufferedTelemetrySample,
  next: BufferedTelemetrySample,
): boolean;
/** WebCrypto の `SubtleCrypto` インスタンスを取得する */
export declare function getSubtleCrypto(): SubtleCrypto;
/** テレメトリ鍵 ID が空でないことを検証する */
export declare function assertNonEmptyKeyId(keyId: string): void;
/** P-256 公開鍵が 65 バイト非圧縮形式（先頭 `0x04`）か検証する */
export declare function assertUncompressedP256PublicKey(
  bytes: Uint8Array,
): void;
/** ECDH 共有秘密から HKDF-SHA256 で AES-256-GCM 鍵を導出する */
export declare function deriveAesGcmKey(
  cryptoApi: SubtleCrypto,
  sharedBits: ArrayBuffer,
  salt: Uint8Array,
): Promise<CryptoKey>;
/** 揮発性のランダムセッション ID（16 バイト Base64URL）を生成する */
export declare function createRandomSessionId(): string;
/** `Uint8Array` の内容を独立した `ArrayBuffer` へコピーする */
export declare function toArrayBuffer(bytes: Uint8Array): ArrayBuffer;
/** バイト列をパディングなし Base64URL 文字列へ変換する */
export declare function bytesToBase64Url(bytes: Uint8Array): string;
/** Base64URL 文字列をバイト列へデコードする */
export declare function base64UrlToBytes(input: string): Uint8Array;
