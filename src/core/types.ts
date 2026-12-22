/**
 * `@ankred/toolkit-machirun` 共通型定義
 *
 * 特定ワールド・アプリ固有の名称を持たない汎用地図・経路探索・位置追跡・
 * E2EE テレメトリの契約型を集約する。
 */

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 地図レイヤーの汎用カテゴリ識別子 */
export type MapLayerCategory =
  | "bus-route"
  | "bus-stop"
  | "road"
  | "railway"
  | "building"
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

/** 経路探索および表示の移動手段 */
export type TravelMode = "driving" | "transit" | "walking";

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

/** 3D ワールド空間座標（右手/左手系の水平 X-Z、鉛直 Y、単位: メートル） */
export interface WorldPoint {
  /** 水平 X 座標（メートル） */
  readonly x: number;
  /** 鉛直 Y 座標（メートル） */
  readonly y: number;
  /** 水平 Z 座標（メートル） */
  readonly z: number;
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

/** ワールド水平面（X-Z）の軸並行境界矩形（メートル） */
export interface WorldBounds2D {
  /** X 最小値（メートル、minX <= maxX） */
  readonly minX: number;
  /** Z 最小値（メートル、minZ <= maxZ） */
  readonly minZ: number;
  /** X 最大値（メートル、minX <= maxX） */
  readonly maxX: number;
  /** Z 最大値（メートル、minZ <= maxZ） */
  readonly maxZ: number;
}

/**
 * ワールド座標 `(x, y, z)` と CRS84 地理座標 `[lon, lat]` の可逆変換パラメータ
 *
 * 変換式:
 * 1. `dx = x - originX`、`dz = (invertZ ? -1 : 1) * (z - originZ)`
 * 2. 回転角 `rotationDeg`（反時計回り）で `(dx, dz)` を `(rx, rz)` へ回転
 * 3. `lon = originLon + rx / metersPerDegreeLon`、`lat = originLat + rz / metersPerDegreeLat`
 */
export interface WorldCoordinateTransform {
  /** ワールド基準点 X 座標（メートル） */
  readonly originX: number;
  /** ワールド基準点 Z 座標（メートル） */
  readonly originZ: number;
  /** 基準点に対応する経度（度、-180 〜 180） */
  readonly originLon: number;
  /** 基準点に対応する緯度（度、-90 〜 90） */
  readonly originLat: number;
  /** 経度 1 度あたりの水平距離（メートル/度、正の有限値） */
  readonly metersPerDegreeLon: number;
  /** 緯度 1 度あたりの南北距離（メートル/度、正の有限値） */
  readonly metersPerDegreeLat: number;
  /** ワールド X-Z 平面から東西-南北平面への回転角（度、反時計回り、既定 `0`） */
  readonly rotationDeg?: number;
  /** ワールド Z 軸が南向き（緯度減少方向）の場合 `true`（既定 `false`） */
  readonly invertZ?: boolean;
  /** 基準標高 Y（メートル、既定 `0`） */
  readonly originY?: number;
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
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** データ全体の地理境界（省略可） */
  readonly bounds?: GeoBounds;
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

/** 道路区間の構造種別（地上・橋梁・トンネル） */
export type RoadStructure = "surface" | "bridge" | "tunnel";

/** 道路ネットワークのノード（交差点・端点・中間接続点） */
export interface RoadNode {
  /** ノード一意 ID */
  readonly id: string;
  /** ワールド X 座標（メートル） */
  readonly x: number;
  /** ワールド Z 座標（メートル） */
  readonly z: number;
  /** ワールド Y 座標（メートル） */
  readonly y: number;
  /** 主所属レイヤー ID */
  readonly layerId: string;
}

/** 道路ネットワークのエッジ（有向または双方向区間） */
export interface RoadEdge {
  /** エッジ一意 ID */
  readonly id: string;
  /** 始点ノード ID */
  readonly from: string;
  /** 終点ノード ID */
  readonly to: string;
  /** `true` の場合 `from -> to` のみ通行可（既定 `false`） */
  readonly oneWay?: boolean;
  /** 区間実距離（メートル、正の有限値） */
  readonly lengthM: number;
  /** 幅員（メートル、省略可） */
  readonly widthM?: number;
  /** 所属レイヤー ID */
  readonly layerId: string;
  /** 途中折れ点を含む 3D ポリライン（先頭が `from`、末尾が `to`） */
  readonly points?: readonly WorldPoint[];
  /** 道路・路線名称（省略可） */
  readonly name?: string;
  /** 道路種別（省略時は `"street"` 相当扱い） */
  readonly roadClass?: "arterial" | "street" | "footway" | "transit";
  /** 通行を許可する移動手段一覧（省略時は種別から自動判定） */
  readonly allowedModes?: readonly TravelMode[];
  /** 制限速度（km/h、正の有限値、省略可） */
  readonly speedLimitKmh?: number;
  /** 観測・推定による裏付け件数（0 以上の整数、省略可） */
  readonly supportCount?: number;
  /** 所属路線の識別子（交通機関エッジ用、省略可） */
  readonly routeId?: string;
  /** 所属路線の表示色（CSS 色文字列、省略可） */
  readonly routeColor?: string;
  /** 道路区間の構造種別（省略時は `"surface"` 相当扱い） */
  readonly structure?: RoadStructure;
  /** トンネル区間か（`structure === "tunnel"` と整合、省略時は `false` 扱い） */
  readonly isTunnel?: boolean;
}

/** 経路探索用道路グラフ */
export interface RoadGraph {
  /** スキーマ版（固定値 `1`） */
  readonly schemaVersion: 1;
  /** ノード一覧 */
  readonly nodes: readonly RoadNode[];
  /** エッジ一覧 */
  readonly edges: readonly RoadEdge[];
}

/** 経路案内マヌーバ種別 */
export type RouteGuidanceManeuver =
  | "depart"
  | "straight"
  | "slight-right"
  | "right"
  | "sharp-right"
  | "uturn"
  | "sharp-left"
  | "left"
  | "slight-left"
  | "board-transit"
  | "alight-transit"
  | "transfer-transit"
  | "arrive";

/** 経路案内ステップ */
export interface RouteGuidanceStep {
  /** ステップ連番（0 始まり） */
  readonly index: number;
  /** マヌーバ種別 */
  readonly maneuver: RouteGuidanceManeuver;
  /** 次のステップまたは終点までの区間距離（メートル） */
  readonly distanceM: number;
  /** 利用者向け案内文（日本語） */
  readonly instruction: string;
  /** 関連エッジ ID（出発・到着ステップでは先頭／末尾エッジ） */
  readonly edgeId?: string;
  /** 道路名称（省略可） */
  readonly name?: string;
  /** 案内発生地点の 3D ワールド座標 */
  readonly point: WorldPoint;
  /** 進行方向変化角（度、-180〜180、右折が正・左折が負） */
  readonly turnAngleDeg: number;
  /** このステップの移動手段（省略可） */
  readonly travelMode?: TravelMode;
  /** 交通機関の路線名（省略可） */
  readonly transitLineName?: string;
  /** 交通機関の路線色（CSS 色文字列、省略可） */
  readonly transitColor?: string;
  /** 乗車停留所名（省略可） */
  readonly departureStopName?: string;
  /** 降車停留所名（省略可） */
  readonly arrivalStopName?: string;
  /** 乗車区間内の停留所区間数（省略可） */
  readonly stopCount?: number;
}

/** マルチモーダル経路の単一区間 */
export interface RouteLeg {
  /** 区間の移動手段 */
  readonly mode: TravelMode;
  /** 区間の 3D ポリライン座標列 */
  readonly points: readonly WorldPoint[];
  /** 区間距離（メートル、0 以上） */
  readonly distanceM: number;
  /** 区間所要時間（秒、0 以上） */
  readonly durationSec: number;
  /** 交通機関の路線名（省略可） */
  readonly lineName?: string;
  /** 交通機関の路線色（CSS 色文字列、省略可） */
  readonly color?: string;
  /** 乗車停留所名（省略可） */
  readonly departureStopName?: string;
  /** 降車停留所名（省略可） */
  readonly arrivalStopName?: string;
  /** 乗車区間内の停留所区間数（省略可） */
  readonly stopCount?: number;
}

/** 探索された経路計画 */
export interface RoutePlan {
  /** 経路全体の 3D ポリライン座標列 */
  readonly points: readonly WorldPoint[];
  /** 経由ノード ID 列 */
  readonly nodeIds: readonly string[];
  /** 経由エッジ ID 列 */
  readonly edgeIds: readonly string[];
  /** 総延長距離（メートル） */
  readonly totalDistanceM: number;
  /** ターンバイターン案内ステップ一覧 */
  readonly steps: readonly RouteGuidanceStep[];
  /** 想定所要時間（秒、基準速度指定時のみ算出） */
  readonly estimatedDurationSec?: number;
  /** 探索時に使用された移動手段（省略可） */
  readonly travelMode?: TravelMode;
  /** 移動手段・路線ごとの区間分割（省略可） */
  readonly legs?: readonly RouteLeg[];
}

/** 現在地に対する経路進行状況 */
export interface RouteProgress {
  /** 経路上へ投影されたスナップ点 */
  readonly snappedPoint: WorldPoint;
  /** 最寄りエッジ ID（経路が空またはエッジ不明時は `null`） */
  readonly edgeId: string | null;
  /** 出発点からの累積進行距離（メートル） */
  readonly distanceAlongRouteM: number;
  /** 目的地までの残り距離（メートル） */
  readonly remainingDistanceM: number;
  /** 次案内ステップのインデックス */
  readonly nextStepIndex: number;
  /** 次案内ステップまでの距離（メートル） */
  readonly distanceToNextStepM: number;
  /** 経路中心線からの水平逸脱距離（メートル） */
  readonly deviationM: number;
  /** 閾値超過でルート逸脱状態か */
  readonly isOffRoute: boolean;
  /** 目的地へ到達済みか */
  readonly isArrived: boolean;
}

/** 位置サンプルの入力元種別 */
export type PositionSampleSource = "osc" | "manual" | "gps" | "simulator";

/** 単一の位置サンプル */
export interface PositionSample {
  /** 取得時刻（Unix エポックミリ秒） */
  readonly timestampMs: number;
  /** ワールド X 座標（メートル） */
  readonly x: number;
  /** ワールド Y 座標（メートル） */
  readonly y: number;
  /** ワールド Z 座標（メートル） */
  readonly z: number;
  /** 進行方位角（度、0〜360、北=0°・東=90°時計回り、省略可） */
  readonly yawDeg?: number;
  /** 移動速度（メートル/秒、0 以上、省略可） */
  readonly speedMps?: number;
  /** サンプル入力元 */
  readonly source: PositionSampleSource;
}

/** 位置追跡器の最新平滑化スナップショット */
export interface PositionSnapshot {
  /** 最新サンプルの取得時刻（ミリ秒） */
  readonly timestampMs: number;
  /** 現在位置 X（メートル） */
  readonly x: number;
  /** 現在位置 Y（メートル） */
  readonly y: number;
  /** 現在位置 Z（メートル） */
  readonly z: number;
  /** 平滑化済み進行方位角（度、0〜360、未確定時は `undefined`） */
  readonly yawDeg?: number;
  /** 平滑化済み移動速度（メートル/秒、0 以上） */
  readonly speedMps: number;
  /** 最新サンプル入力元 */
  readonly source: PositionSampleSource;
  /** 累積受信サンプル数 */
  readonly sampleCount: number;
  /** 補正前の入力方位角（度、0〜360、省略可） */
  readonly rawYawDeg?: number;
  /** 自動較正された方位オフセット（度、0〜360、省略可） */
  readonly headingOffsetDeg?: number;
  /** 移動ベクトルから算出された真北基準進行方位角（度、0〜360、省略可） */
  readonly courseOverGroundDeg?: number;
  /** 自動方位補正が 1 回以上確立済みか */
  readonly headingCalibrated?: boolean;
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

/** テレメトリ受信側公開鍵設定（P-256 非圧縮 65 バイト Base64URL） */
export interface TelemetryPublicKeyConfig {
  /** 鍵識別子（ローテーション識別用、非空 ASCII 文字列推奨） */
  readonly keyId: string;
  /** ECDH P-256 非圧縮公開鍵（65 バイト Base64URL） */
  readonly publicKeyBase64Url: string;
}

/** 匿名化・時刻丸め済みテレメトリ単一サンプル */
export interface TelemetryBatchSample {
  /** バケット開始時刻からのオフセット（ミリ秒、丸め済み） */
  readonly offsetMs: number;
  /** ワールド X 座標（メートル、小数丸め可） */
  readonly x: number;
  /** ワールド Y 座標（メートル、小数丸め可） */
  readonly y: number;
  /** ワールド Z 座標（メートル、小数丸め可） */
  readonly z: number;
  /** 進行方位角（度、0〜360、省略可） */
  readonly yawDeg?: number;
  /** 移動速度（メートル/秒、省略可） */
  readonly speedMps?: number;
}

/** 暗号化前のテレメトリ送信バッチ（プレイヤー名・ワールド ID を含まない） */
export interface TelemetryBatchPayload {
  /** スキーマ版（固定値 `1`） */
  readonly schemaVersion: 1;
  /** ランダム生成された揮発セッション識別子 */
  readonly sessionId: string;
  /** 丸め済み時刻バケット開始時刻（Unix ミリ秒） */
  readonly bucketStartMs: number;
  /** 時刻丸めバケット幅（ミリ秒） */
  readonly bucketDurationMs: number;
  /** 含まれる位置サンプル列 */
  readonly samples: readonly TelemetryBatchSample[];
}

/** WebCrypto E2EE 暗号化済みテレメトリ封筒 */
export interface EncryptedTelemetryEnvelope {
  /** スキーマ版（固定値 `1`） */
  readonly schemaVersion: 1;
  /** 暗号方式識別子 */
  readonly algorithm: "ECDH-P256-HKDF-SHA256-AES-256-GCM";
  /** 使用した受信側公開鍵 ID */
  readonly keyId: string;
  /** エフェメラル P-256 非圧縮公開鍵（65 バイト Base64URL） */
  readonly ephemeralPublicKeyBase64Url: string;
  /** HKDF ソルト（16 バイト Base64URL） */
  readonly saltBase64Url: string;
  /** AES-GCM 初期化ベクトル（12 バイト Base64URL） */
  readonly ivBase64Url: string;
  /** 暗号文＋16 バイト認証タグ（Base64URL） */
  readonly ciphertextBase64Url: string;
  /** 送信時刻を丸めたバケット値（Unix ミリ秒） */
  readonly createdAtBucket: number;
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

/** 経路パネル用の出発地／目的地選択肢 */
export interface RouteEndpointOption {
  /** 道路ノード ID または地物参照 ID */
  readonly id: string;
  /** 表示名称 */
  readonly label: string;
  /** 任意の補足カテゴリまたは説明 */
  readonly category?: MapLayerCategory;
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

/** 受信側公開鍵未設定時に用いる平文テレメトリ送信バッチ（スキーマ版 1、ワールド ID 非保持） */
export interface PlainTelemetryBatchV1 {
  /** スキーマ版（固定値 `1`） */
  readonly schemaVersion: 1;
  /** 送信モード識別子（固定値 `"plain-v1"`） */
  readonly mode: "plain-v1";
  /** 匿名化・時刻丸め済みテレメトリ本体 */
  readonly payload: TelemetryBatchPayload;
}

/** クラウドテレメトリ公開鍵取得 API のレスポンス（ワールド ID 非保持） */
export interface CloudTelemetryPublicKeyResponse {
  /** テレメトリ受信がサーバー側で有効か */
  readonly enabled: boolean;
  /** 暗号化に用いる受信側公開鍵設定（平文受付時または無効時は `null`） */
  readonly recipientKey: TelemetryPublicKeyConfig | null;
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
