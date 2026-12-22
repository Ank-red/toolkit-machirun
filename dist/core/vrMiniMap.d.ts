/**
 * VR ミニマップ用自動ズームビューポート算出・オフスクリーン描画モジュール
 *
 * 進行方向上（Heading-Up）の前方バイアス中心計算、道なり巡航／交差点接近の
 * 滑らかな自動ズーム補間、およびサイズ別キャッシュ付きオフスクリーン Canvas による
 * 高コントラスト PNG DataURL / Base64 出力を提供する。
 */
import { renderMapCanvasFrame } from "./mapCanvasRenderer.js";
import {
  clearMiniMapCanvasCache,
  DEFAULT_VR_MINIMAP_THEME,
  filterMiniMapLayers,
  renderNavigationMiniMapDataUrl,
  renderNavigationMiniMapPngBase64,
  renderNavigationMiniMapRgba,
} from "./vrMiniMapRender.js";
import type { CanvasThemeColors } from "./mapCanvasBackground.js";
import type { MapCanvasRenderParams } from "./mapCanvasRenderer.js";
import type {
  MapViewport,
  RoadGraph,
  RoutePlan,
  RouteProgress,
  WorldCoordinateTransform,
} from "./types.js";
import type {
  NavigationMiniMapRgbaResult,
  RenderNavigationMiniMapOptions,
} from "./vrMiniMapRender.js";
export {
  clearMiniMapCanvasCache,
  DEFAULT_VR_MINIMAP_THEME,
  filterMiniMapLayers,
  renderMapCanvasFrame,
  renderNavigationMiniMapDataUrl,
  renderNavigationMiniMapPngBase64,
  renderNavigationMiniMapRgba,
};
export type {
  CanvasThemeColors,
  MapCanvasRenderParams,
  NavigationMiniMapRgbaResult,
  RenderNavigationMiniMapOptions,
};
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
