/**
 * `@ankred/toolkit-machirun/vr-minimap` サブパス公開エントリ
 *
 * VR ミニマップ向け自動ズームビューポート算出・オフスクリーン Canvas PNG 描画 API および
 * ベースとなる 2D 地図フレーム描画関数・型定義を再エクスポートする。
 */

export {
  clearMiniMapCanvasCache,
  computeAutoZoomMiniMapViewport,
  DEFAULT_CRUISING_AHEAD_M,
  DEFAULT_MINIMAP_ZOOM_SMOOTHING,
  DEFAULT_VR_MINIMAP_THEME,
  MAX_MINIMAP_ZOOM,
  MIN_MINIMAP_ZOOM,
  renderMapCanvasFrame,
  renderNavigationMiniMapDataUrl,
  renderNavigationMiniMapPngBase64,
  type AutoZoomMiniMapViewportOptions,
  type CanvasThemeColors,
  type MapCanvasRenderParams,
  type MiniMapPositionInput,
  type RenderNavigationMiniMapOptions,
} from "../core/vrMiniMap.ts";
