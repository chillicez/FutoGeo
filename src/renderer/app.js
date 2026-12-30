'use strict';

/* --------------------------------------------------------------------------
   事件绑定与初始化
   -------------------------------------------------------------------------- */

function bindEvents() {
  els.openFolderBtn.addEventListener('click', handleOpenFolder);
  els.saveGpsBtn.addEventListener('click', handleSaveGps);
  const requestCloseSettings = () => { void closeSettings(); };
  els.settingsClose?.addEventListener('click', requestCloseSettings);
  els.settingsCancel?.addEventListener('click', requestCloseSettings);
  els.settingsSave?.addEventListener('click', () => { void saveSettings(); });
  els.settingsResetTab?.addEventListener('click', () => { void resetCurrentSettingsTab(); });
  els.settingsTabGeneral?.addEventListener('click', () => switchSettingsTab('general'));
  els.settingsTabMap?.addEventListener('click', () => switchSettingsTab('map'));
  els.settingsPaneMap?.addEventListener('input', () => captureSettingsTab('map'));
  els.settingsPaneMap?.addEventListener('change', () => captureSettingsTab('map'));
  els.settingsPaneGeneral?.addEventListener('input', () => captureSettingsTab('general'));
  els.settingsPaneGeneral?.addEventListener('change', () => captureSettingsTab('general'));
  els.setAutoSwitchRegion?.addEventListener('change', updateRegionProviderFields);
  els.chooseFolderBtn?.addEventListener('click', () => { void chooseDefaultFolder(); });
  els.chooseCacheDirBtn?.addEventListener('click', () => { void chooseCacheDirectory(); });
  els.clearCacheBtn?.addEventListener('click', () => { void clearPreviewCache(); });
  els.exifToolDownloadLink?.addEventListener('click', openExifToolDownload);
  els.setTiandituToken?.addEventListener('input', () => {
    tiandituVerifiedDraft = false;
  });
  els.testTiandituBtn?.addEventListener('click', testTiandituConnection);
  els.settingsOverlay?.addEventListener('click', (event) => {
    if (event.target === els.settingsOverlay) requestCloseSettings();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && els.settingsOverlay && !els.settingsOverlay.hidden) {
      event.preventDefault();
      event.stopImmediatePropagation();
      requestCloseSettings();
    }
  });
  els.previewPrevBtn.addEventListener('click', () => stepPhoto(-1));
  els.previewNextBtn.addEventListener('click', () => stepPhoto(1));
  els.previewPrevBtn.addEventListener('dblclick', (event) => event.stopPropagation());
  els.previewNextBtn.addEventListener('dblclick', (event) => event.stopPropagation());
  els.previewExpandBtn?.addEventListener('click', () => togglePreviewExpanded());
  els.previewStage?.addEventListener('dblclick', (event) => {
    if (state.mode === 'empty' || state.photos.length === 0) return;
    if (event.target instanceof Element && event.target.closest('.preview-nav')) return;
    event.preventDefault();
    togglePreviewExpanded();
  });
  els.previewPanel?.addEventListener('contextmenu', (event) => {
    if (typeof isPreviewExpanded === 'function' && isPreviewExpanded()) {
      event.preventDefault();
    }
  });
  els.previewBackdrop?.addEventListener('click', () => setPreviewExpanded(false));
  els.previewBackdrop?.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    setPreviewExpanded(false);
  });
  els.previewBackdrop?.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
    },
    { passive: false }
  );

  // 预览图加载失败时退回占位图。
  els.previewImage.addEventListener('error', () => {
    if (els.previewImage.dataset.fallback === '1') return;
    if (!els.previewImage.getAttribute('src')) return;
    els.previewImage.dataset.fallback = '1';
    els.previewImage.src = FALLBACK_PREVIEW;
  });

  els.stripPrevBtn.addEventListener('click', () => scrollFilmstrip(-1));
  els.stripNextBtn.addEventListener('click', () => scrollFilmstrip(1));
  els.stripExpandBtn?.addEventListener('click', () => setFilmstripExpanded(!filmstripExpanded));
  els.stripFailBadge?.addEventListener('click', (event) => {
    event.stopPropagation();
    if (els.stripFailPopover) els.stripFailPopover.hidden = !els.stripFailPopover.hidden;
  });
  els.stripFailClose?.addEventListener('click', () => {
    if (els.stripFailPopover) els.stripFailPopover.hidden = true;
  });
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (els.stripFailPopover && !els.stripFailPopover.hidden && !els.stripFailWrap?.contains(event.target)) {
        els.stripFailPopover.hidden = true;
      }
    },
    true
  );
  els.filmstripBackdrop?.addEventListener('click', () => setFilmstripExpanded(false));
  els.filmstripTrack.addEventListener('scroll', scheduleVirtualFilmstripRender, { passive: true });
  if (typeof bindFilmstripHoverTipEvents === 'function') bindFilmstripHoverTipEvents();

  // 左侧区域宽度分隔条：左右拖动（最大 40%），双击恢复 30%；键盘 ← / → 微调，Home 复位。
  els.leftWidthResizer.addEventListener('pointerdown', startLeftWidthResize);
  els.leftWidthResizer.addEventListener('dblclick', () => {
    if (!state.layoutLocked) applyLeftRatio(LEFT_RATIO_DEFAULT);
  });
  els.leftWidthResizer.addEventListener('keydown', (event) => {
    if (state.layoutLocked) return;
    let nextRatio = null;
    if (event.key === 'ArrowLeft') nextRatio = state.leftRatio - 0.02;
    else if (event.key === 'ArrowRight') nextRatio = state.leftRatio + 0.02;
    else if (event.key === 'Home') nextRatio = LEFT_RATIO_DEFAULT;
    if (nextRatio === null) return;
    event.preventDefault();
    event.stopPropagation();
    applyLeftRatio(nextRatio);
  });

  // 预览 / EXIF 高度分隔条：上下拖动，双击恢复均分；键盘 ↑ / ↓ 微调，Home 复位。
  els.leftHeightResizer.addEventListener('pointerdown', startLeftHeightResize);
  els.leftHeightResizer.addEventListener('dblclick', () => {
    if (!state.layoutLocked) applyPreviewRatio(PREVIEW_RATIO_DEFAULT);
  });
  els.exifColResizer?.addEventListener('pointerdown', startExifColResize);
  els.exifColResizer?.addEventListener('dblclick', () => {
    if (!state.layoutLocked) applyExifLabelRatio(EXIF_LABEL_RATIO_DEFAULT);
  });
  els.leftHeightResizer.addEventListener('keydown', (event) => {
    if (state.layoutLocked) return;
    let nextRatio = null;
    if (event.key === 'ArrowUp') nextRatio = state.previewRatio - 0.03;
    else if (event.key === 'ArrowDown') nextRatio = state.previewRatio + 0.03;
    else if (event.key === 'Home') nextRatio = PREVIEW_RATIO_DEFAULT;
    if (nextRatio === null) return;
    event.preventDefault();
    event.stopPropagation();
    applyPreviewRatio(nextRatio);
  });

  // 胶片条顶部拖动条：上下拖动调整高度，双击恢复默认；键盘 ↑ / ↓ 微调，Home 复位。
  els.stripCancelLoadBtn?.addEventListener('click', () => {
    if (!folderProgressiveLoading || !folderLoadSessionId) return;
    void api?.cancelFolderLoad?.(folderLoadSessionId);
  });

  els.filmstripResizer.addEventListener('pointerdown', startFilmstripResize);
  els.filmstripResizer.addEventListener('dblclick', () => {
    if (!state.layoutLocked) applyFilmstripHeight(FILMSTRIP_DEFAULT_HEIGHT);
  });
  els.filmstripResizer.addEventListener('keydown', (event) => {
    if (state.layoutLocked) return;
    let nextHeight = null;
    if (event.key === 'ArrowUp') nextHeight = state.filmstripHeight + FILMSTRIP_RESIZE_STEP;
    else if (event.key === 'ArrowDown') nextHeight = state.filmstripHeight - FILMSTRIP_RESIZE_STEP;
    else if (event.key === 'Home') nextHeight = FILMSTRIP_DEFAULT_HEIGHT;
    if (nextHeight === null) return;
    event.preventDefault();
    event.stopPropagation();
    applyFilmstripHeight(nextHeight);
  });

  // 鼠标滚轮 / 触控板在胶片条任意位置都转换为横向滚动。
  // 不使用 CSS scroll-snap，避免小幅滚动被吸附回原位而出现“滚不动”的现象。
  const filmstripEl = els.filmstripTrack.closest('.filmstrip') || els.filmstripTrack;
  filmstripEl.addEventListener(
    'wheel',
    (event) => {
      if (filmstripExpanded) return;
      const track = els.filmstripTrack;
      const maxScroll = track.scrollWidth - track.clientWidth;
      if (maxScroll <= 0) return;

      // 纵向滚轮与横向触控板手势都用于横向浏览。
      const rawDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      if (rawDelta === 0) return;

      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? track.clientWidth : 1;
      const delta = rawDelta * unit;

      event.preventDefault();
      track.scrollLeft = Math.min(maxScroll, Math.max(0, track.scrollLeft + delta));
    },
    { passive: false }
  );

  els.zoomInBtn.addEventListener('click', () => {
    userFocusedMap = true;
    startupInitialFocusPending = false;
    map?.zoomIn();
  });
  els.zoomOutBtn.addEventListener('click', () => {
    userFocusedMap = true;
    startupInitialFocusPending = false;
    map?.zoomOut();
  });
  els.zoomResetBtn.addEventListener('click', resetMapView);

  els.layerStreetBtn.addEventListener('click', () => setMapLayer('street'));
  els.layerSatelliteBtn.addEventListener('click', () => setMapLayer('satellite'));
  els.mapProviderSelect.addEventListener('change', () => {
    userFocusedMap = true;
    startupInitialFocusPending = false;
    applyProvider(els.mapProviderSelect.value, mapLayerType);
  });
  els.mapLockZoomCheck?.addEventListener('change', () => {
    mapLockZoom = Boolean(els.mapLockZoomCheck.checked);
  });
  els.mapLockProviderCheck?.addEventListener('change', () => {
    setMapLockProvider(Boolean(els.mapLockProviderCheck.checked));
    scheduleSaveMapState(0);
  });
  els.mapCoordChip?.addEventListener('click', () => {
    if (!map || !hasValidGps(headerTargetGps)) return;
    userFocusedMap = true;
    const latlng = toProviderLatLng(mapProvider, headerTargetGps.latitude, headerTargetGps.longitude);
    const zoom = mapLockZoom ? map.getZoom() : resolveDefaultZoom(mapProvider, headerTargetGps.latitude);
    if (prefersReducedMotion()) map.setView(latlng, zoom, { animate: false });
    else map.flyTo(latlng, zoom, { duration: 0.65 });
  });
  els.searchCoordFocus?.addEventListener('click', () => {
    if (!map || !hasValidGps(searchResultGps)) return;
    userFocusedMap = true;
    const latlng = toProviderLatLng(mapProvider, searchResultGps.latitude, searchResultGps.longitude);
    const zoom = mapLockZoom ? map.getZoom() : resolveDefaultZoom(mapProvider, searchResultGps.latitude);
    if (prefersReducedMotion()) map.setView(latlng, zoom, { animate: false });
    else map.flyTo(latlng, zoom, { duration: 0.65 });
  });
  els.searchCoordClose?.addEventListener('click', () => {
    if (searchMarker) {
      searchMarker.remove();
      searchMarker = null;
    }
    searchResultGps = null;
    if (els.searchCoordChip) els.searchCoordChip.hidden = true;
  });

  loadSearchHistory();
  els.mapSearchInput?.addEventListener('focus', () => showSearchHistoryDropdown());
  els.mapSearchInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void performMapSearch();
    } else if (event.key === 'Escape') {
      hideSearchDropdown();
      els.mapSearchInput.blur();
    }
  });
  els.mapSearchBtn?.addEventListener('click', () => {
    void performMapSearch();
  });
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (els.mapSearchBox && !els.mapSearchBox.contains(event.target)) {
        hideSearchDropdown();
      }
    },
    true
  );

  // 胶片条右键菜单：复制 / 粘贴 / 取消复制 / 清除 GPS。
  els.filmstripTrack.addEventListener('contextmenu', (event) => {
    const thumb = event.target.closest('.thumb');
    if (!thumb || state.photos.length === 0) return;
    event.preventDefault();
    if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) return;
    const index = Number(thumb.dataset.index);
    if (Number.isInteger(index) && !state.selectedIndices.has(index)) {
      selectPhoto(index, { scrollThumb: false, animatePreview: true });
    }
    showFilmstripContextMenu(event.clientX, event.clientY);
  });
  els.filmCtxCopyGps?.addEventListener('click', copySelectedGps);
  els.filmCtxPasteGps?.addEventListener('click', pasteGpsToSelected);
  els.filmCtxCancelCopyGps?.addEventListener('click', cancelCopiedGps);
  els.copiedGpsClose?.addEventListener('click', cancelCopiedGps);
  els.filmCtxImportTrack?.addEventListener('click', () => {
    hideFilmstripContextMenu();
    void handleImportTrackForSelection();
  });
  els.filmCtxConvertGcjToWgs?.addEventListener('click', () => {
    void convertSelectedGcjToWgs();
  });

  els.trackMatchClose?.addEventListener('click', closeTrackMatchDialog);
  els.trackMatchCancel?.addEventListener('click', closeTrackMatchDialog);
  els.trackMatchMapPreviewBtn?.addEventListener('click', enterTrackMapPreview);
  els.trackMatchApply?.addEventListener('click', confirmApplyTrackMatch);
  els.trackPreviewBackBtn?.addEventListener('click', returnFromTrackMapPreviewToDialog);
  els.trackPreviewApplyBtn?.addEventListener('click', confirmApplyTrackMatch);
  els.trackMatchOverlay?.addEventListener('click', (event) => {
    if (event.target === els.trackMatchOverlay) closeTrackMatchDialog();
  });
  els.trackPhotoTzSelect?.addEventListener('change', recomputeAndRenderTrackMatch);
  els.trackFileTzSelect?.addEventListener('change', recomputeAndRenderTrackMatch);
  els.trackClockShiftMin?.addEventListener('input', () => scheduleRecomputeTrackMatch(240));
  els.trackClockShiftSec?.addEventListener('input', () => scheduleRecomputeTrackMatch(240));
  els.trackClockShiftReset?.addEventListener('click', () => {
    if (els.trackClockShiftMin) els.trackClockShiftMin.value = '0';
    if (els.trackClockShiftSec) els.trackClockShiftSec.value = '0';
    recomputeAndRenderTrackMatch();
  });

  els.stripSortBy?.addEventListener('change', () => {
    applyFilmstripSortChange(els.stripSortBy.value, filmstripSort.sortOrder);
  });
  els.stripSortOrderBtn?.addEventListener('click', () => {
    const nextOrder = filmstripSort.sortOrder === 'desc' ? 'asc' : 'desc';
    applyFilmstripSortChange(filmstripSort.sortBy, nextOrder);
  });

  // 左下角 EXIF 参数 / 资源管理器标签切换与右键菜单（完全由用户手动控制并记忆选择）。
  els.exifTabExif?.addEventListener('click', () => setLeftBottomTab('exif', { persist: true }));
  els.exifTabExplorer?.addEventListener('click', () => setLeftBottomTab('explorer', { persist: true }));
  els.explorerRefreshRootsBtn?.addEventListener('click', () => {
    void ensureExplorerRootsLoaded({ force: true });
  });
  els.explorerContextMenu?.addEventListener('contextmenu', (event) => event.preventDefault());
  els.explorerCtxOpen?.addEventListener('click', () => {
    const targetNode = explorerState.contextNode;
    hideExplorerContextMenu();
    if (targetNode) void openFolderFromExplorer(targetNode);
  });
  els.explorerCtxRefresh?.addEventListener('click', () => {
    hideExplorerContextMenu();
    void handleRefreshFolder();
  });
  els.filmCtxInputGps?.addEventListener('click', openGpsInputDialog);
  els.filmCtxReloadGps?.addEventListener('click', () => { void reloadSelectedGps(); });
  els.filmCtxClearGps?.addEventListener('click', () => { void clearSelectedGps(); });
  els.gpsInputClose?.addEventListener('click', closeGpsInputDialog);
  els.gpsInputCancel?.addEventListener('click', closeGpsInputDialog);
  els.gpsInputConfirm?.addEventListener('click', confirmGpsInputDialog);
  els.gpsInputOverlay?.addEventListener('click', (event) => {
    if (event.target === els.gpsInputOverlay) closeGpsInputDialog();
  });
  [els.gpsInputLat, els.gpsInputLng, els.gpsInputAlt].forEach((input) => {
    input?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        confirmGpsInputDialog();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeGpsInputDialog();
      }
    });
  });
  els.filmstripContextMenu?.addEventListener('contextmenu', (event) => event.preventDefault());

  // 地图右键菜单：点击菜单项将坐标临时赋值给选中照片；点击菜单外区域或窗口失焦时收起。
  els.mapContextAssign.addEventListener('click', assignGpsToSelected);
  els.mapContextMenu.addEventListener('contextmenu', (event) => event.preventDefault());
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (els.mapContextMenu && !els.mapContextMenu.hidden && !els.mapContextMenu.contains(event.target)) {
        hideMapContextMenu();
      }
      if (els.filmstripContextMenu && !els.filmstripContextMenu.hidden && !els.filmstripContextMenu.contains(event.target)) {
        hideFilmstripContextMenu();
      }
      if (els.explorerContextMenu && !els.explorerContextMenu.hidden && !els.explorerContextMenu.contains(event.target)) {
        hideExplorerContextMenu();
      }
    },
    true
  );
  window.addEventListener('blur', () => {
    hideMapContextMenu();
    hideFilmstripContextMenu();
    hideExplorerContextMenu();
    if (typeof hideFilmstripHoverTip === 'function') hideFilmstripHoverTip();
  });

  window.addEventListener('resize', () => {
    // 窗口尺寸变化后重新限制各区域比例在可用范围内（不把窗口缩放导致的临时夹取写回设置）。
    suppressLayoutPersist = true;
    applyFilmstripHeight(state.filmstripHeight);
    applyLeftRatio(state.leftRatio);
    applyPreviewRatio(state.previewRatio);
    suppressLayoutPersist = false;
    hideMapContextMenu();
    hideFilmstripContextMenu();
    hideExplorerContextMenu();
    if (typeof hideFilmstripHoverTip === 'function') hideFilmstripHoverTip();
    scheduleVirtualFilmstripRender();
  });

  // 键盘：左右切换照片，Home / End 跳转首尾，Ctrl/Cmd + O / S 对应菜单动作，Ctrl/Cmd + Z / Shift+Z 撤销重做。
  window.addEventListener('keydown', (event) => {
    // 图片预览放大模式：仅允许左右方向键前后翻页与 Esc 复原，其余所有快捷键一律冻结
    if (typeof isPreviewExpanded === 'function' && isPreviewExpanded()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPreviewExpanded(false);
        return;
      }
      if (!event.altKey && !event.ctrlKey && !event.metaKey) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          stepPhoto(-1);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          stepPhoto(1);
          return;
        }
      }
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.key === 'Delete' ||
        event.key === 'Home' ||
        event.key === 'End' ||
        event.key === 'F5'
      ) {
        event.preventDefault();
      }
      return;
    }

    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
      return;
    }

    if (event.key === 'Escape' && els.explorerContextMenu && !els.explorerContextMenu.hidden) {
      event.preventDefault();
      hideExplorerContextMenu();
      return;
    }

    if (event.key === 'Escape' && els.filmstripContextMenu && !els.filmstripContextMenu.hidden) {
      event.preventDefault();
      hideFilmstripContextMenu();
      return;
    }

    if (event.key === 'Escape' && els.stripFailPopover && !els.stripFailPopover.hidden) {
      event.preventDefault();
      els.stripFailPopover.hidden = true;
      return;
    }

    if (event.key === 'Escape' && els.mapContextMenu && !els.mapContextMenu.hidden) {
      event.preventDefault();
      hideMapContextMenu();
      return;
    }

    if (event.key === 'Escape' && filmstripExpanded) {
      event.preventDefault();
      setFilmstripExpanded(false);
      return;
    }

    if (event.key === 'Escape' && els.trackMatchOverlay && !els.trackMatchOverlay.hidden) {
      event.preventDefault();
      closeTrackMatchDialog();
      return;
    }

    if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        returnFromTrackMapPreviewToDialog();
        return;
      }
      // 轨迹地图预览态下仅允许左右方向键在参与照片间切换，锁死编辑与打开/保存快捷键。
      if (!event.altKey && !event.ctrlKey && !event.metaKey && !els.leafletMap?.contains(document.activeElement)) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          stepPhotoInTrackMapPreview(-1);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          stepPhotoInTrackMapPreview(1);
        }
      }
      return;
    }

    if (event.key === 'Escape' && (!els.settingsOverlay || els.settingsOverlay.hidden) && (!els.gpsInputOverlay || els.gpsInputOverlay.hidden) && (!els.trackMatchOverlay || els.trackMatchOverlay.hidden) && state.selectedIndices.size > 0) {
      event.preventDefault();
      deselectAllPhotos();
      return;
    }

    if (event.key === 'Delete' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const caps = getSelectionGpsCapabilities();
      if (caps.canClear) {
        event.preventDefault();
        void clearSelectedGps();
      }
      return;
    }

    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redoGps();
        else undoGps();
      } else if (key === 'y') {
        event.preventDefault();
        redoGps();
      } else if (key === 'o') {
        event.preventDefault();
        handleOpenFolder();
      } else if (key === 's') {
        event.preventDefault();
        handleSaveGps();
      } else if (key === 'a') {
        event.preventDefault();
        selectAllPhotos();
      } else if (key === 'c') {
        const caps = getSelectionGpsCapabilities();
        if (caps.canCopy) {
          event.preventDefault();
          copySelectedGps();
        }
      } else if (key === 'v') {
        const caps = getSelectionGpsCapabilities();
        if (caps.canPaste) {
          event.preventDefault();
          pasteGpsToSelected();
        }
      }
      return;
    }

    if (event.altKey || event.ctrlKey || event.metaKey) return;

    // 地图获得焦点时，方向键与 Home / End 交给 Leaflet 平移地图。
    if (els.leafletMap?.contains(document.activeElement)) return;

    const focusInTrack = els.filmstripTrack.contains(document.activeElement);
    let handled = true;

    switch (event.key) {
      case 'ArrowLeft':
        stepPhoto(-1);
        break;
      case 'ArrowRight':
        stepPhoto(1);
        break;
      case 'Home':
        selectPhoto(0);
        break;
      case 'End':
        selectPhoto(state.photos.length - 1);
        break;
      default:
        handled = false;
    }

    if (handled) {
      event.preventDefault();
      if (focusInTrack) {
        getThumbElement(state.selectedIndex)?.focus({ preventScroll: true });
      }
    }
  });

  // 阻止把文件拖入窗口时触发页面跳转。
  ['dragover', 'drop'].forEach((type) => {
    window.addEventListener(type, (event) => event.preventDefault());
  });

  // 原生菜单事件。
  if (api) {
    const notInPreviewExpanded = () => !(typeof isPreviewExpanded === 'function' && isPreviewExpanded());
    const notInTrackPreview = () =>
      notInPreviewExpanded() && !(typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive());
    const unsubscribeSettings = api.onMenuSettings?.(() => { if (notInTrackPreview()) openSettings(); });
    const unsubscribeOpen = api.onMenuOpenFolder(() => { if (notInTrackPreview()) handleOpenFolder(); });
    const unsubscribeClose = api.onMenuCloseFolder?.(() => { if (notInTrackPreview()) handleCloseFolder(); });
    const unsubscribeRefresh = api.onMenuRefreshFolder?.(() => { if (notInTrackPreview()) handleRefreshFolder(); });
    const unsubscribeSave = api.onMenuSaveGps(() => { if (notInTrackPreview()) handleSaveGps(); });
    const unsubscribeLock = api.onMenuLockLayout?.((locked) => {
      if (notInPreviewExpanded()) setLayoutLocked(locked, { announce: true });
    });
    const unsubscribePreviewCollapse = api.onPreviewCollapse?.(() => {
      if (typeof setPreviewExpanded === 'function') setPreviewExpanded(false);
    });
    const unsubscribeUndo = api.onMenuUndo?.(() => { if (notInTrackPreview()) undoGps(); });
    const unsubscribeRedo = api.onMenuRedo?.(() => { if (notInTrackPreview()) redoGps(); });
    const unsubscribeCopyGps = api.onMenuCopyGps?.(() => { if (notInTrackPreview()) copySelectedGps(); });
    const unsubscribePasteGps = api.onMenuPasteGps?.(() => { if (notInTrackPreview()) pasteGpsToSelected(); });
    const unsubscribeCancelCopyGps = api.onMenuCancelCopyGps?.(() => { if (notInTrackPreview()) cancelCopiedGps(); });
    const unsubscribeInputGps = api.onMenuInputGps?.(() => { if (notInTrackPreview()) openGpsInputDialog(); });
    const unsubscribeImportTrack = api.onMenuImportTrack?.(() => { if (notInTrackPreview()) void handleImportTrackForSelection(); });
    const unsubscribeConvertGcjToWgs = api.onMenuConvertGcjToWgs?.(() => {
      if (notInTrackPreview()) void convertSelectedGcjToWgs();
    });
    const unsubscribeClearGps = api.onMenuClearGps?.(() => { if (notInTrackPreview()) void clearSelectedGps(); });
    const unsubscribeSaveProgress = api.onGpsSaveProgress?.((payload) => showSaveProgress(payload));
    const unsubscribeFolderLoad = api.onFolderLoadStart?.((payload) => showFolderLoading(payload));
    const unsubscribeFolderProgress = api.onFolderLoadProgress?.((payload) => updateFolderLoadingProgress(payload));
    const unsubscribeItemBatch = api.onFolderItemBatch?.((payload) => applyProgressiveItemBatch(payload));
    const unsubscribeItemFailed = api.onFolderItemFailed?.((payload) => applyProgressiveItemFailed(payload));
    const unsubscribeLoadComplete = api.onFolderLoadComplete?.((payload) => handleProgressiveLoadComplete(payload));
    els.saveProgressCancel?.addEventListener('click', () => {
      if (!busy.save || els.saveProgressCancel.disabled) return;
      els.saveProgressCancel.disabled = true;
      els.saveProgressCancel.textContent = '正在取消…';
      api.cancelSaveGps?.().catch(() => {});
    });
    window.addEventListener('beforeunload', () => {
      flushLayoutState();
      flushMapState();
      // 页面卸载后内存中的临时 GPS 赋值与轨迹预览状态随之消失，同步清除主进程标记。
      api.setGpsDirty?.(false);
      const resetEdit = api.setEditState?.({
        canUndo: false,
        canRedo: false,
        inTrackPreview: false,
        inPreviewExpanded: false,
        hasPendingTrackMatch: false,
      });
      if (resetEdit && typeof resetEdit.catch === 'function') resetEdit.catch(() => {});
      unsubscribeSettings?.();
      unsubscribeOpen?.();
      unsubscribeClose?.();
      unsubscribeRefresh?.();
      unsubscribeSave?.();
      unsubscribeLock?.();
      unsubscribePreviewCollapse?.();
      unsubscribeUndo?.();
      unsubscribeRedo?.();
      unsubscribeCopyGps?.();
      unsubscribePasteGps?.();
      unsubscribeCancelCopyGps?.();
      unsubscribeInputGps?.();
      unsubscribeImportTrack?.();
      unsubscribeConvertGcjToWgs?.();
      unsubscribeClearGps?.();
      unsubscribeSaveProgress?.();
      unsubscribeFolderLoad?.();
      unsubscribeFolderProgress?.();
      unsubscribeItemBatch?.();
      unsubscribeItemFailed?.();
      unsubscribeLoadComplete?.();
    });

    // 页面重新加载后同步主进程中的「锁定窗口比例」状态。
    api.getLayoutLocked?.()
      .then((locked) => applyLayoutLock(locked))
      .catch(() => {});
  }
}

function applyPlatformLabels() {
  const isMac = api?.platform === 'darwin' || /Mac/i.test(navigator.platform);
  if (!isMac) return;
  document.querySelectorAll('.btn-kbd').forEach((kbd) => {
    const key = kbd.dataset.shortcut;
    if (key) kbd.textContent = `⌘${key}`;
  });
}

async function init() {
  cacheElements();
  // 初始运行、尚未打开文件夹时，以「没有文件夹打开」的空状态启动。
  state.photos = [];
  state.albumName = '未打开文件夹';
  state.mode = 'empty';
  state.selectedIndex = 0;
  state.selectedIndices = new Set();
  state.selectionAnchor = 0;

  applyPlatformLabels();
  applyModeUI();

  // 读取地图服务设置：默认接口、可用源、纠偏与海拔查询都依赖它。
  try {
    mapServices = (await api?.getMapServices?.()) || DEFAULT_MAP_SERVICES;
  } catch {
    mapServices = DEFAULT_MAP_SERVICES;
  }
  updateSettingsBadge();
  syncMapSearchEngineUI();

  // 读取通用设置与配置路径信息。
  try {
    generalSettings = (await api?.getGeneralSettings?.()) || cloneSettings(DEFAULT_GENERAL_SETTINGS);
  } catch {
    generalSettings = cloneSettings(DEFAULT_GENERAL_SETTINGS);
  }
  try {
    configPaths = (await api?.getConfigPaths?.()) || configPaths;
  } catch {
    // 保留空路径，设置页会提示尚未加载。
  }
  fillGeneralSettingsForm(generalSettings);

  // 恢复上次保存的布局比例与锁定状态；没有记录时使用默认值。
  let savedLayout = null;
  try {
    savedLayout = await api?.getLayoutState?.();
  } catch {
    savedLayout = null;
  }
  const initialFilmstripHeight = Number.isFinite(savedLayout?.filmstripHeight)
    ? savedLayout.filmstripHeight
    : FILMSTRIP_DEFAULT_HEIGHT;
  const initialLeftRatio = Number.isFinite(savedLayout?.leftRatio) ? savedLayout.leftRatio : LEFT_RATIO_DEFAULT;
  const initialPreviewRatio = Number.isFinite(savedLayout?.previewRatio)
    ? savedLayout.previewRatio
    : PREVIEW_RATIO_DEFAULT;
  const initialExifLabelRatio = Number.isFinite(savedLayout?.exifLabelRatio)
    ? savedLayout.exifLabelRatio
    : EXIF_LABEL_RATIO_DEFAULT;

  applyFilmstripHeight(initialFilmstripHeight);
  applyLeftRatio(initialLeftRatio);
  applyPreviewRatio(initialPreviewRatio);
  applyExifLabelRatio(initialExifLabelRatio);
  applyLayoutLock(Boolean(savedLayout?.locked));
  layoutStateReady = true;

  // 恢复上次保存的胶片条排序偏好（默认按生成时间升序）。
  try {
    const savedSort = await api?.getFilmstripSort?.();
    if (savedSort && typeof savedSort === 'object') {
      if (['takenAt', 'name', 'hasGps'].includes(savedSort.sortBy)) {
        filmstripSort.sortBy = savedSort.sortBy;
      }
      filmstripSort.sortOrder = savedSort.sortOrder === 'desc' ? 'desc' : 'asc';
    }
  } catch {
    // 忽略读取失败，使用默认排序。
  }
  syncFilmstripSortUI();

  try {
    await initMap();
  } catch (error) {
    console.error('[FutoGeo] initMap failed:', error);
  }
  buildFilmstrip();
  updateSelection({ animatePreview: false, scrollThumb: false, focusMap: false });
  bindEvents();
  syncHistoryState();

  window.requestAnimationFrame(() => {
    map?.invalidateSize({ animate: false });
    updateStripButtons();
  });

  // 恢复用户上次选择的左下角标签页（EXIF 参数 / 资源管理器）。
  const initialLeftBottomTab = savedLayout?.leftBottomTab === 'explorer' ? 'explorer' : 'exif';
  setLeftBottomTab(initialLeftBottomTab);

  // 启动时检测 bin/ 下 ExifTool 版本（要求 13.x 及以上）；版本过旧时先弹窗提示更新或确认继续/退出。
  const exifToolOkForStartup = await ensureExifToolReady({ allowMissing: true });

  // 程序启动后尝试自动载入上次退出时的文件夹（初次运行或目录不存在则保持空状态）。
  if (exifToolOkForStartup && api?.loadLastFolder) {
    setBusy('open', true);
    try {
      const lastResult = await api.loadLastFolder();
      if (lastResult?.ok && Array.isArray(lastResult.images) && lastResult.images.length > 0) {
        setBusy('open', false);
        loadLocalFolder(lastResult, { isStartupAutoLoad: true });
      }
    } catch {
      // 忽略自动载入失败，保持空状态。
    } finally {
      hideFolderLoading();
      setBusy('open', false);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
