export class MinHeap {
  #items = [];
  get size() {
    return this.#items.length;
  }
  push(value, priority) {
    const items = this.#items;
    items.push({ value, priority });
    let idx = items.length - 1;
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1;
      if (items[parentIdx].priority <= items[idx].priority) break;
      const tmp = items[parentIdx];
      items[parentIdx] = items[idx];
      items[idx] = tmp;
      idx = parentIdx;
    }
  }
  pop() {
    const items = this.#items;
    if (items.length === 0) return;
    const min = items[0];
    const last = items.pop();
    if (items.length > 0) {
      items[0] = last;
      let idx = 0;
      const len = items.length;
      while (true) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && items[left].priority < items[smallest].priority) {
          smallest = left;
        }
        if (right < len && items[right].priority < items[smallest].priority) {
          smallest = right;
        }
        if (smallest === idx) break;
        const tmp = items[idx];
        items[idx] = items[smallest];
        items[smallest] = tmp;
        idx = smallest;
      }
    }
    return min;
  }
}
