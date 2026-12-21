import type { Component } from "svelte";
import type {
  GeoPoint,
  MapBackgroundConfig,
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
  /** 時計回り回転角（度、`$bindable`、既定 `0` = North-Up） */
  readonly bearingDeg?: number;
  /** 地図回転追従モード（`$bindable`、既定 `"north-up"`） */
  readonly orientationMode?: MapOrientationMode;
  /** 現在地追従フラグ（`$bindable`、既定 `false`） */
  readonly followPosition?: boolean;
  /** 最小ズームレベル */
  readonly minZoom?: number;
  /** 最大ズームレベル */
  readonly maxZoom?: number;
  /** 選択中の地物 */
  readonly selectedFeature?: MapFeature | null;
  /** 親レイヤー非表示時でも強調表示する検索結果一覧 */
  readonly highlightedFeatures?: readonly MapSearchResult[];
  /** クリック時に建物内部の非表示 POI 逆引きを有効にするか（既定 `false`） */
  readonly allowHiddenPoiSelect?: boolean;
  /** 右上コンパス・現在地再追従ボタンを表示するか（既定 `true`） */
  readonly showNavigationControls?: boolean;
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

/** HTML5 2D Canvas 地図コンポーネント（背景画像・XYZ タイル LRU・回転投影・GeoJSON・経路・現在地） */
declare const MapCanvas: Component<MapCanvasProps>;
export default MapCanvas;
