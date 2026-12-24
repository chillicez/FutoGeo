(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FutoPhotoSorter = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function compareFileNameNatural(a, b) {
    return String(a || '').localeCompare(String(b || ''), 'zh-Hans-CN', {
      numeric: true,
      sensitivity: 'base',
    });
  }

  function hasValidGps(gps) {
    return Boolean(
      gps &&
        Number.isFinite(Number(gps.latitude)) &&
        Number.isFinite(Number(gps.longitude)) &&
        Number(gps.latitude) >= -90 &&
        Number(gps.latitude) <= 90 &&
        Number(gps.longitude) >= -180 &&
        Number(gps.longitude) <= 180
    );
  }

  function getPhotoGps(photo) {
    if (!photo) return null;
    if (hasValidGps(photo.tempGps)) return photo.tempGps;
    if (hasValidGps(photo.gps)) return photo.gps;
    return null;
  }

  function getPhotoTakenTimeMs(photo) {
    if (Number.isFinite(photo?.takenAtMs)) return photo.takenAtMs;
    if (Number.isFinite(photo?.fileTimeMs)) return photo.fileTimeMs;
    return 0;
  }

  function comparePhotosBySort(a, b, sortBy = 'takenAt', sortOrder = 'asc') {
    const dir = sortOrder === 'desc' ? -1 : 1;
    let diff = 0;
    if (sortBy === 'name') {
      diff = compareFileNameNatural(a?.fileName || a?.title, b?.fileName || b?.title);
    } else if (sortBy === 'hasGps') {
      const aHas = getPhotoGps(a) ? 1 : 0;
      const bHas = getPhotoGps(b) ? 1 : 0;
      diff = aHas - bHas;
      if (diff === 0) {
        const timeDiff = getPhotoTakenTimeMs(a) - getPhotoTakenTimeMs(b);
        if (timeDiff !== 0) return timeDiff;
        return compareFileNameNatural(a?.fileName || a?.title, b?.fileName || b?.title);
      }
    } else {
      diff = getPhotoTakenTimeMs(a) - getPhotoTakenTimeMs(b);
      if (diff === 0) {
        return compareFileNameNatural(a?.fileName || a?.title, b?.fileName || b?.title);
      }
    }
    if (diff !== 0) return diff * dir;
    return compareFileNameNatural(a?.fileName || a?.title, b?.fileName || b?.title);
  }

  /**
   * 排序或移除元素后，依据 oldKeyByIndex 与 newIndexByKey 安全重映射选中集合、主选索引、锚点与撤销/重做栈。
   */
  function remapStateAfterReorder({
    oldKeyByIndex,
    newIndexByKey,
    selectedIndices,
    selectedIndex,
    selectionAnchor,
    undoStack = [],
    redoStack = [],
  }) {
    const remapStack = (stack) =>
      (Array.isArray(stack) ? stack : [])
        .map((entry) => ({
          ...entry,
          items: (Array.isArray(entry.items) ? entry.items : [])
            .map((item) => {
              const key = oldKeyByIndex[item.index];
              const nextIdx = key ? newIndexByKey.get(key) : undefined;
              return nextIdx === undefined ? null : { ...item, index: nextIdx };
            })
            .filter(Boolean),
        }))
        .filter((entry) => entry.items.length > 0);

    const oldPrimaryKey = oldKeyByIndex[selectedIndex] || '';
    const oldAnchorKey = oldKeyByIndex[selectionAnchor] || '';
    const nextSelected = new Set();

    if (selectedIndices) {
      for (const idx of selectedIndices) {
        const key = oldKeyByIndex[idx];
        if (!key) continue;
        const ni = newIndexByKey.get(key);
        if (ni !== undefined) nextSelected.add(ni);
      }
    }

    let nextPrimary = oldPrimaryKey ? newIndexByKey.get(oldPrimaryKey) : undefined;
    if (nextPrimary === undefined) nextPrimary = 0;
    if (nextSelected.size === 0 && newIndexByKey.size > 0) {
      nextSelected.add(nextPrimary);
    }

    const nextAnchor = (oldAnchorKey ? newIndexByKey.get(oldAnchorKey) : undefined) ?? nextPrimary;

    return {
      selectedIndices: nextSelected,
      selectedIndex: nextPrimary,
      selectionAnchor: nextAnchor,
      undoStack: remapStack(undoStack),
      redoStack: remapStack(redoStack),
    };
  }

  return {
    compareFileNameNatural,
    hasValidGps,
    getPhotoGps,
    getPhotoTakenTimeMs,
    comparePhotosBySort,
    remapStateAfterReorder,
  };
});
