# 更新履歴

## [1.5.2] - 2027-01-02

### ✨ 追加

- 連続停留所経路の合成で道路吸着条件の指定と残余区間の保持に対応 ([`78dd875`](https://github.com/Ank-red/toolkit-machirun/commit/78dd875))

### 🐛 修正

- MapCanvasのlight-dark()テーマ色解決と動的テーマ追従を修正 ([`99af3b1`](https://github.com/Ank-red/toolkit-machirun/commit/99af3b1))

## [1.5.0] - 2027-01-02

### 🛠️ 変更・改善

- 移動ログの保持上限を6万件へ拡大し5分ごとの分割送信と通信回数の削減に対応 ([`98751f1`](https://github.com/Ank-red/toolkit-machirun/commit/98751f1))

## [1.4.0] - 2027-01-01

### ✨ 追加

- 移動ログに車両らしさの連続スコアと補正前の生カメラ向きを後方互換で保持できるよう拡張 ([`b6802f9`](https://github.com/Ank-red/toolkit-machirun/commit/b6802f9))

## [1.3.0] - 2026-12-31

### ✨ 追加

- 移動ログの記録をカーブや段差・移動手段の切替に合わせて高密度化し、記録精度と自動分割送信を強化 ([`06a7ed9`](https://github.com/Ank-red/toolkit-machirun/commit/06a7ed9))

## [1.2.0] - 2026-12-31

### ✨ 追加

- セッション世代管理とアトミック設定保存および描画と通信の安全検証を強化 ([`44ffcdd`](https://github.com/Ank-red/toolkit-machirun/commit/44ffcdd))

### 🐛 修正

- 空きポート自動割当モードでVRChatから現在位置を受信できない不具合を修正 ([`0cad695`](https://github.com/Ank-red/toolkit-machirun/commit/0cad695))

## [1.1.2-pre.1] - 2026-12-28

### ✨ 追加

- 空きポートでの現在地自動受信と複数アプリ同時起動時の移動ログ重複送信防止基盤を追加 ([`b93bd8d`](https://github.com/Ank-red/toolkit-machirun/commit/b93bd8d))

### 🛠️ 変更・改善

- 道路の実寸幅データに応じてズーム連動の線幅で地図を描画・選択できるように改善 ([`ae83129`](https://github.com/Ank-red/toolkit-machirun/commit/ae83129))

## [1.1.1-pre.5] - 2026-12-24

### 🐛 修正

- 道路の折れ点付近に接続する交差点で微小な折れ返しが生じる不具合を修正 ([`935fecd`](https://github.com/Ank-red/toolkit-machirun/commit/935fecd))

## [1.1.1-pre.4] - 2026-12-24

### 🐛 修正

- 高頻度の位置入力時に移動速度が更新されない不具合を修正 ([`4a08d0f`](https://github.com/Ank-red/toolkit-machirun/commit/4a08d0f))

## [1.1.1-pre.3] - 2026-12-24

### 🐛 修正

- 長い道路沿いの施設案内や立体交差の経路判定と地図描画の表示精度を改善 ([`9e8c55a`](https://github.com/Ank-red/toolkit-machirun/commit/9e8c55a))
- 徒歩移動時の方位ずれや公開鍵未取得時の平文送信を防ぐよう位置追跡と通信保護を強化 ([`d79f42e`](https://github.com/Ank-red/toolkit-machirun/commit/d79f42e))

## [1.1.1-pre.2] - 2026-12-24

### ✨ 追加

- カメラの向きと揺れから車両運転と徒歩を自動判別する機能を追加 ([`ca1e953`](https://github.com/Ank-red/toolkit-machirun/commit/ca1e953))
- 地図情報に測量範囲と移動手段の補助区分を扱えるようにした ([`5005df8`](https://github.com/Ank-red/toolkit-machirun/commit/5005df8))

### 🐛 修正

- 短い道路の名前と近くの同名重複を抑えて見やすく配置 ([`d5c8b37`](https://github.com/Ank-red/toolkit-machirun/commit/d5c8b37))
- 位置範囲のない背景画像を使わないようにし縦方向の位置ずれを補正 ([`104aad9`](https://github.com/Ank-red/toolkit-machirun/commit/104aad9))

## [1.1.1-pre.1] - 2026-12-23

### ✨ 追加

- 地図上で広場やロータリーの領域と環状区間を見分けやすく表示する区分を追加 ([`77f430b`](https://github.com/Ank-red/toolkit-machirun/commit/77f430b))

## [1.1.0] - 2026-12-23

### ✨ 追加

- 航空写真などの背景切替・高倍率拡大補完・鉄道路線表示に対応 ([`d9caeff`](https://github.com/Ank-red/toolkit-machirun/commit/d9caeff))

### 🛠️ 変更・改善

- 利用条件を単一の標準ライセンスへ統一 ([`179fb36`](https://github.com/Ank-red/toolkit-machirun/commit/179fb36))

### 🐛 修正

- 地図の範囲と倍率の制限・向き切替・検索精度と主要施設の表示を改善 ([`eb20184`](https://github.com/Ank-red/toolkit-machirun/commit/eb20184))

## [1.0.0] - 2026-12-22

### 🛠️ 変更・改善

- 地図とミニマップの画面外描画を省略し更新負荷を軽減 ([`558b467`](https://github.com/Ank-red/toolkit-machirun/commit/558b467))

### 🐛 修正

- 狭い画面での経路・レイヤー・詳細パネルの表示崩れを解消 ([`cbf0be2`](https://github.com/Ank-red/toolkit-machirun/commit/cbf0be2))
- 経路探索・案内・地図表示・検索・記録の不具合を修正 ([`aab2637`](https://github.com/Ank-red/toolkit-machirun/commit/aab2637))

## [1.0.0-pre.5] - 2026-12-22

### ✨ 追加

- トンネル道路の分離と下層での破線透過表示に対応 ([`fa6bd8f`](https://github.com/Ank-red/toolkit-machirun/commit/fa6bd8f))

## [1.0.0-pre.4] - 2026-12-22

### 🐛 修正

- 地図データの更新直後に古い情報が表示されないよう最新取得に対応 ([`6ccad7f`](https://github.com/Ank-red/toolkit-machirun/commit/6ccad7f))
- 移動記録の送信失敗時に記録を失わず時間区切りで連続送信できるよう改善 ([`23b3935`](https://github.com/Ank-red/toolkit-machirun/commit/23b3935))

## [1.0.0-pre.3] - 2026-12-22

### ✨ 追加

- 交差点に応じた自動拡大縮小ミニマップと連続停留所の経路結合機能を追加 ([`c1c7fe9`](https://github.com/Ank-red/toolkit-machirun/commit/c1c7fe9))

## [1.0.0-pre.2] - 2026-12-21

### ✨ 追加

- 地図の向き切替と現在地追従ボタン、移動手段の切替操作を追加 ([`528f641`](https://github.com/Ank-red/toolkit-machirun/commit/528f641))
- 地図の回転表示と進行方向追従、施設検索、マルチモーダル描画に対応 ([`5667d6c`](https://github.com/Ank-red/toolkit-machirun/commit/5667d6c))
- クラウドベクター地図読込とオプトイン位置送信基盤を追加 ([`20a9c6b`](https://github.com/Ank-red/toolkit-machirun/commit/20a9c6b))

### 🛠️ 変更・改善

- 自動車・交通機関・徒歩に応じた経路案内と進行状況の判定を改善 ([`74a7578`](https://github.com/Ank-red/toolkit-machirun/commit/74a7578))
- クラウド地図読込と位置送信の設定を外部注入方式に統一 ([`5238347`](https://github.com/Ank-red/toolkit-machirun/commit/5238347))

### 🐛 修正

- 地図の読み込みや操作変更が描画へ反映されない不具合を修正 ([`b645991`](https://github.com/Ank-red/toolkit-machirun/commit/b645991))

## [1.0.0-pre.1] - 2026-12-20

### ✨ 追加

- Machirun 共通の地図描画・経路探索・位置追跡・移動ログ暗号化基盤を公開 ([`1ad7882`](https://github.com/Ank-red/toolkit-machirun/commit/1ad7882))
