import type { Component } from "svelte";
import type {
  GeoPoint,
  MapBackgroundConfig,
  MapDataSourceOption,
  MapFeature,
  MapFeatureHit,
  MapLayerSource,
  MapViewport,
  PositionSample,
  PositionSnapshot,
  RouteEndpointOption,
  RouteGuidanceStep,
  RoutePlan,
  RouteProgress,
  WorldCoordinateTransform,
} from "../core/types.js";

/** `MapCanvas` コンポーネントが受け取る Props */
export interface MapCanvasProps {
  /** 表示対象のレイヤー群 */
  readonly layers: readonly MapLayerSource[];
  /** 背景描画設定（既定 `{ kind: "none" }`） */
  readonly background?: MapBackgroundConfig;
  /** ワールド座標⇔地理座標変換（経路・現在地描画時に使用） */
  readonly coordinateTransform?: WorldCoordinateTransform;
  /** 中心地理座標（`$bindable`） */
  readonly center?: GeoPoint;
  /** ズームレベル（`$bindable`） */
  readonly zoom?: number;
  /** 最小ズームレベル */
  readonly minZoom?: number;
  /** 最大ズームレベル */
  readonly maxZoom?: number;
  /** 選択中の地物 */
  readonly selectedFeature?: MapFeature | null;
  /** 描画する探索済み経路計画 */
  readonly routePlan?: RoutePlan | null;
  /** 現在地・方位サンプルまたはスナップショット */
  readonly position?: PositionSample | PositionSnapshot | null;
  /** 地物選択時のコールバック */
  readonly onSelectFeature?: (hit: MapFeatureHit | null) => void;
  /** ビューポート変更時のコールバック */
  readonly onViewportChange?: (viewport: MapViewport) => void;
  /** Canvas のアクセシブルラベル */
  readonly ariaLabel?: string;
}

/** HTML5 2D Canvas 地図コンポーネント（背景画像・XYZ タイル LRU・GeoJSON・経路・現在地） */
declare const MapCanvas: Component<MapCanvasProps>;
export default MapCanvas;
