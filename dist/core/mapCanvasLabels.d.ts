/**
 * 地図ラベルキュー・2D AABB 衝突回避モジュール（`mapCanvasRenderer.ts` 内部用）
 *
 * 回転時もスクリーン水平を維持したまま優先度順で計測・配置し、
 * 重なり合う下位優先度ラベルを自動的に省略する。
 */
import type {
  GeoPosition,
  MapFeatureProperties,
  MapLayerCategory,
  MapViewport,
} from "./types.js";
/** 地図キャンバス共通フォントスタック */
export declare const MAP_FONT_FAMILY =
  '"Noto Sans JP Variable", "Noto Sans JP", sans-serif';
/** ラベル優先度レジストリ（大きいほど前面・優先配置） */
export declare const LABEL_PRIORITY: {
  readonly selected: 100;
  readonly route: 90;
  readonly highlight: 80;
  readonly majorPoi: 70;
  readonly poi: 60;
  readonly detailPoi: 50;
  readonly road: 40;
};
/** 施設ラベルのズーム連動表示ティア識別子 */
export type FacilityLabelTier = "major" | "standard" | "detail";
/** 施設ラベル表示ティアごとの描画仕様 */
export interface FacilityLabelTierSpec {
  /** ティア種別 */
  readonly tier: FacilityLabelTier;
  /** ラベルを表示し始める最小ズームレベル */
  readonly minZoom: number;
  /** ラベル衝突判定時の優先度 */
  readonly priority: number;
  /** フォントサイズ（px） */
  readonly fontSizePx: number;
  /** 太字強調するか */
  readonly bold: boolean;
}
/** ズーム連動の施設ラベルティア定義レジストリ */
export declare const FACILITY_LABEL_TIER_SPECS: Record<
  FacilityLabelTier,
  FacilityLabelTierSpec
>;
/** 線地物ラベルを表示する最小画面投影長（CSS px） */
export declare const MIN_LINE_LABEL_LENGTH_PX = 52;
/** 同名道路ラベルの最小離隔距離（CSS px） */
export declare const ROAD_LABEL_MIN_SAME_TEXT_DISTANCE_PX = 220;
/** 線地物カテゴリ別の最小ラベル表示ズームレベル */
export declare const LABEL_MIN_ZOOM_BY_CATEGORY: Record<
  MapLayerCategory,
  number
>;
/** 2D 軸並行境界ボックス（スクリーン CSS px） */
export interface ScreenAabb {
  /** 左端 X（px） */
  readonly minX: number;
  /** 上端 Y（px） */
  readonly minY: number;
  /** 右端 X（px） */
  readonly maxX: number;
  /** 下端 Y（px） */
  readonly maxY: number;
}
/** 後段描画ラベルの 1 件分の配置候補 */
export interface CanvasLabelCandidate {
  /** 表示テキスト */
  readonly text: string;
  /** 基準点 X（スクリーン CSS px） */
  readonly x: number;
  /** 基準点 Y（スクリーン CSS px） */
  readonly y: number;
  /** 水平揃え */
  readonly align: CanvasTextAlign;
  /** 垂直ベースライン */
  readonly baseline: CanvasTextBaseline;
  /** 優先度（大きいほど優先） */
  readonly priority: number;
  /** Canvas フォント指定文字列 */
  readonly font: string;
  /** 文字色（CSS 色文字列） */
  readonly textColor: string;
  /** 文字縁取り色（CSS 色文字列） */
  readonly haloColor: string;
  /** 文字縁取り幅（px） */
  readonly haloWidth: number;
  /** 衝突判定用余白（px、既定 `3`） */
  readonly paddingPx?: number;
  /** 同名重複抑制のグループ識別子（省略時は重複抑制なし） */
  readonly dedupeGroup?: string;
  /** 同一グループ・同一テキスト間の最小中心距離（px、正値時のみ有効） */
  readonly minSameTextDistancePx?: number;
}
/** 線ラベル描画時に必要な最小限の色スタイル */
export interface LineLabelStyle {
  /** 文字色（CSS 色文字列） */
  readonly onSurfaceColor: string;
  /** 文字縁取り色（CSS 色文字列） */
  readonly bgSurface: string;
}
/**
 * 施設カテゴリと属性からズーム連動ラベル表示ティアを解決する
 *
 * 駅・市役所・病院・港等のランドマークや鉄道拠点は低〜中倍率から表示し、
 * 商業施設・一般店舗は中倍率、バス停・入口・詳細ラベルは高倍率から表示する。
 *
 * @param category 解決済みレイヤーカテゴリ
 * @param properties 地物属性辞書
 * @returns 対応する `FacilityLabelTierSpec`
 */
export declare function resolveFacilityLabelTier(
  category: MapLayerCategory,
  properties: MapFeatureProperties,
): FacilityLabelTierSpec;
/**
 * 2 つのスクリーン AABB が重なるか判定する
 *
 * @param a 矩形 A
 * @param b 矩形 B
 * @returns 境界を含めず重なっていれば `true`
 */
export declare function screenAabbOverlaps(
  a: ScreenAabb,
  b: ScreenAabb,
): boolean;
/**
 * テキストサイズと配置基準からスクリーン AABB を算出する
 *
 * @param candidate ラベル候補
 * @param widthPx 計測されたテキスト幅（px）
 * @param heightPx 推定テキスト高（px）
 * @returns 余白込みのスクリーン AABB
 */
export declare function computeLabelAabb(
  candidate: Pick<
    CanvasLabelCandidate,
    "x" | "y" | "align" | "baseline" | "paddingPx"
  >,
  widthPx: number,
  heightPx: number,
): ScreenAabb;
/**
 * 優先度順・2D AABB 衝突回避付きの水平ラベル描画キュー
 */
export declare class CanvasLabelQueue {
  #private;
  /**
   * 画面寸法を渡すと `add()` 時点で余白 `140px` 外の候補を事前除外する
   *
   * @param viewportWidthPx ビューポート幅（CSS px、省略可）
   * @param viewportHeightPx ビューポート高さ（CSS px、省略可）
   */
  constructor(viewportWidthPx?: number, viewportHeightPx?: number);
  /**
   * 描画候補ラベルをキューへ追加する（画面寸法指定時は余白 `140px` 外を事前除外する）
   */
  add(candidate: CanvasLabelCandidate): void;
  /**
   * 優先度降順で衝突判定を行いながら非重複ラベルをスクリーン水平で一括描画する
   *
   * @param ctx 2D 描画コンテキスト（未回転座標系であること）
   * @param viewportWidthPx ビューポート幅（画面外クリップ用）
   * @param viewportHeightPx ビューポート高（画面外クリップ用）
   * @returns 実際に描画されたラベル件数
   */
  flush(
    ctx: CanvasRenderingContext2D,
    viewportWidthPx: number,
    viewportHeightPx: number,
  ): number;
}
/**
 * 折れ線の画面投影弧長 50% 位置へ線ラベル候補を追加する
 *
 * 画面上の累積長が `MIN_LINE_LABEL_LENGTH_PX` 未満（かつ未選択）の短線分は抑制する。
 * 道路ラベルは `dedupeGroup: "road"` と `minSameTextDistancePx: 220` で同名重複を抑える
 * （選択中の道路ラベルは距離免除しつつ配置記録へ残して周囲の重複を抑止する）。
 */
export declare function enqueueLineLabel(
  coords: readonly GeoPosition[],
  vp: MapViewport,
  name: string | undefined,
  category: MapLayerCategory,
  isSelected: boolean,
  theme: LineLabelStyle,
  labelQueue: CanvasLabelQueue,
): void;
