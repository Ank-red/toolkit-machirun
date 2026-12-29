/**
 * 地図レイヤー・背景・ジオメトリ・マニフェスト・検索共通型定義
 *
 * `./types.ts` から再エクスポートされ、公開互換性を維持する。
 */

import type { RoadStructure } from "./typesRouting.ts";

/** 地図レイヤーの汎用カテゴリ識別子 */
export type MapLayerCategory =
  | "bus-route"
  | "bus-stop"
  | "road"
  | "railway"
  | "building"
  | "plaza"
  | "public"
  | "tourism"
  | "shop"
  | "landmark"
  | "custom";

/** 地図背景レイヤーの種別 */
export type MapBasemapKind = "vector" | "xyz" | "image";

/** 地図マニフェストまたは UI で切替可能な背景レイヤー定義 */
export interface MapBasemapEntry {
  /** 背景レイヤー識別子（配列内一意） */
  readonly id: string;
  /** 利用者向け表示ラベル */
  readonly label: string;
  /** 背景種別（ベクター地図・XYZ タイル・単一画像） */
  readonly kind: MapBasemapKind;
  /** タイル URL テンプレート（`{z}/{x}/{y}` または `{-y}`）または画像 URL（`vector` 時は省略可） */
  readonly url?: string;
  /** 背景の有効地理境界（省略可） */
  readonly bounds?: GeoBounds;
  /** 表示・取得する最小ズームレベル（0 〜 22、省略可） */
  readonly minZoom?: number;
  /** 表示・取得する最大ズームレベル（minZoom 〜 22、省略可） */
  readonly maxZoom?: number;
  /** 実配信タイルの最大ネイティブズーム（超過時は親タイルを拡大描画、0 〜 22、省略可） */
  readonly maxNativeZoom?: number;
  /** タイル 1 辺の基準ピクセル数（既定 `256`） */
  readonly tileSize?: number;
  /** 背景の不透明度（0 〜 1、既定 `1`） */
  readonly opacity?: number;
  /** 著作権・出典表記（省略可） */
  readonly attribution?: string;
  /** 既定背景として選択するか（省略可） */
  readonly isDefault?: boolean;
}

/** 地図回転の向き追従モード */
export type MapOrientationMode = "north-up" | "heading-up";

/** GeoJSON 座標タプル（経度, 緯度[, 標高 m]） */
export type GeoPosition =
  | readonly [lon: number, lat: number]
  | readonly [lon: number, lat: number, alt: number];

/** 地理座標（CRS84 基準、角度単位: 度、標高単位: メートル） */
export interface GeoPoint {
  /** 経度（度、-180 〜 180） */
  readonly lon: number;
  /** 緯度（度、-90 〜 90） */
  readonly lat: number;
  /** 標高またはワールド Y 座標（メートル、省略可） */
  readonly alt?: number;
}

/** 地理座標系の軸並行境界矩形（度） */
export interface GeoBounds {
  /** 西端経度（度、minLon <= maxLon） */
  readonly minLon: number;
  /** 南端緯度（度、minLat <= maxLat） */
  readonly minLat: number;
  /** 東端経度（度、minLon <= maxLon） */
  readonly maxLon: number;
  /** 北端緯度（度、minLat <= maxLat） */
  readonly maxLat: number;
}

/** スクリーン座標（CSS ピクセル、左上原点） */
export interface ScreenPoint {
  /** 左端からの水平距離（px） */
  readonly x: number;
  /** 上端からの垂直距離（px） */
  readonly y: number;
}

/** 地図ビューポート（Web Mercator 投影パラメータ） */
export interface MapViewport {
  /** ビューポート中心の地理座標 */
  readonly center: GeoPoint;
  /** ズームレベル（0 〜 22、小数値可） */
  readonly zoom: number;
  /** キャンバス幅（CSS px、正値） */
  readonly widthPx: number;
  /** キャンバス高さ（CSS px、正値） */
  readonly heightPx: number;
  /** タイル 1 辺の基準ピクセル数（既定 `256`） */
  readonly tileSize?: number;
  /** 地図の時計回り回転角（度、既定 `0` = North-Up） */
  readonly bearingDeg?: number;
}

/** GeoJSON Point ジオメトリ */
export interface PointGeometry {
  readonly type: "Point";
  readonly coordinates: GeoPosition;
}

/** GeoJSON LineString ジオメトリ */
export interface LineStringGeometry {
  readonly type: "LineString";
  readonly coordinates: readonly GeoPosition[];
}

/** GeoJSON MultiLineString ジオメトリ */
export interface MultiLineStringGeometry {
  readonly type: "MultiLineString";
  readonly coordinates: readonly (readonly GeoPosition[])[];
}

/** GeoJSON Polygon ジオメトリ */
export interface PolygonGeometry {
  readonly type: "Polygon";
  readonly coordinates: readonly (readonly GeoPosition[])[];
}

/** 対応する GeoJSON ジオメトリの Discriminated Union */
export type MapGeometry =
  | PointGeometry
  | LineStringGeometry
  | MultiLineStringGeometry
  | PolygonGeometry;

/** 地図地物の属性辞書 */
export interface MapFeatureProperties {
  /** 地物の識別子（レイヤー内一意推奨） */
  readonly id?: string;
  /** 表示名称 */
  readonly name?: string;
  /** 詳細説明 */
  readonly description?: string;
  /** カテゴリ上書き */
  readonly category?: MapLayerCategory;
  /** 描画色（CSS 色文字列、省略時はカテゴリ既定色） */
  readonly color?: string;
  /** 線幅（px、省略時はカテゴリ既定幅） */
  readonly strokeWidth?: number;
  /** Material Symbols アイコン名 */
  readonly icon?: string;
  /** 任意タグ一覧 */
  readonly tags?: readonly string[];
  /** 一方通行フラグ（道路・経路構築用） */
  readonly oneWay?: boolean;
  /** 幅員（メートル、道路構築用） */
  readonly widthM?: number;
  /** 道路区間の構造種別（地上・橋梁・トンネル、省略時は `"surface"` 相当） */
  readonly structure?: RoadStructure;
  /** トンネル区間フラグ（`true` のときは立体分離・地下破線描画の対象） */
  readonly isTunnel?: boolean;
  /** 道路クラス（幹線 `"arterial"`・一般街路 `"street"`・歩道 `"footway"`・公共交通 `"transit"` 等） */
  readonly roadClass?: string;
  /** 交差点種別（環状交差点 `"roundabout"` 等） */
  readonly junction?: string;
  /** 許容移動モード一覧 */
  readonly allowedModes?: readonly string[];
  /** 制限速度（km/h） */
  readonly speedLimitKmh?: number;
  /** 走行トレースの観測支持件数 */
  readonly supportCount?: number;
  /** 地物細分類（`"entrance"` / `"railway"` 等） */
  readonly featureKind?: string;
  /** ラベル重要度階層（`"major"` / `"standard"` / `"detail"` 等） */
  readonly importance?: string;
  /** ラベル表示ティア（`"major"` / `"standard"` / `"detail"` 等） */
  readonly tier?: string;
  /** 所属レイヤー ID */
  readonly layerId?: string;
  /** 路線 ID（キャメルケース／パスカルケース両対応） */
  readonly routeId?: string;
  /** 路線 ID（パスカルケース） */
  readonly RouteId?: string;
  /** 路線名（キャメルケース） */
  readonly routeName?: string;
  /** 路線名（パスカルケース） */
  readonly RouteName?: string;
  /** 路線カラー */
  readonly routeColor?: string;
  /** バス停名（キャメルケース） */
  readonly busStopName?: string;
  /** バス停名（パスカルケース） */
  readonly BusStopName?: string;
  /** 駅名 */
  readonly stationName?: string;
  /** 表示タイトル */
  readonly title?: string;
  /** 別名（単数） */
  readonly alias?: string;
  /** 別名一覧 */
  readonly aliases?: readonly string[];
  /** 代替名称 */
  readonly altName?: string;
  /** 読み仮名 */
  readonly reading?: string;
  /** カナ表記 */
  readonly kana?: string;
  /** ふりがな */
  readonly furigana?: string;
  /** 略称 */
  readonly shortName?: string;
  /** サブタイトル */
  readonly subtitle?: string;
  /** 施設・駅・停留所コード */
  readonly code?: string;
  /** 単一タグ文字列 */
  readonly tag?: string;
  /** 拡張属性 */
  readonly [key: string]: unknown;
}

/** 単一の地図地物（GeoJSON Feature） */
export interface MapFeature {
  readonly type: "Feature";
  /** 地物 ID（省略可） */
  readonly id?: string | number;
  /** ジオメトリ本体 */
  readonly geometry: MapGeometry;
  /** 属性辞書 */
  readonly properties: MapFeatureProperties;
}

/** 地図地物の集合（GeoJSON FeatureCollection） */
export interface MapFeatureCollection {
  readonly type: "FeatureCollection";
  /** 含まれる地物配列 */
  readonly features: readonly MapFeature[];
}

/** 地図背景設定の Discriminated Union */
export type MapBackgroundConfig =
  | { readonly kind: "none" }
  | {
      readonly kind: "image";
      /** 検証済みの背景画像 URL（`https:` / `/` / `blob:` / `data:image/`） */
      readonly imageUrl: string;
      /** 背景画像の貼り付け地理境界 */
      readonly bounds: GeoBounds;
      /** 不透明度（0 〜 1、既定 `1`） */
      readonly opacity?: number;
    }
  | {
      readonly kind: "xyz";
      /** `{z}`, `{x}`, `{y}` を含む XYZ タイル URL テンプレート */
      readonly tileUrlTemplate: string;
      /** 取得する最小ズームレベル（0 〜 22） */
      readonly minZoom: number;
      /** 取得する最大ズームレベル（minZoom 〜 22） */
      readonly maxZoom: number;
      /** 実配信タイルの最大ネイティブズーム（超過時は親タイルを切り抜いて拡大描画、省略可） */
      readonly maxNativeZoom?: number;
      /** タイル取得を制限する地理境界（省略時は全世界） */
      readonly bounds?: GeoBounds;
      /** 不透明度（0 〜 1、既定 `1`） */
      readonly opacity?: number;
      /** タイル 1 辺のピクセル数（既定 `256`） */
      readonly tileSize?: number;
    };

/** 描画中 XYZ タイルの参照情報 */
export interface XyzTileRef {
  /** ズームレベル（整数） */
  readonly z: number;
  /** タイル列番号（0 〜 2^z - 1） */
  readonly x: number;
  /** タイル行番号（0 〜 2^z - 1） */
  readonly y: number;
  /** 展開済みタイル URL */
  readonly url: string;
  /** タイルが覆う地理境界 */
  readonly bounds: GeoBounds;
}

/** カテゴリ別の宣言的描画仕様 */
export interface CategoryVisualSpec {
  /** 対象カテゴリ */
  readonly category: MapLayerCategory;
  /** 汎用表示ラベル（日本語） */
  readonly label: string;
  /** Material Symbols アイコン名 */
  readonly icon: string;
  /** 既定描画色 */
  readonly defaultColor: string;
  /** 線地物の既定幅（px） */
  readonly lineWidth: number;
  /** 点地物の既定半径（px） */
  readonly pointRadius: number;
  /** 重ね順（大きいほど前面） */
  readonly zIndex: number;
  /** 既定の表示状態 */
  readonly defaultVisible: boolean;
  /** 線地物の既定破線パターン（px 交互長、省略時は実線） */
  readonly dashPattern?: readonly number[];
}

/** レイヤー一覧マニフェストの単一エントリ */
export interface MapLayerManifestEntry {
  /** レイヤー一意 ID */
  readonly id: string;
  /** 表示名称 */
  readonly name: string;
  /** カテゴリ種別 */
  readonly category: MapLayerCategory;
  /** GeoJSON 取得 URL */
  readonly url: string;
  /** 既定の表示状態（既定 `true`） */
  readonly defaultVisible?: boolean;
  /** 描画色の上書き（CSS 色文字列） */
  readonly color?: string;
  /** 描画順序（大きいほど前面） */
  readonly zIndex?: number;
  /** 説明文 */
  readonly description?: string;
  /** 含まれる地物数（任意） */
  readonly featureCount?: number;
}

/** マニフェストのタイル背景定義 */
export interface MapTileManifestEntry {
  /** タイルセット識別子 */
  readonly id: string;
  /** 表示名称 */
  readonly name: string;
  /** `{z}`, `{x}`, `{y}` を含むタイル URL テンプレート */
  readonly tileUrlTemplate: string;
  /** 最小ズーム（0 〜 22） */
  readonly minZoom: number;
  /** 最大ズーム（minZoom 〜 22） */
  readonly maxZoom: number;
  /** 有効地理境界（省略可） */
  readonly bounds?: GeoBounds;
  /** タイルサイズ（px、既定 `256`） */
  readonly tileSize?: number;
}

/** 互換用レガシーレイヤー定義（v1 形式） */
export interface LegacyMapLayerEntry {
  /** レイヤー ID */
  readonly id: string;
  /** 表示名（省略時は ID または補完関数を使用） */
  readonly name?: string;
  /** GeoJSON URL または相対ファイルパス */
  readonly url?: string;
  /** 旧形式のファイル名フィールド */
  readonly file?: string;
  /** カテゴリ（省略時は補完関数または `"custom"`） */
  readonly category?: string;
  /** 描画色（省略可） */
  readonly color?: string;
  /** 既定表示フラグ（省略可） */
  readonly visible?: boolean;
}

/** 地図マニフェスト v1（レガシー形式） */
export interface MapManifestV1 {
  /** スキーマ版（`1` または省略） */
  readonly schemaVersion?: 1;
  /** 生成日時（ISO 8601） */
  readonly generatedAt?: string;
  /** レイヤー配列（文字列 ID 配列またはオブジェクト配列） */
  readonly layers: readonly (string | LegacyMapLayerEntry)[];
}

/** 地図マニフェスト v2（標準形式） */
export interface MapManifestV2 {
  /** スキーマ版（固定値 `2`） */
  readonly schemaVersion: 2;
  /** 生成日時（ISO 8601） */
  readonly generatedAt: string;
  /** データセットバージョン識別子（省略可） */
  readonly dataVersion?: string;
  /** ワールド⇔地理座標変換パラメータ（省略可） */
  readonly coordinateTransform?: import("./typesRouting.ts").WorldCoordinateTransform;
  /** データ全体の地理境界（省略可） */
  readonly bounds?: GeoBounds;
  /** ワールド測量・背景画像の基準範囲（地物 AABB である `bounds` と区別する、省略可） */
  readonly worldBounds?: GeoBounds;
  /** レイヤー定義一覧 */
  readonly layers: readonly MapLayerManifestEntry[];
  /** 背景タイルセット一覧（省略可） */
  readonly tiles?: readonly MapTileManifestEntry[];
  /** 切替可能な背景レイヤー一覧（省略可） */
  readonly basemaps?: readonly MapBasemapEntry[];
  /** 既定で選択される背景レイヤー ID（省略可） */
  readonly defaultBasemapId?: string;
  /** 事前構築済み道路グラフ JSON URL（省略可） */
  readonly roadGraphUrl?: string;
}

/** 地図マニフェスト（v1 / v2 Union） */
export type MapManifest = MapManifestV1 | MapManifestV2;

/** 読み込み済みレイヤーデータ */
export interface MapLayerSource {
  /** マニフェストエントリ */
  readonly entry: MapLayerManifestEntry;
  /** 検証済み GeoJSON コレクション */
  readonly collection: MapFeatureCollection;
  /** 現在の表示状態 */
  readonly visible: boolean;
}

/** 当たり判定結果 */
export interface MapFeatureHit {
  /** 所属レイヤー ID */
  readonly layerId: string;
  /** ヒットした地物 */
  readonly feature: MapFeature;
  /** クリック位置からの距離（px、Polygon 内部ヒット時は `0`） */
  readonly distancePx: number;
  /** ヒットしたジオメトリ種別 */
  readonly geometryType: MapGeometry["type"];
}

/** 全レイヤー横断検索の単一ヒット結果 */
export interface MapSearchResult {
  /** 所属レイヤー ID */
  readonly layerId: string;
  /** 所属レイヤー表示名 */
  readonly layerName: string;
  /** 地物の解決済みカテゴリ */
  readonly category: MapLayerCategory;
  /** 一致した地物本体 */
  readonly feature: MapFeature;
  /** 地物の代表中心地理座標 */
  readonly center: GeoPosition;
  /** 基準点からの水平距離（メートル、`referencePoint` 指定時のみ） */
  readonly distanceM?: number;
  /** 検索適合スコア（大きいほど上位） */
  readonly score: number;
}

/** UI パネル用のデータソース選択肢 */
export interface MapDataSourceOption {
  /** データソース識別子 */
  readonly id: string;
  /** 表示ラベル */
  readonly label: string;
  /** 補足説明（省略可） */
  readonly description?: string;
}

/** クラウド地図カタログ内の単一ワールド定義 */
export interface MapCatalogWorldEntry {
  /** ワールド識別子（カタログ内一意） */
  readonly id: string;
  /** 利用者向け表示名称 */
  readonly name: string;
  /** ワールドの補足説明（省略可） */
  readonly description?: string;
  /** マニフェスト JSON の URL（検証済み） */
  readonly manifestUrl: string;
  /** 初期表示の中心地理座標（省略可） */
  readonly defaultCenter?: GeoPoint;
  /** 初期表示のズームレベル（0 〜 22、省略可） */
  readonly defaultZoom?: number;
  /** ワールドが覆う地理境界（省略可） */
  readonly bounds?: GeoBounds;
  /** 最終更新日時（ISO 8601、省略可） */
  readonly updatedAt?: string;
}

/** クラウド地図カタログ（スキーマ版 1） */
export interface MapCatalogV1 {
  /** スキーマ版（固定値 `1`） */
  readonly schemaVersion: 1;
  /** カタログ生成日時（ISO 8601） */
  readonly generatedAt: string;
  /** 既定で選択されるワールド ID（`worlds` 内に存在必須） */
  readonly defaultWorldId: string;
  /** 利用可能なワールド定義一覧（1 件以上） */
  readonly worlds: readonly MapCatalogWorldEntry[];
}

/** 観測データから推定された建物入口候補地物の属性 */
export interface EntranceCandidateProperties {
  /** 入口候補識別子 */
  readonly id: string;
  /** 表示名称 */
  readonly name: string;
  /** 地物種別（固定値 `"entrance"`） */
  readonly featureKind: "entrance";
  /** 対象施設名（省略可） */
  readonly targetFeatureName?: string;
  /** 対象施設カテゴリ（省略可） */
  readonly targetCategory?: MapLayerCategory;
  /** 推定根拠となった観測サンプル数（0 以上の整数） */
  readonly sampleCount: number;
  /** 推定信頼度（0 〜 1） */
  readonly confidence: number;
}
