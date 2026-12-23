export const TELEMETRY_HKDF_INFO = "ankred-machirun-telemetry-v1";
export const P256_RAW_PUBLIC_KEY_BYTES = 65;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
const MAX_CONTINUITY_GAP_MS = 30000;
const MAX_CONTINUITY_DISTANCE_M = 45;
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
