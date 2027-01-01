/**
 * 地図オーバーレイ（マルチモーダル経路・検索ハイライト・現在地マーカー）描画モジュール
 *
 * `mapCanvasRenderer.ts` 内部用。すべての位置投影は `projectGeoToScreen` に一本化し、 現在地の方位矢印のみ
 * `yawDeg - bearingDeg` で画面回転と整合させる。
 */
import type { CanvasThemeColors } from "./mapCanvasBackground.js";
import type { CanvasLabelQueue } from "./mapCanvasLabels.js";
import type {
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RoutePlan,
  WorldCoordinateTransform,
} from "./types.js";
/** 検索ハイライトピンを親レイヤー非表示時でも前面へ描画する */
/** `drawHighlightedFeaturesOverlay` の描画パラメータ */
export interface HighlightedFeaturesOverlayParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly vp: MapViewport;
  readonly highlighted: readonly MapSearchResult[] | undefined;
  readonly theme: CanvasThemeColors;
  readonly labelQueue: CanvasLabelQueue;
}
/** 検索ハイライトピンを親レイヤー非表示時でも前面へ描画する */
export declare function drawHighlightedFeaturesOverlay(
  params: HighlightedFeaturesOverlayParams,
): void;
/** 経路計画（マルチモーダル区間または単一線）を描画する */
/** `drawRouteOverlay` の描画パラメータ */
export interface RouteOverlayParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly vp: MapViewport;
  readonly routePlan: RoutePlan | null;
  readonly transform: WorldCoordinateTransform | undefined;
  readonly theme: CanvasThemeColors;
  readonly labelQueue: CanvasLabelQueue;
}
/** 経路計画（マルチモーダル区間または単一線）を描画する */
export declare function drawRouteOverlay(params: RouteOverlayParams): void;
/** 現在地ドットと回転整合済みの方位矢印を描画する */
/** `drawCurrentPositionOverlay` の描画パラメータ */
export interface CurrentPositionOverlayParams {
  readonly ctx: CanvasRenderingContext2D;
  readonly vp: MapViewport;
  readonly position: PositionSample | PositionSnapshot | null;
  readonly transform: WorldCoordinateTransform | undefined;
  readonly primaryColor: string;
}
/** 現在地ドットと回転整合済みの方位矢印を描画する */
export declare function drawCurrentPositionOverlay(
  params: CurrentPositionOverlayParams,
): void;
