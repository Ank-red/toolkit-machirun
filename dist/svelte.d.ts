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
} from "./core/types.js";

/** `MapCanvas` コンポーネントが受け取る Props */
export interface MapCanvasProps {
  /** 表示対象のレイヤー群 */
  readonly layers: readonly MapLayerSource[];
  /** 背景描画設定（既定 `{ kind: "none" }`、`basemaps` 指定時は未選択時のみ参照） */
  readonly background?: MapBackgroundConfig;
  /** 切替可能な背景レイヤー定義一覧（省略時は `background` を使用） */
  readonly basemaps?: readonly MapBasemapEntry[];
  /** 選択中の背景レイヤー ID（`$bindable`） */
  readonly activeBasemapId?: string;
  /** 背景レイヤー切替時のコールバック */
  readonly onBasemapChange?: (id: string) => void;
  /** 複数背景がある場合に背景切替コントロールを表示するか（既定 `true`） */
  readonly showBasemapSwitcher?: boolean;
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
  /** 最小ズームレベル（`maxBounds` 指定時は動的最小ズームと大きい方を採用） */
  readonly minZoom?: number;
  /** 最大ズームレベル */
  readonly maxZoom?: number;
  /** パンおよび最小ズームを制限する地理境界（省略可） */
  readonly maxBounds?: GeoBounds;
  /** `maxBounds` パン制限の境界外側余白比率（既定 `0.15`） */
  readonly maxBoundsPaddingRatio?: number;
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
