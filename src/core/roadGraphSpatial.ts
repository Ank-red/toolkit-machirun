/**
 * 道路グラフ構築用 2D 均一空間グリッドインデックス（`roadGraph.ts` 内部用）
 *
 * 交差・T 字・中間頂点スナップの近傍検索を高速化し、総当たり $O(S^2)$ 走査を排除する。
 */

// ─── ③ 定数 ─────────────────────────────────────────────────

const DEFAULT_CELL_SIZE_M = 32;

// ─── ④ 型・インターフェース定義 ─────────────────────────────

/** 2D 軸並行境界ボックス付きのグリッド格納エントリ */
export interface SpatialIndexBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

// ─── ⑤ 公開クラス ───────────────────────────────────────────

/**
 * 2D 水平面（X-Z）上の軸並行境界ボックスを均一グリッドへ登録・近傍検索するインデックス
 */
export class SpatialBoxGrid {
  readonly #cellSize: number;
  readonly #cells = new Map<string, number[]>();

  constructor(cellSizeM: number = DEFAULT_CELL_SIZE_M) {
    this.#cellSize =
      Number.isFinite(cellSizeM) && cellSizeM > 0
        ? cellSizeM
        : DEFAULT_CELL_SIZE_M;
  }

  /**
   * 任意 ID の境界ボックスをグリッドへ登録する
   */
  insert(
    id: number,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
  ): void {
    const x0 = Math.floor(minX / this.#cellSize);
    const x1 = Math.floor(maxX / this.#cellSize);
    const z0 = Math.floor(minZ / this.#cellSize);
    const z1 = Math.floor(maxZ / this.#cellSize);
    for (let cx = x0; cx <= x1; cx += 1) {
      for (let cz = z0; cz <= z1; cz += 1) {
        const key = `${cx}:${cz}`;
        const bucket = this.#cells.get(key);
        if (bucket) bucket.push(id);
        else this.#cells.set(key, [id]);
      }
    }
  }

  /**
   * 指定矩形と重なり得る登録 ID の重複なし配列を返す
   */
  query(minX: number, maxX: number, minZ: number, maxZ: number): number[] {
    const x0 = Math.floor(minX / this.#cellSize);
    const x1 = Math.floor(maxX / this.#cellSize);
    const z0 = Math.floor(minZ / this.#cellSize);
    const z1 = Math.floor(maxZ / this.#cellSize);
    const seen = new Set<number>();
    const results: number[] = [];
    for (let cx = x0; cx <= x1; cx += 1) {
      for (let cz = z0; cz <= z1; cz += 1) {
        const bucket = this.#cells.get(`${cx}:${cz}`);
        if (!bucket) continue;
        for (const id of bucket) {
          if (!seen.has(id)) {
            seen.add(id);
            results.push(id);
          }
        }
      }
    }
    return results;
  }
}
