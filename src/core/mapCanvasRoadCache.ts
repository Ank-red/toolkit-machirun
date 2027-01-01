/**
 * 道路レイヤーのセグメント分解・種別ソート結果キャッシュ（`mapCanvasRenderer.ts` 内部用）
 *
 * `MapFeatureCollection` 参照ごとに道路セグメントのトンネル／地上分類と 道路種別昇順ソート結果を `WeakMap`
 * へ保持し、毎フレームの配列再生成・全件ソートを廃止する。 レイヤー色・選択状態・ビューポート可視判定は描画時に動的に解決する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { computeViewportMetersPerPixel } from "./geo.ts";
import { FOOTWAY_MIN_ZOOM } from "./geoHitTest.ts";
import { getFeatureGeoBounds, intersectsGeoBounds } from "./mapCanvasBounds.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type {
  GeoBounds,
  GeoPosition,
  MapFeature,
  MapFeatureCollection,
  MapLayerCategory,
  MapViewport,
  RoadStructure,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

const roadLayerCache = new WeakMap<MapFeatureCollection, CachedRoadLayerData>();

/** 実寸道路幅（`widthM`）描画時の最大スクリーン線幅上限（CSS px） */
const MAX_WORLD_ROAD_WIDTH_PX = 72;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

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

// ─── ⑤ 公開関数 ─────────────────────────────────────────────

/**
 * 地物またはレイヤーカテゴリが鉄道路線か判定する
 *
 * @param feature 対象地物
 * @param layerCategory 所属レイヤーカテゴリ（省略可）
 * @returns 鉄道路線と判定された場合 `true`
 */
export function isRailwayFeature(
  feature: MapFeature,
  layerCategory?: MapLayerCategory,
): boolean {
  return (
    layerCategory === "railway" ||
    feature.properties.category === "railway" ||
    feature.properties.featureKind === "railway"
  );
}

/**
 * 道路 `MapFeatureCollection` から事前分類・ソート済みのセグメントデータをキャッシュ取得する
 *
 * @param collection 道路レイヤーの GeoJSON コレクション
 * @returns トンネル／地上／鉄道別に整列されたキャッシュデータ
 */
export function getCachedRoadLayerData(
  collection: MapFeatureCollection,
): CachedRoadLayerData {
  const cached = roadLayerCache.get(collection);
  if (cached) return cached;

  const tunnelSegments: CachedRoadSegment[] = [];
  const surfaceSegments: CachedRoadSegment[] = [];
  const railwaySegments: CachedRoadSegment[] = [];

  for (const feature of collection.features) {
    const rawClass = feature.properties.roadClass;
    const roadClass: RoadClassKind =
      rawClass === "arterial" ||
      rawClass === "street" ||
      rawClass === "footway" ||
      rawClass === "transit"
        ? rawClass
        : "street";
    const structure = resolveCachedRoadStructure(
      feature.properties.structure,
      feature.properties.isTunnel,
    );
    const isTunnel =
      feature.properties.isTunnel === true || structure === "tunnel";
    const rawWidthM = feature.properties.widthM;
    const featureWidthM =
      typeof rawWidthM === "number" &&
      Number.isFinite(rawWidthM) &&
      rawWidthM > 0
        ? rawWidthM
        : undefined;
    const target = selectRoadSegmentBucket(feature, isTunnel, {
      tunnelSegments,
      surfaceSegments,
      railwaySegments,
    });
    const { geometry } = feature;

    if (geometry.type === "LineString") {
      target.push({
        feature,
        coords: geometry.coordinates,
        roadClass,
        structure,
        isTunnel,
        featureColor: feature.properties.color,
        featureStrokeWidth: feature.properties.strokeWidth,
        ...(featureWidthM !== undefined ? { featureWidthM } : {}),
        name: feature.properties.name,
      });
    } else if (geometry.type === "MultiLineString") {
      geometry.coordinates.forEach((line, idx) => {
        target.push({
          feature,
          coords: line,
          roadClass,
          structure,
          isTunnel,
          featureColor: feature.properties.color,
          featureStrokeWidth: feature.properties.strokeWidth,
          ...(featureWidthM !== undefined ? { featureWidthM } : {}),
          name: idx === 0 ? feature.properties.name : undefined,
        });
      });
    }
  }

  tunnelSegments.sort(
    (a, b) => roadClassRank(a.roadClass) - roadClassRank(b.roadClass),
  );
  surfaceSegments.sort(
    (a, b) => roadClassRank(a.roadClass) - roadClassRank(b.roadClass),
  );

  const data: CachedRoadLayerData = {
    tunnelSegments,
    surfaceSegments,
    railwaySegments,
  };
  roadLayerCache.set(collection, data);
  return data;
}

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
export function resolveVisibleRoadSegments(
  params: ResolveVisibleRoadSegmentsParams,
): RoadSegmentDrawItem[] {
  const {
    cachedSegments,
    vp,
    viewportBounds,
    layerId,
    layerColor,
    defaultWidth,
    selectedFeature,
    selectedLayerId,
  } = params;
  const metersPerPx = computeViewportMetersPerPixel(vp);
  const visible: RoadSegmentDrawItem[] = [];
  for (const seg of cachedSegments) {
    const featureBounds = getFeatureGeoBounds(seg.feature);
    if (!featureBounds || !intersectsGeoBounds(featureBounds, viewportBounds)) {
      continue;
    }
    const isSelected = isSameFeature(
      selectedFeature,
      seg.feature,
      selectedLayerId,
      layerId,
    );
    if (
      seg.roadClass === "footway" &&
      !isSelected &&
      vp.zoom < FOOTWAY_MIN_ZOOM
    ) {
      continue;
    }
    visible.push({
      coords: seg.coords,
      roadClass: seg.roadClass,
      structure: seg.structure,
      isTunnel: seg.isTunnel,
      color: seg.featureColor ?? layerColor,
      width: resolveRoadSegmentWidthPx(seg, defaultWidth, metersPerPx),
      isSelected,
      name: seg.name,
    });
  }
  return visible;
}

/**
 * 選択中地物と候補地物が同一地物（異レイヤー連番 ID 衝突を考慮）か判定する
 *
 * @param selected 選択中地物
 * @param candidate 比較対象地物
 * @param selectedLayerId 選択中地物の所属レイヤー ID
 * @param candidateLayerId 比較対象地物の所属レイヤー ID
 * @returns 同一地物と判定された場合 `true`
 */
export function isSameFeature(
  selected: MapFeature | null,
  candidate: MapFeature,
  selectedLayerId?: string | null,
  candidateLayerId?: string,
): boolean {
  if (selected === null) return false;
  if (selected === candidate) return true;
  if (selected.id === undefined || selected.id !== candidate.id) return false;
  if (
    selectedLayerId !== undefined &&
    selectedLayerId !== null &&
    candidateLayerId !== undefined
  ) {
    return selectedLayerId === candidateLayerId;
  }
  const selPropLayer =
    typeof selected.properties.layerId === "string"
      ? selected.properties.layerId
      : undefined;
  const candPropLayer =
    typeof candidate.properties.layerId === "string"
      ? candidate.properties.layerId
      : candidateLayerId;
  if (selPropLayer !== undefined && candPropLayer !== undefined) {
    return selPropLayer === candPropLayer;
  }
  return false;
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function resolveCachedRoadStructure(
  rawStructure: unknown,
  rawIsTunnel: unknown,
): RoadStructure {
  if (
    rawStructure === "surface" ||
    rawStructure === "bridge" ||
    rawStructure === "tunnel"
  ) {
    return rawStructure;
  }
  return rawIsTunnel === true ? "tunnel" : "surface";
}

function selectRoadSegmentBucket(
  feature: MapFeature,
  isTunnel: boolean,
  buckets: {
    readonly tunnelSegments: CachedRoadSegment[];
    readonly surfaceSegments: CachedRoadSegment[];
    readonly railwaySegments: CachedRoadSegment[];
  },
): CachedRoadSegment[] {
  if (isRailwayFeature(feature)) return buckets.railwaySegments;
  return isTunnel ? buckets.tunnelSegments : buckets.surfaceSegments;
}

function roadClassRank(roadClass: RoadClassKind): number {
  if (roadClass === "footway") return 0;
  if (roadClass === "street") return 1;
  if (roadClass === "transit") return 2;
  return 3;
}

function resolveMinWorldRoadWidthPx(
  roadClass: RoadClassKind,
  defaultWidth: number,
): number {
  if (roadClass === "arterial") return 3.6;
  if (roadClass === "footway") return 1.5;
  return Math.max(2.2, defaultWidth * 0.8);
}

function resolveFallbackRoadWidthPx(
  roadClass: RoadClassKind,
  defaultWidth: number,
): number {
  if (roadClass === "arterial") return Math.max(defaultWidth + 2, 5.5);
  if (roadClass === "footway") return 1.5;
  return defaultWidth;
}

function resolveRoadSegmentWidthPx(
  seg: CachedRoadSegment,
  defaultWidth: number,
  metersPerPx: number,
): number {
  if (
    seg.featureStrokeWidth !== undefined &&
    Number.isFinite(seg.featureStrokeWidth) &&
    seg.featureStrokeWidth > 0
  ) {
    return seg.featureStrokeWidth;
  }
  if (
    seg.featureWidthM !== undefined &&
    Number.isFinite(metersPerPx) &&
    metersPerPx > 0
  ) {
    const minClassPx = resolveMinWorldRoadWidthPx(seg.roadClass, defaultWidth);
    const worldPx = Math.min(
      MAX_WORLD_ROAD_WIDTH_PX,
      seg.featureWidthM / metersPerPx,
    );
    return Math.max(minClassPx, worldPx);
  }
  return resolveFallbackRoadWidthPx(seg.roadClass, defaultWidth);
}
