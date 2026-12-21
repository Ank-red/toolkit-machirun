/**
 * 座標変換・Web Mercator タイル算出・地物当たり判定モジュール
 *
 * ブラウザ／Bun 双方で動作する純粋計算のみを収録し、外部ライブラリへ依存しない。
 */
import type {
  GeoBounds,
  GeoPoint,
  MapFeatureCollection,
  MapFeatureHit,
  MapLayerSource,
  MapViewport,
  ScreenPoint,
  WorldCoordinateTransform,
  WorldPoint,
  XyzTileRef,
} from "./types.js";
/** Web Mercator 投影の安全最大緯度（度） */
export declare const MAX_MERCATOR_LAT = 85.0511287798066;
/** Web Mercator 既定タイルサイズ（px） */
export declare const DEFAULT_TILE_SIZE = 256;
/** 同時取得 XYZ タイル数の既定上限 */
export declare const DEFAULT_MAX_XYZ_TILES = 64;
/** 当たり判定の既定許容距離（CSS px） */
export declare const DEFAULT_HIT_THRESHOLD_PX = 12;
/** 標準クラウドワールドの平面⇔CRS84 座標変換パラメータ */
export declare const MACHIBAYASHI_COORDINATE_TRANSFORM: WorldCoordinateTransform;
/** 標準クラウドワールドの既定中心地理座標 */
export declare const MACHIBAYASHI_DEFAULT_CENTER: GeoPoint;
/** 標準クラウドワールドの既定ズームレベル */
export declare const MACHIBAYASHI_DEFAULT_ZOOM = 14.5;
/** 標準クラウドワールドの地理境界矩形 */
export declare const MACHIBAYASHI_GEO_BOUNDS: GeoBounds;
/** XYZ タイル座標（整数） */
export interface TileCoord {
  /** ズームレベル（0 〜 22） */
  readonly z: number;
  /** タイル列番号（0 〜 2^z - 1） */
  readonly x: number;
  /** タイル行番号（0 〜 2^z - 1） */
  readonly y: number;
}
/** 可視 XYZ タイル列算出のオプション */
export interface XyzTileQueryConfig {
  /** `{z}`, `{x}`, `{y}` を含むタイル URL テンプレート */
  readonly tileUrlTemplate: string;
  /** 最小ズームレベル（0 〜 22） */
  readonly minZoom: number;
  /** 最大ズームレベル（minZoom 〜 22） */
  readonly maxZoom: number;
  /** タイル配信対象の地理境界（省略時は全世界） */
  readonly bounds?: GeoBounds;
  /** タイルサイズ（px、既定 `256`） */
  readonly tileSize?: number;
  /** 返す最大タイル数ガード（既定 `64`、1 以上） */
  readonly maxTiles?: number;
}
/** 地物当たり判定のオプション */
export interface HitTestOptions {
  /** 点・線の許容距離（CSS px、既定 `12`） */
  readonly thresholdPx?: number;
  /** 非表示レイヤーも対象にするか（既定 `false`） */
  readonly includeHidden?: boolean;
}
/**
 * ワールド座標 `(x, y, z)` を CRS84 地理座標 `{ lon, lat, alt }` へ変換する
 *
 * @param point 変換元のワールド座標（メートル）
 * @param transform 座標変換パラメータ
 * @returns 変換後の地理座標（経度・緯度は度、`alt` は標高メートル）
 * @throws `metersPerDegreeLon` または `metersPerDegreeLat` が正の有限値でない場合
 */
export declare function worldToGeo(
  point: WorldPoint,
  transform: WorldCoordinateTransform,
): GeoPoint;
/**
 * CRS84 地理座標 `{ lon, lat, alt }` をワールド座標 `(x, y, z)` へ逆変換する
 *
 * @param geo 変換元の地理座標（経度・緯度は度）
 * @param transform 座標変換パラメータ
 * @returns 変換後のワールド座標（メートル、`alt` 省略時は `originY ?? 0`）
 * @throws `metersPerDegreeLon` または `metersPerDegreeLat` が正の有限値でない場合
 */
export declare function geoToWorld(
  geo: GeoPoint,
  transform: WorldCoordinateTransform,
): WorldPoint;
/**
 * 地理座標を Web Mercator 基準のスクリーン座標へ投影する
 *
 * @param geo 投影する地理座標
 * @param viewport 現在のビューポート
 * @returns キャンバス左上原点の CSS ピクセル座標
 */
export declare function projectGeoToScreen(
  geo: GeoPoint,
  viewport: MapViewport,
): ScreenPoint;
/**
 * スクリーン座標を Web Mercator 逆投影で地理座標へ変換する
 *
 * @param screen キャンバス左上原点の CSS ピクセル座標
 * @param viewport 現在のビューポート
 * @returns 逆投影された地理座標（経度は `-180〜180` に正規化）
 */
export declare function unprojectScreenToGeo(
  screen: ScreenPoint,
  viewport: MapViewport,
): GeoPoint;
/**
 * 複数の FeatureCollection から包含地理境界を算出する
 *
 * @param collections 走査対象の GeoJSON コレクション列
 * @returns すべての有効座標を含む境界矩形（有効座標がない場合は `null`）
 */
export declare function computeGeoBoundsFromFeatures(
  collections: readonly MapFeatureCollection[],
): GeoBounds | null;
/**
 * 地理座標と整数ズームレベルから Web Mercator XYZ タイル番号を算出する
 *
 * @param lon 経度（度）
 * @param lat 緯度（度）
 * @param zoom ズームレベル（0 〜 22 へクランプして整数化）
 * @returns タイル座標 `{ z, x, y }`
 */
export declare function lonLatToWebMercatorTile(
  lon: number,
  lat: number,
  zoom: number,
): TileCoord;
/**
 * Web Mercator XYZ タイル番号から対応する地理境界を算出する
 *
 * @param z ズームレベル（0 〜 22 へクランプして整数化）
 * @param x タイル列番号
 * @param y タイル行番号
 * @returns タイルが覆う `GeoBounds`
 */
export declare function webMercatorTileToGeoBounds(
  z: number,
  x: number,
  y: number,
): GeoBounds;
/**
 * 現在のビューポートに表示される XYZ タイル一覧を算出する
 *
 * 過剰なタイル要求を防ぐため、`maxTiles` 上限を超える場合は自動的に
 * ズームレベルを下げて安全範囲内へ収める。
 *
 * @param viewport 現在のビューポート
 * @param config タイルソースおよび安全上限設定
 * @returns 描画対象のタイル参照配列
 */
export declare function computeVisibleXyzTiles(
  viewport: MapViewport,
  config: XyzTileQueryConfig,
): readonly XyzTileRef[];
/**
 * 2 つの地理境界が重なるか判定する
 *
 * @param a 境界 A
 * @param b 境界 B
 * @returns 境界上を含めて交差していれば `true`
 */
export declare function boundsIntersect(a: GeoBounds, b: GeoBounds): boolean;
/**
 * スクリーン座標に対してレイヤー群の地物当たり判定を行う
 *
 * 優先順位は `Point` → `LineString` / `MultiLineString` → `Polygon` とし、
 * 同一優先度では距離が最小かつより前面（`zIndex` が大きい）の地物を返す。
 *
 * @param screen 判定対象のスクリーン座標
 * @param layers 判定対象のレイヤー配列
 * @param viewport 現在のビューポート
 * @param options 許容距離・非表示レイヤー含有フラグ
 * @returns ヒット情報（該当なしの場合は `null`）
 */
export declare function hitTestMapFeatures(
  screen: ScreenPoint,
  layers: readonly MapLayerSource[],
  viewport: MapViewport,
  options?: HitTestOptions,
): MapFeatureHit | null;
/**
 * GeoJSON コレクションが平面ワールド座標（`|x| > 180` または `|y| > 90`）を含むか判定する
 *
 * @param collection 判定対象の GeoJSON コレクション
 * @returns 経緯度範囲外の有効座標を 1 点でも含む場合 `true`
 */
export declare function isPlanarWorldGeoJson(
  collection: MapFeatureCollection,
): boolean;
/**
 * 平面ワールド座標 `[x, z, y?]` の GeoJSON を CRS84 `[lon, lat, alt?]` へ純粋変換する
 *
 * @param collection 変換元の GeoJSON コレクション
 * @param transform 座標変換パラメータ（省略時は `MACHIBAYASHI_COORDINATE_TRANSFORM`）
 * @returns CRS84 座標へ変換された新しい `MapFeatureCollection`
 */
export declare function convertWorldGeoJsonToCrs84(
  collection: MapFeatureCollection,
  transform?: WorldCoordinateTransform,
): MapFeatureCollection;
