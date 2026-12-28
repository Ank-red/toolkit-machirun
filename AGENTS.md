# AGENTS.md — ANKRED Toolkit Machirun (`@ankred/toolkit-machirun`)

## 1. 共通規約の参照

作業開始前に以下の共通規約を確認すること（ローカル並列配置時のみ参照。単体配置時は本ファイルに従う）。

- `../ankred-handler-one/README/agents.md`（ローカル並列配置時のみ参照）
- `../ankred-handler-one/README/common.md`（ローカル並列配置時のみ参照）
- `../ankred-handler-one/README/web-svelte.md`（ローカル並列配置時のみ参照）
- `../ankred-handler-one/README/rust-tauri.md`（ローカル並列配置時のみ参照）

## 2. プロジェクト概要・構成

**ANKRED Toolkit Machirun (`@ankred/toolkit-machirun` / Rust crate `toolkit-machirun`)** は、複数アプリ間で共通利用できる地図描画・Web Mercator XYZ タイル制御・安全な GeoJSON 正規化・立体交差対応道路グラフ構築と A* 経路探索・位置追跡・オプトイン式 WebCrypto E2EE テレメトリ・デスクトップ向けローカル OSC 受信（OSCQuery 動的ポート＋共有リレー）・プロセス間テレメトリ単一送信オーナー調停の共通基盤ライブラリ（Public / `MPL-2.0`）。利用者向けガイド・API 概要は [`README.md`](./README.md) を参照。

- `src/index.ts` / `src/svelte.ts` / `src/routing/index.ts` / `src/vr-minimap/index.ts`: 各公開サブパス窓口
- `src/core/`: Svelte 非依存の純粋 TS ロジック（`types.ts`, `geo.ts`, `layers.ts`, `cloud.ts`, `routing.ts`, `stopMatching.ts`, `multiStopRoute.ts`, `vrMiniMap*.ts`, `position.ts`, `telemetry*.ts`, `svelteComponentProps.ts` 等）
- `src/components/`: BeerCSS v5 + Svelte 5 汎用地図 UI（`MapCanvas.svelte`, `MapLayerPanel.svelte`, `MapFeatureSheet.svelte`, `MapRoutePanel.svelte`）
- `src/rust/`: Tauri / デスクトップバックエンド向け純 Rust クレート（`osc/`: OSCQuery 動的空きポート受信＋Leader/Follower 共有リレー、`storage.rs`: 共有設定永続化、`telemetry_coordinator.rs`: プロセス間テレメトリ単一送信オーナー調停）
- `src/main.ts` / `src/App.svelte` / `src/app.css` / `src/app.d.ts`: 合成データ検証プレイグラウンド（`exports` 対象外）
- `scripts/buildExports.ts` → `dist/`: 公開用 ESM・TS 除去済み `.svelte`・`.d.ts`（Git 追跡対象）
- `tests/`: Bun 単体テストおよび `dist/` 同期検証（Rust 単体・結合テストは `src/rust/tests.rs`）

## 3. リポジトリ固有の境界制約

- **特定ワールド・アプリ情報の混入厳禁**: ソース・テスト・プレイグラウンド・ドキュメントに特定ワールド名・路線名・地名・固定座標・アプリ専用ロジックを埋め込まない。座標変換パラメータ・カテゴリ補完コールバック・背景設定・テレメトリ公開鍵はすべて外部から注入する。
- **外部入力・URL・ローカルソケットの境界検証**: 外部入力 JSON は `parseSafeGeoJson` を通しプロトタイプ汚染キーと非有限座標を拒否する。背景画像・XYZ タイル・GeoJSON の URL は `validateMapAssetUrl` で検証し、`javascript:`・`data:text/html`・`data:image/svg+xml`・プロトコル相対 `//` を拒否する。Rust 側の OSC / OSCQuery HTTP 待受はループバックアドレス限定（`127.0.0.1` / `::1`）とし、外部 IP 露出・シンボリックリンク経由の共有ファイル書き換えを拒否する。
- **テレメトリの Fail-Closed 原則と標準 API 完結**: `TelemetryCollector` は既定 `optedIn = false` を維持し、未同意時の記録・送信を完全 No-Op に保つ。プレイヤー名・ワールド ID を収集・保持しない。暗号処理は WebCrypto 標準 API（ECDH P-256 + HKDF-SHA256 + AES-256-GCM）、座標計算・経路探索・Canvas 描画は純粋 TS / Web 標準 API のみで完結させる。
- **公開成果物同期と単一ライセンス**: 公開ソース変更時は `bun run build:exports`（または `bun run fmt`）で `dist/` を同期してコミットする。`package.json` と `Cargo.toml` のバージョンおよび `MPL-2.0` 単一ライセンスを常に一致させる。

## 4. 検証コマンド

コード変更後は、完了報告前に以下がエラー・警告ゼロで通過することを確認する：

- `dist/` 同期・Svelte・型・未使用コード・フォーマット・Clippy チェック: `bun run check`
- TypeScript ユニットテスト: `bun test`
- Rust ユニット・結合テスト: `cargo test`
- プレイグラウンド本番ビルド検証: `bun run build`
