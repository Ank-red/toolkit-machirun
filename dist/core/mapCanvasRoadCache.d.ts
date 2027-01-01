/**
 * 道路レイヤーのセグメント分解・種別ソート結果キャッシュ（`mapCanvasRenderer.ts` 内部用）
 *
 * `MapFeatureCollection` 参照ごとに道路セグメントのトンネル／地上分類と 道路種別昇順ソート結果を `WeakMap`
 * へ保持し、毎フレームの配列再生成・全件ソートを廃止する。 レイヤー色・選択状態・ビューポート可視判定は描画時に動的に解決する。
 */
import type {
  GeoBounds,
  GeoPosition,
  MapFeature,
  MapFeatureCollection,
  MapLayerCategory,
  MapViewport,
  RoadStructure,
} from "./types.js";
/** 道路種別識別子 */
export type RoadClassKind = "arterial" | "street" | "footway" | "transit";
/** レイヤー色・選択状態から独立したキャッシュ済み道路セグメント */
export interface CachedRoadSegment {
  /** 元の地物参照（境界取得・選択比較用） */
  readonly feature: MapFeature;
  /** 折れ線座標列 */
  readonly coords: readonly GeoPosition[];
  /** 正規化済み道路種別 */
  readonly roadClass: RoadClassKind;
  /** 正規化済み構造種別 */
  readonly structure: RoadStructure;
  /** トンネル区間か */
  readonly isTunnel: boolean;
  /** 地物個別の色上書き（省略可） */
  readonly featureColor?: string;
  /** 地物個別の線幅上書き（省略可） */
  readonly featureStrokeWidth?: number;
  /** 地物の実測・設定幅員（メートル、正の有限値のみ、省略可） */
  readonly featureWidthM?: number;
  /** ラベル表示名称（MultiLineString では先頭線のみ保持） */
  readonly name?: string;
}
/** `MapFeatureCollection` ごとの事前分類・ソート済み道路キャッシュ */
export interface CachedRoadLayerData {
  /** 道路種別昇順ソート済みのトンネル区間 */
  readonly tunnelSegments: readonly CachedRoadSegment[];
  /** 道路種別昇順ソート済みの地上・橋梁区間 */
  readonly surfaceSegments: readonly CachedRoadSegment[];
  /** 道路描画パスから分離された鉄道路線区間 */
  readonly railwaySegments: readonly CachedRoadSegment[];
}
/** 1 フレームの 2 パス描画にそのまま渡す解決済み道路セグメント */
export interface RoadSegmentDrawItem {
  /** 折れ線座標列 */
  readonly coords: readonly GeoPosition[];
  /** 正規化済み道路種別 */
  readonly roadClass: RoadClassKind;
  /** 正規化済み構造種別 */
  readonly structure: RoadStructure;
  /** トンネル区間か */
  readonly isTunnel: boolean;
  /** 解決済み描画色（CSS 色文字列） */
  readonly color: string;
  /** 解決済み線幅（px） */
  readonly width: number;
  /** 選択中地物に属するか */
  readonly isSelected: boolean;
  /** ラベル表示名称（省略可） */
  readonly name?: string;
}
/**
 * 地物またはレイヤーカテゴリが鉄道路線か判定する
 *
 * @param feature 対象地物
 * @param layerCategory 所属レイヤーカテゴリ（省略可）
 * @returns 鉄道路線と判定された場合 `true`
 */
export declare function isRailwayFeature(
  feature: MapFeature,
  layerCategory?: MapLayerCategory,
): boolean;
/**
 * 道路 `MapFeatureCollection` から事前分類・ソート済みのセグメントデータをキャッシュ取得する
 *
 * @param collection 道路レイヤーの GeoJSON コレクション
 * @returns トンネル／地上／鉄道別に整列されたキャッシュデータ
 */
export declare function getCachedRoadLayerData(
  collection: MapFeatureCollection,
): CachedRoadLayerData;
/**
 * キャッシュ済み道路セグメントからビューポート交差・ズーム条件を満たす描画項目のみ抽出する
 *
 * @param cachedSegments キャッシュ済みセグメント配列
 * @param vp 現在のビューポート
 * @param viewportBounds 事前計算済みビューポート地理 AABB
 * @param layerId レイヤー ID（選択判定用）
 * @param layerColor レイヤー既定色
 * @param defaultWidth カテゴリ既定線幅（px）
 * @param selectedFeature 選択中地物
 * @param selectedLayerId 選択中地物の所属レイヤー ID
 * @returns 可視道路セグメントの描画項目配列
 */
/** `resolveVisibleRoadSegments` の入力パラメータ */
export interface ResolveVisibleRoadSegmentsParams {
  readonly cachedSegments: readonly CachedRoadSegment[];
  readonly vp: MapViewport;
  readonly viewportBounds: GeoBounds;
  readonly layerId: string;
  readonly layerColor: string;
  readonly defaultWidth: number;
  readonly selectedFeature: MapFeature | null;
  readonly selectedLayerId: string | null;
}
/** ビューポート範囲と交差する可視道路セグメントの描画項目一覧を解決する */
export declare function resolveVisibleRoadSegments(
  params: ResolveVisibleRoadSegmentsParams,
): RoadSegmentDrawItem[];
/**
 * 選択中地物と候補地物が同一地物（異レイヤー連番 ID 衝突を考慮）か判定する
 *
 * @param selected 選択中地物
 * @param candidate 比較対象地物
 * @param selectedLayerId 選択中地物の所属レイヤー ID
 * @param candidateLayerId 比較対象地物の所属レイヤー ID
 * @returns 同一地物と判定された場合 `true`
 */
export declare function isSameFeature(
  selected: MapFeature | null,
  candidate: MapFeature,
  selectedLayerId?: string | null,
  candidateLayerId?: string,
): boolean;
