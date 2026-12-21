/**
 * VR ミニマップ用自動ズームビューポート算出・オフスクリーン描画モジュール
 *
 * 進行方向上（Heading-Up）の前方バイアス中心計算、道なり巡航／交差点接近の
 * 滑らかな自動ズーム補間、およびサイズ別キャッシュ付きオフスクリーン Canvas による
 * 高コントラスト PNG DataURL / Base64 出力を提供する。
 */
import { renderMapCanvasFrame } from "./mapCanvasRenderer.js";
import type {
  CanvasImageCacheEntry,
  CanvasThemeColors,
} from "./mapCanvasBackground.js";
import type { MapCanvasRenderParams } from "./mapCanvasRenderer.js";
import type {
  MapBackgroundConfig,
  MapFeature,
  MapLayerSource,
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoadGraph,
  RoutePlan,
  RouteProgress,
  WorldCoordinateTransform,
} from "./types.js";
export { renderMapCanvasFrame };
export type { CanvasThemeColors, MapCanvasRenderParams };
/** VR ミニマップ既定の高コントラストダークテーマ */
export declare const DEFAULT_VR_MINIMAP_THEME: CanvasThemeColors;
/** 自動ズームの下限（広域側） */
export declare const MIN_MINIMAP_ZOOM = 15.2;
/** 自動ズームの上限（拡大側） */
export declare const MAX_MINIMAP_ZOOM = 18.6;
/** フレーム間ズーム指数平滑の既定係数（0〜1） */
export declare const DEFAULT_MINIMAP_ZOOM_SMOOTHING = 0.35;
/** 道なり巡航時の前方可視距離（メートル） */
export declare const DEFAULT_CRUISING_AHEAD_M = 130;
/** 自動ズームミニマップの現在位置・方位入力 */
export interface MiniMapPositionInput {
  /** ワールド X 座標（メートル） */
  readonly x: number;
  /** ワールド Y 座標（メートル） */
  readonly y: number;
  /** ワールド Z 座標（メートル） */
  readonly z: number;
  /** 真北基準の進行方位角（度、0〜360、北=0°・東=90°時計回り、省略可） */
  readonly yawDeg?: number;
  /** 移動速度（メートル/秒、0 以上、省略可） */
  readonly speedMps?: number;
}
/** `computeAutoZoomMiniMapViewport` の入力オプション */
export interface AutoZoomMiniMapViewportOptions {
  /** 現在位置および進行方位 */
  readonly position: MiniMapPositionInput;
  /** ミニマップ幅（CSS px、正値） */
  readonly widthPx: number;
  /** ミニマップ高さ（CSS px、正値） */
  readonly heightPx: number;
  /** ワールド⇔CRS84 地理座標変換パラメータ */
  readonly coordinateTransform: WorldCoordinateTransform;
  /** 案内中の経路計画（未設定時は `null` または省略） */
  readonly routePlan?: RoutePlan | null;
  /** 経路進行状況（未設定時は `null` または省略） */
  readonly routeProgress?: RouteProgress | null;
  /** 経路未設定時の交差点検知に用いる道路グラフ（省略可） */
  readonly roadGraph?: RoadGraph | null;
  /** 前フレームのズーム値（指数平滑用、範囲外・非有限値は安全にクランプ） */
  readonly previousZoom?: number;
  /** 進行方向上（Heading-Up）にするか（既定 `true`、`false` で North-Up） */
  readonly headingUp?: boolean;
  /** ズーム平滑化係数（0 < alpha <= 1、既定 `0.35`） */
  readonly zoomSmoothingAlpha?: number;
  /** タイル 1 辺の基準ピクセル数（既定 `256`） */
  readonly tileSize?: number;
}
/** `renderNavigationMiniMapDataUrl` / `renderNavigationMiniMapPngBase64` の入力オプション */
export interface RenderNavigationMiniMapOptions {
  /** 描画に使用するビューポート */
  readonly viewport: MapViewport;
  /** 表示対象のレイヤー群 */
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
/**
 * 進行方向上（Heading-Up）の前方バイアス中心と交差点接近対応の自動ズームを持つ
 * VR ミニマップ用 `MapViewport` を算出する
 *
 * - 回転角 `bearingDeg` は `headingUp === false` のとき `0`、それ以外は
 *   `position.yawDeg`（有効時）→ 経路進行方向接線角 → `0` の優先順で決定する。
 * - 道なり巡航時は前方可視距離 `130m` を基準に拡大し、次交差点まで `250m` 以内に
 *   接近すると `250m → 190m` の遷移帯で滑らかに交差点＋旋回先 `30m` 地点が
 *   画面内へ収まる距離へ補間する。
 * - `previousZoom` 指定時は指数平滑（既定係数 `0.35`）を適用し、`[15.2, 18.6]` へクランプする。
 * - 現在地がミニマップ上から約 `70%` の位置に来るよう、中心を前方へ `0.20 * visibleHeightM` シフトする。
 *
 * @param options 位置・サイズ・座標変換・経路／道路グラフ・前フレームズーム
 * @returns 算出された `MapViewport`
 */
export declare function computeAutoZoomMiniMapViewport(
  options: AutoZoomMiniMapViewportOptions,
): MapViewport;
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
 * オフスクリーン Canvas へ VR 向け高コントラストミニマップを描画し
 * DataURL 接頭辞を除いた純粋 PNG Base64 文字列を返す
 *
 * @param options ビューポート・レイヤー・経路・現在地・背景設定
 * @returns 純粋 PNG Base64 文字列（DOM 非存在時・描画不能時は `null`）
 */
export declare function renderNavigationMiniMapPngBase64(
  options: RenderNavigationMiniMapOptions,
): string | null;
/**
 * 内部でキャッシュしているサイズ別オフスクリーン Canvas を破棄する
 */
export declare function clearMiniMapCanvasCache(): void;
