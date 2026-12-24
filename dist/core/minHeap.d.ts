/**
 * 汎用バイナリ最小ヒープ（A* 経路探索のオープン集合高速化用）
 */
/**
 * 優先度が最小の要素を $O(\log n)$ で取り出す最小ヒープ
 */
export declare class MinHeap<T> {
  #private;
  /** 保持している要素数 */
  get size(): number;
  /** 要素と優先度を追加する */
  push(value: T, priority: number): void;
  /** 最小優先度の要素を取り出す（空の場合は `undefined`） */
  pop():
    | {
        readonly value: T;
        readonly priority: number;
      }
    | undefined;
}
