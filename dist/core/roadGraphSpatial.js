const DEFAULT_CELL_SIZE_M = 32;

export class SpatialBoxGrid {
  #cellSize;
  #cells = new Map();
  constructor(cellSizeM = DEFAULT_CELL_SIZE_M) {
    this.#cellSize =
      Number.isFinite(cellSizeM) && cellSizeM > 0
        ? cellSizeM
        : DEFAULT_CELL_SIZE_M;
  }
  insert(id, bounds) {
    const { minX, maxX, minZ, maxZ } = bounds;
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
  query(minX, maxX, minZ, maxZ) {
    const x0 = Math.floor(minX / this.#cellSize);
    const x1 = Math.floor(maxX / this.#cellSize);
    const z0 = Math.floor(minZ / this.#cellSize);
    const z1 = Math.floor(maxZ / this.#cellSize);
    const seen = new Set();
    const results = [];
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
