export const TELEMETRY_HKDF_INFO = "ankred-machirun-telemetry-v1";
const P256_RAW_PUBLIC_KEY_BYTES = 65;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
const MAX_CONTINUITY_GAP_MS = 30000;
const MAX_CONTINUITY_DISTANCE_M = 45;
export function normalizeTiltAngleDeg(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  const wrapped = (((value % 360) + 540) % 360) - 180;
  const rounded = Math.round(wrapped * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}
export function normalizeYawAngleDeg(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  const wrapped = ((value % 360) + 360) % 360;
  const rounded = Math.round(wrapped * 10) / 10;
  return rounded >= 360 || Object.is(rounded, -0) ? 0 : rounded;
}
export function normalizeUnitScore(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  const clamped = Math.max(0, Math.min(1, value));
  const rounded = Math.round(clamped * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}
export function isWithinWorldBounds3D(x, y, z, bounds) {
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
export function normalizeWorldBounds3D(bounds) {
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
export function normalizeMotionHint(value) {
  return value === "vehicle" || value === "foot" ? value : undefined;
}
export function isContinuousSample(prev, next) {
  const dt = next.timestampMs - prev.timestampMs;
  if (dt < 0 || dt > MAX_CONTINUITY_GAP_MS) {
    return false;
  }
  const dist = Math.hypot(next.x - prev.x, next.y - prev.y, next.z - prev.z);
  return dist <= MAX_CONTINUITY_DISTANCE_M;
}
export function getSubtleCrypto() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("この実行環境では WebCrypto API が利用できません。");
  }
  return subtle;
}
export function assertNonEmptyKeyId(keyId) {
  if (typeof keyId !== "string" || keyId.trim().length === 0) {
    throw new Error("テレメトリ鍵 ID が空です。");
  }
}
export function assertUncompressedP256PublicKey(bytes) {
  if (bytes.byteLength !== P256_RAW_PUBLIC_KEY_BYTES || bytes[0] !== 4) {
    throw new Error(
      "テレメトリ公開鍵は 65 バイト非圧縮 P-256 形式（先頭 0x04）である必要があります。",
    );
  }
}
export async function deriveAesGcmKey(cryptoApi, sharedBits, salt) {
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
export function createRandomSessionId() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}
export function toArrayBuffer(bytes) {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
export function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
export function base64UrlToBytes(input) {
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
