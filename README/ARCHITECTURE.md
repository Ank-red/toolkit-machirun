# ARCHITECTURE — toolkit-machirun

> 本ドキュメントは `ank-architecture` により自動生成されます。手動追記は `<!-- manual:start -->` 〜 `<!-- manual:end -->` 内に記載してください。

## 1. 戦区サマリー & レイヤー別モジュール一覧

- 解析対象モジュール数: **35**
- 総行数: **13,150** 行
- 800 行超ファイル数: **0**
- doc 未記載の公開要素数: **0**

| レイヤー          | ファイル                                   | 行数 | 要約                                                                                            |
| :---------------- | :----------------------------------------- | ---: | :---------------------------------------------------------------------------------------------- |
| `dist-playground` | `dist-playground/assets/index-BOJ61X1t.js` |    3 | —                                                                                               |
| `scripts`         | `scripts/buildExports.ts`                  |  595 | node_modules/@ankred/toolkit-machirun 配下が Vite 6/7/8 (Rolldown)・Astro・                     |
| `src`             | `src/app.d.ts`                             |    3 | —                                                                                               |
| `src/core`        | `src/core/assetUrl.ts`                     |  177 | 地図アセット・マニフェスト相対 URL の安全検証・解決モジュール（./layers.ts から再エクスポート） |
| `src/core`        | `src/core/cloud.ts`                        |  616 | クラウド地図カタログ・バンドル取得モジュール                                                    |
| `src/core`        | `src/core/cloudEndpoints.ts`               |  229 | クラウド地図向け経路端点候補抽出・最寄り道路ノード解決モジュール                                |
| `src/core`        | `src/core/cloudTelemetry.ts`               |  374 | オプトイン式クラウドテレメトリ送信アダプタ（./cloud.ts から再エクスポート）                     |
| `src/core`        | `src/core/geo.ts`                          |  577 | 座標変換・Web Mercator タイル算出・地物当たり判定モジュール                                     |
| `src/core`        | `src/core/geoHitTest.ts`                   |  251 | 地図地物のスクリーン空間当たり判定モジュール（./geo.ts から再エクスポート）                     |
| `src/core`        | `src/core/layers.ts`                       |  740 | 地図レイヤー・マニフェスト正規化・安全な GeoJSON 検証モジュール                                 |
| `src/core`        | `src/core/mapCanvasBackground.ts`          |  312 | 地図背景（グリッド／画像／XYZ タイル）およびスケールバー描画モジュール                          |
| `src/core`        | `src/core/mapCanvasBounds.ts`              |  193 | 地図キャンバスの空間カリング用地理境界（AABB）計算・キャッシュモジュール                        |
| `src/core`        | `src/core/mapCanvasLabels.ts`              |  258 | 地図ラベルキュー・2D AABB 衝突回避モジュール（mapCanvasRenderer.ts 内部用）                     |
| `src/core`        | `src/core/mapCanvasOverlays.ts`            |  312 | 地図オーバーレイ（マルチモーダル経路・検索ハイライト・現在地マーカー）描画モジュール            |
| `src/core`        | `src/core/mapCanvasRenderer.ts`            |  638 | HTML5 2D Canvas 地図描画ヘルパー（MapCanvas.svelte 内部用）                                     |
| `src/core`        | `src/core/mapCanvasRoadCache.ts`           |  272 | 道路レイヤーのセグメント分解・種別ソート結果キャッシュ（mapCanvasRenderer.ts 内部用）           |
| `src/core`        | `src/core/multiStopRoute.ts`               |  320 | 連続停留所ルートキャッシュ構築・動的マルチストップ合成モジュール                                |
| `src/core`        | `src/core/position.ts`                     |  421 | 位置追跡・平滑化・進行方向自動方位補正モジュール                                                |
| `src/core`        | `src/core/roadGraph.ts`                    |  775 | 道路グラフ自動構築モジュール（内部共通・./routing から再エクスポート）                          |
| `src/core`        | `src/core/routeGuidance.ts`                |  435 | 経路案内ステップ生成・マイクロステップ統合・進行状況評価モジュール                              |
| `src/core`        | `src/core/routing.ts`                      |  724 | 道路グラフスナップ・マルチモーダル時間最適 A* 経路探索モジュール                                |
| `src/core`        | `src/core/search.ts`                       |  419 | 地図地物の横断検索・建物ポリゴンからの非表示 POI 逆引きモジュール                               |
| `src/core`        | `src/core/stopMatching.ts`                 |  553 | 停留所名正規化・複数標柱照合モジュール                                                          |
| `src/core`        | `src/core/telemetry.ts`                    |  786 | オプトイン式・WebCrypto E2EE テレメトリ収集／暗号化モジュール                                   |
| `src/core`        | `src/core/transitGraphData.ts`             |  478 | 公共交通（transit）データ抽出・路線停留所紐付け・案内生成ヘルパー                               |
| `src/core`        | `src/core/transitRouting.ts`               |  499 | 公共交通（transit）動的マルチモーダル経路探索モジュール（routing.ts 内部用）                    |
| `src/core`        | `src/core/types.ts`                        |  773 | 特定ワールド・アプリ固有の名称を持たない汎用地図・経路探索・位置追跡・                          |
| `src/core`        | `src/core/vrMiniMap.ts`                    |  636 | VR ミニマップ用自動ズームビューポート算出・オフスクリーン描画モジュール                         |
| `src/core`        | `src/core/vrMiniMapRender.ts`              |  334 | VR ミニマップ用レイヤー絞り込み・オフスクリーン Canvas 描画モジュール                           |
| `src`             | `src/index.ts`                             |  196 | Svelte 非依存の共通地図・座標変換・レイヤー検証・経路探索・位置追跡・                           |
| `src`             | `src/main.ts`                              |    9 | —                                                                                               |
| `src/routing`     | `src/routing/index.ts`                     |   43 | 道路グラフ自動構築・スナップ・マルチモーダル時間最適 A* 経路探索・                              |
| `src`             | `src/svelte.ts`                            |  160 | BeerCSS v5 + Svelte 5 ベースの地図・パネル・詳細シートコンポーネントと                          |
| `src/vr-minimap`  | `src/vr-minimap/index.ts`                  |   28 | VR ミニマップ向け自動ズームビューポート算出・オフスクリーン Canvas PNG 描画 API および          |
| `root`            | `vite.config.ts`                           |   11 | —                                                                                               |

## 2. モジュール依存関係図

モジュール数が 30 件を超えているため、レイヤー単位に集約して表示しています。

```mermaid
flowchart LR
  n_dist_playground["dist-playground (1)"]
  n_root["root (1)"]
  n_scripts["scripts (1)"]
  n_src["src (4)"]
  n_src_core["src/core (26)"]
  n_src_routing["src/routing (1)"]
  n_src_vr_minimap["src/vr-minimap (1)"]
  n_src --> n_src_core
  n_src_routing --> n_src_core
  n_src_vr_minimap --> n_src_core
```

## 3. 公開型・Discriminated Union・Rust 型カタログ

| 種別                  | 型名                                 | ファイル                          | 説明                                                                                                             |
| :-------------------- | :----------------------------------- | :-------------------------------- | :--------------------------------------------------------------------------------------------------------------- |
| `interface`           | `BuildExportsOptions`                | `scripts/buildExports.ts`         | buildToolkitMachirunExports のオプション                                                                         |
| `interface`           | `FetchCloudMapOptions`               | `src/core/cloud.ts`               | fetchCloudMapBundle の取得設定オプション                                                                         |
| `interface`           | `CloudMapBundle`                     | `src/core/cloud.ts`               | クラウドから一括読込・正規化済みの地図バンドル                                                                   |
| `interface`           | `CloudTelemetrySenderOptions`        | `src/core/cloudTelemetry.ts`      | CloudTelemetrySender の設定オプション（送信先 URL は外部注入）                                                   |
| `interface`           | `TileCoord`                          | `src/core/geo.ts`                 | XYZ タイル座標（整数）                                                                                           |
| `interface`           | `XyzTileQueryConfig`                 | `src/core/geo.ts`                 | 可視 XYZ タイル列算出のオプション                                                                                |
| `interface`           | `HitTestOptions`                     | `src/core/geoHitTest.ts`          | 地物当たり判定のオプション                                                                                       |
| `interface`           | `ParseGeoJsonOptions`                | `src/core/layers.ts`              | GeoJSON 安全パースのオプション                                                                                   |
| `interface`           | `NormalizeManifestOptions`           | `src/core/layers.ts`              | マニフェスト正規化のオプション                                                                                   |
| `interface`           | `CanvasImageCacheEntry`              | `src/core/mapCanvasBackground.ts` | タイル／背景画像の読込キャッシュエントリ                                                                         |
| `interface`           | `CanvasThemeColors`                  | `src/core/mapCanvasBackground.ts` | テーマ色トークン                                                                                                 |
| `interface`           | `CanvasBackgroundDrawParams`         | `src/core/mapCanvasBackground.ts` | 背景描画の入力パラメータ                                                                                         |
| `interface`           | `ScreenAabb`                         | `src/core/mapCanvasLabels.ts`     | 2D 軸並行境界ボックス（スクリーン CSS px）                                                                       |
| `interface`           | `CanvasLabelCandidate`               | `src/core/mapCanvasLabels.ts`     | 後段描画ラベルの 1 件分の配置候補                                                                                |
| `interface`           | `MapCanvasRenderParams`              | `src/core/mapCanvasRenderer.ts`   | 1 フレーム描画に必要な入力セット                                                                                 |
| `type`                | `RoadClassKind`                      | `src/core/mapCanvasRoadCache.ts`  | 道路種別識別子                                                                                                   |
| `interface`           | `CachedRoadSegment`                  | `src/core/mapCanvasRoadCache.ts`  | レイヤー色・選択状態から独立したキャッシュ済み道路セグメント                                                     |
| `interface`           | `CachedRoadLayerData`                | `src/core/mapCanvasRoadCache.ts`  | MapFeatureCollection ごとの事前分類・ソート済み道路キャッシュ                                                    |
| `interface`           | `RoadSegmentDrawItem`                | `src/core/mapCanvasRoadCache.ts`  | 1 フレームの 2 パス描画にそのまま渡す解決済み道路セグメント                                                      |
| `interface`           | `SequentialStopsRoute`               | `src/core/multiStopRoute.ts`      | 解決済み停留所列に対する静的区間ルートキャッシュ                                                                 |
| `interface`           | `BuildSequentialStopsRouteOptions`   | `src/core/multiStopRoute.ts`      | buildSequentialStopsRoute のオプション                                                                           |
| `interface`           | `ComposeActiveMultiStopRouteOptions` | `src/core/multiStopRoute.ts`      | composeActiveMultiStopRoute のオプション                                                                         |
| `interface`           | `PositionTrackerOptions`             | `src/core/position.ts`            | PositionTracker の設定オプション                                                                                 |
| `type`                | `PositionListener`                   | `src/core/position.ts`            | 位置更新購読コールバック                                                                                         |
| `interface`           | `RoadGraphInputLayer`                | `src/core/roadGraph.ts`           | 道路グラフ構築入力レイヤー                                                                                       |
| `interface`           | `BuildRoadGraphOptions`              | `src/core/roadGraph.ts`           | buildRoadGraphFromGeoJson のオプション                                                                           |
| `interface`           | `EvaluateRouteProgressOptions`       | `src/core/routeGuidance.ts`       | 進行状況評価のオプション                                                                                         |
| `interface`           | `GuidanceHop`                        | `src/core/routeGuidance.ts`       | 経路ホップ表現（routing.ts 内部共通）                                                                            |
| `interface`           | `RoadSnapResult`                     | `src/core/routing.ts`             | グラフスナップ結果                                                                                               |
| `interface`           | `SnapToRoadOptions`                  | `src/core/routing.ts`             | snapPositionToRoadGraph のオプション                                                                             |
| `interface`           | `FindRouteOptions`                   | `src/core/routing.ts`             | 経路探索のオプション                                                                                             |
| `interface`           | `SearchMapFeaturesOptions`           | `src/core/search.ts`              | searchMapFeatures の検索オプション                                                                               |
| `interface`           | `FindNearestPlaceOptions`            | `src/core/search.ts`              | findNearestPlaceAtScreenPoint の検索オプション                                                                   |
| `interface`           | `StopLocationInput`                  | `src/core/stopMatching.ts`        | 停留所照合時に渡せる任意座標情報                                                                                 |
| `interface`           | `StopSequenceInput`                  | `src/core/stopMatching.ts`        | 連続停留所照合の入力エントリ                                                                                     |
| `type`                | `StopMatchSource`                    | `src/core/stopMatching.ts`        | 停留所座標の解決元種別                                                                                           |
| `interface`           | `ResolvedStopWorldPoint`             | `src/core/stopMatching.ts`        | 解決済み停留所ワールド座標                                                                                       |
| `interface`           | `ResolveStopSequenceOptions`         | `src/core/stopMatching.ts`        | resolveStopSequenceWorldPoints のオプション                                                                      |
| `interface`           | `GeneratedTelemetryKeyPair`          | `src/core/telemetry.ts`           | generateTelemetryKeyPair の返り値                                                                                |
| `interface`           | `EncryptTelemetryOptions`            | `src/core/telemetry.ts`           | encryptTelemetryBatch のオプション                                                                               |
| `interface`           | `TelemetryCollectorOptions`          | `src/core/telemetry.ts`           | TelemetryCollector の設定オプション                                                                              |
| `interface`           | `PendingTelemetryBatch`              | `src/core/telemetry.ts`           | peekPendingBatches() が返す未送信バケットと消費件数の組                                                          |
| `interface`           | `TransitStop`                        | `src/core/transitGraphData.ts`    | 抽出済み停留所データ                                                                                             |
| `interface`           | `TransitLine`                        | `src/core/transitGraphData.ts`    | 抽出済み路線データ                                                                                               |
| `interface`           | `AttachedStop`                       | `src/core/transitGraphData.ts`    | 路線へ紐付けられた停留所                                                                                         |
| `interface`           | `TransitEdge`                        | `src/core/transitGraphData.ts`    | マルチモーダルグラフ上の有向エッジ                                                                               |
| `interface`           | `BuiltLegItem`                       | `src/core/transitGraphData.ts`    | 区間と先頭エッジ ID の組                                                                                         |
| `interface`           | `TransitRouteBuildResult`            | `src/core/transitRouting.ts`      | 動的マルチモーダル経路探索結果（内部受け渡し用）                                                                 |
| `type`                | `MapLayerCategory`                   | `src/core/types.ts`               | 地図レイヤーの汎用カテゴリ識別子                                                                                 |
| `type`                | `TravelMode`                         | `src/core/types.ts`               | 経路探索および表示の移動手段                                                                                     |
| `type`                | `MapOrientationMode`                 | `src/core/types.ts`               | 地図回転の向き追従モード                                                                                         |
| `type`                | `GeoPosition`                        | `src/core/types.ts`               | GeoJSON 座標タプル（経度, 緯度[, 標高 m]）                                                                       |
| `interface`           | `GeoPoint`                           | `src/core/types.ts`               | 地理座標（CRS84 基準、角度単位: 度、標高単位: メートル）                                                         |
| `interface`           | `WorldPoint`                         | `src/core/types.ts`               | 3D ワールド空間座標（右手/左手系の水平 X-Z、鉛直 Y、単位: メートル）                                             |
| `interface`           | `GeoBounds`                          | `src/core/types.ts`               | 地理座標系の軸並行境界矩形（度）                                                                                 |
| `interface`           | `WorldBounds2D`                      | `src/core/types.ts`               | ワールド水平面（X-Z）の軸並行境界矩形（メートル）                                                                |
| `interface`           | `WorldCoordinateTransform`           | `src/core/types.ts`               | ワールド座標 (x, y, z) と CRS84 地理座標 [lon, lat] の可逆変換パラメータ                                         |
| `interface`           | `ScreenPoint`                        | `src/core/types.ts`               | スクリーン座標（CSS ピクセル、左上原点）                                                                         |
| `interface`           | `MapViewport`                        | `src/core/types.ts`               | 地図ビューポート（Web Mercator 投影パラメータ）                                                                  |
| `interface`           | `PointGeometry`                      | `src/core/types.ts`               | GeoJSON Point ジオメトリ                                                                                         |
| `interface`           | `LineStringGeometry`                 | `src/core/types.ts`               | GeoJSON LineString ジオメトリ                                                                                    |
| `interface`           | `MultiLineStringGeometry`            | `src/core/types.ts`               | GeoJSON MultiLineString ジオメトリ                                                                               |
| `interface`           | `PolygonGeometry`                    | `src/core/types.ts`               | GeoJSON Polygon ジオメトリ                                                                                       |
| `type`                | `MapGeometry`                        | `src/core/types.ts`               | 対応する GeoJSON ジオメトリの Discriminated Union                                                                |
| `interface`           | `MapFeatureProperties`               | `src/core/types.ts`               | 地図地物の属性辞書                                                                                               |
| `interface`           | `MapFeature`                         | `src/core/types.ts`               | 単一の地図地物（GeoJSON Feature）                                                                                |
| `interface`           | `MapFeatureCollection`               | `src/core/types.ts`               | 地図地物の集合（GeoJSON FeatureCollection）                                                                      |
| `discriminated-union` | `MapBackgroundConfig`                | `src/core/types.ts`               | 地図背景設定の Discriminated Union                                                                               |
| `interface`           | `XyzTileRef`                         | `src/core/types.ts`               | 描画中 XYZ タイルの参照情報                                                                                      |
| `interface`           | `CategoryVisualSpec`                 | `src/core/types.ts`               | カテゴリ別の宣言的描画仕様                                                                                       |
| `interface`           | `MapLayerManifestEntry`              | `src/core/types.ts`               | レイヤー一覧マニフェストの単一エントリ                                                                           |
| `interface`           | `MapTileManifestEntry`               | `src/core/types.ts`               | マニフェストのタイル背景定義                                                                                     |
| `interface`           | `LegacyMapLayerEntry`                | `src/core/types.ts`               | 互換用レガシーレイヤー定義（v1 形式）                                                                            |
| `interface`           | `MapManifestV1`                      | `src/core/types.ts`               | 地図マニフェスト v1（レガシー形式）                                                                              |
| `interface`           | `MapManifestV2`                      | `src/core/types.ts`               | 地図マニフェスト v2（標準形式）                                                                                  |
| `type`                | `MapManifest`                        | `src/core/types.ts`               | 地図マニフェスト（v1 / v2 Union）                                                                                |
| `interface`           | `MapLayerSource`                     | `src/core/types.ts`               | 読み込み済みレイヤーデータ                                                                                       |
| `interface`           | `MapFeatureHit`                      | `src/core/types.ts`               | 当たり判定結果                                                                                                   |
| `type`                | `RoadStructure`                      | `src/core/types.ts`               | 道路区間の構造種別（地上・橋梁・トンネル）                                                                       |
| `interface`           | `RoadNode`                           | `src/core/types.ts`               | 道路ネットワークのノード（交差点・端点・中間接続点）                                                             |
| `interface`           | `RoadEdge`                           | `src/core/types.ts`               | 道路ネットワークのエッジ（有向または双方向区間）                                                                 |
| `interface`           | `RoadGraph`                          | `src/core/types.ts`               | 経路探索用道路グラフ                                                                                             |
| `type`                | `RouteGuidanceManeuver`              | `src/core/types.ts`               | 経路案内マヌーバ種別                                                                                             |
| `interface`           | `RouteGuidanceStep`                  | `src/core/types.ts`               | 経路案内ステップ                                                                                                 |
| `interface`           | `RouteLeg`                           | `src/core/types.ts`               | マルチモーダル経路の単一区間                                                                                     |
| `interface`           | `RoutePlan`                          | `src/core/types.ts`               | 探索された経路計画                                                                                               |
| `interface`           | `RouteProgress`                      | `src/core/types.ts`               | 現在地に対する経路進行状況                                                                                       |
| `type`                | `PositionSampleSource`               | `src/core/types.ts`               | 位置サンプルの入力元種別                                                                                         |
| `interface`           | `PositionSample`                     | `src/core/types.ts`               | 単一の位置サンプル                                                                                               |
| `interface`           | `PositionSnapshot`                   | `src/core/types.ts`               | 位置追跡器の最新平滑化スナップショット                                                                           |
| `interface`           | `MapSearchResult`                    | `src/core/types.ts`               | 全レイヤー横断検索の単一ヒット結果                                                                               |
| `interface`           | `TelemetryPublicKeyConfig`           | `src/core/types.ts`               | テレメトリ受信側公開鍵設定（P-256 非圧縮 65 バイト Base64URL）                                                   |
| `interface`           | `TelemetryBatchSample`               | `src/core/types.ts`               | 匿名化・時刻丸め済みテレメトリ単一サンプル                                                                       |
| `interface`           | `TelemetryBatchPayload`              | `src/core/types.ts`               | 暗号化前のテレメトリ送信バッチ（プレイヤー名・ワールド ID を含まない）                                           |
| `interface`           | `EncryptedTelemetryEnvelope`         | `src/core/types.ts`               | WebCrypto E2EE 暗号化済みテレメトリ封筒                                                                          |
| `interface`           | `MapDataSourceOption`                | `src/core/types.ts`               | UI パネル用のデータソース選択肢                                                                                  |
| `interface`           | `RouteEndpointOption`                | `src/core/types.ts`               | 経路パネル用の出発地／目的地選択肢                                                                               |
| `interface`           | `MapCatalogWorldEntry`               | `src/core/types.ts`               | クラウド地図カタログ内の単一ワールド定義                                                                         |
| `interface`           | `MapCatalogV1`                       | `src/core/types.ts`               | クラウド地図カタログ（スキーマ版 1）                                                                             |
| `interface`           | `PlainTelemetryBatchV1`              | `src/core/types.ts`               | 受信側公開鍵未設定時に用いる平文テレメトリ送信バッチ（スキーマ版 1、ワールド ID 非保持）                         |
| `interface`           | `CloudTelemetryPublicKeyResponse`    | `src/core/types.ts`               | クラウドテレメトリ公開鍵取得 API のレスポンス（ワールド ID 非保持）                                              |
| `interface`           | `EntranceCandidateProperties`        | `src/core/types.ts`               | 観測データから推定された建物入口候補地物の属性                                                                   |
| `interface`           | `MiniMapPositionInput`               | `src/core/vrMiniMap.ts`           | 自動ズームミニマップの現在位置・方位入力                                                                         |
| `interface`           | `AutoZoomMiniMapViewportOptions`     | `src/core/vrMiniMap.ts`           | computeAutoZoomMiniMapViewport の入力オプション                                                                  |
| `interface`           | `RenderNavigationMiniMapOptions`     | `src/core/vrMiniMapRender.ts`     | renderNavigationMiniMapDataUrl / renderNavigationMiniMapPngBase64 / renderNavigationMiniMapRgba の入力オプション |
| `interface`           | `NavigationMiniMapRgbaResult`        | `src/core/vrMiniMapRender.ts`     | renderNavigationMiniMapRgba の描画結果                                                                           |
| `interface`           | `MapCanvasProps`                     | `src/svelte.ts`                   | MapCanvas コンポーネントが受け取る Props                                                                         |
| `interface`           | `MapLayerPanelProps`                 | `src/svelte.ts`                   | MapLayerPanel コンポーネントが受け取る Props                                                                     |
| `interface`           | `MapFeatureSheetProps`               | `src/svelte.ts`                   | MapFeatureSheet コンポーネントが受け取る Props                                                                   |
| `interface`           | `MapRoutePanelProps`                 | `src/svelte.ts`                   | MapRoutePanel コンポーネントが受け取る Props                                                                     |

## 4. 公開関数・Tauri コマンド仕様一覧

| 種別       | シグネチャ                                                                                                                                                                                                     | ファイル                          | 説明                                                                                        |
| :--------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------- | :------------------------------------------------------------------------------------------ |
| `function` | `export async function buildToolkitMachirunExports( rootDir: string = path.resolve(import.meta.dir, ".."), options: BuildExportsOptions =`                                                                     | `scripts/buildExports.ts`         | src/ から公開用 dist/（純粋 ESM JS・TS 除去済み .svelte・.d.ts）を生成する                  |
| `function` | `export function validateMapAssetUrl(rawUrl: string): string \| null`                                                                                                                                          | `src/core/assetUrl.ts`            | 地図アセット・タイル・GeoJSON の URL を安全検証する                                         |
| `function` | `export function resolveManifestAssetUrl( rawUrl: string, manifestUrl?: string, ): string \| null`                                                                                                             | `src/core/assetUrl.ts`            | マニフェスト内のアセット URL を安全に検証・解決する                                         |
| `function` | `export function assertSafeMapAssetUrl( rawUrl: string, label: string, manifestUrl?: string, ): string`                                                                                                        | `src/core/assetUrl.ts`            | URL を解決・検証し、不正な場合はラベル付きの例外を送出する                                  |
| `function` | `export function normalizeMapCatalog( raw: unknown, catalogUrl?: string, ): MapCatalogV1`                                                                                                                      | `src/core/cloud.ts`               | クラウド地図カタログ JSON を Fail-Closed で検証・正規化する                                 |
| `function` | `export async function fetchCloudMapBundle( options: FetchCloudMapOptions =`                                                                                                                                   | `src/core/cloud.ts`               | クラウド地図カタログ／マニフェスト・全レイヤー・道路グラフを一括取得・正規化する            |
| `function` | `export function extractNamedRouteEndpoints( layers: readonly MapLayerSource[], roadGraph: RoadGraph, transform: WorldCoordinateTransform, maxSnapDistanceM: number = DEFAULT_MAX_SNAP_DISTANCE_M,`            | `src/core/cloudEndpoints.ts`      | 名前付き地物を最寄り道路ノードへ対応付け、ID 一意の経路端点候補一覧を生成する               |
| `function` | `export function resolveFeatureNearestRoadNodeId( feature: MapFeature, roadGraph: RoadGraph, transform: WorldCoordinateTransform, maxSnapDistanceM: number = DEFAULT_MAX_SNAP_DISTANCE_M,`                     | `src/core/cloudEndpoints.ts`      | 指定地物の代表座標をワールド空間へ変換し、最寄りの道路ノード ID を返す                      |
| `function` | `export function worldToGeo( point: WorldPoint, transform: WorldCoordinateTransform, ): GeoPoint`                                                                                                              | `src/core/geo.ts`                 | ワールド座標 (x, y, z) を CRS84 地理座標 { lon, lat, alt } へ変換する                       |
| `function` | `export function geoToWorld( geo: GeoPoint, transform: WorldCoordinateTransform, ): WorldPoint`                                                                                                                | `src/core/geo.ts`                 | CRS84 地理座標 { lon, lat, alt } をワールド座標 (x, y, z) へ逆変換する                      |
| `function` | `export function projectGeoToScreen( geo: GeoPoint, viewport: MapViewport, ): ScreenPoint`                                                                                                                     | `src/core/geo.ts`                 | 地理座標を Web Mercator 基準のスクリーン座標へ投影する                                      |
| `function` | `export function unprojectScreenToGeo( screen: ScreenPoint, viewport: MapViewport, ): GeoPoint`                                                                                                                | `src/core/geo.ts`                 | スクリーン座標を Web Mercator 逆投影で地理座標へ変換する                                    |
| `function` | `export function computeGeoBoundsFromFeatures( collections: readonly MapFeatureCollection[], ): GeoBounds \| null`                                                                                             | `src/core/geo.ts`                 | 複数の FeatureCollection から包含地理境界を算出する                                         |
| `function` | `export function lonLatToWebMercatorTile( lon: number, lat: number, zoom: number, ): TileCoord`                                                                                                                | `src/core/geo.ts`                 | 地理座標と整数ズームレベルから Web Mercator XYZ タイル番号を算出する                        |
| `function` | `export function webMercatorTileToGeoBounds( z: number, x: number, y: number, ): GeoBounds`                                                                                                                    | `src/core/geo.ts`                 | Web Mercator XYZ タイル番号から対応する地理境界を算出する                                   |
| `function` | `export function computeVisibleXyzTiles( viewport: MapViewport, config: XyzTileQueryConfig, ): readonly XyzTileRef[]`                                                                                          | `src/core/geo.ts`                 | 現在のビューポートに表示される XYZ タイル一覧を算出する                                     |
| `function` | `export function boundsIntersect(a: GeoBounds, b: GeoBounds): boolean`                                                                                                                                         | `src/core/geo.ts`                 | 2 つの地理境界が重なるか判定する                                                            |
| `function` | `export function isPlanarWorldGeoJson( collection: MapFeatureCollection, ): boolean`                                                                                                                           | `src/core/geo.ts`                 | GeoJSON コレクションが平面ワールド座標（\|x\| > 180 または \|y\| > 90）を含むか判定する     |
| `function` | `export function convertWorldGeoJsonToCrs84( collection: MapFeatureCollection, transform: WorldCoordinateTransform = DEFAULT_WORLD_COORDINATE_TRANSFORM, ): MapFeatureCollection`                              | `src/core/geo.ts`                 | 平面ワールド座標 [x, z, y?] の GeoJSON を CRS84 [lon, lat, alt?] へ純粋変換する             |
| `function` | `export function hitTestMapFeatures( screen: ScreenPoint, layers: readonly MapLayerSource[], viewport: MapViewport, options: HitTestOptions =`                                                                 | `src/core/geoHitTest.ts`          | スクリーン座標に対してレイヤー群の地物当たり判定を行う                                      |
| `function` | `export function isMapLayerCategory(value: unknown): value is MapLayerCategory`                                                                                                                                | `src/core/layers.ts`              | 指定文字列が有効な MapLayerCategory か判定する                                              |
| `function` | `export function parseSafeGeoJson( input: unknown, options: ParseGeoJsonOptions =`                                                                                                                             | `src/core/layers.ts`              | GeoJSON をプロトタイプ汚染防御・有限値検査付きで安全に解析する                              |
| `function` | `export function normalizeMapManifest( raw: unknown, options: NormalizeManifestOptions =`                                                                                                                      | `src/core/layers.ts`              | v1 / v2 形式の地図マニフェストを統一 MapManifestV2 へ正規化する                             |
| `function` | `export function resolveCategorySpec( category: MapLayerCategory \| string \| undefined, ): CategoryVisualSpec`                                                                                                | `src/core/layers.ts`              | レイヤーのカテゴリから描画仕様を解決する                                                    |
| `function` | `export function searchMapFeatures( layers: readonly MapLayerSource[], options: SearchMapFeaturesOptions =`                                                                                                    | `src/core/layers.ts`              | 表示・非表示を問わず全レイヤー横断で地図地物を検索する                                      |
| `function` | `export function findNearestPlaceAtScreenPoint( pointPx: ScreenPoint, layers: readonly MapLayerSource[], viewport: MapViewport, options: FindNearestPlaceOptions =`                                            | `src/core/layers.ts`              | スクリーンクリック位置の最寄り施設を解決する（建物内部の非表示 POI 逆引き対応）             |
| `function` | `export function getBearingDeg(vp: MapViewport): number`                                                                                                                                                       | `src/core/mapCanvasBackground.ts` | ビューポートから正規化済みの回転角（度）を取り出す                                          |
| `function` | `export function drawMapBackground(params: CanvasBackgroundDrawParams): void`                                                                                                                                  | `src/core/mapCanvasBackground.ts` | 背景層（グリッド／単一画像／XYZ タイル）を単一回転変換下で描画する                          |
| `function` | `export function drawMapScaleBar( ctx: CanvasRenderingContext2D, vp: MapViewport, theme: CanvasThemeColors, ): void`                                                                                           | `src/core/mapCanvasBackground.ts` | 左下に縮尺スケールバーをスクリーン水平で描画する                                            |
| `function` | `export function getFeatureGeoBounds(feature: MapFeature): GeoBounds \| null`                                                                                                                                  | `src/core/mapCanvasBounds.ts`     | 地物の地理 AABB を算出し、WeakMap にキャッシュして返す                                      |
| `function` | `export function computeViewportGeoBounds( viewport: MapViewport, width: number, height: number, padPx: number = DEFAULT_VIEWPORT_PAD_PX,`                                                                     | `src/core/mapCanvasBounds.ts`     | ビューポート四隅を余白付き・回転考慮で逆投影し、包含する地理 AABB を O(1) で返す            |
| `function` | `export function intersectsGeoBounds(a: GeoBounds, b: GeoBounds): boolean`                                                                                                                                     | `src/core/mapCanvasBounds.ts`     | 2 つの地理境界 AABB が交差するか判定する（境界接触を含む）                                  |
| `function` | `export function screenAabbOverlaps(a: ScreenAabb, b: ScreenAabb): boolean`                                                                                                                                    | `src/core/mapCanvasLabels.ts`     | 2 つのスクリーン AABB が重なるか判定する                                                    |
| `function` | `export function computeLabelAabb( candidate: Pick< CanvasLabelCandidate, "x" \| "y" \| "align" \| "baseline" \| "paddingPx" >,`                                                                               | `src/core/mapCanvasLabels.ts`     | テキストサイズと配置基準からスクリーン AABB を算出する                                      |
| `function` | `export function drawHighlightedFeaturesOverlay( ctx: CanvasRenderingContext2D, vp: MapViewport, highlighted: readonly MapSearchResult[] \| undefined, theme: CanvasThemeColors,`                              | `src/core/mapCanvasOverlays.ts`   | 検索ハイライトピンを親レイヤー非表示時でも前面へ描画する                                    |
| `function` | `export function drawRouteOverlay( ctx: CanvasRenderingContext2D, vp: MapViewport, routePlan: RoutePlan \| null, transform: WorldCoordinateTransform \| undefined,`                                            | `src/core/mapCanvasOverlays.ts`   | 経路計画（マルチモーダル区間または単一線）を描画する                                        |
| `function` | `export function drawCurrentPositionOverlay( ctx: CanvasRenderingContext2D, vp: MapViewport, position: PositionSample \| PositionSnapshot \| null, transform: WorldCoordinateTransform \| undefined,`          | `src/core/mapCanvasOverlays.ts`   | 現在地ドットと回転整合済みの方位矢印を描画する                                              |
| `function` | `export function renderMapCanvasFrame(params: MapCanvasRenderParams): void`                                                                                                                                    | `src/core/mapCanvasRenderer.ts`   | 地図フレーム全体を 2D Canvas へ描画する                                                     |
| `function` | `export function isDarkColor(color: string): boolean`                                                                                                                                                          | `src/core/mapCanvasRenderer.ts`   | CSS 色文字列（3/4/6/8 桁 hex・カンマ/スペース区切り rgb()/rgba()）が暗色か判定する          |
| `function` | `export function getCachedRoadLayerData( collection: MapFeatureCollection, ): CachedRoadLayerData`                                                                                                             | `src/core/mapCanvasRoadCache.ts`  | 道路 MapFeatureCollection から事前分類・ソート済みのセグメントデータをキャッシュ取得する    |
| `function` | `export function resolveVisibleRoadSegments( cachedSegments: readonly CachedRoadSegment[], vp: MapViewport, viewportBounds: GeoBounds, layerId: string,`                                                       | `src/core/mapCanvasRoadCache.ts`  | キャッシュ済み道路セグメントからビューポート交差・ズーム条件を満たす描画項目のみ抽出する    |
| `function` | `export function isSameFeature( selected: MapFeature \| null, candidate: MapFeature, selectedLayerId?: string \| null, candidateLayerId?: string,`                                                             | `src/core/mapCanvasRoadCache.ts`  | 選択中地物と候補地物が同一地物（異レイヤー連番 ID 衝突を考慮）か判定する                    |
| `function` | `export function buildSequentialStopsRoute( roadGraph: RoadGraph, stops: readonly ResolvedStopWorldPoint[], options: BuildSequentialStopsRouteOptions =`                                                       | `src/core/multiStopRoute.ts`      | 解決済み停留所列間の静的区間ルートを事前探索・キャッシュする                                |
| `function` | `export function composeActiveMultiStopRoute( roadGraph: RoadGraph, sequential: SequentialStopsRoute, options: ComposeActiveMultiStopRouteOptions, ): RoutePlan \| null`                                       | `src/core/multiStopRoute.ts`      | 現在地から目標停留所までの動的区間と、残余キャッシュ区間を高速結合して                      |
| `function` | `export function buildRoadGraphFromGeoJson( inputs: readonly RoadGraphInputLayer[], options: BuildRoadGraphOptions =`                                                                                          | `src/core/roadGraph.ts`           | 2D/3D GeoJSON LineString / MultiLineString 群から道路グラフを自動構築する                   |
| `function` | `export function distance3D(a: WorldPoint, b: WorldPoint): number`                                                                                                                                             | `src/core/roadGraph.ts`           | 3D ユークリッド距離を算出する                                                               |
| `function` | `export function computePolylineLength3D(points: readonly WorldPoint[]): number`                                                                                                                               | `src/core/roadGraph.ts`           | 3D 折れ線全長を算出する                                                                     |
| `function` | `export function nodeToPoint(node:`                                                                                                                                                                            | `src/core/roadGraph.ts`           | ノードを WorldPoint へ変換する                                                              |
| `function` | `export function getEdgePoints( edge: RoadEdge, nodeMap: Map<string, RoadNode>, ): readonly WorldPoint[]`                                                                                                      | `src/core/roadGraph.ts`           | エッジの 3D 座標列を解決する                                                                |
| `function` | `export function projectPointToSegment2D( p:`                                                                                                                                                                  | `src/core/roadGraph.ts`           | 2D 水平面上の点から線分への最近接投影点を算出する                                           |
| `function` | `export function evaluateRouteProgress( position: WorldPoint, plan: RoutePlan, options: EvaluateRouteProgressOptions =`                                                                                        | `src/core/routeGuidance.ts`       | 現在位置から経路計画上の進捗（残り距離・次案内距離・スナップ先 edgeId・逸脱判定）を評価する |
| `function` | `export function computeHeadingDeg(from: WorldPoint, to: WorldPoint): number`                                                                                                                                  | `src/core/routeGuidance.ts`       | 2 点間の水平方位角（度、0〜360、北 +Z = 0°・東 +X = 90°）を計算する                         |
| `function` | `export function classifyTurnManeuver( turnAngleDeg: number, ): RouteGuidanceManeuver`                                                                                                                         | `src/core/routeGuidance.ts`       | 折れ角（度、-180〜180、右折が正・左折が負）からマヌーバ種別を分類する                       |
| `function` | `export function buildGuidanceStepsFromHops( hops: readonly GuidanceHop[], nodeMap: Map<string, RoadNode>, mode: TravelMode, ): RouteGuidanceStep[]`                                                           | `src/core/routeGuidance.ts`       | 経路ホップ列からターンバイターン案内ステップ（マイクロステップ統合済み）を生成する          |
| `function` | `export function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number`                                                                                                                                 | `src/core/routeGuidance.ts`       | 2 つの角度の最短符号付き差分（-180 〜 180）を返す                                           |
| `function` | `export function snapPositionToRoadGraph( position: WorldPoint, graph: RoadGraph, options: SnapToRoadOptions =`                                                                                                | `src/core/routing.ts`             | 現在地 (x, y, z) と進行角から道路グラフ上の最適エッジスナップ点を求める                     |
| `function` | `export function findRoute( graph: RoadGraph, start: string \| WorldPoint, goal: string \| WorldPoint, options: FindRouteOptions =`                                                                            | `src/core/routing.ts`             | 時間最適 A* アルゴリズムで経路を探索し、ターンバイターンまたは乗降案内を生成する            |
| `function` | `export function searchMapFeaturesWithResolver( layers: readonly MapLayerSource[], resolveCategory: CategoryResolver, options: SearchMapFeaturesOptions =`                                                     | `src/core/search.ts`              | 表示・非表示を問わず全レイヤー横断で地図地物を検索する                                      |
| `function` | `export function findNearestPlaceAtScreenPointWithResolver( pointPx: ScreenPoint, layers: readonly MapLayerSource[], viewport: MapViewport, resolveCategory: CategoryResolver,`                                | `src/core/search.ts`              | スクリーンクリック位置の最寄り施設を解決する（建物ポリゴン→非表示 POI 逆引き対応）          |
| `function` | `export function extractFeatureCenter(feature: MapFeature): GeoPosition \| null`                                                                                                                               | `src/core/search.ts`              | 地物の代表中心地理座標を抽出する                                                            |
| `function` | `export function normalizeStopNameForMatch(name: string): string`                                                                                                                                              | `src/core/stopMatching.ts`        | 停留所名を照合用に正規化する                                                                |
| `function` | `export function resolveStopSequenceWorldPoints( stops: readonly StopSequenceInput[], layers: readonly MapLayerSource[], coordinateTransform: WorldCoordinateTransform, options: ResolveStopSequenceOptions =` | `src/core/stopMatching.ts`        | 連続停留所リストを地図レイヤーと照合し、各停留所のワールド座標を解決する                    |
| `function` | `export async function generateTelemetryKeyPair( keyId: string, ): Promise<GeneratedTelemetryKeyPair>`                                                                                                         | `src/core/telemetry.ts`           | テレメトリ受信用の ECDH P-256 鍵ペアを WebCrypto で生成する                                 |
| `function` | `export async function encryptTelemetryBatch( payload: TelemetryBatchPayload, recipientKey: TelemetryPublicKeyConfig, options: EncryptTelemetryOptions =`                                                      | `src/core/telemetry.ts`           | テレメトリバッチを Ephemeral ECDH P-256 + HKDF-SHA256 + AES-256-GCM で暗号化する            |
| `function` | `export async function decryptTelemetryBatch( envelope: EncryptedTelemetryEnvelope, privateKey: CryptoKey, expectedKeyId?: string, ): Promise<TelemetryBatchPayload>`                                          | `src/core/telemetry.ts`           | 暗号化済みテレメトリ封筒を ECDH 秘密鍵で復号する                                            |
| `function` | `export function extractTransitStops( layers: readonly MapLayerSource[], transform?: WorldCoordinateTransform, ): TransitStop[]`                                                                               | `src/core/transitGraphData.ts`    | レイヤー群から停留所（bus-stop 点）を抽出する                                               |
| `function` | `export function extractTransitLines( layers: readonly MapLayerSource[], transform?: WorldCoordinateTransform, ): TransitLine[]`                                                                               | `src/core/transitGraphData.ts`    | レイヤー群から路線（bus-route 線分）を抽出する                                              |
| `function` | `export function attachStopsToLine( line: TransitLine, stops: readonly TransitStop[], ): AttachedStop[]`                                                                                                       | `src/core/transitGraphData.ts`    | 路線へ停留所を紐付け、累積距離順で重複除去して返す                                          |
| `function` | `export function slicePolylineByDistance( polyline: readonly WorldPoint[], startM: number, endM: number, ): WorldPoint[]`                                                                                      | `src/core/transitGraphData.ts`    | ポリラインを累積距離 [startM, endM] で切り出す                                              |
| `function` | `export function buildTransitLegs( edges: readonly TransitEdge[], ): BuiltLegItem[]`                                                                                                                           | `src/core/transitGraphData.ts`    | 探索エッジ列を同一手段・同一路線ごとの RouteLeg 群へ集約する                                |
| `function` | `export function buildTransitSteps( builtLegs: readonly BuiltLegItem[], ): RouteGuidanceStep[]`                                                                                                                | `src/core/transitGraphData.ts`    | 集約済み区間列から日本語の乗降・乗換案内ステップ列を生成する                                |
| `function` | `export function findTransitRoute( graph: RoadGraph, startNodeId: string, goalNodeId: string, transitLayers: readonly MapLayerSource[],`                                                                       | `src/core/transitRouting.ts`      | 道路グラフ＋バス路線／停留所レイヤーから時間最適マルチモーダル経路を探索する                |
| `function` | `export function computeAutoZoomMiniMapViewport( options: AutoZoomMiniMapViewportOptions, ): MapViewport`                                                                                                      | `src/core/vrMiniMap.ts`           | 進行方向上（Heading-Up）の前方バイアス中心と交差点接近対応の自動ズームを持つ                |
| `function` | `export function filterMiniMapLayers( layers: readonly MapLayerSource[], ): MapLayerSource[]`                                                                                                                  | `src/core/vrMiniMapRender.ts`     | VR ミニマップ描画向けにレイヤーを建物・道路のみへ絞り込む                                   |
| `function` | `export function renderNavigationMiniMapDataUrl( options: RenderNavigationMiniMapOptions, ): string \| null`                                                                                                   | `src/core/vrMiniMapRender.ts`     | オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し PNG DataURL を返す         |
| `function` | `export function renderNavigationMiniMapPngBase64( options: RenderNavigationMiniMapOptions, ): string \| null`                                                                                                 | `src/core/vrMiniMapRender.ts`     | オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し                            |
| `function` | `export function renderNavigationMiniMapRgba( options: RenderNavigationMiniMapOptions, ): NavigationMiniMapRgbaResult \| null`                                                                                 | `src/core/vrMiniMapRender.ts`     | オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し                            |
| `function` | `export function clearMiniMapCanvasCache(): void`                                                                                                                                                              | `src/core/vrMiniMapRender.ts`     | 内部でキャッシュしているサイズ別オフスクリーン Canvas を破棄する                            |
| `function` | `export function zoomToMetersPerPx( zoom: number, latDeg: number, tileSize: number, ): number`                                                                                                                 | `src/core/vrMiniMapRender.ts`     | ズームレベルと緯度から 1px あたりの水平メートル数を算出する                                 |

## 5. 品質メトリクス

### 800 行超ファイル警告

- なし（全モジュールが 800 行以下です）

### doc 未記載の公開要素

- なし（全公開要素に doc コメントが記載されています）

<!-- manual:start -->
<!-- ここにリポジトリ固有の設計メモや運用図を追記できます（再生成時に保持されます） -->
<!-- manual:end -->
