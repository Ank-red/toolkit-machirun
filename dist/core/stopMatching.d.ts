/**
 * 停留所名正規化・複数標柱照合モジュール
 *
 * 送り仮名や発着／往復タグの表記ゆれを吸収し、地図レイヤー群から複数標柱を含む 停留所の最適ワールド座標を決定論的に解決する。
 */
import type {
  MapLayerCategory,
  MapLayerSource,
  WorldCoordinateTransform,
  WorldPoint,
} from "./types.js";
/** `location.lon/lat` を有効とみなす基準点からの既定許容差（度） */
export declare const DEFAULT_STOP_GEO_DELTA_DEG = 1;
/** 停留所照合時に渡せる任意座標情報 */
export interface StopLocationInput {
  /** ワールド X 座標（メートル、省略可） */
  readonly x?: number;
  /** ワールド Y 座標（メートル、省略時は `0`） */
  readonly y?: number;
  /** ワールド Z 座標（メートル、省略可） */
  readonly z?: number;
  /** 経度（度、-180 〜 180、省略可） */
  readonly lon?: number;
  /** 緯度（度、-90 〜 90、省略可） */
  readonly lat?: number;
}
/** 連続停留所照合の入力エントリ */
export interface StopSequenceInput {
  /** 停留所識別子（省略可） */
  readonly id?: string;
  /** 停留所名称 */
  readonly name: string;
  /** 既知座標（省略可） */
  readonly location?: StopLocationInput;
}
/** 停留所座標の解決元種別 */
export type StopMatchSource =
  | "location-world"
  | "location-geo"
  | "bus-stop-exact"
  | "bus-stop-fuzzy"
  | "fallback-poi"
  | "unresolved";
/** 解決済み停留所ワールド座標 */
export interface ResolvedStopWorldPoint {
  /** 元の停留所配列におけるインデックス（0 始まり） */
  readonly index: number;
  /** 元の停留所識別子（省略可） */
  readonly id?: string;
  /** 元の入力停留所名 */
  readonly name: string;
  /** 正規化済み停留所名 */
  readonly normalizedName: string;
  /** 解決されたワールド座標（未解決時は `null`） */
  readonly point: WorldPoint | null;
  /** 解決方式 */
  readonly matchSource: StopMatchSource;
  /** 一致した地物名称（レイヤー照合時のみ） */
  readonly matchedFeatureName?: string;
  /** 一致したレイヤー ID（レイヤー照合時のみ） */
  readonly matchedLayerId?: string;
  /** 一致した地物カテゴリ（レイヤー照合時のみ） */
  readonly matchedCategory?: MapLayerCategory;
}
/** `resolveStopSequenceWorldPoints` のオプション */
export interface ResolveStopSequenceOptions {
  /** 系統の方向ヒント（複数標柱の優先選定に使用） */
  readonly direction?: "outbound" | "inbound";
  /** `location.lon/lat` 採用時に許容する基準点からの最大差（度、既定 `1.0`） */
  readonly maxGeoDeltaDeg?: number;
}
/**
 * 停留所名を照合用に正規化する
 *
 * NFKC 正規化・前後空白除去・末尾の括弧補足（`（発）` / `（終）` / `（中）` / `（往）` / `（復）`
 * 等）除去・送り仮名ゆれ（`入り口`→`入口`、`乗り場`→`乗場`） の統一を行う。
 *
 * @param name 元の停留所名
 * @returns 正規化済み停留所名
 */
export declare function normalizeStopNameForMatch(name: string): string;
/**
 * 連続停留所リストを地図レイヤーと照合し、各停留所のワールド座標を解決する
 *
 * 優先順位:
 *
 * 1. `location` の非ゼロ有効ワールド座標（`|x| + |z| > 0.01`）または基準点 ±`maxGeoDeltaDeg` 内の
 *    `lon/lat`
 * 2. `category === "bus-stop"` レイヤーの正規化名完全一致
 * 3. `category === "bus-stop"` レイヤーの末尾 `前` / `口` 有無許容一致
 * 4. 他カテゴリ（`public` / `landmark` / `tourism` / `shop`）の Point 地物フォールバック
 *
 * 複数標柱がある場合は始発（`（発）`）・終着（`（終）`）・方向（`outbound`/`inbound`）・
 * 直前確定停留所との距離連続性の順で最適候補を選択する。
 *
 * @param stops 照合対象の停留所配列
 * @param layers 検索対象の地図レイヤー群
 * @param coordinateTransform ワールド⇔CRS84 地理座標変換パラメータ
 * @param options 方向ヒント・地理座標許容範囲
 * @returns 入力順の解決済み停留所配列
 */
export declare function resolveStopSequenceWorldPoints(
  stops: readonly StopSequenceInput[],
  layers: readonly MapLayerSource[],
  coordinateTransform: WorldCoordinateTransform,
  options?: ResolveStopSequenceOptions,
): ResolvedStopWorldPoint[];
