/**
 * 地図ラベルキュー・2D AABB 衝突回避モジュール（`mapCanvasRenderer.ts` 内部用）
 *
 * 回転時もスクリーン水平を維持したまま優先度順で計測・配置し、 重なり合う下位優先度ラベルを自動的に省略する。
 */

// ─── ① 外部・標準モジュール import ───────────────────────────

import { projectGeoToScreen } from "./geo.ts";
// ─── ② 型インポート ─────────────────────────────────────────
import type {
  GeoPosition,
  MapFeatureProperties,
  MapLayerCategory,
  MapViewport,
} from "./types.ts";

// ─── ③ 定数 ─────────────────────────────────────────────────

/** 地図キャンバス共通フォントスタック */
export const MAP_FONT_FAMILY =
  '"Noto Sans JP Variable", "Noto Sans JP", sans-serif';

/** ラベル優先度レジストリ（大きいほど前面・優先配置） */
export const LABEL_PRIORITY = {
  selected: 100,
  route: 90,
  highlight: 80,
  majorPoi: 70,
  poi: 60,
  detailPoi: 50,
  road: 40,
} as const;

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
export const FACILITY_LABEL_TIER_SPECS: Record<
  FacilityLabelTier,
  FacilityLabelTierSpec
> = {
  major: {
    tier: "major",
    minZoom: 10.5,
    priority: LABEL_PRIORITY.majorPoi,
    fontSizePx: 12,
    bold: true,
  },
  standard: {
    tier: "standard",
    minZoom: 13.5,
    priority: LABEL_PRIORITY.poi,
    fontSizePx: 11,
    bold: false,
  },
  detail: {
    tier: "detail",
    minZoom: 15,
    priority: LABEL_PRIORITY.detailPoi,
    fontSizePx: 10.5,
    bold: false,
  },
};

/** 汎用的な主要拠点施設（末尾種別）判定パターン */
const MAJOR_FACILITY_SUFFIX_PATTERN =
  /(?:駅|市役所|区役所|町役場|村役場|庁舎|病院|総合病院|空港|港|フェリー乗り場|ターミナル|操車場|車両基地|車庫|消防署|警察署|図書館|博物館|美術館|大学)$/;

const DEFAULT_PADDING_PX = 3;
/** ラベル計測前の画面外プリカリング余白（CSS px） */
const LABEL_PRE_CULL_MARGIN_PX = 140;

/** 線地物ラベルを表示する最小画面投影長（CSS px） */
export const MIN_LINE_LABEL_LENGTH_PX = 52;

/** 同名道路ラベルの最小離隔距離（CSS px） */
export const ROAD_LABEL_MIN_SAME_TEXT_DISTANCE_PX = 220;

/** 線地物カテゴリ別の最小ラベル表示ズームレベル */
const LABEL_MIN_ZOOM_BY_CATEGORY: Record<MapLayerCategory, number> = {
  "bus-stop": 15,
  landmark: 10.5,
  railway: 10.5,
  public: 13.5,
  tourism: 13.5,
  shop: 13.5,
  "bus-route": 14,
  road: 15,
  building: 99,
  plaza: 99,
  custom: 15,
};

// ─── ④ 型・インターフェース定義 ─────────────────────────────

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

/** 配置確定済みラベルの衝突・重複抑制記録 */
interface PlacedLabelRecord {
  readonly box: ScreenAabb;
  readonly dedupeGroup: string | undefined;
  readonly text: string;
  readonly cx: number;
  readonly cy: number;
}

// ─── ⑤ 公開関数・クラス ─────────────────────────────────────

/**
 * 施設カテゴリと属性からズーム連動ラベル表示ティアを解決する
 *
 * 駅・市役所・病院・港等のランドマークや鉄道拠点は低〜中倍率から表示し、 商業施設・一般店舗は中倍率、バス停・入口・詳細ラベルは高倍率から表示する。
 *
 * @param category 解決済みレイヤーカテゴリ
 * @param properties 地物属性辞書
 * @returns 対応する `FacilityLabelTierSpec`
 */
export function resolveFacilityLabelTier(
  category: MapLayerCategory,
  properties: MapFeatureProperties,
): FacilityLabelTierSpec {
  if (
    properties.featureKind === "entrance" ||
    properties.importance === "detail" ||
    properties.tier === "detail"
  ) {
    return FACILITY_LABEL_TIER_SPECS.detail;
  }
  if (properties.importance === "major" || properties.tier === "major") {
    return FACILITY_LABEL_TIER_SPECS.major;
  }
  if (category === "landmark" || category === "railway") {
    return FACILITY_LABEL_TIER_SPECS.major;
  }
  const name =
    typeof properties.name === "string" ? properties.name.trim() : "";
  if (name.length > 0 && MAJOR_FACILITY_SUFFIX_PATTERN.test(name)) {
    return FACILITY_LABEL_TIER_SPECS.major;
  }
  if (category === "public" || category === "tourism" || category === "shop") {
    return FACILITY_LABEL_TIER_SPECS.standard;
  }
  return FACILITY_LABEL_TIER_SPECS.detail;
}

/**
 * 2 つのスクリーン AABB が重なるか判定する
 *
 * @param a 矩形 A
 * @param b 矩形 B
 * @returns 境界を含めず重なっていれば `true`
 */
export function screenAabbOverlaps(a: ScreenAabb, b: ScreenAabb): boolean {
  return (
    a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY
  );
}

/**
 * テキストサイズと配置基準からスクリーン AABB を算出する
 *
 * @param candidate ラベル候補
 * @param widthPx 計測されたテキスト幅（px）
 * @param heightPx 推定テキスト高（px）
 * @returns 余白込みのスクリーン AABB
 */
function computeLabelAabb(
  candidate: Pick<
    CanvasLabelCandidate,
    "x" | "y" | "align" | "baseline" | "paddingPx"
  >,
  widthPx: number,
  heightPx: number,
): ScreenAabb {
  const pad = candidate.paddingPx ?? DEFAULT_PADDING_PX;
  let minX = candidate.x;
  if (candidate.align === "center") {
    minX = candidate.x - widthPx * 0.5;
  } else if (candidate.align === "right" || candidate.align === "end") {
    minX = candidate.x - widthPx;
  }

  let minY = candidate.y;
  if (candidate.baseline === "middle") {
    minY = candidate.y - heightPx * 0.5;
  } else if (
    candidate.baseline === "bottom" ||
    candidate.baseline === "alphabetic"
  ) {
    minY = candidate.y - heightPx;
  }

  return {
    minX: minX - pad,
    minY: minY - pad,
    maxX: minX + widthPx + pad,
    maxY: minY + heightPx + pad,
  };
}

/** 優先度順・2D AABB 衝突回避付きの水平ラベル描画キュー */
export class CanvasLabelQueue {
  readonly #candidates: CanvasLabelCandidate[] = [];
  readonly #viewportWidthPx: number | undefined;
  readonly #viewportHeightPx: number | undefined;

  /**
   * 画面寸法を渡すと `add()` 時点で余白 `140px` 外の候補を事前除外する
   *
   * @param viewportWidthPx ビューポート幅（CSS px、省略可）
   * @param viewportHeightPx ビューポート高さ（CSS px、省略可）
   */
  constructor(viewportWidthPx?: number, viewportHeightPx?: number) {
    this.#viewportWidthPx =
      viewportWidthPx !== undefined &&
      Number.isFinite(viewportWidthPx) &&
      viewportWidthPx >= 0
        ? viewportWidthPx
        : undefined;
    this.#viewportHeightPx =
      viewportHeightPx !== undefined &&
      Number.isFinite(viewportHeightPx) &&
      viewportHeightPx >= 0
        ? viewportHeightPx
        : undefined;
  }

  /** 描画候補ラベルをキューへ追加する（画面寸法指定時は余白 `140px` 外を事前除外する） */
  add(candidate: CanvasLabelCandidate): void {
    const text = candidate.text.trim();
    if (text.length === 0) return;
    if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) return;
    if (
      this.#viewportWidthPx !== undefined &&
      this.#viewportHeightPx !== undefined &&
      isOutsideLabelMargin(
        candidate.x,
        candidate.y,
        this.#viewportWidthPx,
        this.#viewportHeightPx,
      )
    ) {
      return;
    }
    this.#candidates.push({ ...candidate, text });
  }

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
  ): number {
    if (this.#candidates.length === 0) return 0;

    const ordered = [...this.#candidates].sort((a, b) =>
      b.priority !== a.priority ? b.priority - a.priority : 0,
    );
    const placed: PlacedLabelRecord[] = [];
    let drawn = 0;

    ctx.save();
    ctx.lineJoin = "round";
    for (const item of ordered) {
      if (
        isOutsideLabelMargin(item.x, item.y, viewportWidthPx, viewportHeightPx)
      ) {
        continue;
      }
      ctx.font = item.font;
      const metrics = ctx.measureText(item.text);
      const heightPx = parseFontSizePx(item.font) * 1.25;
      const box = computeLabelAabb(item, metrics.width, heightPx);

      if (
        box.maxX < 0 ||
        box.minX > viewportWidthPx ||
        box.maxY < 0 ||
        box.minY > viewportHeightPx
      ) {
        continue;
      }

      if (placed.some((existing) => screenAabbOverlaps(existing.box, box))) {
        continue;
      }

      const cx = (box.minX + box.maxX) * 0.5;
      const cy = (box.minY + box.maxY) * 0.5;
      const minSameDist = item.minSameTextDistancePx;
      if (
        item.dedupeGroup !== undefined &&
        minSameDist !== undefined &&
        Number.isFinite(minSameDist) &&
        minSameDist > 0
      ) {
        const minDistSq = minSameDist * minSameDist;
        const duplicated = placed.some((existing) => {
          if (
            existing.dedupeGroup !== item.dedupeGroup ||
            existing.text !== item.text
          ) {
            return false;
          }
          const dx = existing.cx - cx;
          const dy = existing.cy - cy;
          return dx * dx + dy * dy < minDistSq;
        });
        if (duplicated) {
          continue;
        }
      }

      placed.push({
        box,
        dedupeGroup: item.dedupeGroup,
        text: item.text,
        cx,
        cy,
      });
      ctx.textAlign = item.align;
      ctx.textBaseline = item.baseline;
      ctx.strokeStyle = item.haloColor;
      ctx.lineWidth = item.haloWidth;
      ctx.strokeText(item.text, item.x, item.y);
      ctx.fillStyle = item.textColor;
      ctx.fillText(item.text, item.x, item.y);
      drawn += 1;
    }
    ctx.restore();
    return drawn;
  }
}

/**
 * 折れ線の画面投影弧長 50% 位置へ線ラベル候補を追加する
 *
 * 画面上の累積長が `MIN_LINE_LABEL_LENGTH_PX` 未満（かつ未選択）の短線分は抑制する。 道路ラベルは `dedupeGroup:
 * "road"` と `minSameTextDistancePx: 220` で同名重複を抑える
 * （選択中の道路ラベルは距離免除しつつ配置記録へ残して周囲の重複を抑止する）。
 */
/** `enqueueLineLabel` の入力パラメータ */
export interface LineLabelParams {
  readonly coords: readonly GeoPosition[];
  readonly vp: MapViewport;
  readonly name: string | undefined;
  readonly category: MapLayerCategory;
  readonly isSelected: boolean;
  readonly theme: LineLabelStyle;
  readonly labelQueue: CanvasLabelQueue;
}

/** 道路または路線ポリラインの中央位置へ名称ラベル候補を登録する */
export function enqueueLineLabel(params: LineLabelParams): void {
  const { coords, vp, name, category, isSelected, theme, labelQueue } = params;
  const text = name?.trim();
  if (!text || coords.length < 2) return;
  if (!isSelected && vp.zoom < LABEL_MIN_ZOOM_BY_CATEGORY[category]) return;

  const pts = coords.map((pos) =>
    projectGeoToScreen({ lon: pos[0], lat: pos[1] }, vp),
  );
  const segLengths: number[] = [];
  let totalLength = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    segLengths.push(len);
    totalLength += len;
  }

  if (!isSelected && totalLength < MIN_LINE_LABEL_LENGTH_PX) return;

  let labelX = pts[0]!.x;
  let labelY = pts[0]!.y;
  if (totalLength > 0) {
    const targetDist = totalLength * 0.5;
    let acc = 0;
    labelX = pts[pts.length - 1]!.x;
    labelY = pts[pts.length - 1]!.y;
    for (let i = 0; i < segLengths.length; i += 1) {
      const segLen = segLengths[i]!;
      if (acc + segLen >= targetDist && segLen > 0) {
        const t = (targetDist - acc) / segLen;
        const p0 = pts[i]!;
        const p1 = pts[i + 1]!;
        labelX = p0.x + (p1.x - p0.x) * t;
        labelY = p0.y + (p1.y - p0.y) * t;
        break;
      }
      acc += segLen;
    }
  }

  const isRoad = category === "road";
  labelQueue.add({
    text,
    x: labelX,
    y: labelY,
    align: "center",
    baseline: "middle",
    priority: isSelected ? LABEL_PRIORITY.selected : LABEL_PRIORITY.road,
    font: `${isSelected ? "bold 11px" : "10px"} ${MAP_FONT_FAMILY}`,
    textColor: theme.onSurfaceColor,
    haloColor: theme.bgSurface,
    haloWidth: 3,
    ...(isRoad ? { dedupeGroup: "road" } : {}),
    ...(isRoad && !isSelected
      ? { minSameTextDistancePx: ROAD_LABEL_MIN_SAME_TEXT_DISTANCE_PX }
      : {}),
  });
}

// ─── ⑥ 内部補助関数 ─────────────────────────────────────────

function isOutsideLabelMargin(
  x: number,
  y: number,
  viewportWidthPx: number,
  viewportHeightPx: number,
): boolean {
  return (
    x < -LABEL_PRE_CULL_MARGIN_PX ||
    x > viewportWidthPx + LABEL_PRE_CULL_MARGIN_PX ||
    y < -LABEL_PRE_CULL_MARGIN_PX ||
    y > viewportHeightPx + LABEL_PRE_CULL_MARGIN_PX
  );
}

function parseFontSizePx(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  const parsed = match?.[1] ? Number(match[1]) : 11;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 11;
}
