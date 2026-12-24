/**
 * 座標系・道路グラフ・経路探索・案内進捗共通型定義
 *
 * `./types.ts` から再エクスポートされ、公開互換性を維持する。
 */

import type { MapLayerCategory } from "./typesMap.ts";

/** 経路探索および表示の移動手段 */
export type TravelMode = "driving" | "transit" | "walking";

/** 道路区間の構造種別（地上・橋梁・トンネル） */
export type RoadStructure = "surface" | "bridge" | "tunnel";

/** 端点スナップモード（2D 地物地上優先 vs 3D 実測立体交差厳格分離） */
export type RouteSnapMode = "2d-surface" | "3d-strict";

/** 3D ワールド空間座標（右手/左手系の水平 X-Z、鉛直 Y、単位: メートル） */
export interface WorldPoint {
  /** 水平 X 座標（メートル） */
  readonly x: number;
  /** 鉛直 Y 座標（メートル） */
  readonly y: number;
  /** 水平 Z 座標（メートル） */
  readonly z: number;
}

/** ワールド水平面（X-Z）の軸並行境界矩形（メートル） */
export interface WorldBounds2D {
  /** X 最小値（メートル、minX <= maxX） */
  readonly minX: number;
  /** Z 最小値（メートル、minZ <= maxZ） */
  readonly minZ: number;
  /** X 最大値（メートル、minX <= maxX） */
  readonly maxX: number;
  /** Z 最大値（メートル、minZ <= maxZ） */
  readonly maxZ: number;
}

/** ワールド 3D 空間（水平 X-Z・任意鉛直 Y）の軸並行境界ボックス（メートル） */
export interface WorldBounds3D extends WorldBounds2D {
  /** 許容する最小標高 Y（メートル、省略時は下限なし） */
  readonly minY?: number;
  /** 許容する最大標高 Y（メートル、省略時は上限なし） */
  readonly maxY?: number;
}

/** ワールド座標 `(x, y, z)` と CRS84 地理座標 `[lon, lat]` の可逆変換パラメータ */
export interface WorldCoordinateTransform {
  /** ワールド基準点 X 座標（メートル） */
  readonly originX: number;
  /** ワールド基準点 Z 座標（メートル） */
  readonly originZ: number;
  /** 基準点に対応する経度（度、-180 〜 180） */
  readonly originLon: number;
  /** 基準点に対応する緯度（度、-90 〜 90） */
  readonly originLat: number;
  /** 経度 1 度あたりの水平距離（メートル/度、正の有限値） */
  readonly metersPerDegreeLon: number;
  /** 緯度 1 度あたりの南北距離（メートル/度、正の有限値） */
  readonly metersPerDegreeLat: number;
  /** ワールド X-Z 平面から東西-南北平面への回転角（度、反時計回り、既定 `0`） */
  readonly rotationDeg?: number;
  /** ワールド Z 軸が南向き（緯度減少方向）の場合 `true`（既定 `false`） */
  readonly invertZ?: boolean;
  /** 基準標高 Y（メートル、既定 `0`） */
  readonly originY?: number;
}

/** 道路ネットワークのノード（交差点・端点・中間接続点） */
export interface RoadNode {
  /** ノード一意 ID */
  readonly id: string;
  /** ワールド X 座標（メートル） */
  readonly x: number;
  /** ワールド Z 座標（メートル） */
  readonly z: number;
  /** ワールド Y 座標（メートル） */
  readonly y: number;
  /** 主所属レイヤー ID */
  readonly layerId: string;
}

/** 道路ネットワークのエッジ（有向または双方向区間） */
export interface RoadEdge {
  /** エッジ一意 ID */
  readonly id: string;
  /** 始点ノード ID */
  readonly from: string;
  /** 終点ノード ID */
  readonly to: string;
  /** `true` の場合 `from -> to` のみ通行可（既定 `false`） */
  readonly oneWay?: boolean;
  /** 区間実距離（メートル、正の有限値） */
  readonly lengthM: number;
  /** 幅員（メートル、省略可） */
  readonly widthM?: number;
  /** 所属レイヤー ID */
  readonly layerId: string;
  /** 途中折れ点を含む 3D ポリライン（先頭が `from`、末尾が `to`） */
  readonly points?: readonly WorldPoint[];
  /** 道路・路線名称（省略可） */
  readonly name?: string;
  /** 道路種別（省略時は `"street"` 相当扱い） */
  readonly roadClass?: "arterial" | "street" | "footway" | "transit";
  /** 通行を許可する移動手段一覧（省略時は種別から自動判定） */
  readonly allowedModes?: readonly TravelMode[];
  /** 制限速度（km/h、正の有限値、省略可） */
  readonly speedLimitKmh?: number;
  /** 観測・推定による裏付け件数（0 以上の整数、省略可） */
  readonly supportCount?: number;
  /** 所属路線の識別子（交通機関エッジ用、省略可） */
  readonly routeId?: string;
  /** 所属路線の表示色（CSS 色文字列、省略可） */
  readonly routeColor?: string;
  /** 道路区間の構造種別（省略時は `"surface"` 相当扱い） */
  readonly structure?: RoadStructure;
  /** トンネル区間か（`structure === "tunnel"` と整合、省略時は `false` 扱い） */
  readonly isTunnel?: boolean;
  /** ロータリー環状区間識別子（省略可） */
  readonly junction?: "roundabout";
}

/** 経路探索用道路グラフ */
export interface RoadGraph {
  /** スキーマ版（固定値 `1`） */
  readonly schemaVersion: 1;
  /** ノード一覧 */
  readonly nodes: readonly RoadNode[];
  /** エッジ一覧 */
  readonly edges: readonly RoadEdge[];
}

/** 経路案内マヌーバ種別 */
export type RouteGuidanceManeuver =
  | "depart"
  | "straight"
  | "slight-right"
  | "right"
  | "sharp-right"
  | "uturn"
  | "sharp-left"
  | "left"
  | "slight-left"
  | "board-transit"
  | "alight-transit"
  | "transfer-transit"
  | "arrive";

/** 経路案内ステップ */
export interface RouteGuidanceStep {
  /** ステップ連番（0 始まり） */
  readonly index: number;
  /** マヌーバ種別 */
  readonly maneuver: RouteGuidanceManeuver;
  /** 次のステップまたは終点までの区間距離（メートル） */
  readonly distanceM: number;
  /** 利用者向け案内文（日本語） */
  readonly instruction: string;
  /** 関連エッジ ID（出発・到着ステップでは先頭／末尾エッジ） */
  readonly edgeId?: string;
  /** 道路名称（省略可） */
  readonly name?: string;
  /** 案内発生地点の 3D ワールド座標 */
  readonly point: WorldPoint;
  /** 進行方向変化角（度、-180〜180、右折が正・左折が負） */
  readonly turnAngleDeg: number;
  /** このステップの移動手段（省略可） */
  readonly travelMode?: TravelMode;
  /** 交通機関の路線名（省略可） */
  readonly transitLineName?: string;
  /** 交通機関の路線色（CSS 色文字列、省略可） */
  readonly transitColor?: string;
  /** 乗車停留所名（省略可） */
  readonly departureStopName?: string;
  /** 降車停留所名（省略可） */
  readonly arrivalStopName?: string;
  /** 乗車区間内の停留所区間数（省略可） */
  readonly stopCount?: number;
}

/** マルチモーダル経路の単一区間 */
export interface RouteLeg {
  /** 区間の移動手段 */
  readonly mode: TravelMode;
  /** 区間の 3D ポリライン座標列 */
  readonly points: readonly WorldPoint[];
  /** 区間距離（メートル、0 以上） */
  readonly distanceM: number;
  /** 区間所要時間（秒、0 以上） */
  readonly durationSec: number;
  /** 交通機関の路線名（省略可） */
  readonly lineName?: string;
  /** 交通機関の路線色（CSS 色文字列、省略可） */
  readonly color?: string;
  /** 乗車停留所名（省略可） */
  readonly departureStopName?: string;
  /** 降車停留所名（省略可） */
  readonly arrivalStopName?: string;
  /** 乗車区間内の停留所区間数（省略可） */
  readonly stopCount?: number;
}

/** 探索された経路計画 */
export interface RoutePlan {
  /** 経路全体の 3D ポリライン座標列 */
  readonly points: readonly WorldPoint[];
  /** 経由ノード ID 列 */
  readonly nodeIds: readonly string[];
  /** 経由エッジ ID 列 */
  readonly edgeIds: readonly string[];
  /** 総延長距離（メートル） */
  readonly totalDistanceM: number;
  /** ターンバイターン案内ステップ一覧 */
  readonly steps: readonly RouteGuidanceStep[];
  /** 想定所要時間（秒、基準速度指定時のみ算出） */
  readonly estimatedDurationSec?: number;
  /** 探索時に使用された移動手段（省略可） */
  readonly travelMode?: TravelMode;
  /** 移動手段・路線ごとの区間分割（省略可） */
  readonly legs?: readonly RouteLeg[];
  /** ポリライン各セグメントが対応する元エッジ ID 列（省略可） */
  readonly segmentEdgeIds?: readonly string[];
  /** ポリライン各セグメントがトンネル区間かどうかの列（省略可） */
  readonly segmentIsTunnel?: readonly boolean[];
}

/** 現在地に対する経路進行状況 */
export interface RouteProgress {
  /** 経路上へ投影されたスナップ点 */
  readonly snappedPoint: WorldPoint;
  /** 最寄りエッジ ID（経路が空またはエッジ不明時は `null`） */
  readonly edgeId: string | null;
  /** 出発点からの累積進行距離（メートル） */
  readonly distanceAlongRouteM: number;
  /** 目的地までの残り距離（メートル） */
  readonly remainingDistanceM: number;
  /** 次案内ステップのインデックス */
  readonly nextStepIndex: number;
  /** 次案内ステップまでの距離（メートル） */
  readonly distanceToNextStepM: number;
  /** 経路中心線からの水平逸脱距離（メートル） */
  readonly deviationM: number;
  /** 閾値超過でルート逸脱状態か */
  readonly isOffRoute: boolean;
  /** 目的地へ到達済みか */
  readonly isArrived: boolean;
  /** スナップ先経路セグメントがトンネル区間か（判定不能時は `undefined`） */
  readonly isTunnel?: boolean;
}

/** 経路パネル用の出発地／目的地選択肢 */
export interface RouteEndpointOption {
  /** 施設固有 ID（`poi:...`）または道路ノード ID */
  readonly id: string;
  /** 表示名称 */
  readonly label: string;
  /** 任意の補足カテゴリまたは説明 */
  readonly category?: MapLayerCategory;
  /** 道路エッジ上へ投影された 3D 接続座標（仮想分割探索用、省略可） */
  readonly point?: WorldPoint;
  /** 近傍の参照道路ノード ID（後方互換用、省略可） */
  readonly nodeId?: string;
  /** 元地物が標高情報を持たない 2D 座標由来か（省略可） */
  readonly is2D?: boolean;
}
