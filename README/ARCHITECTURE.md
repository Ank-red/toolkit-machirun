# ARCHITECTURE — toolkit-machirun

> 本ドキュメントは `ank-architecture` により自動生成されます。手動追記は `<!-- manual:start -->` 〜 `<!-- manual:end -->` 内に記載してください。

## 1. 戦区サマリー & レイヤー別モジュール一覧

- 解析対象モジュール数: **14**
- 総行数: **5,237** 行
- 800 行超ファイル数: **0**
- doc 未記載の公開要素数: **0**

| レイヤー   | ファイル                        | 行数 | 要約                                                                        |
| :--------- | :------------------------------ | ---: | :-------------------------------------------------------------------------- |
| `scripts`  | `scripts/buildExports.ts`       |  560 | node_modules/@ankred/toolkit-machirun 配下が Vite 6/7/8 (Rolldown)・Astro・ |
| `src`      | `src/app.d.ts`                  |    3 | —                                                                           |
| `src/core` | `src/core/geo.ts`               |  680 | 座標変換・Web Mercator タイル算出・地物当たり判定モジュール                 |
| `src/core` | `src/core/layers.ts`            |  684 | 地図レイヤー・マニフェスト正規化・安全な GeoJSON 検証モジュール             |
| `src/core` | `src/core/mapCanvasRenderer.ts` |  519 | HTML5 2D Canvas 地図描画ヘルパー（MapCanvas.svelte 内部用）                 |
| `src/core` | `src/core/position.ts`          |  216 | 位置追跡・平滑化モジュール                                                  |
| `src/core` | `src/core/roadGraph.ts`         |  497 | 道路グラフ自動構築モジュール（内部共通・./routing から再エクスポート）      |
| `src/core` | `src/core/routing.ts`           |  632 | 道路グラフスナップ・A* 経路探索・ターンバイターン案内モジュール             |
| `src/core` | `src/core/telemetry.ts`         |  565 | オプトイン式・WebCrypto E2EE テレメトリ収集／暗号化モジュール               |
| `src/core` | `src/core/types.ts`             |  606 | 特定ワールド・アプリ固有の名称を持たない汎用地図・経路探索・位置追跡・      |
| `src`      | `src/index.ts`                  |  126 | Svelte 非依存の共通地図・座標変換・レイヤー検証・経路探索・位置追跡・       |
| `src`      | `src/main.ts`                   |    9 | —                                                                           |
| `src`      | `src/svelte.ts`                 |  129 | BeerCSS v5 + Svelte 5 ベースの地図・パネル・詳細シートコンポーネントと      |
| `root`     | `vite.config.ts`                |   11 | —                                                                           |

## 2. モジュール依存関係図

ローカル import 解析に基づくモジュール依存グラフです。

```mermaid
flowchart LR
  n_scripts_buildExports_ts["scripts/buildExports.ts"]
  n_src_app_d_ts["src/app.d.ts"]
  n_src_core_geo_ts["src/core/geo.ts"]
  n_src_core_layers_ts["src/core/layers.ts"]
  n_src_core_mapCanvasRenderer_ts["src/core/mapCanvasRenderer.ts"]
  n_src_core_position_ts["src/core/position.ts"]
  n_src_core_roadGraph_ts["src/core/roadGraph.ts"]
  n_src_core_routing_ts["src/core/routing.ts"]
  n_src_core_telemetry_ts["src/core/telemetry.ts"]
  n_src_core_types_ts["src/core/types.ts"]
  n_src_index_ts["src/index.ts"]
  n_src_main_ts["src/main.ts"]
  n_src_svelte_ts["src/svelte.ts"]
  n_vite_config_ts["vite.config.ts"]
  n_src_core_geo_ts --> n_src_core_types_ts
  n_src_core_layers_ts --> n_src_core_types_ts
  n_src_core_mapCanvasRenderer_ts --> n_src_core_geo_ts
  n_src_core_mapCanvasRenderer_ts --> n_src_core_layers_ts
  n_src_core_mapCanvasRenderer_ts --> n_src_core_types_ts
  n_src_core_position_ts --> n_src_core_routing_ts
  n_src_core_position_ts --> n_src_core_types_ts
  n_src_core_roadGraph_ts --> n_src_core_geo_ts
  n_src_core_roadGraph_ts --> n_src_core_types_ts
  n_src_core_routing_ts --> n_src_core_roadGraph_ts
  n_src_core_routing_ts --> n_src_core_types_ts
  n_src_core_telemetry_ts --> n_src_core_types_ts
  n_src_index_ts --> n_src_core_geo_ts
  n_src_index_ts --> n_src_core_layers_ts
  n_src_index_ts --> n_src_core_position_ts
  n_src_index_ts --> n_src_core_routing_ts
  n_src_index_ts --> n_src_core_telemetry_ts
  n_src_index_ts --> n_src_core_types_ts
  n_src_svelte_ts --> n_src_core_types_ts
```

## 3. 公開型・Discriminated Union・Rust 型カタログ

| 種別                  | 型名                           | ファイル                        | 説明                                                                     |
| :-------------------- | :----------------------------- | :------------------------------ | :----------------------------------------------------------------------- |
| `interface`           | `MapCanvasProps`               | `scripts/buildExports.ts`       | 公開 Svelte コンポーネント定義の単一ソーステーブル                       |
| `interface`           | `MapLayerPanelProps`           | `scripts/buildExports.ts`       | Canvas のアクセシブルラベル                                              |
| `interface`           | `MapFeatureSheetProps`         | `scripts/buildExports.ts`       | データソース切替時のコールバック                                         |
| `interface`           | `MapRoutePanelProps`           | `scripts/buildExports.ts`       | 選択地物を目的地へ設定する時のコールバック                               |
| `interface`           | `BuildExportsOptions`          | `scripts/buildExports.ts`       | buildToolkitMachirunExports のオプション                                 |
| `interface`           | `TileCoord`                    | `src/core/geo.ts`               | XYZ タイル座標（整数）                                                   |
| `interface`           | `XyzTileQueryConfig`           | `src/core/geo.ts`               | 可視 XYZ タイル列算出のオプション                                        |
| `interface`           | `HitTestOptions`               | `src/core/geo.ts`               | 地物当たり判定のオプション                                               |
| `interface`           | `ParseGeoJsonOptions`          | `src/core/layers.ts`            | GeoJSON 安全パースのオプション                                           |
| `interface`           | `NormalizeManifestOptions`     | `src/core/layers.ts`            | マニフェスト正規化のオプション                                           |
| `interface`           | `CanvasImageCacheEntry`        | `src/core/mapCanvasRenderer.ts` | タイル／背景画像の読込キャッシュエントリ                                 |
| `interface`           | `CanvasThemeColors`            | `src/core/mapCanvasRenderer.ts` | テーマ色トークン                                                         |
| `interface`           | `MapCanvasRenderParams`        | `src/core/mapCanvasRenderer.ts` | 1 フレーム描画に必要な入力セット                                         |
| `interface`           | `PositionTrackerOptions`       | `src/core/position.ts`          | PositionTracker の設定オプション                                         |
| `type`                | `PositionListener`             | `src/core/position.ts`          | 位置更新購読コールバック                                                 |
| `interface`           | `RoadGraphInputLayer`          | `src/core/roadGraph.ts`         | 道路グラフ構築入力レイヤー                                               |
| `interface`           | `BuildRoadGraphOptions`        | `src/core/roadGraph.ts`         | buildRoadGraphFromGeoJson のオプション                                   |
| `interface`           | `RoadSnapResult`               | `src/core/routing.ts`           | グラフスナップ結果                                                       |
| `interface`           | `SnapToRoadOptions`            | `src/core/routing.ts`           | snapPositionToRoadGraph のオプション                                     |
| `interface`           | `FindRouteOptions`             | `src/core/routing.ts`           | 経路探索のオプション                                                     |
| `interface`           | `EvaluateRouteProgressOptions` | `src/core/routing.ts`           | 進行状況評価のオプション                                                 |
| `interface`           | `GeneratedTelemetryKeyPair`    | `src/core/telemetry.ts`         | generateTelemetryKeyPair の返り値                                        |
| `interface`           | `EncryptTelemetryOptions`      | `src/core/telemetry.ts`         | encryptTelemetryBatch のオプション                                       |
| `interface`           | `TelemetryCollectorOptions`    | `src/core/telemetry.ts`         | TelemetryCollector の設定オプション                                      |
| `type`                | `MapLayerCategory`             | `src/core/types.ts`             | 地図レイヤーの汎用カテゴリ識別子                                         |
| `type`                | `GeoPosition`                  | `src/core/types.ts`             | GeoJSON 座標タプル（経度, 緯度[, 標高 m]）                               |
| `interface`           | `GeoPoint`                     | `src/core/types.ts`             | 地理座標（CRS84 基準、角度単位: 度、標高単位: メートル）                 |
| `interface`           | `WorldPoint`                   | `src/core/types.ts`             | 3D ワールド空間座標（右手/左手系の水平 X-Z、鉛直 Y、単位: メートル）     |
| `interface`           | `GeoBounds`                    | `src/core/types.ts`             | 地理座標系の軸並行境界矩形（度）                                         |
| `interface`           | `WorldBounds2D`                | `src/core/types.ts`             | ワールド水平面（X-Z）の軸並行境界矩形（メートル）                        |
| `interface`           | `WorldCoordinateTransform`     | `src/core/types.ts`             | ワールド座標 (x, y, z) と CRS84 地理座標 [lon, lat] の可逆変換パラメータ |
| `interface`           | `ScreenPoint`                  | `src/core/types.ts`             | スクリーン座標（CSS ピクセル、左上原点）                                 |
| `interface`           | `MapViewport`                  | `src/core/types.ts`             | 地図ビューポート（Web Mercator 投影パラメータ）                          |
| `interface`           | `PointGeometry`                | `src/core/types.ts`             | GeoJSON Point ジオメトリ                                                 |
| `interface`           | `LineStringGeometry`           | `src/core/types.ts`             | GeoJSON LineString ジオメトリ                                            |
| `interface`           | `MultiLineStringGeometry`      | `src/core/types.ts`             | GeoJSON MultiLineString ジオメトリ                                       |
| `interface`           | `PolygonGeometry`              | `src/core/types.ts`             | GeoJSON Polygon ジオメトリ                                               |
| `type`                | `MapGeometry`                  | `src/core/types.ts`             | 対応する GeoJSON ジオメトリの Discriminated Union                        |
| `interface`           | `MapFeatureProperties`         | `src/core/types.ts`             | 地図地物の属性辞書                                                       |
| `interface`           | `MapFeature`                   | `src/core/types.ts`             | 単一の地図地物（GeoJSON Feature）                                        |
| `interface`           | `MapFeatureCollection`         | `src/core/types.ts`             | 地図地物の集合（GeoJSON FeatureCollection）                              |
| `discriminated-union` | `MapBackgroundConfig`          | `src/core/types.ts`             | 地図背景設定の Discriminated Union                                       |
| `interface`           | `XyzTileRef`                   | `src/core/types.ts`             | 描画中 XYZ タイルの参照情報                                              |
| `interface`           | `CategoryVisualSpec`           | `src/core/types.ts`             | カテゴリ別の宣言的描画仕様                                               |
| `interface`           | `MapLayerManifestEntry`        | `src/core/types.ts`             | レイヤー一覧マニフェストの単一エントリ                                   |
| `interface`           | `MapTileManifestEntry`         | `src/core/types.ts`             | マニフェストのタイル背景定義                                             |
| `interface`           | `LegacyMapLayerEntry`          | `src/core/types.ts`             | 互換用レガシーレイヤー定義（v1 形式）                                    |
| `interface`           | `MapManifestV1`                | `src/core/types.ts`             | 地図マニフェスト v1（レガシー形式）                                      |
| `interface`           | `MapManifestV2`                | `src/core/types.ts`             | 地図マニフェスト v2（標準形式）                                          |
| `type`                | `MapManifest`                  | `src/core/types.ts`             | 地図マニフェスト（v1 / v2 Union）                                        |
| `interface`           | `MapLayerSource`               | `src/core/types.ts`             | 読み込み済みレイヤーデータ                                               |
| `interface`           | `MapFeatureHit`                | `src/core/types.ts`             | 当たり判定結果                                                           |
| `interface`           | `RoadNode`                     | `src/core/types.ts`             | 道路ネットワークのノード（交差点・端点・中間接続点）                     |
| `interface`           | `RoadEdge`                     | `src/core/types.ts`             | 道路ネットワークのエッジ（有向または双方向区間）                         |
| `interface`           | `RoadGraph`                    | `src/core/types.ts`             | 経路探索用道路グラフ                                                     |
| `type`                | `RouteGuidanceManeuver`        | `src/core/types.ts`             | 経路案内マヌーバ種別                                                     |
| `interface`           | `RouteGuidanceStep`            | `src/core/types.ts`             | 経路案内ステップ                                                         |
| `interface`           | `RoutePlan`                    | `src/core/types.ts`             | 探索された経路計画                                                       |
| `interface`           | `RouteProgress`                | `src/core/types.ts`             | 現在地に対する経路進行状況                                               |
| `type`                | `PositionSampleSource`         | `src/core/types.ts`             | 位置サンプルの入力元種別                                                 |
| `interface`           | `PositionSample`               | `src/core/types.ts`             | 単一の位置サンプル                                                       |
| `interface`           | `PositionSnapshot`             | `src/core/types.ts`             | 位置追跡器の最新平滑化スナップショット                                   |
| `interface`           | `TelemetryPublicKeyConfig`     | `src/core/types.ts`             | テレメトリ受信側公開鍵設定（P-256 非圧縮 65 バイト Base64URL）           |
| `interface`           | `TelemetryBatchSample`         | `src/core/types.ts`             | 匿名化・時刻丸め済みテレメトリ単一サンプル                               |
| `interface`           | `TelemetryBatchPayload`        | `src/core/types.ts`             | 暗号化前のテレメトリ送信バッチ（プレイヤー名・ワールド ID を含まない）   |
| `interface`           | `EncryptedTelemetryEnvelope`   | `src/core/types.ts`             | WebCrypto E2EE 暗号化済みテレメトリ封筒                                  |
| `interface`           | `MapDataSourceOption`          | `src/core/types.ts`             | UI パネル用のデータソース選択肢                                          |
| `interface`           | `RouteEndpointOption`          | `src/core/types.ts`             | 経路パネル用の出発地／目的地選択肢                                       |
| `interface`           | `MapCanvasProps`               | `src/svelte.ts`                 | MapCanvas コンポーネントが受け取る Props                                 |
| `interface`           | `MapLayerPanelProps`           | `src/svelte.ts`                 | MapLayerPanel コンポーネントが受け取る Props                             |
| `interface`           | `MapFeatureSheetProps`         | `src/svelte.ts`                 | MapFeatureSheet コンポーネントが受け取る Props                           |
| `interface`           | `MapRoutePanelProps`           | `src/svelte.ts`                 | MapRoutePanel コンポーネントが受け取る Props                             |

## 4. 公開関数・Tauri コマンド仕様一覧

| 種別       | シグネチャ                                                                                                                                                            | ファイル                        | 説明                                                                                |
| :--------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------ | :---------------------------------------------------------------------------------- |
| `function` | `export async function buildToolkitMachirunExports( rootDir: string = path.resolve(import.meta.dir, ".."), options: BuildExportsOptions =`                            | `scripts/buildExports.ts`       | src/ から公開用 dist/（純粋 ESM JS・TS 除去済み .svelte・.d.ts）を生成する          |
| `function` | `export function worldToGeo( point: WorldPoint, transform: WorldCoordinateTransform, ): GeoPoint`                                                                     | `src/core/geo.ts`               | ワールド座標 (x, y, z) を CRS84 地理座標 { lon, lat, alt } へ変換する               |
| `function` | `export function geoToWorld( geo: GeoPoint, transform: WorldCoordinateTransform, ): WorldPoint`                                                                       | `src/core/geo.ts`               | CRS84 地理座標 { lon, lat, alt } をワールド座標 (x, y, z) へ逆変換する              |
| `function` | `export function projectGeoToScreen( geo: GeoPoint, viewport: MapViewport, ): ScreenPoint`                                                                            | `src/core/geo.ts`               | 地理座標を Web Mercator 基準のスクリーン座標へ投影する                              |
| `function` | `export function unprojectScreenToGeo( screen: ScreenPoint, viewport: MapViewport, ): GeoPoint`                                                                       | `src/core/geo.ts`               | スクリーン座標を Web Mercator 逆投影で地理座標へ変換する                            |
| `function` | `export function computeGeoBoundsFromFeatures( collections: readonly MapFeatureCollection[], ): GeoBounds \| null`                                                    | `src/core/geo.ts`               | 複数の FeatureCollection から包含地理境界を算出する                                 |
| `function` | `export function lonLatToWebMercatorTile( lon: number, lat: number, zoom: number, ): TileCoord`                                                                       | `src/core/geo.ts`               | 地理座標と整数ズームレベルから Web Mercator XYZ タイル番号を算出する                |
| `function` | `export function webMercatorTileToGeoBounds( z: number, x: number, y: number, ): GeoBounds`                                                                           | `src/core/geo.ts`               | Web Mercator XYZ タイル番号から対応する地理境界を算出する                           |
| `function` | `export function computeVisibleXyzTiles( viewport: MapViewport, config: XyzTileQueryConfig, ): readonly XyzTileRef[]`                                                 | `src/core/geo.ts`               | 現在のビューポートに表示される XYZ タイル一覧を算出する                             |
| `function` | `export function boundsIntersect(a: GeoBounds, b: GeoBounds): boolean`                                                                                                | `src/core/geo.ts`               | 2 つの地理境界が重なるか判定する                                                    |
| `function` | `export function hitTestMapFeatures( screen: ScreenPoint, layers: readonly MapLayerSource[], viewport: MapViewport, options: HitTestOptions =`                        | `src/core/geo.ts`               | スクリーン座標に対してレイヤー群の地物当たり判定を行う                              |
| `function` | `export function validateMapAssetUrl(rawUrl: string): string \| null`                                                                                                 | `src/core/layers.ts`            | 地図アセット・タイル・GeoJSON の URL を安全検証する                                 |
| `function` | `export function isMapLayerCategory(value: unknown): value is MapLayerCategory`                                                                                       | `src/core/layers.ts`            | 指定文字列が有効な MapLayerCategory か判定する                                      |
| `function` | `export function parseSafeGeoJson( input: unknown, options: ParseGeoJsonOptions =`                                                                                    | `src/core/layers.ts`            | GeoJSON をプロトタイプ汚染防御・有限値検査付きで安全に解析する                      |
| `function` | `export function normalizeMapManifest( raw: unknown, options: NormalizeManifestOptions =`                                                                             | `src/core/layers.ts`            | v1 / v2 形式の地図マニフェストを統一 MapManifestV2 へ正規化する                     |
| `function` | `export function resolveCategorySpec( category: MapLayerCategory \| string \| undefined, ): CategoryVisualSpec`                                                       | `src/core/layers.ts`            | レイヤーのカテゴリから描画仕様を解決する                                            |
| `function` | `export function renderMapCanvasFrame(params: MapCanvasRenderParams): void`                                                                                           | `src/core/mapCanvasRenderer.ts` | 地図フレーム全体を 2D Canvas へ描画する                                             |
| `function` | `export function buildRoadGraphFromGeoJson( inputs: readonly RoadGraphInputLayer[], options: BuildRoadGraphOptions =`                                                 | `src/core/roadGraph.ts`         | 2D/3D GeoJSON LineString / MultiLineString 群から道路グラフを自動構築する           |
| `function` | `export function distance3D(a: WorldPoint, b: WorldPoint): number`                                                                                                    | `src/core/roadGraph.ts`         | 3D ユークリッド距離を算出する                                                       |
| `function` | `export function computePolylineLength3D(points: readonly WorldPoint[]): number`                                                                                      | `src/core/roadGraph.ts`         | 3D 折れ線全長を算出する                                                             |
| `function` | `export function nodeToPoint(node:`                                                                                                                                   | `src/core/roadGraph.ts`         | ノードを WorldPoint へ変換する                                                      |
| `function` | `export function getEdgePoints( edge: RoadEdge, nodeMap: Map<string, RoadNode>, ): readonly WorldPoint[]`                                                             | `src/core/roadGraph.ts`         | エッジの 3D 座標列を解決する                                                        |
| `function` | `export function projectPointToSegment2D( p:`                                                                                                                         | `src/core/roadGraph.ts`         | 2D 水平面上の点から線分への最近接投影点を算出する                                   |
| `function` | `export function snapPositionToRoadGraph( position: WorldPoint, graph: RoadGraph, options: SnapToRoadOptions =`                                                       | `src/core/routing.ts`           | 現在地 (x, y, z) と進行角から道路グラフ上の最適エッジスナップ点を求める             |
| `function` | `export function findRoute( graph: RoadGraph, start: string \| WorldPoint, goal: string \| WorldPoint, options: FindRouteOptions =`                                   | `src/core/routing.ts`           | A* アルゴリズムで最短経路を探索し、折れ角からターンバイターン案内ステップを生成する |
| `function` | `export function evaluateRouteProgress( position: WorldPoint, plan: RoutePlan, options: EvaluateRouteProgressOptions =`                                               | `src/core/routing.ts`           | 現在位置から経路計画上の進捗（残り距離・次案内距離・逸脱判定）を評価する            |
| `function` | `export function computeHeadingDeg(from: WorldPoint, to: WorldPoint): number`                                                                                         | `src/core/routing.ts`           | 2 点間の水平方位角（度、0〜360、北 +Z = 0°・東 +X = 90°）を計算する                 |
| `function` | `export function classifyTurnManeuver( turnAngleDeg: number, ): RouteGuidanceManeuver`                                                                                | `src/core/routing.ts`           | 折れ角（度、-180〜180、右折が正・左折が負）からマヌーバ種別を分類する               |
| `function` | `export async function generateTelemetryKeyPair( keyId: string, ): Promise<GeneratedTelemetryKeyPair>`                                                                | `src/core/telemetry.ts`         | テレメトリ受信用の ECDH P-256 鍵ペアを WebCrypto で生成する                         |
| `function` | `export async function encryptTelemetryBatch( payload: TelemetryBatchPayload, recipientKey: TelemetryPublicKeyConfig, options: EncryptTelemetryOptions =`             | `src/core/telemetry.ts`         | テレメトリバッチを Ephemeral ECDH P-256 + HKDF-SHA256 + AES-256-GCM で暗号化する    |
| `function` | `export async function decryptTelemetryBatch( envelope: EncryptedTelemetryEnvelope, privateKey: CryptoKey, expectedKeyId?: string, ): Promise<TelemetryBatchPayload>` | `src/core/telemetry.ts`         | 暗号化済みテレメトリ封筒を ECDH 秘密鍵で復号する                                    |

## 5. 品質メトリクス

### 800 行超ファイル警告

- なし（全モジュールが 800 行以下です）

### doc 未記載の公開要素

- なし（全公開要素に doc コメントが記載されています）

<!-- manual:start -->
<!-- ここにリポジトリ固有の設計メモや運用図を追記できます（再生成時に保持されます） -->
<!-- manual:end -->
