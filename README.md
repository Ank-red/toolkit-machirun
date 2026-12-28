# ANKRED Toolkit Machirun (`@ankred/toolkit-machirun` / `toolkit-machirun`)

複数アプリケーション間で共通利用できる **地図描画・座標変換・GeoJSON 検証・経路探索・位置追跡・E2EE テレメトリ・ローカル OSC 受信（OSCQuery 動的ポート＋共有リレー）・テレメトリ単一送信オーナー調停** 基盤ライブラリです。特定ワールドや路線に依存しない汎用 API と BeerCSS v5 + Svelte 5 コンポーネント、およびデスクトップ（Tauri / Rust）バックエンド向けクレートを提供します。

## インストール

### TypeScript / Svelte (`@ankred/toolkit-machirun`)

```json
{
  "dependencies": {
    "@ankred/toolkit-machirun": "^1.1.1"
  }
}
```

### Rust (`toolkit-machirun`)

```toml
[dependencies]
toolkit-machirun = "1.1"
```

## サブパス一覧

| サブパス                              | 内容                                                                                                          |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------------ |
| `@ankred/toolkit-machirun`            | 主要公開関数・クラス・型定義の一括エクスポート                                                                |
| `@ankred/toolkit-machirun/types`      | GeoJSON・座標変換・背景・マニフェスト・道路網・経路・テレメトリ型                                             |
| `@ankred/toolkit-machirun/geo`        | ワールド⇔地理座標変換、Web Mercator タイル算出、地物当たり判定                                                |
| `@ankred/toolkit-machirun/layers`     | 安全な GeoJSON パース、URL 検証、v1/v2 マニフェスト正規化、描画仕様                                           |
| `@ankred/toolkit-machirun/routing`    | 立体交差分離対応道路グラフ構築、スナップ、A* 最短経路探索・案内生成、停留所名正規化照合・連続停留所ルート合成 |
| `@ankred/toolkit-machirun/vr-minimap` | VR ミニマップ向け自動ズームビューポート算出、オフスクリーン Canvas PNG 描画                                   |
| `@ankred/toolkit-machirun/position`   | 指数移動平均による位置・速度・方位追跡クラス                                                                  |
| `@ankred/toolkit-machirun/telemetry`  | 既定オフのオプトイン収集器・WebCrypto E2EE 封筒暗号化／復号                                                   |
| `@ankred/toolkit-machirun/svelte`     | `MapCanvas`, `MapLayerPanel`, `MapFeatureSheet`, `MapRoutePanel`                                              |

## 開発者向けドキュメント

- 開発規約・構成・検証コマンド: [`AGENTS.md`](./AGENTS.md)
- 更新履歴: [`README/CHANGELOG.md`](./README/CHANGELOG.md)

## ライセンス

**`MPL-2.0`**（詳細は [`LICENSE`](./LICENSE) を参照）。
