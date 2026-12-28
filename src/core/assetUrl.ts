/**
 * 地図アセット・マニフェスト相対 URL の安全検証・解決モジュール（`./layers.ts` から再エクスポート）
 *
 * 危険スキーム・制御文字・バックスラッシュ・プロトコル相対 URL・ オリジン外／ルート外脱出を拒否する。
 */

// ─── ③ 定数 ─────────────────────────────────────────────────

/** `data:image/` で許可する安全な非スクリプト系ラスター画像 MIME */
const SAFE_DATA_IMAGE_PATTERN =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,[A-Za-z0-9+/=]+$/i;

/** 制御文字検出パターン */
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 地図アセット・タイル・GeoJSON の URL を安全検証する
 *
 * 許可スキーム:
 *
 * - `https:`（完全 URL）
 * - 同一オリジン相対パス（先頭 `/`、ただしプロトコル相対 `//` は拒否）
 * - `blob:`
 * - `data:image/`（非 SVG ラスター画像の Base64 のみ）
 *
 * @param rawUrl 検証対象の URL 文字列
 * @returns 正規化済み安全 URL（不許可・不正な場合は `null`）
 */
export function validateMapAssetUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return null;
  }

  // プロトコル相対 URL (`//evil.example`) は同一オリジン外への誘導になり得るため拒否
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

/**
 * マニフェスト内のアセット URL を安全に検証・解決する
 *
 * 既に `validateMapAssetUrl` を通過する URL はそのまま返し、相対パスの場合は `manifestUrl`
 * を基準に同一オリジン（`https:`）または POSIX 絶対パス（`/` 始まり）へ
 * 解決した上で再検証する。制御文字・バックスラッシュ・スキーム混入・ルート外脱出を拒否する。
 *
 * @param rawUrl マニフェスト内の URL または相対パス
 * @param manifestUrl 相対解決の基準 URL（省略時は相対パス不許可）
 * @returns 解決・検証済みの URL（不正な場合は `null`）
 */
export function resolveManifestAssetUrl(
  rawUrl: string,
  manifestUrl?: string,
): string | null {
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

/** URL を解決・検証し、不正な場合はラベル付きの例外を送出する */
export function assertSafeMapAssetUrl(
  rawUrl: string,
  label: string,
  manifestUrl?: string,
): string {
  const safe = resolveManifestAssetUrl(rawUrl, manifestUrl);
  if (!safe) {
    throw new Error(
      `${label} に許可されない URL スキームまたは不正な値があります。`,
    );
  }
  return safe;
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function resolveRootRelativePath(
  relative: string,
  baseUrl: string,
): string | null {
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
