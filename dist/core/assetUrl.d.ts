/**
 * 地図アセット・マニフェスト相対 URL の安全検証・解決モジュール（`./layers.ts` から再エクスポート）
 *
 * 危険スキーム・制御文字・バックスラッシュ・プロトコル相対 URL・
 * オリジン外／ルート外脱出を拒否する。
 */
/**
 * 地図アセット・タイル・GeoJSON の URL を安全検証する
 *
 * 許可スキーム:
 * - `https:`（完全 URL）
 * - 同一オリジン相対パス（先頭 `/`、ただしプロトコル相対 `//` は拒否）
 * - `blob:`
 * - `data:image/`（非 SVG ラスター画像の Base64 のみ）
 *
 * @param rawUrl 検証対象の URL 文字列
 * @returns 正規化済み安全 URL（不許可・不正な場合は `null`）
 */
export declare function validateMapAssetUrl(rawUrl: string): string | null;
/**
 * マニフェスト内のアセット URL を安全に検証・解決する
 *
 * 既に `validateMapAssetUrl` を通過する URL はそのまま返し、相対パスの場合は
 * `manifestUrl` を基準に同一オリジン（`https:`）または POSIX 絶対パス（`/` 始まり）へ
 * 解決した上で再検証する。制御文字・バックスラッシュ・スキーム混入・ルート外脱出を拒否する。
 *
 * @param rawUrl マニフェスト内の URL または相対パス
 * @param manifestUrl 相対解決の基準 URL（省略時は相対パス不許可）
 * @returns 解決・検証済みの URL（不正な場合は `null`）
 */
export declare function resolveManifestAssetUrl(
  rawUrl: string,
  manifestUrl?: string,
): string | null;
/**
 * URL を解決・検証し、不正な場合はラベル付きの例外を送出する
 */
export declare function assertSafeMapAssetUrl(
  rawUrl: string,
  label: string,
  manifestUrl?: string,
): string;
