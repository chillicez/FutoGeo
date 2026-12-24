(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FutoVirtualLayout = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * 1D 横向胶片条虚拟滚动可视区间计算（固定宽高比 + 固定 gap）。
   */
  function computeHorizontalWindow({
    count,
    itemWidth,
    gap = 8,
    scrollLeft = 0,
    viewportWidth = 0,
    overscan = 8,
  }) {
    const total = Math.max(0, Number(count) || 0);
    const w = Math.max(1, Number(itemWidth) || 120);
    const g = Math.max(0, Number(gap) || 0);
    const stride = w + g;
    const totalWidth = total > 0 ? total * stride - g : 0;

    if (total === 0) {
      return { startIdx: 0, endIdx: -1, stride, totalWidth: 0, itemWidth: w };
    }

    const left = Math.max(0, Number(scrollLeft) || 0);
    const vp = Math.max(0, Number(viewportWidth) || 0);
    const rawStart = Math.floor(left / stride) - overscan;
    const rawEnd = Math.ceil((left + vp) / stride) + overscan;

    return {
      startIdx: Math.max(0, rawStart),
      endIdx: Math.min(total - 1, Math.max(0, rawEnd)),
      stride,
      totalWidth,
      itemWidth: w,
    };
  }

  /**
   * 2D 展开网格视图虚拟滚动可视区间计算。
   */
  function computeGridWindow({
    count,
    itemWidth,
    itemHeight,
    gap = 8,
    scrollTop = 0,
    viewportWidth = 0,
    viewportHeight = 0,
    overscanRows = 2,
  }) {
    const total = Math.max(0, Number(count) || 0);
    const w = Math.max(1, Number(itemWidth) || 150);
    const h = Math.max(1, Number(itemHeight) || 120);
    const g = Math.max(0, Number(gap) || 0);
    const vpW = Math.max(w, Number(viewportWidth) || w);
    const vpH = Math.max(0, Number(viewportHeight) || 0);

    const cols = Math.max(1, Math.floor((vpW + g) / (w + g)));
    const colStride = w + g;
    const rowStride = h + g;
    const totalRows = total > 0 ? Math.ceil(total / cols) : 0;
    const totalHeight = totalRows > 0 ? totalRows * rowStride - g : 0;

    if (total === 0) {
      return {
        startIdx: 0,
        endIdx: -1,
        startRow: 0,
        endRow: -1,
        cols,
        colStride,
        rowStride,
        totalRows: 0,
        totalHeight: 0,
      };
    }

    const top = Math.max(0, Number(scrollTop) || 0);
    const startRow = Math.max(0, Math.floor(top / rowStride) - overscanRows);
    const endRow = Math.min(totalRows - 1, Math.ceil((top + vpH) / rowStride) + overscanRows);

    return {
      startIdx: startRow * cols,
      endIdx: Math.min(total - 1, (endRow + 1) * cols - 1),
      startRow,
      endRow,
      cols,
      colStride,
      rowStride,
      totalRows,
      totalHeight,
    };
  }

  return {
    computeHorizontalWindow,
    computeGridWindow,
  };
});
