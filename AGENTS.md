# AGENTS.md — ANKRED Toolkit Machirun (`@ankred/toolkit-machirun`)

## 1. 共通規約の参照（作業開始前に必読）

本リポジトリでは、ワークスペース先頭の共通フォルダ `ankred-handler-one`（ローカル並列配置時のみ参照）の以下ルールを適用する。
※個別ルールと競合する場合は、本ファイルおよび本リポジトリ内の仕様書を優先する。

- 行動・運用ルール: `../ankred-handler-one/COMMON_AGENTS.md`（ローカル並列配置時のみ参照）
- 共通コーディング規約: `../ankred-handler-one/standards/common.md`（ローカル並列配置時のみ参照）
- 適用スタック規約:
  - `../ankred-handler-one/standards/stack-svelte-ts.md`（ローカル並列配置時のみ参照）
  - `../ankred-handler-one/standards/stack-bun-lib.md`（ローカル並列配置時のみ参照）

※単体リポジトリのみを開いており `../ankred-handler-one/` が存在しない場合は、本ファイルと [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md)・[`README/DEVELOPMENT.md`](./README/DEVELOPMENT.md) に従って作業すること。

## 2. プロジェクト概要・固有ドキュメント

**ANKRED Toolkit Machirun (`@ankred/toolkit-machirun`)** は、複数アプリ間で共通利用できる地図描画・Web Mercator XYZ タイル制御・安全な GeoJSON 正規化・立体交差対応道路グラフ構築と A* 経路探索・位置追跡・オプトイン式 WebCrypto E2EE テレメトリ基盤ライブラリ（Public / デュアルライセンス `MPL-2.0 OR GPL-3.0-only`）。

- 利用ガイド・API 概要: [`README.md`](./README.md)
- 開発者向けガイド: [`README/DEVELOPMENT.md`](./README/DEVELOPMENT.md)
- 固有コーディング規約: [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md)
- 更新履歴: [`README/CHANGELOG.md`](./README/CHANGELOG.md)

## 3. 進行・ブランチ運用ルール

- **`develop` 統合デバッグ ＋ 完成後 `develop` → `prime` PR**: `prime` へ直接コミット／push しない。開発・修正は `develop` へ集約し、全検証ゲート通過後に PR を発行する。
- **Bun ランタイム固定 (`bun --bun`)**: フロントエンド・検証スクリプトは `bun --bun vite` / `bun --bun svelte-check` を使用する。
- **外部 Linter / Formatter 禁止**: ESLint / Prettier / Biome 等を導入せず、Bun 内蔵ツールと `svelte-check` のみを使用する。

## 4. リポジトリ固有の境界制約

- **特定ワールド／アプリ情報の混入厳禁**: ソース・テスト・プレイグラウンド・ドキュメントに特定ワールド名・路線名・地名・アプリ専用ロジックを一切ハードコードしてはならない。
- **テレメトリの Fail-Closed 原則**: `TelemetryCollector` は既定 `optedIn = false` を維持し、未同意時の記録・送信を完全 No-Op に保つ。プレイヤー名・ワールド ID を収集・保持しない。
- **外部暗号／GIS ライブラリ不使用**: 暗号処理は WebCrypto 標準 API、座標計算・経路探索・Canvas 描画は純粋 TypeScript / Web 標準 API で完結させる。
- **デュアルライセンス維持**: `MPL-2.0 OR GPL-3.0-only` と整合しないコードを持ち込まない。

## 5. コミット規約

コミットメッセージの先頭には `Add:` / `Change:` / `Fix:` / `Remove:` / `Dev:` の 5 種のみを使用する。前 4 種の 1 行目には関数名・ファイル名・技術専門用語を書かず、使う人から見た変化を平易な日本語で記述する。

## 6. 検証ゲート（完了報告前に必須実行）

- 型・Svelte・フォーマットチェック: `bun run check`
- ユニットテスト: `bun test`
- プレイグラウンドビルド検証: `bun run build`
