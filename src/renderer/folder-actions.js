'use strict';

/* --------------------------------------------------------------------------
   业务动作：打开文件夹 / 保存 GPS
   -------------------------------------------------------------------------- */

let folderLoadSessionId = 0;
let folderProgressiveLoading = false;
let failedLoadItems = [];

function updateStripLoadStatusUI(text) {
  if (!els.stripLoadStatus) return;
  if (!text) {
    els.stripLoadStatus.hidden = true;
    els.stripLoadStatus.textContent = '';
    if (els.stripCancelLoadBtn) els.stripCancelLoadBtn.hidden = true;
    return;
  }
  els.stripLoadStatus.textContent = text;
  els.stripLoadStatus.hidden = false;
  if (els.stripCancelLoadBtn) els.stripCancelLoadBtn.hidden = !folderProgressiveLoading;
}

function updateStripFailUI() {
  if (!els.stripFailWrap || !els.stripFailText || !els.stripFailList) return;
  const count = failedLoadItems.length;
  if (count === 0) {
    els.stripFailWrap.hidden = true;
    if (els.stripFailPopover) els.stripFailPopover.hidden = true;
    return;
  }
  els.stripFailText.textContent = `${count} 张未能载入`;
  if (els.stripFailPopoverTitle) els.stripFailPopoverTitle.textContent = `未能载入的文件（${count}）`;
  els.stripFailList.replaceChildren();
  for (const item of failedLoadItems) {
    const li = document.createElement('li');
    li.className = 'strip-fail-item';
    const nameEl = document.createElement('strong');
    nameEl.textContent = item.name || item.path || '未知文件';
    nameEl.title = item.path || item.name || '';
    const reasonEl = document.createElement('span');
    reasonEl.textContent = item.reason || '未能读取或不是有效图片';
    li.append(nameEl, reasonEl);
    els.stripFailList.append(li);
  }
  els.stripFailWrap.hidden = false;
}

function clearStripFailUI() {
  failedLoadItems = [];
  updateStripFailUI();
}

function normalizeClientPathKey(filePath) {
  return String(filePath || '').replace(/\\/g, '/').toLowerCase();
}

function mapServerImageToPhoto(image, index) {
  const fileName = String(image.name || `照片 ${index + 1}`);
  const exif = image.exif || {};
  const isLoading = image.loadStatus === 'loading';
  const gps =
    image.gps && Number.isFinite(image.gps.latitude) && Number.isFinite(image.gps.longitude)
      ? {
          latitude: image.gps.latitude,
          longitude: image.gps.longitude,
          altitude: Number.isFinite(image.gps.altitude) ? image.gps.altitude : null,
        }
      : null;
  const src = image.previewUrl || (isLoading ? '' : image.url || FALLBACK_PREVIEW);
  const thumbnailSrc = image.thumbnailUrl || (isLoading ? '' : src);

  return {
    id: `local-${index + 1}`,
    title: stripExtension(fileName),
    fileName,
    filePath: image.path || null,
    src,
    thumbnailSrc,
    previewKind: image.previewKind || 'original',
    needsFullPreview: Boolean(image.needsFullPreview),
    location: null,
    gps,
    gpsSource: image.gpsSource || null,
    tempGps: null,
    hasGps: Boolean(gps),
    isLocal: true,
    loadStatus: isLoading ? 'loading' : 'ready',
    modifiedAt: formatDateTime(image.modifiedAt),
    takenAt: exif.takenAt || '—',
    takenAtMs: Number.isFinite(exif.takenAtMs) ? exif.takenAtMs : null,
    takenWallMs: Number.isFinite(exif.takenWallMs)
      ? exif.takenWallMs
      : window.FutoTrackMatcher?.parseWallClockMs?.(exif.takenAt) ?? null,
    takenOffsetMin: Number.isFinite(exif.takenOffsetMin) ? exif.takenOffsetMin : null,
    fileTimeMs:
      (Number.isFinite(image.createdAtMs) && image.createdAtMs > 0 ? image.createdAtMs : null) ??
      (Number.isFinite(image.modifiedAtMs) && image.modifiedAtMs > 0 ? image.modifiedAtMs : null) ??
      (Number.isFinite(Date.parse(image.modifiedAt)) ? Date.parse(image.modifiedAt) : 0),
    camera: exif.camera || '—',
    lens: exif.lens || '—',
    aperture: exif.aperture || '—',
    shutter: exif.shutter || '—',
    iso: exif.iso || '—',
    focal: exif.focal || '—',
    dimensions: exif.dimensions || '—',
    fileType: exif.fileType || '',
    fileSize: formatBytes(exif.fileSizeBytes ?? image.size),
  };
}

let syncHistoryThrottleTimer = 0;

function scheduleSyncHistoryThrottled() {
  if (syncHistoryThrottleTimer) return;
  syncHistoryThrottleTimer = window.setTimeout(() => {
    syncHistoryThrottleTimer = 0;
    syncHistoryState();
  }, 250);
}

function applyProgressiveItemBatch(payload) {
  if (!payload || payload.sessionId !== folderLoadSessionId) return;
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) return;

  let selectedTouched = false;
  let appendedAny = false;
  for (const incoming of items) {
    const key = normalizeClientPathKey(incoming?.path);
    const idx = getPhotoIndexByPath(incoming?.path);
    if (idx === undefined) {
      // 兜底：若此前占位列表因异常/首批全失败而被清空，后续正常批次仍可安全追加显示。
      const nextIdx = state.photos.length;
      const mapped = mapServerImageToPhoto(incoming, nextIdx);
      mapped.loadStatus = 'ready';
      state.photos.push(mapped);
      photoIndexByPath.set(key, nextIdx);
      appendedAny = true;
      continue;
    }
    const old = state.photos[idx];
    const mapped = mapServerImageToPhoto(incoming, idx);
    mapped.tempGps = old?.tempGps || null;
    mapped.loadStatus = 'ready';
    state.photos[idx] = mapped;

    // 虚拟滚动优化：仅当该索引当前处于可视窗口 DOM 中时才更新节点，屏幕外批次零 DOM 开销。
    const btn = getThumbElement(idx);
    if (btn) {
      updateThumbElementContent(btn, idx, mapped);
    }
    if (state.selectedIndices.has(idx) || idx === state.selectedIndex) selectedTouched = true;
  }

  if (appendedAny) {
    if (state.selectedIndices.size === 0 && state.photos.length > 0) {
      state.selectedIndex = 0;
      state.selectedIndices = new Set([0]);
      state.selectionAnchor = 0;
    }
    buildFilmstrip();
    selectedTouched = true;
  }

  if (payload.total > 0) {
    updateStripLoadStatusUI(`正在载入 ${Math.min(payload.current || 0, payload.total)} / ${payload.total}…`);
  }
  if (selectedTouched) {
    updateSelection({ animatePreview: false, scrollThumb: false, focusMap: true });
    if (state.photos[state.selectedIndex]?.loadStatus === 'ready') {
      startupInitialFocusPending = false;
    }
  } else {
    scheduleSyncHistoryThrottled();
  }
}

function applyProgressiveItemFailed(payload) {
  if (!payload || payload.sessionId !== folderLoadSessionId) return;
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) return;

  const failedKeys = new Set(items.map((item) => normalizeClientPathKey(item.path)));
  failedLoadItems.push(...items);

  // 保存按路径映射的选中与主选中引用，移除失败项后安全重建索引。
  const oldPrimaryPath = normalizeClientPathKey(state.photos[state.selectedIndex]?.filePath);
  const oldSelectedPaths = new Set(
    Array.from(state.selectedIndices)
      .map((i) => normalizeClientPathKey(state.photos[i]?.filePath))
      .filter(Boolean)
  );
  const oldAnchorPath = normalizeClientPathKey(state.photos[state.selectionAnchor]?.filePath);
  const oldPathByIndex = state.photos.map((photo) => normalizeClientPathKey(photo?.filePath));

  state.photos = state.photos.filter((photo) => !failedKeys.has(normalizeClientPathKey(photo?.filePath)));

  if (state.photos.length === 0) {
    // 渐进加载途中首批全失败时不立即 setEmptyState，避免丢弃后续批次；等 load-complete 统一收口。
    rebuildPhotoPathIndex();
    renderVirtualFilmstrip();
    clearActiveMarker();
    clearSelectionMarkers();
    updateFilmCount();
    updateStripFailUI();
    return;
  }

  const newIndexByPath = new Map(state.photos.map((photo, idx) => [normalizeClientPathKey(photo?.filePath), idx]));
  const remapped = remapStateAfterReorder({
    oldKeyByIndex: oldPathByIndex,
    newIndexByKey: newIndexByPath,
    selectedIndices: state.selectedIndices,
    selectedIndex: state.selectedIndex,
    selectionAnchor: state.selectionAnchor,
    undoStack: history.undoStack,
    redoStack: history.redoStack,
  });
  history.undoStack = remapped.undoStack;
  history.redoStack = remapped.redoStack;
  state.selectedIndices = remapped.selectedIndices;
  state.selectedIndex = remapped.selectedIndex;
  state.selectionAnchor = remapped.selectionAnchor;

  rebuildPhotoPathIndex();
  renderVirtualFilmstrip({ forceUpdate: true });
  updateSelection({ animatePreview: false, scrollThumb: false, focusMap: false });
  updateStripFailUI();
  if (payload.total > 0) {
    updateStripLoadStatusUI(`正在载入 ${Math.min(payload.current || 0, payload.total)} / ${payload.total}…`);
  }
}

async function handleProgressiveLoadComplete(payload) {
  if (!payload || payload.sessionId !== folderLoadSessionId) return;
  if (syncHistoryThrottleTimer) {
    window.clearTimeout(syncHistoryThrottleTimer);
    syncHistoryThrottleTimer = 0;
  }
  folderProgressiveLoading = false;
  startupInitialFocusPending = false;
  updateStripLoadStatusUI('');
  if (payload.error) {
    showToast(`载入文件夹出错：${payload.error}`, 'error', 4200);
  }
  if (Array.isArray(payload.failedItems) && payload.failedItems.length > 0 && failedLoadItems.length === 0) {
    failedLoadItems = payload.failedItems;
    updateStripFailUI();
  }
  // 清理因异常中断或用户手动停止仍停留在 loading 状态的占位项，防止选区与操作按钮被永久锁死。
  const stuckLoading = state.photos.filter((photo) => photo?.loadStatus === 'loading');
  if (stuckLoading.length > 0) {
    if (!payload.canceled) {
      const reason = payload.error || '加载中断，未能完成读取';
      for (const p of stuckLoading) {
        failedLoadItems.push({ path: p.filePath, name: p.fileName || p.title, reason });
      }
    }
    state.photos = state.photos.filter((photo) => photo?.loadStatus !== 'loading');
    if (state.photos.length > 0) {
      state.selectedIndex = Math.min(state.selectedIndex, state.photos.length - 1);
      state.selectedIndices = new Set([state.selectedIndex]);
      state.selectionAnchor = state.selectedIndex;
      buildFilmstrip();
      updateSelection({ animatePreview: false, scrollThumb: false, focusMap: false });
    }
    if (!payload.canceled) updateStripFailUI();
  }
  if (payload.canceled && state.photos.length > 0) {
    showToast(`已停止后台读取，保留已载入的 ${state.photos.length} 张照片`, 'info', 3000);
  }
  if (state.photos.length === 0) {
    setEmptyState();
    updateStripFailUI();
    return;
  }
  // 渐进加载期间始终按文件名自然序，全部载入完成后按当前设置（默认生成时间升序）自动排序。
  // 若正处于轨迹地图预览态，延迟到退出预览后再排序，避免打乱预览选区与 Marker 索引。
  if (state.photos.length > 1) {
    if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
      if (typeof deferSortAfterTrackMapPreview === 'function') {
        deferSortAfterTrackMapPreview();
      }
    } else {
      sortPhotosInPlace({ scrollSelected: true });
    }
  }
  updateActionState();
  if (payload.folderPath) {
    await checkAndRestoreGpsDraft(payload.folderPath);
  } else {
    draftCheckPending = false;
  }
  syncHistoryState();
}

function loadLocalFolder(result, { isStartupAutoLoad = false } = {}) {
  if (typeof setPreviewExpanded === 'function') setPreviewExpanded(false);
  if (typeof clearPreviewPreloadCache === 'function') clearPreviewPreloadCache();
  draftCheckToken += 1;
  if (gpsDraftSaveTimer) {
    window.clearTimeout(gpsDraftSaveTimer);
    gpsDraftSaveTimer = 0;
  }
  if (syncHistoryThrottleTimer) {
    window.clearTimeout(syncHistoryThrottleTimer);
    syncHistoryThrottleTimer = 0;
  }
  clearStripFailUI();
  const isProgressive = Boolean(result.progressive);
  folderLoadSessionId = Number(result.sessionId) || 0;
  folderProgressiveLoading = isProgressive;
  currentFolderPathClient = result.folderPath || '';
  draftPreservedForFolder = '';
  draftCheckPending = Boolean(result.folderPath && !result.stats);

  const images = Array.isArray(result.images) ? result.images : [];

  state.mode = 'local';
  state.albumName = result.folderName || '本地文件夹';
  state.photos = images.map((image, index) => mapServerImageToPhoto(image, index));
  state.selectedIndex = 0;
  state.selectedIndices = new Set([0]);
  state.selectionAnchor = 0;

  if (isProgressive && images.length > 0) {
    updateStripLoadStatusUI(`正在载入 0 / ${images.length}…`);
  } else {
    updateStripLoadStatusUI('');
  }

  // 打开新文件夹会替换照片列表：清空之前的临时 GPS 赋值与撤销 / 重做历史。
  // 暂缓草稿写入，防止在检查并提示恢复未保存草稿前误删草稿文件。
  suppressDraftSave = true;
  try {
    resetGpsSession();
    applyModeUI();
    buildFilmstrip();
    if (!isProgressive && state.photos.length > 1) {
      sortPhotosInPlace({ scrollSelected: false });
    }
    els.filmstripTrack.scrollLeft = 0;
    startupInitialFocusPending = Boolean(isStartupAutoLoad);
    updateSelection({ animatePreview: false, scrollThumb: false, focusMap: true });
    if (!isProgressive) {
      startupInitialFocusPending = false;
    }
  } finally {
    suppressDraftSave = false;
  }
  // 同步定位资源管理器目录树并展开子目录（不自动切换左下角标签页，完全由用户手动控制）。
  if (result.folderPath) {
    void revealFolderInExplorer(result.folderPath);
  }
  window.requestAnimationFrame(updateStripButtons);
  if (result.folderPath && !result.stats && !isProgressive) {
    void checkAndRestoreGpsDraft(result.folderPath);
  }
}

/** 当前内存是否存在未写入文件的临时 GPS 赋值。 */
function hasUnsavedGps() {
  return state.photos.some((photo) => hasValidGps(photo?.tempGps));
}

/** 把界面切换到「没有打开文件夹」的空状态，并清空预览 / EXIF / 胶片条 / 地图 Marker。 */
function setEmptyState() {
  if (typeof setPreviewExpanded === 'function') setPreviewExpanded(false);
  if (typeof hideFilmstripHoverTip === 'function') hideFilmstripHoverTip();
  if (typeof clearPreviewPreloadCache === 'function') clearPreviewPreloadCache();
  if (syncHistoryThrottleTimer) {
    window.clearTimeout(syncHistoryThrottleTimer);
    syncHistoryThrottleTimer = 0;
  }
  if (gpsDraftSaveTimer) {
    window.clearTimeout(gpsDraftSaveTimer);
    gpsDraftSaveTimer = 0;
  }
  folderProgressiveLoading = false;
  startupInitialFocusPending = false;
  folderLoadSessionId = 0;
  draftCheckPending = false;
  draftPreservedForFolder = '';
  currentFolderPathClient = '';
  updateStripLoadStatusUI('');
  setFilmstripExpanded(false);
  state.mode = 'empty';
  state.albumName = '未打开文件夹';
  state.photos = [];
  state.selectedIndex = 0;
  state.selectedIndices = new Set();
  state.selectionAnchor = 0;

  resetGpsSession();
  clearActiveMarker();
  if (els.previewImage) {
    els.previewImage.removeAttribute('src');
    els.previewImage.alt = '';
  }
  if (els.previewCounter) els.previewCounter.textContent = '— / —';
  if (els.previewIndex) els.previewIndex.textContent = '—';
  if (els.previewTitle) els.previewTitle.textContent = '尚未打开文件夹';
  if (els.previewLocation) els.previewLocation.textContent = '—';
  if (els.exifTableBody) els.exifTableBody.replaceChildren();
  if (els.mapChipText) els.mapChipText.textContent = '尚未打开文件夹';
  if (els.mapCoordChip) els.mapCoordChip.hidden = true;
  headerTargetGps = null;
  if (els.mapHeaderCoords) els.mapHeaderCoords.textContent = '—';
  if (els.mapSpotKicker) els.mapSpotKicker.textContent = '当前状态';
  if (els.mapSpotTitle) els.mapSpotTitle.textContent = '尚未打开文件夹';
  if (els.mapSpotCoords) els.mapSpotCoords.textContent = '打开文件夹后显示照片坐标';
  if (els.filmstripTrack) buildFilmstrip();
  applyModeUI();
  updateActionState();
  renderExplorerTree();
  document.title = 'FutoGeo';
  window.requestAnimationFrame(updateStripButtons);
}
