'use strict';

/**
 * 视口优先加载调度队列（P0 当前点选 > P1 视口可见区间 > P2 后台顺序扫描）。
 * 纯函数 / 无 Electron 依赖，便于主进程调度与单元测试共用。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.FutoPriorityQueue = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  class PriorityLoadQueue {
    constructor(pendingIndices = []) {
      this.pending = new Set();
      this.ordered = [];
      for (const raw of pendingIndices) {
        const idx = Number(raw);
        if (Number.isInteger(idx) && idx >= 0 && !this.pending.has(idx)) {
          this.pending.add(idx);
          this.ordered.push(idx);
        }
      }
      this.ordered.sort((a, b) => a - b);
      this.p0Queue = [];
      this.p1Start = -1;
      this.p1End = -1;
      this.p2Cursor = 0;
    }

    get remaining() {
      return this.pending.size;
    }

    has(index) {
      return this.pending.has(index);
    }

    /**
     * 更新视口优先级：
     * - activeIndex：用户刚点选的照片，进入 P0 最高优先级插队。
     * - startIndex / endIndex：当前胶片条可见区间，进入 P1 优先队列。
     */
    setPriority({ activeIndex = null, startIndex = null, endIndex = null } = {}) {
      if (Number.isInteger(activeIndex) && this.pending.has(activeIndex)) {
        const existingPos = this.p0Queue.indexOf(activeIndex);
        if (existingPos !== -1) this.p0Queue.splice(existingPos, 1);
        this.p0Queue.unshift(activeIndex);
      }
      if (Number.isInteger(startIndex) && Number.isInteger(endIndex) && endIndex >= startIndex) {
        this.p1Start = Math.max(0, startIndex);
        this.p1End = Math.max(this.p1Start, endIndex);
      }
    }

    /**
     * 取出下一批待处理索引及优先级标记：
     * - P0 每次仅取 1 张，确保点选照片在 < 120ms 内返回高清预览与 EXIF。
     * - P1 优先从当前可见区间取出最多 maxBatch 张。
     * - P2 按顺序推进剩余后台扫描。
     */
    takeNextBatch(maxBatch = 10) {
      if (this.pending.size === 0) return null;
      const limit = Math.max(1, Number(maxBatch) || 10);

      // P0：单张最高优先级插队
      while (this.p0Queue.length > 0) {
        const idx = this.p0Queue.shift();
        if (this.pending.has(idx)) {
          this.pending.delete(idx);
          return { priority: 'P0', indices: [idx] };
        }
      }

      // P1：当前可视窗口区间
      if (this.p1Start >= 0 && this.p1End >= this.p1Start) {
        const batch = [];
        for (let idx = this.p1Start; idx <= this.p1End && batch.length < limit; idx += 1) {
          if (this.pending.has(idx)) {
            this.pending.delete(idx);
            batch.push(idx);
          }
        }
        if (batch.length > 0) {
          return { priority: 'P1', indices: batch };
        }
      }

      // P2：后台顺序扫描
      const batch = [];
      while (this.p2Cursor < this.ordered.length && batch.length < limit) {
        const idx = this.ordered[this.p2Cursor];
        this.p2Cursor += 1;
        if (this.pending.has(idx)) {
          this.pending.delete(idx);
          batch.push(idx);
        }
      }
      if (batch.length > 0) {
        return { priority: 'P2', indices: batch };
      }

      // 兜底：若游标已到末尾但仍有残留
      for (const idx of this.pending) {
        this.pending.delete(idx);
        batch.push(idx);
        if (batch.length >= limit) break;
      }
      return batch.length > 0 ? { priority: 'P2', indices: batch } : null;
    }
  }

  return {
    PriorityLoadQueue,
  };
});
