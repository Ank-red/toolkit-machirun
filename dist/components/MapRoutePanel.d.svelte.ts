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

/** `MapRoutePanel` コンポーネントが受け取る Props */
export interface MapRoutePanelProps {
  /** 出発地／目的地候補一覧 */
  readonly nodes?: readonly RouteEndpointOption[];
  /** 選択中の出発地 ID（`$bindable`） */
  readonly startId?: string;
  /** 選択中の目的地 ID（`$bindable`） */
  readonly goalId?: string;
  /** 移動手段モード（`$bindable`、既定 `"driving"`） */
  readonly travelMode?: TravelMode;
  /** 現在地選択肢を先頭に表示するか（既定 `false`） */
  readonly hasCurrentPosition?: boolean;
  /** 現在地選択肢の ID（既定 `"__current_position__"`） */
  readonly currentPositionId?: string;
  /** 探索結果の経路計画（未探索時は `null`） */
  readonly routePlan: RoutePlan | null;
  /** 現在地の進行状況（省略可） */
  readonly progress?: RouteProgress | null;
  /** 経路探索ボタン押下時のコールバック */
  readonly onFindRoute?: (startId: string, goalId: string) => void;
  /** 経路クリア時のコールバック */
  readonly onClearRoute?: () => void;
  /** 案内ステップ選択時のコールバック */
  readonly onSelectStep?: (step: RouteGuidanceStep) => void;
  /** 移動手段切替時のコールバック */
  readonly onChangeTravelMode?: (mode: TravelMode) => void;
}

/** 出発地→目的地ルート探索・マルチモーダル切替・案内ステップ表示パネル */
declare const MapRoutePanel: Component<MapRoutePanelProps>;
export default MapRoutePanel;
