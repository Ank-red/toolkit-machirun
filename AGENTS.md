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

## 2. プロジェクト概要・開発運用

**ANKRED Toolkit Machirun (`@ankred/toolkit-machirun`)** は、複数アプリ間で共通利用できる地図描画・Web Mercator XYZ タイル制御・安全な GeoJSON 正規化・立体交差対応道路グラフ構築と A* 経路探索・位置追跡・オプトイン式 WebCrypto E2EE テレメトリ基盤ライブラリ（Public / ライセンス `MPL-2.0`）。

- 利用ガイド・API 概要: [`README.md`](./README.md)
- 開発者向けガイド: [`README/DEVELOPMENT.md`](./README/DEVELOPMENT.md)
- 固有コーディング規約: [`README/CODING_STANDARDS.md`](./README/CODING_STANDARDS.md)
- 更新履歴: [`README/CHANGELOG.md`](./README/CHANGELOG.md)
- **ブランチ運用（`prime` 直コミット／直 push 禁止）**: 日常の開発・修正は `develop` ブランチへ集約し、全検証ゲート通過後に `origin/develop` へ push する。完成後に `develop` → `prime` の Pull Request を発行する。
- **リリース運用**: バージョンバンプ・`ank-release` 実行・タグ作成は開発者が実施し、エージェントは自動実行しない。
- **コミット接頭辞**: `Add:` / `Change:` / `Fix:` / `Remove:` / `Dev:` の 5 種のみを使用する（前 4 種の 1 行目には関数名・ファイル名・技術専門用語を書かず、使う人から見た変化を平易な日本語で記述する。裏方変更は `Dev:` とする）。

## 3. リポジトリ固有の境界制約

- **特定ワールド／アプリ情報の混入厳禁**: ソース・テスト・プレイグラウンド・ドキュメントに特定ワールド名・路線名・地名・アプリ専用ロジックを一切ハードコードしてはならない。
- **テレメトリの Fail-Closed 原則**: `TelemetryCollector` は既定 `optedIn = false` を維持し、未同意時の記録・送信を完全 No-Op に保つ。プレイヤー名・ワールド ID を収集・保持しない。
- **外部暗号／GIS ライブラリ不使用**: 暗号処理は WebCrypto 標準 API、座標計算・経路探索・Canvas 描画は純粋 TypeScript / Web 標準 API で完結させる。
- **ライセンス維持**: `MPL-2.0` と整合しないコードを持ち込まない。

## 4. 検証ゲート（完了報告前に必須実行）

- 型・Svelte・フォーマットチェック: `bun run check`
- ユニットテスト: `bun test`
- プレイグラウンドビルド検証: `bun run build`
