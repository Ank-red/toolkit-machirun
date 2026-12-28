/**
 * VR ミニマップ用レイヤー絞り込み・オフスクリーン Canvas 描画モジュール
 *
 * サイズ別キャッシュ付きオフスクリーン Canvas を再利用し、PNG DataURL / 純粋 Base64 文字列 / Raw RGBA
 * ピクセル配列（`toDataURL` 非経由）を出力する。
 */
import type {
  CanvasImageCacheEntry,
  CanvasThemeColors,
} from "./mapCanvasBackground.js";
import type {
  MapBackgroundConfig,
  MapFeature,
  MapLayerSource,
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoutePlan,
  WorldCoordinateTransform,
} from "./types.js";
/** VR ミニマップ既定の高コントラストダークテーマ */
export declare const DEFAULT_VR_MINIMAP_THEME: CanvasThemeColors;
/** 現在地の縦方向画面比率（上から 70%） */
export declare const SELF_POSITION_SCREEN_Y_RATIO = 0.7;
/** Web Mercator ズーム 0・赤道上の 1px あたりメートル数 */
export declare const METERS_PER_PX_Z0 = 156543.03392;
/** 既定タイルサイズ（px） */
export declare const MINIMAP_DEFAULT_TILE_SIZE = 256;
/**
 * `renderNavigationMiniMapDataUrl` / `renderNavigationMiniMapPngBase64` /
 * `renderNavigationMiniMapRgba` の入力オプション
 */
export interface RenderNavigationMiniMapOptions {
  /** 描画に使用するビューポート */
  readonly viewport: MapViewport;
  /** 表示対象のレイヤー群（内部で道路・建物レイヤーへ絞り込まれる） */
  readonly layers: readonly MapLayerSource[];
  /** 背景描画設定（既定 `{ kind: "none" }`） */
  readonly background?: MapBackgroundConfig;
  /** テーマ色（既定 `DEFAULT_VR_MINIMAP_THEME`） */
  readonly theme?: CanvasThemeColors;
  /** 選択中の地物（既定 `null`） */
  readonly selectedFeature?: MapFeature | null;
  /** ハイライト表示する検索結果一覧（省略可） */
  readonly highlightedFeatures?: readonly MapSearchResult[];
  /** 描画する経路計画（既定 `null`） */
  readonly routePlan?: RoutePlan | null;
  /** 現在地サンプル／スナップショット（既定 `null`） */
  readonly position?: PositionSample | PositionSnapshot | null;
  /** ワールド⇔地理座標変換パラメータ（省略可） */
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** 背景画像取得コールバック（省略時は常に `null`） */
  readonly getBackgroundImage?: (url: string) => CanvasImageCacheEntry | null;
  /** XYZ タイル画像取得コールバック（省略時は常に `null`） */
  readonly getTileImage?: (url: string) => CanvasImageCacheEntry | null;
}
/** `renderNavigationMiniMapRgba` の描画結果 */
export interface NavigationMiniMapRgbaResult {
  /** 描画幅（px、正の整数） */
  readonly width: number;
  /** 描画高さ（px、正の整数） */
  readonly height: number;
  /** RGBA8888 生ピクセル配列（長さ `width * height * 4`、独立コピー） */
  readonly rgba: Uint8Array;
  /** 描画に使用したズームレベル */
  readonly zoom: number;
  /** 描画ビューポートの前方可視距離（メートル） */
  readonly aheadDistanceM: number;
}
/**
 * VR ミニマップ描画向けにレイヤーを建物・広場・道路・鉄道のみへ絞り込む
 *
 * 店舗・停留所等の高密度 POI レイヤーを除外して描画負荷を抑える。
 *
 * @param layers 入力レイヤー一覧
 * @returns `category` が `"building"` / `"plaza"` / `"road"` / `"railway"`
 *   のレイヤーのみを含む新配列
 */
export declare function filterMiniMapLayers(
  layers: readonly MapLayerSource[],
): MapLayerSource[];
/**
 * オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し PNG DataURL を返す
 *
 * Canvas 要素はサイズ単位でキャッシュ再利用する。DOM 非存在環境や描画不能時は `null` を返す。
 *
 * @param options ビューポート・レイヤー・経路・現在地・背景設定
 * @returns PNG DataURL（DOM 非存在時・描画不能時は `null`）
 */
export declare function renderNavigationMiniMapDataUrl(
  options: RenderNavigationMiniMapOptions,
): string | null;
/**
 * オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し DataURL 接頭辞を除いた純粋 PNG Base64 文字列を返す
 *
 * @param options ビューポート・レイヤー・経路・現在地・背景設定
 * @returns 純粋 PNG Base64 文字列（DOM 非存在時・描画不能時は `null`）
 */
export declare function renderNavigationMiniMapPngBase64(
  options: RenderNavigationMiniMapOptions,
): string | null;
/**
 * オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し PNG エンコードを経ずに Raw RGBA8888 ピクセル配列を返す
 *
 * 返却される `rgba` は内部キャッシュ Canvas の再利用で上書きされない独立コピーとなる。
 *
 * @param options ビューポート・レイヤー・経路・現在地・背景設定
 * @returns Raw RGBA 描画結果（DOM 非存在時・描画不能時は `null`）
 */
export declare function renderNavigationMiniMapRgba(
  options: RenderNavigationMiniMapOptions,
): NavigationMiniMapRgbaResult | null;
/** 内部でキャッシュしているサイズ別オフスクリーン Canvas を破棄する */
export declare function clearMiniMapCanvasCache(): void;
/**
 * ズームレベルと緯度から 1px あたりの水平メートル数を算出する
 *
 * @param zoom ズームレベル
 * @param latDeg 緯度（度）
 * @param tileSize タイルサイズ（px）
 * @returns 1px あたりのメートル数
 */
export declare function zoomToMetersPerPx(
  zoom: number,
  latDeg: number,
  tileSize: number,
): number;
