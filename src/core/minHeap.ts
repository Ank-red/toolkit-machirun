/**
 * 汎用バイナリ最小ヒープ（A* 経路探索のオープン集合高速化用）
 */

interface HeapEntry<T> {
  readonly value: T;
  readonly priority: number;
}

/**
 * 優先度が最小の要素を $O(\log n)$ で取り出す最小ヒープ
 */
export class MinHeap<T> {
  readonly #items: HeapEntry<T>[] = [];

  /** 保持している要素数 */
  get size(): number {
    return this.#items.length;
  }

  /** 要素と優先度を追加する */
  push(value: T, priority: number): void {
    const items = this.#items;
    items.push({ value, priority });
    let idx = items.length - 1;
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1;
      if (items[parentIdx]!.priority <= items[idx]!.priority) break;
      const tmp = items[parentIdx]!;
      items[parentIdx] = items[idx]!;
      items[idx] = tmp;
      idx = parentIdx;
    }
  }

  /** 最小優先度の要素を取り出す（空の場合は `undefined`） */
  pop(): { readonly value: T; readonly priority: number } | undefined {
    const items = this.#items;
    if (items.length === 0) return undefined;
    const min = items[0]!;
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let idx = 0;
      const len = items.length;
      while (true) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && items[left]!.priority < items[smallest]!.priority) {
          smallest = left;
        }
        if (right < len && items[right]!.priority < items[smallest]!.priority) {
          smallest = right;
        }
        if (smallest === idx) break;
        const tmp = items[idx]!;
        items[idx] = items[smallest]!;
        items[smallest] = tmp;
        idx = smallest;
      }
    }
    return min;
  }
}
