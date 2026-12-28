const SAFE_DATA_IMAGE_PATTERN =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,[A-Za-z0-9+/=]+$/i;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
export function validateMapAssetUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith("//")) {
    return null;
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.includes("\\")) return null;
    return trimmed;
  }
  if (trimmed.toLowerCase().startsWith("data:")) {
    return SAFE_DATA_IMAGE_PATTERN.test(trimmed) ? trimmed : null;
  }
  if (trimmed.toLowerCase().startsWith("blob:")) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "blob:" ? trimmed : null;
    } catch {
      return null;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === "https:" &&
      parsed.username.length === 0 &&
      parsed.password.length === 0
    ) {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}
export function resolveManifestAssetUrl(rawUrl, manifestUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (
    trimmed.length === 0 ||
    CONTROL_CHAR_PATTERN.test(trimmed) ||
    trimmed.includes("\\")
  ) {
    return null;
  }
  const direct = validateMapAssetUrl(trimmed);
  if (direct) return direct;
  if (!manifestUrl || typeof manifestUrl !== "string") return null;
  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("?") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return null;
  }
  const baseTrimmed = manifestUrl.trim();
  if (
    baseTrimmed.length === 0 ||
    CONTROL_CHAR_PATTERN.test(baseTrimmed) ||
    baseTrimmed.includes("\\") ||
    baseTrimmed.startsWith("//")
  ) {
    return null;
  }
  if (baseTrimmed.startsWith("/")) {
    return resolveRootRelativePath(trimmed, baseTrimmed);
  }
  try {
    const base = new URL(baseTrimmed);
    if (base.protocol !== "https:") return null;
    const resolved = new URL(trimmed, base);
    if (resolved.origin !== base.origin) return null;
    return validateMapAssetUrl(resolved.toString());
  } catch {
    return null;
  }
}
export function assertSafeMapAssetUrl(rawUrl, label, manifestUrl) {
  const safe = resolveManifestAssetUrl(rawUrl, manifestUrl);
  if (!safe) {
    throw new Error(
      `${label} に許可されない URL スキームまたは不正な値があります。`,
    );
  }
  return safe;
}
function resolveRootRelativePath(relative, baseUrl) {
  const match = /^([^?#]*)(.*)$/.exec(relative);
  const relPath = match?.[1] ?? "";
  const suffix = match?.[2] ?? "";
  const basePath = (baseUrl.split(/[?#]/, 1)[0] ?? "/").replace(
    /\/[^/]*$/,
    "/",
  );
  const segments = basePath.split("/").filter((s) => s.length > 0);
  for (const part of relPath.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return validateMapAssetUrl(`/${segments.join("/")}${suffix}`);
}
