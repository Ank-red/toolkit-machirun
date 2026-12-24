/**
 * 道路グラフ構築用 2D 均一空間グリッドインデックス（`roadGraph.ts` 内部用）
 *
 * 交差・T 字・中間頂点スナップの近傍検索を高速化し、総当たり $O(S^2)$ 走査を排除する。
 */
/** 2D 軸並行境界ボックス付きのグリッド格納エントリ */
export interface SpatialIndexBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}
/**
 * 2D 水平面（X-Z）上の軸並行境界ボックスを均一グリッドへ登録・近傍検索するインデックス
 */
export declare class SpatialBoxGrid {
  #private;
  constructor(cellSizeM?: number);
  /**
   * 任意 ID の境界ボックスをグリッドへ登録する
   */
  insert(
    id: number,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
  ): void;
  /**
   * 指定矩形と重なり得る登録 ID の重複なし配列を返す
   */
  query(minX: number, maxX: number, minZ: number, maxZ: number): number[];
}
