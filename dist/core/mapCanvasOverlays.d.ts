/**
 * 地図オーバーレイ（マルチモーダル経路・検索ハイライト・現在地マーカー）描画モジュール
 *
 * `mapCanvasRenderer.ts` 内部用。すべての位置投影は `projectGeoToScreen` に一本化し、
 * 現在地の方位矢印のみ `yawDeg - bearingDeg` で画面回転と整合させる。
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
/**
 * 検索ハイライトピンを親レイヤー非表示時でも前面へ描画する
 */
export declare function drawHighlightedFeaturesOverlay(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  highlighted: readonly MapSearchResult[] | undefined,
  theme: CanvasThemeColors,
  labelQueue: CanvasLabelQueue,
): void;
/**
 * 経路計画（マルチモーダル区間または単一線）を描画する
 */
export declare function drawRouteOverlay(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  routePlan: RoutePlan | null,
  transform: WorldCoordinateTransform | undefined,
  theme: CanvasThemeColors,
  labelQueue: CanvasLabelQueue,
): void;
/**
 * 現在地ドットと回転整合済みの方位矢印を描画する
 */
export declare function drawCurrentPositionOverlay(
  ctx: CanvasRenderingContext2D,
  vp: MapViewport,
  position: PositionSample | PositionSnapshot | null,
  transform: WorldCoordinateTransform | undefined,
  primaryColor: string,
): void;
