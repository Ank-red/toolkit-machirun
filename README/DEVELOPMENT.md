# 開発者向けガイド（Development Guide）

## 1. ディレクトリ構成

```text
toolkit-machirun/
├── index.html                   # 合成データプレイグラウンドエントリ
├── scripts/
│   └── buildExports.ts          # 公開用 ESM・Svelte・型定義 (dist/) ビルダー
├── dist/                        # Git 追跡対象の公開成果物（build:exports で同期）
├── src/
│   ├── index.ts                 # ルート公開窓口
│   ├── svelte.ts                # ./svelte サブパス窓口
│   ├── routing/
│   │   └── index.ts             # ./routing サブパス窓口
│   ├── vr-minimap/
│   │   └── index.ts             # ./vr-minimap サブパス窓口
│   ├── main.ts                  # プレイグラウンド起動（exports 対象外）
│   ├── App.svelte               # 合成データ検証プレイグラウンド
│   ├── app.css                  # プレイグラウンド最小レイアウト
│   ├── app.d.ts                 # BeerCSS / Vite 型参照
│   ├── core/                    # Svelte 非依存の純粋 TS コアモジュール
│   │   ├── types.ts
│   │   ├── geo.ts
│   │   ├── layers.ts
│   │   ├── routing.ts
│   │   ├── stopMatching.ts
│   │   ├── multiStopRoute.ts
│   │   ├── vrMiniMap.ts
│   │   ├── position.ts
│   │   └── telemetry.ts
│   └── components/              # BeerCSS v5 + Svelte 5 汎用地図 UI
│       ├── MapCanvas.svelte
│       ├── MapLayerPanel.svelte
│       ├── MapFeatureSheet.svelte
│       └── MapRoutePanel.svelte
└── tests/                       # Bun 単体テスト
```

## 2. 開発・検証コマンド

```bash
bun install               # 依存関係のインストール
bun run dev               # プレイグラウンド起動
bun run build:exports     # 公開用 dist/ を再生成
bun run check             # dist 再生成 + svelte-check + bun check + bun fmt
bun test                  # 単体テスト実行
bun run build             # プレイグラウンド本番ビルド検証
```
