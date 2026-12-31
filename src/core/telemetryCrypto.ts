/** テレメトリ検証・丸め・WebCrypto 変換補助モジュール（`telemetry.ts` 内部用） */

// ─── ② 型インポート ─────────────────────────────────────────

import type { TelemetryMotionHint, WorldBounds3D } from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** HKDF-SHA256 の info 文字列 */
export const TELEMETRY_HKDF_INFO = "ankred-machirun-telemetry-v1";

/** P-256 非圧縮公開鍵のバイト長（0x04 + X 32B + Y 32B） */
const P256_RAW_PUBLIC_KEY_BYTES = 65;

/** HKDF ソルトのバイト長 */
export const SALT_BYTES = 16;

/** AES-GCM 初期化ベクトル（IV）のバイト長 */
export const IV_BYTES = 12;

/** 連続走行とみなして境界アンカー点を共有する最大時間差（ミリ秒） */
const MAX_CONTINUITY_GAP_MS = 30_000;

/** 連続走行とみなして境界アンカー点を共有する最大水平・3D 距離（メートル） */
const MAX_CONTINUITY_DISTANCE_M = 45;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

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
export function normalizeTiltAngleDeg(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const wrapped = (((value % 360) + 540) % 360) - 180;
  const rounded = Math.round(wrapped * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** ヨー角を `0..360`（360 未満）へ正規化し `0.1°` 単位へ丸める（非有限値は `undefined`） */
export function normalizeYawAngleDeg(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const wrapped = ((value % 360) + 360) % 360;
  const rounded = Math.round(wrapped * 10) / 10;
  return rounded >= 360 || Object.is(rounded, -0) ? 0 : rounded;
}

/** `0.0..1.0` の連続スコアをクランプし `0.01` 単位へ丸める（非有限値は `undefined`） */
export function normalizeUnitScore(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const clamped = Math.max(0, Math.min(1, value));
  const rounded = Math.round(clamped * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** 座標 `(x, y, z)` が有効な 3D 空間境界ボックス内にあるか検証する */
export function isWithinWorldBounds3D(
  x: number,
  y: number,
  z: number,
  bounds: WorldBounds3D,
): boolean {
  if (
    x < bounds.minX ||
    x > bounds.maxX ||
    z < bounds.minZ ||
    z > bounds.maxZ
  ) {
    return false;
  }
  if (
    bounds.minY !== undefined &&
    Number.isFinite(bounds.minY) &&
    y < bounds.minY
  ) {
    return false;
  }
  if (
    bounds.maxY !== undefined &&
    Number.isFinite(bounds.maxY) &&
    y > bounds.maxY
  ) {
    return false;
  }
  return true;
}

/** `WorldBounds3D` の各値が有限かつ `min <= max` か検証する */
export function normalizeWorldBounds3D(
  bounds: WorldBounds3D | null | undefined,
): WorldBounds3D | null {
  if (!bounds) return null;
  if (
    !Number.isFinite(bounds.minX) ||
    !Number.isFinite(bounds.maxX) ||
    !Number.isFinite(bounds.minZ) ||
    !Number.isFinite(bounds.maxZ) ||
    bounds.minX > bounds.maxX ||
    bounds.minZ > bounds.maxZ
  ) {
    return null;
  }
  const minY =
    typeof bounds.minY === "number" && Number.isFinite(bounds.minY)
      ? bounds.minY
      : undefined;
  const maxY =
    typeof bounds.maxY === "number" && Number.isFinite(bounds.maxY)
      ? bounds.maxY
      : undefined;
  if (minY !== undefined && maxY !== undefined && minY > maxY) {
    return null;
  }
  return {
    minX: bounds.minX,
    maxX: bounds.maxX,
    minZ: bounds.minZ,
    maxZ: bounds.maxZ,
    ...(minY !== undefined ? { minY } : {}),
    ...(maxY !== undefined ? { maxY } : {}),
  };
}

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/** 移動手段ヒントが有効な `"vehicle"` / `"foot"` のときのみ返す */
export function normalizeMotionHint(
  value: unknown,
): TelemetryMotionHint | undefined {
  return value === "vehicle" || value === "foot" ? value : undefined;
}

/** 2 つのサンプルが連続走行区間に属するか判定する */
export function isContinuousSample(
  prev: BufferedTelemetrySample,
  next: BufferedTelemetrySample,
): boolean {
  const dt = next.timestampMs - prev.timestampMs;
  if (dt < 0 || dt > MAX_CONTINUITY_GAP_MS) {
    return false;
  }
  const dist = Math.hypot(next.x - prev.x, next.y - prev.y, next.z - prev.z);
  return dist <= MAX_CONTINUITY_DISTANCE_M;
}

/** WebCrypto の `SubtleCrypto` インスタンスを取得する */
export function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("この実行環境では WebCrypto API が利用できません。");
  }
  return subtle;
}

/** テレメトリ鍵 ID が空でないことを検証する */
export function assertNonEmptyKeyId(keyId: string): void {
  if (typeof keyId !== "string" || keyId.trim().length === 0) {
    throw new Error("テレメトリ鍵 ID が空です。");
  }
}

/** P-256 公開鍵が 65 バイト非圧縮形式（先頭 `0x04`）か検証する */
export function assertUncompressedP256PublicKey(bytes: Uint8Array): void {
  if (bytes.byteLength !== P256_RAW_PUBLIC_KEY_BYTES || bytes[0] !== 0x04) {
    throw new Error(
      "テレメトリ公開鍵は 65 バイト非圧縮 P-256 形式（先頭 0x04）である必要があります。",
    );
  }
}

/** ECDH 共有秘密から HKDF-SHA256 で AES-256-GCM 鍵を導出する */
export async function deriveAesGcmKey(
  cryptoApi: SubtleCrypto,
  sharedBits: ArrayBuffer,
  salt: Uint8Array,
): Promise<CryptoKey> {
  const hkdfKey = await cryptoApi.importKey("raw", sharedBits, "HKDF", false, [
    "deriveKey",
  ]);
  const info = new TextEncoder().encode(TELEMETRY_HKDF_INFO);
  return cryptoApi.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(info),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** 揮発性のランダムセッション ID（16 バイト Base64URL）を生成する */
export function createRandomSessionId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/** `Uint8Array` の内容を独立した `ArrayBuffer` へコピーする */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

/** バイト列をパディングなし Base64URL 文字列へ変換する */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** Base64URL 文字列をバイト列へデコードする */
export function base64UrlToBytes(input: string): Uint8Array {
  if (typeof input !== "string" || !/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new Error("不正な Base64URL 文字列です。");
  }
  const padded = input
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(input.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
