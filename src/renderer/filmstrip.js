'use strict';

/* --------------------------------------------------------------------------
   胶片条（双模态虚拟滚动：1D 横向 + 2D 展开网格，配合 O(1) 路径索引）
   -------------------------------------------------------------------------- */

const VIRTUAL_THUMB_GAP = 8;
const photoIndexByPath = new Map();
const virtualThumbNodes = new Map();
let filmstripSpacer = null;
let virtualRenderRaf = 0;
let virtualGridItemW = 150;
let virtualGridItemH = 120;

function rebuildPhotoPathIndex() {
  photoIndexByPath.clear();
  for (let i = 0; i < state.photos.length; i += 1) {
    const fp = state.photos[i]?.filePath;
    if (fp) photoIndexByPath.set(normalizeClientPathKey(fp), i);
  }
}

function getPhotoIndexByPath(filePath) {
  if (!filePath) return undefined;
  return photoIndexByPath.get(normalizeClientPathKey(filePath));
}

function getThumbElement(index) {
  return virtualThumbNodes.get(index) || null;
}

function forEachVisibleThumb(callback) {
  virtualThumbNodes.forEach((btn, idx) => callback(btn, idx));
}

function getVirtualThumbMetrics() {
  if (filmstripExpanded) {
    return {
      itemW: Math.max(80, virtualGridItemW),
      itemH: Math.max(64, virtualGridItemH),
      gap: VIRTUAL_THUMB_GAP,
    };
  }
  const trackH = els.filmstripTrack?.clientHeight || 0;
  const fallbackH = Math.max(72, (state.filmstripHeight || FILMSTRIP_DEFAULT_HEIGHT) - 52);
  const itemH = trackH > 32 ? Math.max(64, Math.round(trackH - 8)) : fallbackH;
  const itemW = Math.round((itemH * 5) / 4);
  return { itemW, itemH, gap: VIRTUAL_THUMB_GAP };
}

function createThumbElement(index, photo) {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('role', 'option');

  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.draggable = false;

  const indexBadge = document.createElement('span');
  indexBadge.className = 'thumb-index';

  const check = document.createElement('span');
  check.className = 'thumb-check';
  check.innerHTML = '<svg class="icon"><use href="#i-check"/></svg>';

  const caption = document.createElement('span');
  caption.className = 'thumb-caption';

  const name = document.createElement('span');
  name.className = 'thumb-name';

  caption.append(name);
  button.append(image, indexBadge, check, caption);

  button.addEventListener('click', (event) => {
    const currentIdx = Number(button.dataset.index);
    if (Number.isInteger(currentIdx)) handleThumbClick(currentIdx, event);
  });

  updateThumbElementContent(button, index, photo);
  return button;
}

function updateThumbElementContent(button, index, photo) {
  if (!button || !photo) return;
  const loc = photo.location;
  const gps = getPhotoGps(photo);
  const thumbSrc = photo.thumbnailSrc || photo.src || (photo.loadStatus === 'loading' ? '' : FALLBACK_PREVIEW);
  const isLoading = photo.loadStatus === 'loading';
  const active = index === state.selectedIndex;
  const selected = state.selectedIndices.has(index);
  const trackDisabled =
    typeof isTrackMapPreviewActive === 'function' &&
    isTrackMapPreviewActive() &&
    !isPhotoInTrackPreview(index);

  button.dataset.index = String(index);
  button.classList.add('thumb');
  button.classList.toggle('is-local', Boolean(photo.isLocal));
  button.classList.toggle('is-loading', isLoading);
  button.classList.toggle('has-cached-thumb', isLoading && Boolean(photo.thumbnailSrc));
  button.classList.toggle('is-track-disabled', trackDisabled);
  button.disabled = trackDisabled;
  button.classList.toggle('is-active', active && !trackDisabled);
  button.classList.toggle('is-selected', selected && !trackDisabled);
  button.setAttribute('aria-selected', selected && !trackDisabled ? 'true' : 'false');

  const placeLabel = loc ? `，${loc.name}` : gps ? '，含 GPS 信息' : '';
  button.setAttribute('aria-label', `第 ${index + 1} 张：${photo.title}${placeLabel}`);

  const image = button.querySelector('img');
  if (image) {
    if (thumbSrc && image.getAttribute('src') !== thumbSrc) {
      image.src = thumbSrc;
    } else if (!thumbSrc && image.hasAttribute('src')) {
      image.removeAttribute('src');
    }
  }

  const badge = button.querySelector('.thumb-index');
  if (badge) badge.textContent = formatIndex(index);

  const nameEl = button.querySelector('.thumb-name');
  if (nameEl) nameEl.textContent = photo.title;

  syncThumbPin(button, photo);
}

function ensureVirtualSpacer() {
  if (!els.filmstripTrack) return null;
  if (!filmstripSpacer || filmstripSpacer.parentElement !== els.filmstripTrack) {
    filmstripSpacer = document.createElement('div');
    filmstripSpacer.className = 'filmstrip-virtual-spacer';
    els.filmstripTrack.replaceChildren(filmstripSpacer);
  }
  return filmstripSpacer;
}

function renderVirtualFilmstrip({ forceUpdate = false } = {}) {
  if (!els.filmstripTrack || !window.FutoVirtualLayout) return;
  const total = state.photos.length;
  if (total === 0) {
    virtualThumbNodes.clear();
    filmstripSpacer = null;
    els.filmstripTrack.replaceChildren();
    updateStripButtons();
    return;
  }

  const spacer = ensureVirtualSpacer();
  const { itemW, itemH, gap } = getVirtualThumbMetrics();

  let startIdx = 0;
  let endIdx = -1;
  let cols = 1;
  let colStride = itemW + gap;
  let rowStride = itemH + gap;

  if (filmstripExpanded) {
    const vpW = Math.max(itemW, els.filmstripTrack.clientWidth - 8);
    const vpH = Math.max(itemH, els.filmstripTrack.clientHeight || Math.round(window.innerHeight * 0.72));
    const win = window.FutoVirtualLayout.computeGridWindow({
      count: total,
      itemWidth: itemW,
      itemHeight: itemH,
      gap,
      scrollTop: els.filmstripTrack.scrollTop,
      viewportWidth: vpW,
      viewportHeight: vpH,
      overscanRows: 2,
    });
    startIdx = win.startIdx;
    endIdx = win.endIdx;
    cols = win.cols;
    colStride = win.colStride;
    rowStride = win.rowStride;
    spacer.style.width = '100%';
    spacer.style.height = `${win.totalHeight}px`;
  } else {
    const vpW = Math.max(itemW, els.filmstripTrack.clientWidth || window.innerWidth);
    const win = window.FutoVirtualLayout.computeHorizontalWindow({
      count: total,
      itemWidth: itemW,
      gap,
      scrollLeft: els.filmstripTrack.scrollLeft,
      viewportWidth: vpW,
      overscan: 8,
    });
    startIdx = win.startIdx;
    endIdx = win.endIdx;
    colStride = win.stride;
    spacer.style.width = `${win.totalWidth}px`;
    spacer.style.height = `${itemH}px`;
  }

  // 移除视口外的 DOM 节点，保持常驻节点数恒定在几十个以内。
  for (const [idx, node] of virtualThumbNodes.entries()) {
    if (idx < startIdx || idx > endIdx || idx >= total) {
      node.remove();
      virtualThumbNodes.delete(idx);
    }
  }

  const fragment = document.createDocumentFragment();
  for (let idx = startIdx; idx <= endIdx; idx += 1) {
    const photo = state.photos[idx];
    if (!photo) continue;
    let btn = virtualThumbNodes.get(idx);
    let isNew = false;
    if (!btn) {
      btn = createThumbElement(idx, photo);
      virtualThumbNodes.set(idx, btn);
      isNew = true;
    } else if (forceUpdate) {
      updateThumbElementContent(btn, idx, photo);
    }

    const x = filmstripExpanded ? (idx % cols) * colStride : idx * colStride;
    const y = filmstripExpanded ? Math.floor(idx / cols) * rowStride : 0;
    btn.style.width = `${itemW}px`;
    btn.style.height = `${itemH}px`;
    btn.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    if (isNew) fragment.append(btn);
  }
  if (fragment.childNodes.length > 0) {
    spacer.append(fragment);
  }

  notifyViewportPriority(startIdx, endIdx);
  updateStripButtons();
}

let viewportPriorityTimer = 0;
let pendingPriorityRange = null;

function notifyViewportPriority(startIdx, endIdx) {
  if (!folderProgressiveLoading || !folderLoadSessionId || !window.futoGeo?.prioritizeFolderLoad) return;
  pendingPriorityRange = { startIndex: startIdx, endIndex: endIdx };
  if (viewportPriorityTimer) return;
  viewportPriorityTimer = window.setTimeout(() => {
    viewportPriorityTimer = 0;
    const range = pendingPriorityRange;
    pendingPriorityRange = null;
    if (!range || !folderProgressiveLoading || !folderLoadSessionId) return;
    void window.futoGeo.prioritizeFolderLoad({
      sessionId: folderLoadSessionId,
      startIndex: range.startIndex,
      endIndex: range.endIndex,
    });
  }, 120);
}

function scheduleVirtualFilmstripRender() {
  if (virtualRenderRaf) return;
  virtualRenderRaf = window.requestAnimationFrame(() => {
    virtualRenderRaf = 0;
    renderVirtualFilmstrip();
  });
}

function scrollToThumbIndex(index, { behavior = 'auto', align = 'center' } = {}) {
  if (!els.filmstripTrack || state.photos.length === 0) return;
  const idx = Math.max(0, Math.min(state.photos.length - 1, Number(index) || 0));
  const { itemW, itemH, gap } = getVirtualThumbMetrics();

  if (filmstripExpanded) {
    const vpW = Math.max(itemW, els.filmstripTrack.clientWidth - 8);
    const cols = Math.max(1, Math.floor((vpW + gap) / (itemW + gap)));
    const row = Math.floor(idx / cols);
    const rowStride = itemH + gap;
    const targetTop = Math.max(
      0,
      align === 'center'
        ? row * rowStride - Math.max(0, (els.filmstripTrack.clientHeight - itemH) / 2)
        : row * rowStride
    );
    els.filmstripTrack.scrollTo({ top: targetTop, behavior });
  } else {
    const stride = itemW + gap;
    const targetLeft = Math.max(
      0,
      align === 'center'
        ? idx * stride - Math.max(0, (els.filmstripTrack.clientWidth - itemW) / 2)
        : idx * stride
    );
    els.filmstripTrack.scrollTo({ left: targetLeft, behavior });
  }

  renderVirtualFilmstrip();
}

function buildFilmstrip() {
  rebuildPhotoPathIndex();
  virtualThumbNodes.clear();
  filmstripSpacer = null;
  els.filmstripTrack.replaceChildren();
  renderVirtualFilmstrip({ forceUpdate: true });
  updateFilmCount();
}

/** 同步单张缩略图右下角的地理信息小图标与悬浮提示。 */
function syncThumbPin(button, photo) {
  if (!button || !photo) return;
  const gpsState = getPhotoGpsState(photo);
  const existing = button.querySelector('.thumb-pin');

  if (!gpsState.gps) {
    existing?.remove();
  } else {
    let pin = existing;
    if (!pin) {
      pin = document.createElement('span');
      pin.innerHTML = '<span class="thumb-pin-body"><span class="thumb-pin-dot"></span></span>';
      button.append(pin);
    }
    if (!gpsState.isTemp) {
      const isRawEmbedded = photo.gpsSource === 'raw';
      pin.className = 'thumb-pin';
      pin.title = isRawEmbedded
        ? '含 RAW 原文件自带 GPS（仅读取，不修改原文件）'
        : photo.gpsSource === 'xmp'
          ? '含伴生 .xmp GPS 信息'
          : '含 GPS 地理信息';
      const rawBadge = pin.querySelector('.thumb-pin-raw');
      if (isRawEmbedded && !rawBadge) {
        const badge = document.createElement('span');
        badge.className = 'thumb-pin-raw';
        badge.textContent = 'RAW';
        pin.prepend(badge);
      } else if (!isRawEmbedded && rawBadge) {
        rawBadge.remove();
      }
    } else if (gpsState.isOverride) {
      pin.querySelector('.thumb-pin-raw')?.remove();
      pin.className = 'thumb-pin is-temp is-override';
      pin.title = '临时 GPS：覆盖原有坐标（未写入照片）';
    } else {
      pin.querySelector('.thumb-pin-raw')?.remove();
      pin.className = 'thumb-pin is-temp';
      pin.title = '临时 GPS：尚未写入照片';
    }
  }

  button.classList.toggle('has-temp-gps', gpsState.isTemp);
  button.classList.toggle('has-temp-override', gpsState.isTemp && gpsState.isOverride);

  const baseTitle = photo.fileName || photo.title;
  if (!gpsState.gps) {
    button.title = baseTitle;
  } else if (!gpsState.isTemp) {
    button.title = `${baseTitle} · 含 GPS`;
  } else if (gpsState.isOverride) {
    button.title = `${baseTitle} · 临时 GPS（覆盖原坐标）`;
  } else {
    button.title = `${baseTitle} · 临时 GPS（待保存）`;
  }
}

/** 刷新胶片条中当前可见缩略图的地理信息图标（临时赋值、撤销 / 重做后调用）。 */
function refreshAllThumbPins() {
  forEachVisibleThumb((button, index) => {
    const photo = state.photos[index];
    if (photo) syncThumbPin(button, photo);
  });
}

function updateFilmCount() {
  const total = state.photos.length;
  const selectedCount = state.selectedIndices.size;
  els.filmCount.textContent = selectedCount > 1 ? `${total} 张 · 已选 ${selectedCount}` : `${total} 张`;
}

/* --------------------------------------------------------------------------
   胶片条排序（偏好持久化；渐进加载期间保持文件名序，载入完成后按规则排序）
   -------------------------------------------------------------------------- */

const filmstripSort = {
  sortBy: 'takenAt', // 'takenAt' | 'name' | 'hasGps'
  sortOrder: 'asc',  // 'asc' | 'desc'
};

const { compareFileNameNatural, getPhotoTakenTimeMs, comparePhotosBySort, remapStateAfterReorder } = window.FutoPhotoSorter;

function syncFilmstripSortUI() {
  const locked = busy.save || (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive());
  if (els.stripSortBy) {
    els.stripSortBy.value = filmstripSort.sortBy;
    els.stripSortBy.disabled = locked;
  }
  if (els.stripSortOrderBtn) {
    const isDesc = filmstripSort.sortOrder === 'desc';
    els.stripSortOrderBtn.dataset.order = filmstripSort.sortOrder;
    els.stripSortOrderBtn.disabled = locked;
    els.stripSortOrderBtn.title = isDesc ? '当前降序，点击切换为升序' : '当前升序，点击切换为降序';
    if (els.stripSortArrow) els.stripSortArrow.textContent = isDesc ? '↓' : '↑';
    if (els.stripSortOrderText) els.stripSortOrderText.textContent = isDesc ? '降序' : '升序';
  }
}

function sortPhotosInPlace({ scrollSelected = true } = {}) {
  if (state.photos.length <= 1) return;

  const keyOf = (photo, idx) =>
    photo?.filePath ? normalizeClientPathKey(photo.filePath) : `__id__:${photo?.id || idx}`;

  const oldPathByIndex = state.photos.map((photo, idx) => keyOf(photo, idx));

  state.photos.sort((a, b) => comparePhotosBySort(a, b, filmstripSort.sortBy, filmstripSort.sortOrder));

  const newIndexByKey = new Map(state.photos.map((photo, idx) => [keyOf(photo, idx), idx]));
  const remapped = remapStateAfterReorder({
    oldKeyByIndex: oldPathByIndex,
    newIndexByKey,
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
  updateSelection({ animatePreview: false, scrollThumb: scrollSelected, focusMap: false });
  updateStripButtons();
}

function applyFilmstripSortChange(nextSortBy, nextSortOrder) {
  if (busy.save || (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive())) return;
  const sortBy = ['takenAt', 'name', 'hasGps'].includes(nextSortBy) ? nextSortBy : filmstripSort.sortBy;
  const sortOrder = nextSortOrder === 'desc' ? 'desc' : 'asc';
  filmstripSort.sortBy = sortBy;
  filmstripSort.sortOrder = sortOrder;
  syncFilmstripSortUI();
  api?.saveFilmstripSort?.({ sortBy, sortOrder }).catch(() => {});

  if (folderProgressiveLoading) {
    showToast('已更新排序规则，照片载入完成后将自动排序', 'info', 2400);
    return;
  }
  if (state.photos.length > 1) {
    sortPhotosInPlace({ scrollSelected: true });
  }
}

/* --------------------------------------------------------------------------
   胶片条高度拖动调整
   占位空间使用 CSS aspect-ratio: 5 / 4 且高度 100%，随胶片条高度自动缩放。
   -------------------------------------------------------------------------- */

function getFilmstripMaxHeight() {
  return Math.max(FILMSTRIP_MIN_HEIGHT, Math.min(FILMSTRIP_MAX_HEIGHT, window.innerHeight - 280));
}

function applyFilmstripHeight(height) {
  const max = getFilmstripMaxHeight();
  const clamped = Math.round(Math.min(max, Math.max(FILMSTRIP_MIN_HEIGHT, height)));
  state.filmstripHeight = clamped;
  document.documentElement.style.setProperty('--filmstrip-height', `${clamped}px`);
  els.filmstripResizer.setAttribute('aria-valuenow', String(clamped));
  els.filmstripResizer.setAttribute('aria-valuemax', String(max));
  scheduleVirtualFilmstripRender();
  scheduleSaveLayoutState();
}

function startFilmstripResize(event) {
  if (state.layoutLocked) return;
  if (event.button !== 0 && event.pointerType !== 'touch') return;
  event.preventDefault();

  const startY = event.clientY;
  const startHeight = els.filmstrip.getBoundingClientRect().height;
  const resizer = els.filmstripResizer;

  document.body.classList.add('is-resizing-filmstrip');
  resizer.classList.add('is-dragging');

  try {
    resizer.setPointerCapture(event.pointerId);
  } catch {
    // 忽略不支持指针捕获的环境。
  }

  const handleMove = (moveEvent) => {
    if (state.layoutLocked) return;
    // 向上拖动（clientY 变小）增加高度，向下拖动减小高度。
    applyFilmstripHeight(startHeight + (startY - moveEvent.clientY));
  };

  const handleEnd = (endEvent) => {
    document.body.classList.remove('is-resizing-filmstrip');
    resizer.classList.remove('is-dragging');
    window.removeEventListener('pointermove', handleMove);
    window.removeEventListener('pointerup', handleEnd);
    window.removeEventListener('pointercancel', handleEnd);
    flushLayoutState();
    try {
      if (endEvent && resizer.hasPointerCapture(endEvent.pointerId)) {
        resizer.releasePointerCapture(endEvent.pointerId);
      }
    } catch {
      // 忽略释放捕获失败。
    }
  };

  window.addEventListener('pointermove', handleMove);
  window.addEventListener('pointerup', handleEnd);
  window.addEventListener('pointercancel', handleEnd);
}
