import type { Component } from "svelte";
import type { GeoBounds } from "./core/types.js";
import type {
  MapCanvasProps,
  MapLayerPanelProps,
  MapFeatureSheetProps,
  MapRoutePanelProps,
} from "./core/svelteComponentProps.js";

export type {
  MapCanvasProps,
  MapLayerPanelProps,
  MapFeatureSheetProps,
  MapRoutePanelProps,
};

/** HTML5 2D Canvas 地図コンポーネント（背景画像・XYZ タイル LRU/Overzoom・回転投影・GeoJSON・鉄道・経路・現在地） */
export declare const MapCanvas: Component<
  MapCanvasProps,
  { readonly fitToBounds: (bounds: GeoBounds, paddingPx?: number) => void }
>;

/** レイヤー表示切替・検索・背景（なし／画像／XYZ タイル）・データソース切替パネル */
export declare const MapLayerPanel: Component<MapLayerPanelProps>;

/** 選択地物の詳細情報・出発地／目的地指定シート */
export declare const MapFeatureSheet: Component<MapFeatureSheetProps>;

/** 出発地→目的地ルート探索・マルチモーダル切替・案内ステップ表示パネル */
export declare const MapRoutePanel: Component<MapRoutePanelProps>;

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
} from "./core/types.js";
