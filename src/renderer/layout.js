'use strict';

/* --------------------------------------------------------------------------
   主体分隔条：左侧区域宽度 / 图片预览与 EXIF 区域高度
   -------------------------------------------------------------------------- */

function getWorkspaceMetrics() {
  const rect = els.workspace.getBoundingClientRect();
  const style = getComputedStyle(els.workspace);
  const paddingX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const contentWidth = Math.max(0, rect.width - paddingX);
  const splitter = els.leftWidthResizer.getBoundingClientRect().width || 12;
  const available = Math.max(0, contentWidth - splitter);
  return { contentWidth, available };
}

function getLeftColumnMetrics() {
  const rect = els.leftColumn.getBoundingClientRect();
  const splitter = els.leftHeightResizer.getBoundingClientRect().height || 12;
  return { available: Math.max(0, rect.height - splitter) };
}

function getLeftWidthBounds(contentWidth) {
  const maxPx = contentWidth * LEFT_RATIO_MAX;
  const minPx = Math.min(Math.max(260, contentWidth * LEFT_RATIO_MIN), maxPx);
  return { minPx, maxPx };
}

function applyLeftRatio(ratio) {
  const { contentWidth, available } = getWorkspaceMetrics();
  if (contentWidth <= 0 || available <= 0) return;

  const { minPx, maxPx } = getLeftWidthBounds(contentWidth);
  const clampedPx = Math.min(maxPx, Math.max(minPx, available * ratio));
  const clampedRatio = clampedPx / available;

  state.leftRatio = clampedRatio;
  els.workspace.style.setProperty('--left-fr', `${clampedRatio * 100}fr`);
  els.workspace.style.setProperty('--right-fr', `${(1 - clampedRatio) * 100}fr`);
  els.leftWidthResizer.setAttribute('aria-valuenow', String(Math.round((clampedPx / contentWidth) * 100)));
  scheduleSaveLayoutState();
}

function getPreviewMinPx(available) {
  const minPx = Math.min(160, Math.max(90, available * 0.22));
  return Math.min(minPx, available / 2);
}

function applyPreviewRatio(ratio) {
  const { available } = getLeftColumnMetrics();
  if (available <= 0) return;

  const limit = getPreviewMinPx(available);
  const clampedPx = Math.min(available - limit, Math.max(limit, available * ratio));
  const clampedRatio = clampedPx / available;

  state.previewRatio = clampedRatio;
  els.leftColumn.style.setProperty('--preview-fr', `${clampedRatio * 100}fr`);
  els.leftColumn.style.setProperty('--exif-fr', `${(1 - clampedRatio) * 100}fr`);
  els.leftHeightResizer.setAttribute('aria-valuenow', String(Math.round(clampedRatio * 100)));
  scheduleSaveLayoutState();
}

function startSplitterDrag(event, { cursorClass, onMove }) {
  if (state.layoutLocked) return;
  if (event.button !== 0 && event.pointerType !== 'touch') return;
  event.preventDefault();

  const target = event.currentTarget;
  document.body.classList.add(cursorClass);
  target.classList.add('is-dragging');

  try {
    target.setPointerCapture(event.pointerId);
  } catch {
    // 忽略不支持指针捕获的环境。
  }

  const handleMove = (moveEvent) => {
    if (state.layoutLocked) return;
    onMove(moveEvent);
  };
  const handleEnd = (endEvent) => {
    document.body.classList.remove(cursorClass);
    target.classList.remove('is-dragging');
    window.removeEventListener('pointermove', handleMove);
    window.removeEventListener('pointerup', handleEnd);
    window.removeEventListener('pointercancel', handleEnd);
    flushLayoutState();
    try {
      if (endEvent && target.hasPointerCapture(endEvent.pointerId)) {
        target.releasePointerCapture(endEvent.pointerId);
      }
    } catch {
      // 忽略释放捕获失败。
    }
  };

  window.addEventListener('pointermove', handleMove);
  window.addEventListener('pointerup', handleEnd);
  window.addEventListener('pointercancel', handleEnd);
}

/** 左右拖动：调整左侧区域宽度（最大 40%）。 */
function startLeftWidthResize(event) {
  const startX = event.clientX;
  const startLeftPx = els.leftColumn.getBoundingClientRect().width;

  startSplitterDrag(event, {
    cursorClass: 'is-resizing-columns',
    onMove: (moveEvent) => {
      const { contentWidth, available } = getWorkspaceMetrics();
      if (available <= 0) return;
      const { minPx, maxPx } = getLeftWidthBounds(contentWidth);
      const nextPx = startLeftPx + (moveEvent.clientX - startX);
      const clampedPx = Math.min(maxPx, Math.max(minPx, nextPx));
      applyLeftRatio(clampedPx / available);
    },
  });
}

/** 上下拖动：调整图片预览区与 EXIF 区的高度比例。 */
function startLeftHeightResize(event) {
  const startY = event.clientY;
  const startPreviewPx = els.previewPanel.getBoundingClientRect().height;

  startSplitterDrag(event, {
    cursorClass: 'is-resizing-rows',
    onMove: (moveEvent) => {
      const { available } = getLeftColumnMetrics();
      if (available <= 0) return;
      const limit = getPreviewMinPx(available);
      const nextPx = startPreviewPx + (moveEvent.clientY - startY);
      const clampedPx = Math.min(available - limit, Math.max(limit, nextPx));
      applyPreviewRatio(clampedPx / available);
    },
  });
}

/** 左右拖动：调整 EXIF 信息框中项目名与数据值的列宽比例（锁定窗口比例时禁用）。 */
function applyExifLabelRatio(ratio) {
  const num = Number(ratio);
  const clamped = Number.isFinite(num)
    ? Math.min(EXIF_LABEL_RATIO_MAX, Math.max(EXIF_LABEL_RATIO_MIN, num))
    : EXIF_LABEL_RATIO_DEFAULT;
  state.exifLabelRatio = clamped;
  const pct = `${(clamped * 100).toFixed(2)}%`;
  const restPct = `${((1 - clamped) * 100).toFixed(2)}%`;
  if (els.exifBody) {
    els.exifBody.style.setProperty('--exif-label-ratio', pct);
  }
  if (els.exifColLabel) els.exifColLabel.style.width = pct;
  if (els.exifColValue) els.exifColValue.style.width = restPct;
  scheduleSaveLayoutState();
}

function startExifColResize(event) {
  if (state.layoutLocked || !els.exifBody) return;
  const startX = event.clientX;
  const bodyRect = els.exifBody.getBoundingClientRect();
  if (bodyRect.width <= 0) return;
  const startPx = (state.exifLabelRatio || EXIF_LABEL_RATIO_DEFAULT) * bodyRect.width;

  startSplitterDrag(event, {
    cursorClass: 'is-resizing-columns',
    onMove: (moveEvent) => {
      const rect = els.exifBody.getBoundingClientRect();
      if (rect.width <= 0) return;
      const nextRatio = (startPx + (moveEvent.clientX - startX)) / rect.width;
      applyExifLabelRatio(nextRatio);
    },
  });
}

/* --------------------------------------------------------------------------
   视图菜单：锁定窗口比例
   -------------------------------------------------------------------------- */

function applyLayoutLock(locked) {
  state.layoutLocked = Boolean(locked);
  const isLocked = state.layoutLocked;
  document.body.classList.toggle('is-layout-locked', isLocked);

  [els.filmstripResizer, els.leftWidthResizer, els.leftHeightResizer, els.exifColResizer].forEach((handle) => {
    if (!handle) return;
    handle.setAttribute('aria-disabled', isLocked ? 'true' : 'false');
    handle.tabIndex = isLocked ? -1 : 0;
    if (isLocked) {
      handle.classList.remove('is-dragging');
      if (document.activeElement === handle) handle.blur();
    }
  });

  if (isLocked) {
    document.body.classList.remove('is-resizing-filmstrip', 'is-resizing-columns', 'is-resizing-rows');
  }
}

function setLayoutLocked(locked, { announce = false } = {}) {
  const next = Boolean(locked);
  if (state.layoutLocked === next) return;
  applyLayoutLock(next);
  if (announce) {
    showToast(
      next ? '已锁定窗口比例，无法拖动调整各区域大小' : '已解除窗口比例锁定，可拖动调整各区域大小',
      next ? 'info' : 'success',
      2200
    );
  }
}

function updateStripButtons() {
  if (filmstripExpanded) {
    els.stripPrevBtn.disabled = true;
    els.stripNextBtn.disabled = true;
    if (els.stripExpandBtn) els.stripExpandBtn.hidden = state.photos.length === 0;
    return;
  }
  const overflows = els.filmstripTrack.scrollWidth > els.filmstripTrack.clientWidth + 2;
  const maxScroll = Math.max(0, els.filmstripTrack.scrollWidth - els.filmstripTrack.clientWidth);
  els.stripPrevBtn.disabled = els.filmstripTrack.scrollLeft <= 1;
  els.stripNextBtn.disabled = els.filmstripTrack.scrollLeft >= maxScroll - 1;
  if (els.stripExpandBtn) {
    els.stripExpandBtn.hidden = state.photos.length === 0 || !overflows;
  }
}

let filmstripExpanded = false;
let previewExpanded = false;

function isPreviewExpanded() {
  return Boolean(previewExpanded);
}

function syncPreviewNavButtons() {
  const isEmpty = state.mode === 'empty' || state.photos.length === 0;
  if (els.previewExpandBtn) {
    els.previewExpandBtn.hidden = isEmpty;
    els.previewExpandBtn.disabled = isEmpty;
  }
  const inTrackPreview = typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive();
  const steppableCount = inTrackPreview
    ? trackMatchState?.participantOrderedIndices?.length || 0
    : state.photos.length;
  const disableNav = isEmpty || steppableCount <= 1;
  if (els.previewPrevBtn) els.previewPrevBtn.disabled = disableNav;
  if (els.previewNextBtn) els.previewNextBtn.disabled = disableNav;
}

function hasBlockingModalOverlayOpen() {
  return Boolean(
    (els.settingsOverlay && !els.settingsOverlay.hidden) ||
      (els.gpsInputOverlay && !els.gpsInputOverlay.hidden) ||
      (els.trackMatchOverlay && !els.trackMatchOverlay.hidden) ||
      (els.saveProgress && !els.saveProgress.hidden) ||
      (els.loadingOverlay && !els.loadingOverlay.hidden)
  );
}

function setPreviewExpanded(expanded) {
  let next = Boolean(expanded) && state.mode !== 'empty' && state.photos.length > 0;
  if (next && (busy.open || busy.save || hasBlockingModalOverlayOpen())) {
    return;
  }
  if (previewExpanded === next) {
    syncPreviewNavButtons();
    return;
  }

  if (next) {
    if (filmstripExpanded) setFilmstripExpanded(false);
    if (typeof hideMapContextMenu === 'function') hideMapContextMenu();
    if (typeof hideFilmstripContextMenu === 'function') hideFilmstripContextMenu();
    if (typeof hideExplorerContextMenu === 'function') hideExplorerContextMenu();
    if (typeof hideSearchDropdown === 'function') hideSearchDropdown();
    if (typeof hideFilmstripHoverTip === 'function') hideFilmstripHoverTip();
    if (els.stripFailPopover) els.stripFailPopover.hidden = true;
    if (document.activeElement && !els.previewPanel?.contains(document.activeElement)) {
      document.activeElement.blur?.();
    }
  }

  previewExpanded = next;
  document.body.classList.toggle('is-preview-expanded', next);
  els.previewPanel?.classList.toggle('is-expanded', next);
  if (els.previewPanelPlaceholder) els.previewPanelPlaceholder.hidden = !next;
  if (els.previewBackdrop) els.previewBackdrop.hidden = !next;
  if (els.previewExpandBtn) {
    els.previewExpandBtn.classList.toggle('is-active', next);
    els.previewExpandBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    els.previewExpandBtn.setAttribute('aria-label', next ? '复原图片预览窗口' : '放大图片预览窗口');
    els.previewExpandBtn.title = next
      ? '复原为普通显示（Esc / 双击图片 / 点击外部）'
      : '放大显示图片预览（也可双击图片放大）';
  }
  if (els.previewExpandText) els.previewExpandText.textContent = next ? '复原' : '放大';
  if (els.previewExpandIcon) {
    els.previewExpandIcon.setAttribute('href', next ? '#i-shrink' : '#i-expand');
  }
  syncPreviewNavButtons();
  if (typeof syncHistoryState === 'function') syncHistoryState();
}

function togglePreviewExpanded() {
  setPreviewExpanded(!previewExpanded);
}

function setFilmstripExpanded(expanded) {
  if (expanded && typeof isPreviewExpanded === 'function' && isPreviewExpanded()) {
    return;
  }
  if (expanded && typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
    return;
  }
  const next = Boolean(expanded) && state.photos.length > 0;
  if (filmstripExpanded === next) return;
  if (typeof hideFilmstripHoverTip === 'function') hideFilmstripHoverTip();
  if (next && els.filmstrip) {
    // 展开前记录当前胶片条缩略图的实际尺寸，确保虚拟网格与收起时占位大小一致。
    const metrics = getVirtualThumbMetrics();
    virtualGridItemW = metrics.itemW;
    virtualGridItemH = metrics.itemH;
    els.filmstrip.style.setProperty('--thumb-grid-w', `${metrics.itemW}px`);
    els.filmstrip.style.setProperty('--thumb-grid-h', `${metrics.itemH}px`);
  }
  filmstripExpanded = next;
  els.filmstrip?.classList.toggle('is-expanded', next);
  if (els.filmstripBackdrop) els.filmstripBackdrop.hidden = !next;
  if (els.stripExpandBtn) {
    els.stripExpandBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    els.stripExpandBtn.setAttribute('aria-label', next ? '收回胶片条网格' : '展开胶片条网格');
    els.stripExpandBtn.title = next ? '收回胶片条' : '展开网格视图';
  }
  if (els.stripExpandIcon) {
    els.stripExpandIcon.setAttribute('href', next ? '#i-tri-down' : '#i-tri-up');
  }
  renderVirtualFilmstrip({ forceUpdate: true });
  if (next) {
    scrollToThumbIndex(state.selectedIndex, { behavior: 'auto', align: 'center' });
  } else {
    const selected = Array.from(state.selectedIndices).filter((i) => i >= 0 && i < state.photos.length);
    if (selected.length > 0) {
      const firstIndex = Math.min(...selected);
      window.requestAnimationFrame(() => {
        scrollToThumbIndex(firstIndex, {
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          align: 'center',
        });
      });
    }
  }
}

function scrollFilmstrip(direction) {
  const distance = Math.max(260, Math.round(els.filmstripTrack.clientWidth * 0.6));
  els.filmstripTrack.scrollBy({
    left: direction * distance,
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
}

function scrollActiveThumb() {
  scrollToThumbIndex(state.selectedIndex, {
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    align: 'center',
  });
}
