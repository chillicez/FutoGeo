'use strict';

/* --------------------------------------------------------------------------
   地图右键临时 GPS 赋值、撤销 / 重做
   -------------------------------------------------------------------------- */

const HISTORY_LIMIT = 60;
const history = { undoStack: [], redoStack: [] };
/** 已复制的 GPS 信息：{ latitude, longitude, altitude } | null。 */
let copiedGps = null;
/** 当前打开的右键菜单上下文：{ latitude, longitude, elevation, elevationFailed }。 */
let mapContext = null;
let mapContextToken = 0;

function formatContextCoords(latitude, longitude) {
  return `${formatCoord(latitude, 'N', 'S')}, ${formatCoord(longitude, 'E', 'W')}`;
}

function renderMapContextMeta() {
  if (!els.mapContextMeta) return;
  if (!mapContext) {
    els.mapContextMeta.textContent = '—';
    return;
  }
  const parts = [formatContextCoords(mapContext.latitude, mapContext.longitude)];
  if (Number.isFinite(mapContext.elevation)) {
    parts.push(`地面海拔 ${Number(mapContext.elevation).toFixed(1)} m`);
  } else if (mapContext.elevationFailed) {
    parts.push('海拔未知');
  } else {
    parts.push('海拔查询中…');
  }
  const count = state.selectedIndices.size;
  els.mapContextMeta.textContent = `${parts.join(' · ')}${count > 1 ? ` · 将写入 ${count} 张` : ''}`;
}

function hideMapContextMenu() {
  mapContextToken += 1;
  mapContext = null;
  if (els.mapContextMenu && !els.mapContextMenu.hidden) {
    els.mapContextMenu.hidden = true;
  }
}

function positionMapContextMenu(clientX, clientY) {
  const menu = els.mapContextMenu;
  menu.hidden = false;
  const margin = 8;
  const width = menu.offsetWidth || 248;
  const height = menu.offsetHeight || 64;
  const left = Math.min(Math.max(margin, clientX), Math.max(margin, window.innerWidth - width - margin));
  const top = Math.min(Math.max(margin, clientY), Math.max(margin, window.innerHeight - height - margin));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function handleMapContextMenu(event) {
  if (!map || !els.mapContextMenu) return;
  const original = event.originalEvent;
  original?.preventDefault?.();
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) return;
  if (state.photos.length === 0) return;

  const providerPoint = event.latlng || (original ? map.mouseEventToLatLng(original) : null);
  if (!providerPoint) return;
  // 统一换算为 WGS-84 坐标（高德 / 腾讯等 GCJ-02 接口会自动反算）。
  const canonical = fromProviderLatLng(mapProvider, providerPoint);
  const latitude = Math.round(canonical.latitude * 1e6) / 1e6;
  const longitude = Math.round(canonical.longitude * 1e6) / 1e6;

  let clientX;
  let clientY;
  if (original && Number.isFinite(original.clientX) && Number.isFinite(original.clientY)) {
    clientX = original.clientX;
    clientY = original.clientY;
  } else {
    const rect = els.mapViewport.getBoundingClientRect();
    clientX = rect.left + (event.containerPoint?.x ?? 0);
    clientY = rect.top + (event.containerPoint?.y ?? 0);
  }

  const token = ++mapContextToken;
  mapContext = { latitude, longitude, elevation: null, elevationFailed: false };
  renderMapContextMeta();
  positionMapContextMenu(clientX, clientY);
  els.mapContextAssign.focus({ preventScroll: true });

  if (api?.getElevation && mapServices?.elevation?.auto !== false) {
    api
      .getElevation(latitude, longitude)
      .then((result) => {
        if (token !== mapContextToken || !mapContext) return;
        if (result?.ok && Number.isFinite(result.elevation)) {
          mapContext.elevation = result.elevation;
        } else {
          mapContext.elevationFailed = true;
        }
        renderMapContextMeta();
      })
      .catch(() => {
        if (token !== mapContextToken || !mapContext) return;
        mapContext.elevationFailed = true;
        renderMapContextMeta();
      });
  } else {
    mapContext.elevationFailed = true;
    renderMapContextMeta();
  }
}

/** 将右键菜单对应的坐标（及地面海拔）临时赋值给胶片条中所有已选中的照片。 */
function assignGpsToSelected() {
  if (busy.save) {
    showToast('正在保存 GPS，请稍候', 'info', 1800);
    return;
  }
  if (!isSelectionAllReady()) {
    showToast('选中的照片仍在读取中，请稍候再赋值 GPS', 'warning', 2600);
    hideMapContextMenu();
    return;
  }
  if (!mapContext || state.photos.length === 0) return;
  const target = {
    latitude: mapContext.latitude,
    longitude: mapContext.longitude,
    altitude: Number.isFinite(mapContext.elevation) ? Number(mapContext.elevation) : null,
  };
  hideMapContextMenu();

  const indices = Array.from(state.selectedIndices)
    .filter((index) => index >= 0 && index < state.photos.length)
    .sort((a, b) => a - b);
  if (indices.length === 0) return;

  const items = [];
  indices.forEach((index) => {
    const photo = state.photos[index];
    const beforeTemp = hasValidGps(photo.tempGps) ? { ...photo.tempGps } : null;
    const same =
      beforeTemp &&
      beforeTemp.latitude === target.latitude &&
      beforeTemp.longitude === target.longitude &&
      (beforeTemp.altitude ?? null) === (target.altitude ?? null);
    if (same) return;
    items.push({ index, before: { tempGps: beforeTemp }, after: { tempGps: { ...target } } });
  });

  if (items.length === 0) {
    showToast('选中的照片已使用该坐标', 'info', 2400);
    return;
  }

  items.forEach((item) => {
    const photo = state.photos[item.index];
    if (photo) photo.tempGps = { ...item.after.tempGps };
  });
  pushHistoryEntry({ label: '将选中照片添加到该坐标', items });
  refreshAfterGpsChange();

  const altitudeText = Number.isFinite(target.altitude) ? `，地面海拔 ${target.altitude.toFixed(1)} m` : '';
  showToast(
    `已将 ${items.length} 张照片临时设为 ${formatContextCoords(target.latitude, target.longitude)}${altitudeText}（未写入照片）`,
    'success',
    3400
  );
}

function pushHistoryEntry(entry) {
  history.undoStack.push(entry);
  if (history.undoStack.length > HISTORY_LIMIT) history.undoStack.shift();
  history.redoStack = [];
  syncHistoryState();
}

function applyHistorySnapshot(entry, key) {
  entry.items.forEach((item) => {
    const photo = state.photos[item.index];
    if (!photo) return;
    const snapshot = item[key];
    photo.tempGps = snapshot?.tempGps ? { ...snapshot.tempGps } : null;
  });
}

function undoGps() {
  if (busy.save) return;
  const entry = history.undoStack.pop();
  if (!entry) {
    showToast('没有可撤销的操作', 'info', 1800);
    return;
  }
  applyHistorySnapshot(entry, 'before');
  history.redoStack.push(entry);
  refreshAfterGpsChange();
  showToast(`已撤销：${entry.label}`, 'info', 2200);
}

function redoGps() {
  if (busy.save) return;
  const entry = history.redoStack.pop();
  if (!entry) {
    showToast('没有可重做的操作', 'info', 1800);
    return;
  }
  applyHistorySnapshot(entry, 'after');
  history.undoStack.push(entry);
  refreshAfterGpsChange();
  showToast(`已重做：${entry.label}`, 'info', 2200);
}

let gpsDraftSaveTimer = 0;
let suppressDraftSave = false;
let draftCheckPending = false;
let currentFolderPathClient = '';
let draftCheckToken = 0;
/** 用户选择「取消 / Esc 保留草稿」后记录对应目录，防止未主动修改临时坐标时被 scheduleSaveGpsDraft 误删。 */
let draftPreservedForFolder = '';

function scheduleSaveGpsDraft() {
  if (suppressDraftSave || draftCheckPending || folderProgressiveLoading || !api?.saveGpsDraft || !api?.clearGpsDraft) {
    return;
  }
  if (!currentFolderPathClient) return;
  if (gpsDraftSaveTimer) window.clearTimeout(gpsDraftSaveTimer);
  const folderForTimer = currentFolderPathClient;
  gpsDraftSaveTimer = window.setTimeout(() => {
    gpsDraftSaveTimer = 0;
    if (draftCheckPending || folderProgressiveLoading || folderForTimer !== currentFolderPathClient) return;
    const items = [];
    state.photos.forEach((photo) => {
      if (!photo?.filePath || !hasValidGps(photo?.tempGps)) return;
      items.push({
        filePath: photo.filePath,
        latitude: Number(photo.tempGps.latitude),
        longitude: Number(photo.tempGps.longitude),
        altitude: Number.isFinite(photo.tempGps.altitude) ? Number(photo.tempGps.altitude) : null,
      });
    });
    if (items.length === 0) {
      if (draftPreservedForFolder && normalizeClientPathKey(draftPreservedForFolder) === normalizeClientPathKey(folderForTimer)) {
        return;
      }
      api.clearGpsDraft(folderForTimer).catch(() => {});
      return;
    }
    // 用户在当前目录产生了新的临时 GPS，解除保留守卫并写入最新草稿。
    if (draftPreservedForFolder && normalizeClientPathKey(draftPreservedForFolder) === normalizeClientPathKey(folderForTimer)) {
      draftPreservedForFolder = '';
    }
    api.saveGpsDraft({ items }).catch(() => {});
  }, 260);
}

function clearGpsDraftNow(folderPath = currentFolderPathClient) {
  if (gpsDraftSaveTimer) {
    window.clearTimeout(gpsDraftSaveTimer);
    gpsDraftSaveTimer = 0;
  }
  if (folderPath && normalizeClientPathKey(draftPreservedForFolder) === normalizeClientPathKey(folderPath)) {
    draftPreservedForFolder = '';
  }
  if (folderPath) api?.clearGpsDraft?.(folderPath).catch(() => {});
}

async function checkAndRestoreGpsDraft(folderPath) {
  if (!folderPath || !api?.loadGpsDraft || state.photos.length === 0) {
    draftCheckPending = false;
    return;
  }
  draftCheckPending = true;
  const token = ++draftCheckToken;
  try {
    let draft = null;
    try {
      const res = await api.loadGpsDraft({ folderPath });
      draft = res?.draft || null;
    } catch {
      return;
    }
    if (token !== draftCheckToken) return;
    if (!draft || !Array.isArray(draft.items) || draft.items.length === 0) return;

    const normalize = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
    const byPath = new Map(state.photos.map((photo, index) => [normalize(photo.filePath), { photo, index }]));
    const matched = [];
    for (const item of draft.items) {
      const hit = byPath.get(normalize(item?.filePath));
      const lat = Number(item?.latitude);
      const lng = Number(item?.longitude);
      if (!hit || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      matched.push({
        index: hit.index,
        photo: hit.photo,
        tempGps: {
          latitude: lat,
          longitude: lng,
          altitude: item?.altitude === null || item?.altitude === undefined ? null : Number(item.altitude),
        },
      });
    }
    if (matched.length === 0) return;

    let action = 'cancel';
    try {
      const confirmRes = await api.confirmRestoreGpsDraft?.({ count: matched.length });
      action = confirmRes?.action || (confirmRes?.restore ? 'restore' : 'cancel');
    } catch {
      action = 'cancel';
    }
    if (token !== draftCheckToken) return;
    if (action === 'discard') {
      clearGpsDraftNow(folderPath);
      return;
    }
    if (action !== 'restore') {
      // 取消 / Esc：保留草稿文件，禁止后续无 tempGps 时的自动清理误删草稿。
      draftPreservedForFolder = folderPath;
      return;
    }
    draftPreservedForFolder = '';

    const historyItems = matched.map((m) => ({
      index: m.index,
      before: { tempGps: null },
      after: { tempGps: { ...m.tempGps } },
    }));
    matched.forEach((m) => {
      m.photo.tempGps = { ...m.tempGps };
    });
    pushHistoryEntry({ label: '恢复未保存的 GPS 草稿', items: historyItems });
    refreshAfterGpsChange();
    showToast(`已载入 ${matched.length} 张照片的未保存 GPS 数据`, 'success', 3200);
  } finally {
    if (token === draftCheckToken) draftCheckPending = false;
  }
}

/** 把临时赋值是否存在、撤销 / 重做及 GPS 复制/粘贴/清除是否可用同步给主进程。 */
function syncHistoryState() {
  const dirty = state.photos.some((photo) => hasValidGps(photo?.tempGps));
  const inTrackPreview = typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive();
  const inPreviewExpanded = typeof isPreviewExpanded === 'function' && isPreviewExpanded();
  const modalFrozen = inTrackPreview || inPreviewExpanded;
  const hasPendingTrackMatch =
    typeof hasUnappliedTrackMatchSession === 'function' && hasUnappliedTrackMatchSession();
  const canUndo = !modalFrozen && history.undoStack.length > 0;
  const canRedo = !modalFrozen && history.redoStack.length > 0;
  const gpsCaps = getSelectionGpsCapabilities();
  const editResult = api?.setEditState?.({
    canUndo,
    canRedo,
    canCopyGps: gpsCaps.canCopy,
    canPasteGps: gpsCaps.canPaste,
    canCancelCopyGps: gpsCaps.canCancelCopy,
    canInputGps: gpsCaps.canInput,
    canImportTrack: gpsCaps.canImportTrack,
    canConvertGcjToWgs: gpsCaps.canConvertGcjToWgs,
    canClearGps: gpsCaps.canClear,
    inTrackPreview,
    inPreviewExpanded,
    hasPendingTrackMatch,
  });
  if (editResult && typeof editResult.catch === 'function') editResult.catch(() => {});
  api?.setGpsDirty?.(dirty);
  if (state.mode === 'local') {
    scheduleSaveGpsDraft();
  }
}

/** 当前选区中所有照片的 GPS 与缩略图是否均已完成加载。 */
function isSelectionAllReady(indices) {
  const list = Array.isArray(indices)
    ? indices
    : Array.from(state.selectedIndices).filter((i) => i >= 0 && i < state.photos.length);
  return list.length > 0 && list.every((i) => state.photos[i]?.loadStatus !== 'loading');
}

/** 计算当前选区下 复制 / 粘贴 / 取消复制 / 清除 GPS 的可用性。 */
function getSelectionGpsCapabilities() {
  const indices = Array.from(state.selectedIndices).filter((i) => i >= 0 && i < state.photos.length);
  if (
    (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) ||
    (typeof isPreviewExpanded === 'function' && isPreviewExpanded())
  ) {
    return {
      canCopy: false,
      canPaste: false,
      canCancelCopy: false,
      canInput: false,
      canImportTrack: false,
      canConvertGcjToWgs: false,
      canReloadGps: false,
      canClear: false,
      indices,
    };
  }
  const allReady = isSelectionAllReady(indices);
  const readyWithTimeCount = indices.filter((i) => {
    const p = state.photos[i];
    return p && p.loadStatus !== 'loading' && Number.isFinite(p.takenWallMs);
  }).length;
  const readyLocalCount = indices.filter((i) => {
    const p = state.photos[i];
    return p && p.isLocal && p.filePath && p.loadStatus !== 'loading';
  }).length;
  // 凡处于后台渐进加载（包括首次打开与重新读取刷新文件夹）期间，一律禁止导入 GPX/KML，规避后台加载与轨迹预览并发
  const canImportTrack = !busy.save && !busy.open && !folderProgressiveLoading && readyWithTimeCount > 0;
  const canReloadGps = !busy.save && !busy.open && !folderProgressiveLoading && readyLocalCount > 0;
  if (!allReady) {
    return {
      canCopy: false,
      canPaste: false,
      canCancelCopy: Boolean(copiedGps),
      canInput: false,
      canImportTrack,
      canConvertGcjToWgs: false,
      canReloadGps,
      canClear: false,
      indices,
    };
  }
  const gpsList = indices.map((i) => getPhotoGps(state.photos[i]));
  const canClear = !busy.save && gpsList.some((gps) => hasValidGps(gps));
  let canCopy = false;
  if (!busy.save && indices.length >= 1 && gpsList.every((gps) => hasValidGps(gps))) {
    const ref = gpsList[0];
    const refLat = Number(ref.latitude).toFixed(6);
    const refLng = Number(ref.longitude).toFixed(6);
    const refAlt = Number.isFinite(ref.altitude) ? Number(ref.altitude).toFixed(1) : null;
    canCopy = gpsList.every((gps) => {
      const alt = Number.isFinite(gps.altitude) ? Number(gps.altitude).toFixed(1) : null;
      return (
        Number(gps.latitude).toFixed(6) === refLat &&
        Number(gps.longitude).toFixed(6) === refLng &&
        alt === refAlt
      );
    });
  }
  const canPaste = !busy.save && Boolean(copiedGps) && indices.length >= 1;
  const canCancelCopy = Boolean(copiedGps);
  const canInput = !busy.save && indices.length >= 1;
  const canConvertGcjToWgs = !busy.save && indices.length >= 1 && gpsList.every((gps) => hasValidGps(gps));
  return {
    canCopy,
    canPaste,
    canCancelCopy,
    canInput,
    canImportTrack,
    canConvertGcjToWgs,
    canReloadGps,
    canClear,
    indices,
  };
}

/**
 * 将选中照片当前坐标按 GCJ-02 还原为标准 WGS-84 坐标：
 * - 仅在所选照片全部含 GPS 时可用；
 * - 若包含中国境外坐标，先弹窗确认是否继续（确认后允许按公式强制换算）；
 * - 仅写入内存 tempGps（保留原海拔），不直接修改磁盘文件，完整支持撤销 / 重做。
 */
async function convertSelectedGcjToWgs() {
  hideFilmstripContextMenu();
  if (busy.save) return;
  const caps = getSelectionGpsCapabilities();
  if (!caps.canConvertGcjToWgs) return;

  const indices = [...caps.indices].sort((a, b) => a - b);
  const targets = [];
  let overseasCount = 0;
  for (const index of indices) {
    const photo = state.photos[index];
    const gps = getPhotoGps(photo);
    if (!hasValidGps(gps)) continue;
    if (isOutOfChina(gps.latitude, gps.longitude)) overseasCount += 1;
    targets.push({ index, photo, gps });
  }
  if (targets.length === 0) return;

  if (overseasCount > 0) {
    let confirmed = false;
    try {
      if (api?.confirmConvertGcjOverseas) {
        const res = await api.confirmConvertGcjOverseas({
          overseasCount,
          totalCount: targets.length,
        });
        confirmed = Boolean(res?.confirmed);
      } else {
        confirmed = window.confirm(
          `所选照片中有 ${overseasCount} 张包含中国境外坐标，是否继续按 GCJ-02 还原为 WGS-84？`
        );
      }
    } catch {
      confirmed = false;
    }
    if (!confirmed) return;
  }

  const items = [];
  for (const { index, photo, gps } of targets) {
    const beforeTemp = hasValidGps(photo.tempGps) ? { ...photo.tempGps } : null;
    const [rawLat, rawLng] = gcj02ToWgs84(gps.latitude, gps.longitude, { ignoreBoundary: true });
    if (!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) continue;
    const latitude = Math.max(-90, Math.min(90, Number(rawLat.toFixed(6))));
    const longitude = Math.max(-180, Math.min(180, Number(rawLng.toFixed(6))));
    const altitude = Number.isFinite(gps.altitude) ? Number(gps.altitude) : null;
    items.push({
      index,
      before: { tempGps: beforeTemp },
      after: { tempGps: { latitude, longitude, altitude } },
    });
  }

  if (items.length === 0) return;

  items.forEach((item) => {
    const photo = state.photos[item.index];
    if (photo) photo.tempGps = { ...item.after.tempGps };
  });
  pushHistoryEntry({ label: '按 GCJ-02 还原为 WGS-84', items });
  refreshAfterGpsChange();

  showToast(
    `已将 ${items.length} 张照片按 GCJ-02 还原为 WGS-84（未写入照片，可 Ctrl+Z 撤销）`,
    'success',
    3400
  );
}

function getSharedSelectionGps(indices) {
  if (!Array.isArray(indices) || indices.length === 0) return null;
  const gpsList = indices.map((i) => getPhotoGps(state.photos[i]));
  if (!gpsList.every((gps) => hasValidGps(gps))) return null;
  const ref = gpsList[0];
  const refLat = Number(ref.latitude).toFixed(6);
  const refLng = Number(ref.longitude).toFixed(6);
  const refAlt = Number.isFinite(ref.altitude) ? Number(ref.altitude).toFixed(1) : null;
  const allSame = gpsList.every((gps) => {
    const alt = Number.isFinite(gps.altitude) ? Number(gps.altitude).toFixed(1) : null;
    return (
      Number(gps.latitude).toFixed(6) === refLat &&
      Number(gps.longitude).toFixed(6) === refLng &&
      alt === refAlt
    );
  });
  return allSame
    ? {
        latitude: Number(ref.latitude),
        longitude: Number(ref.longitude),
        altitude: Number.isFinite(ref.altitude) ? Number(ref.altitude) : null,
      }
    : null;
}

function showGpsInputError(msg) {
  if (!els.gpsInputError) return;
  els.gpsInputError.textContent = msg;
  els.gpsInputError.hidden = !msg;
}

function openGpsInputDialog() {
  hideFilmstripContextMenu();
  if (!els.gpsInputOverlay || busy.save) return;
  const caps = getSelectionGpsCapabilities();
  if (!caps.canInput) return;

  const shared = getSharedSelectionGps(caps.indices);
  if (els.gpsInputSubtitle) {
    els.gpsInputSubtitle.textContent =
      caps.indices.length > 1
        ? `将为选中的 ${caps.indices.length} 张照片设置未落盘的临时 GPS 坐标（支持撤销 / 重做）`
        : '为选中照片设置未落盘的临时 GPS 坐标（支持撤销 / 重做）';
  }
  if (els.gpsInputLat) els.gpsInputLat.value = shared ? String(Number(shared.latitude.toFixed(6))) : '';
  if (els.gpsInputLng) els.gpsInputLng.value = shared ? String(Number(shared.longitude.toFixed(6))) : '';
  if (els.gpsInputAlt) {
    els.gpsInputAlt.value = shared && Number.isFinite(shared.altitude) ? String(Number(shared.altitude.toFixed(1))) : '';
  }
  showGpsInputError('');
  els.gpsInputOverlay.hidden = false;
  els.gpsInputLat?.focus();
}

function closeGpsInputDialog() {
  if (els.gpsInputOverlay) els.gpsInputOverlay.hidden = true;
  showGpsInputError('');
}

function confirmGpsInputDialog() {
  if (busy.save) return;
  const latStr = (els.gpsInputLat?.value || '').trim();
  const lngStr = (els.gpsInputLng?.value || '').trim();
  const altStr = (els.gpsInputAlt?.value || '').trim();

  if (!latStr && !lngStr) {
    showGpsInputError('请输入纬度和经度');
    return;
  }
  if (!latStr || !lngStr) {
    showGpsInputError('经度和纬度必须同时填写');
    return;
  }
  const latitude = Number(latStr);
  const longitude = Number(lngStr);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    showGpsInputError('纬度无效（须为 -90 到 90 之间的数值）');
    return;
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    showGpsInputError('经度无效（须为 -180 到 180 之间的数值）');
    return;
  }
  let altitude = null;
  if (altStr !== '') {
    const parsedAlt = Number(altStr);
    if (!Number.isFinite(parsedAlt)) {
      showGpsInputError('海拔必须是有效数值（或留空）');
      return;
    }
    altitude = Math.round(parsedAlt * 10) / 10;
  }

  const target = {
    latitude: Math.round(latitude * 1e6) / 1e6,
    longitude: Math.round(longitude * 1e6) / 1e6,
    altitude,
  };

  const indices = Array.from(state.selectedIndices)
    .filter((index) => index >= 0 && index < state.photos.length)
    .sort((a, b) => a - b);
  if (indices.length === 0) {
    closeGpsInputDialog();
    return;
  }

  const items = [];
  indices.forEach((index) => {
    const photo = state.photos[index];
    const beforeTemp = hasValidGps(photo.tempGps) ? { ...photo.tempGps } : null;
    const same =
      beforeTemp &&
      beforeTemp.latitude === target.latitude &&
      beforeTemp.longitude === target.longitude &&
      (beforeTemp.altitude ?? null) === (target.altitude ?? null);
    if (same) return;
    items.push({ index, before: { tempGps: beforeTemp }, after: { tempGps: { ...target } } });
  });

  closeGpsInputDialog();
  if (items.length === 0) {
    showToast('选中的照片已使用该坐标', 'info', 2200);
    return;
  }

  items.forEach((item) => {
    const photo = state.photos[item.index];
    if (photo) photo.tempGps = { ...item.after.tempGps };
  });
  pushHistoryEntry({ label: '手动输入 GPS 坐标', items });
  refreshAfterGpsChange();

  const altText = Number.isFinite(target.altitude) ? `，海拔 ${target.altitude.toFixed(1)} m` : '';
  showToast(
    `已将 ${items.length} 张照片临时设为 ${formatContextCoords(target.latitude, target.longitude)}${altText}（未写入文件）`,
    'success',
    3200
  );
}

function updateCopiedGpsUI() {
  if (!els.copiedGpsBanner || !els.copiedGpsText) return;
  if (!copiedGps || (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive())) {
    els.copiedGpsBanner.hidden = true;
    return;
  }
  const lat = copiedGps.latitude;
  const lng = copiedGps.longitude;
  const alt = Number.isFinite(copiedGps.altitude) ? ` · 海拔 ${Number(copiedGps.altitude).toFixed(1)} m` : '';
  const place = typeof getCachedReversePlace === 'function' ? getCachedReversePlace(lat, lng) : '';
  const placeSuffix = place ? ` · ${place}` : '';
  const text = `已复制 GPS：${formatContextCoords(lat, lng)}${alt}${placeSuffix}`;
  els.copiedGpsText.textContent = text;
  els.copiedGpsBanner.title = text;
  els.copiedGpsBanner.hidden = false;
  if (!place && typeof requestReverseGeocodeOnce === 'function') {
    requestReverseGeocodeOnce(lat, lng, () => {
      if (copiedGps && copiedGps.latitude === lat && copiedGps.longitude === lng) {
        updateCopiedGpsUI();
      }
    });
  }
}

function hideFilmstripContextMenu() {
  if (els.filmstripContextMenu && !els.filmstripContextMenu.hidden) {
    els.filmstripContextMenu.hidden = true;
  }
}

/** 重新读取选中照片磁盘文件（EXIF 或伴生 .xmp）中的 GPS 信息。 */
async function reloadSelectedGps() {
  hideFilmstripContextMenu();
  if (busy.open || busy.save || folderProgressiveLoading) return;
  if (!api?.reloadGpsFiles) {
    showToast('当前环境不支持重新读取磁盘 GPS 信息', 'info', 2400);
    return;
  }

  const indices = Array.from(state.selectedIndices).filter((i) => {
    const p = state.photos[i];
    return p && p.isLocal && p.filePath && p.loadStatus !== 'loading';
  });
  if (indices.length === 0) {
    showToast('没有可重新读取的本地照片', 'info', 2400);
    return;
  }

  const unsavedCount = indices.filter((i) => hasValidGps(state.photos[i]?.tempGps)).length;
  if (unsavedCount > 0) {
    let confirmed = false;
    try {
      const res = await api.confirmReloadGps?.({ unsavedCount, totalCount: indices.length });
      confirmed = Boolean(res?.confirmed);
    } catch {
      confirmed = false;
    }
    if (!confirmed) return;
  }

  if (!(await ensureExifToolReady())) return;

  const targetPaths = indices.map((i) => state.photos[i].filePath);
  setBusy('save', true);
  try {
    const res = await api.reloadGpsFiles(targetPaths);
    if (!res?.ok) {
      showToast(res?.error || '重新读取 GPS 信息失败', 'error', 3600);
      return;
    }

    const resultByKey = new Map();
    for (const item of Array.isArray(res.results) ? res.results : []) {
      if (item?.filePath && item.ok) {
        resultByKey.set(normalizeClientPathKey(item.filePath), item);
      }
    }

    let updatedCount = 0;
    let withGpsCount = 0;
    for (const photo of state.photos) {
      if (!photo?.filePath) continue;
      const item = resultByKey.get(normalizeClientPathKey(photo.filePath));
      if (!item) continue;
      photo.gps = item.gps || null;
      photo.gpsSource = item.gps ? item.gpsSource || null : null;
      photo.hasGps = Boolean(item.gps);
      photo.tempGps = null;
      updatedCount += 1;
      if (photo.hasGps) withGpsCount += 1;
    }

    refreshAllThumbPins();
    updateSelection({ animatePreview: false, scrollThumb: false, focusMap: true });
    syncGroupMarkers();
    syncHistoryState();
    updateActionState();
    scheduleSaveGpsDraft();

    showToast(
      `已重新读取 ${updatedCount} 张照片的 GPS 信息（${withGpsCount} 张含 GPS）`,
      'success',
      3200
    );
  } catch (error) {
    showToast(`重新读取 GPS 信息失败：${getErrorMessage(error)}`, 'error', 3600);
  } finally {
    setBusy('save', false);
  }
}
