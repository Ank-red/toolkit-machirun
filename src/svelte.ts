/**
 * `@ankred/toolkit-machirun/svelte` サブパス公開エントリ
 *
 * BeerCSS v5 + Svelte 5 ベースの地図・パネル・詳細シートコンポーネントと
 * 関連 Props 型（単一正本 `core/svelteComponentProps.ts`）を再エクスポートする。
 */

export type {
  MapCanvasProps,
  MapFeatureSheetProps,
  MapLayerPanelProps,
  MapRoutePanelProps,
} from "./core/svelteComponentProps.ts";

export { default as MapCanvas } from "./components/MapCanvas.svelte";
export { default as MapLayerPanel } from "./components/MapLayerPanel.svelte";
export { default as MapFeatureSheet } from "./components/MapFeatureSheet.svelte";
export { default as MapRoutePanel } from "./components/MapRoutePanel.svelte";

export type {
  GeoBounds,
  GeoPoint,
  MapBackgroundConfig,
  MapBasemapEntry,
  MapBasemapKind,
  MapDataSourceOption,
  MapFeature,
  MapFeatureHit,
  MapLayerSource,
  MapOrientationMode,
  MapSearchResult,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RouteEndpointOption,
  RouteGuidanceStep,
  RouteLeg,
  RoutePlan,
  RouteProgress,
  TravelMode,
  WorldCoordinateTransform,
} from "./core/types.ts";
