# コーディング規約（`@ankred/toolkit-machirun` 固有）

共通規約（`../ankred-handler-one/standards/common.md`、`../ankred-handler-one/standards/stack-svelte-ts.md`、`../ankred-handler-one/standards/stack-bun-lib.md`、ローカル並列配置時のみ参照）に加え、本リポジトリでは以下を厳守します。

## 1. ワールド・アプリ非依存

- 特定ワールドの固有名詞・路線名・地名・固定座標をソース・テスト・プレイグラウンド・ドキュメントに埋め込まない。
- 座標変換パラメータ・カテゴリ補完コールバック・背景設定・テレメトリ公開鍵はすべて外部から注入する。

## 2. セキュリティ・プライバシー境界

- 外部入力 JSON は `parseSafeGeoJson` を通し、プロトタイプ汚染キーと非有限座標を拒否する。
- 背景画像・XYZ タイル・GeoJSON の URL は `validateMapAssetUrl` で検証し、`javascript:`・`data:text/html`・`data:image/svg+xml`・プロトコル相対 `//` を拒否する。
- `TelemetryCollector` は既定 `optedIn = false`（Fail-Closed）を厳守し、プレイヤー名やワールド ID を保持しない。
- 暗号処理は WebCrypto 標準 API（ECDH P-256 + HKDF-SHA256 + AES-256-GCM）のみで構成する。

## 3. UI・型・宣言順序

- Svelte コンポーネントは BeerCSS v5 標準要素を優先し、ハードコード装飾を避ける。
- `tsconfig.json` の厳格設定を維持し、`any` を禁止する。
- 相対 `.ts` インポートは `.ts` 拡張子明示、型のみのインポートは文レベル `import type { ... }` を用いる。
- 公開型・フィールド・関数には日本語 JSDoc を付与する。
