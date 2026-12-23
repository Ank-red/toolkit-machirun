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

/** `MapLayerPanel` コンポーネントが受け取る Props */
export interface MapLayerPanelProps {
  /** 表示・切替対象のレイヤー一覧 */
  readonly layers: readonly MapLayerSource[];
  /** 現在の地図背景設定 */
  readonly background: MapBackgroundConfig;
  /** レイヤー検索クエリ（`$bindable`） */
  readonly searchQuery?: string;
  /** 任意のデータソース選択肢一覧 */
  readonly dataSourceOptions?: readonly MapDataSourceOption[];
  /** 現在選択中のデータソース ID */
  readonly activeDataSourceId?: string;
  /** レイヤー表示状態変更時のコールバック */
  readonly onToggleLayer?: (layerId: string, visible: boolean) => void;
  /** 背景設定変更時のコールバック */
  readonly onBackgroundChange?: (next: MapBackgroundConfig) => void;
  /** データソース切替時のコールバック */
  readonly onDataSourceChange?: (id: string) => void;
  /** 背景切替・単一データソース選択等の詳細設定を表示するか（既定 `false`） */
  readonly showAdvancedControls?: boolean;
}

/** レイヤー表示切替・検索・背景（なし／画像／XYZ タイル）・データソース切替パネル */
declare const MapLayerPanel: Component<MapLayerPanelProps>;
export default MapLayerPanel;
