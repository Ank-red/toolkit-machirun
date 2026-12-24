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
  filterMiniMapLayers,
  MAX_MINIMAP_ZOOM,
  MIN_MINIMAP_ZOOM,
  renderMapCanvasFrame,
  renderNavigationMiniMapDataUrl,
  renderNavigationMiniMapPngBase64,
  renderNavigationMiniMapRgba,
  type AutoZoomMiniMapViewportOptions,
  type CanvasThemeColors,
  type MapCanvasRenderParams,
  type MiniMapPositionInput,
  type NavigationMiniMapRgbaResult,
  type RenderNavigationMiniMapOptions,
} from "../core/vrMiniMap.ts";
export {
  buildVrMiniMapContextKey,
  buildVrMiniMapRenderKey,
  bucketMiniMapSpeedMps,
  computeAngularDiffDeg,
  createMiniMapStreamer,
  createVrMiniMapRenderSnapshot,
  packMiniMapRawFrame,
  resolveVrMiniMapSize,
  shouldExecuteVrPreviewRefresh,
  shouldRenderVrMiniMapForState,
  shouldRerenderVrMiniMap,
  VR_MINI_MAP_SIZE_BY_PLACEMENT,
  VR_MINIMAP_MAX_DIMENSION_PX,
  VR_MINIMAP_MOVE_THRESHOLD_M,
  VR_MINIMAP_RAW_HEADER_BYTES,
  VR_MINIMAP_SPEED_BUCKETS_MPS,
  VR_MINIMAP_SYNC_INTERVAL_MS,
  VR_MINIMAP_YAW_THRESHOLD_DEG,
  VR_PREVIEW_REFRESH_INTERVAL_MS,
  VR_WRIST_MINI_MAP_WITH_TABS_HEIGHT_PX,
  VrMiniMapSyncScheduler,
  type MiniMapStreamer,
  type MiniMapStreamerOptions,
  type VrMiniMapRenderKeyInput,
  type VrMiniMapRenderSnapshot,
  type VrMiniMapVisibilityGateInput,
} from "../core/vrMiniMapSync.ts";
