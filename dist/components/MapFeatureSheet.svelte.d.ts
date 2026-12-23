import type { Component } from "svelte";
import type {
  GeoBounds,
  GeoPoint,
  MapBackgroundConfig,
  MapBasemapEntry,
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
  RoutePlan,
  RouteProgress,
  TravelMode,
  WorldCoordinateTransform,
} from "../core/types.js";

/** `MapFeatureSheet` コンポーネントが受け取る Props */
export interface MapFeatureSheetProps {
  /** 選択中の地物ヒット情報（未選択時は `null`） */
  readonly hit: MapFeatureHit | null;
  /** シートを閉じる時のコールバック */
  readonly onClose?: () => void;
  /** 選択地物を出発地へ設定する時のコールバック */
  readonly onSetRouteStart?: (hit: MapFeatureHit) => void;
  /** 選択地物を目的地へ設定する時のコールバック */
  readonly onSetRouteGoal?: (hit: MapFeatureHit) => void;
  /** ジオメトリ種別・レイヤー ID 等の技術メタ情報を表示するか（既定 `false`） */
  readonly showTechnicalMeta?: boolean;
}

/** 選択地物の詳細情報・出発地／目的地指定シート */
declare const MapFeatureSheet: Component<MapFeatureSheetProps>;
export default MapFeatureSheet;
