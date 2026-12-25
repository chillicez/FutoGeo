'use strict';

/* --------------------------------------------------------------------------
   导入 GPX / KML 轨迹匹配照片 GPS（三列对照预览 + 双时区换算 + 撤销/重做）
   -------------------------------------------------------------------------- */

const TRACK_TIMEZONE_OFFSETS_MIN = [
  -720, -660, -600, -570, -540, -480, -420, -360, -300, -240, -210, -180, -120, -60,
  0, 60, 120, 180, 210, 240, 270, 300, 330, 345, 360, 390, 420, 480, 525, 540, 570, 600, 630, 660, 720, 765, 780, 840,
];

const TRACK_STATUS_META = {
  exact: { label: '精确', cls: 'track-badge-exact' },
  snap: { label: '吸附', cls: 'track-badge-snap' },
  interpolate: { label: '插值', cls: 'track-badge-interpolate' },
  boundary: { label: '端点吸附', cls: 'track-badge-boundary' },
  skipped: { label: '超窗跳过', cls: 'track-badge-skipped' },
  'no-time': { label: '无时间', cls: 'track-badge-no-time' },
};

const trackMatchState = {
  fileName: '',
  format: 'gpx',
  detectedOffsetMin: 0,
  points: [],
  selectedPhotos: [], // [{ photoIndex, photo }]
  lastResult: null,
};

function populateTrackTimezoneSelect(select, selectedOffsetMin) {
  if (!select || !window.FutoTrackMatcher) return;
  const target = Math.round(Number(selectedOffsetMin) || 0);
  const offsets = TRACK_TIMEZONE_OFFSETS_MIN.includes(target)
    ? TRACK_TIMEZONE_OFFSETS_MIN
    : [...TRACK_TIMEZONE_OFFSETS_MIN, target].sort((a, b) => a - b);
  select.replaceChildren();
  for (const offset of offsets) {
    const opt = document.createElement('option');
    opt.value = String(offset);
    opt.textContent = window.FutoTrackMatcher.formatOffsetLabel(offset);
    if (offset === target) opt.selected = true;
    select.append(opt);
  }
}

function hideTrackThumbTooltip() {
  if (els.trackThumbTooltip) els.trackThumbTooltip.hidden = true;
}

function showTrackThumbTooltip(photo, clientX, clientY) {
  if (!els.trackThumbTooltip || !photo) return;
  const src = photo.thumbnailSrc || photo.src;
  if (!src) {
    hideTrackThumbTooltip();
    return;
  }
  if (els.trackThumbTooltipImg && els.trackThumbTooltipImg.src !== src) {
    els.trackThumbTooltipImg.src = src;
  }
  if (els.trackThumbTooltipName) {
    els.trackThumbTooltipName.textContent = photo.fileName || photo.title || '';
  }
  els.trackThumbTooltip.hidden = false;
  const pad = 14;
  const rect = els.trackThumbTooltip.getBoundingClientRect();
  const w = rect.width || 220;
  const h = rect.height || 180;
  const left = clientX + pad + w > window.innerWidth ? Math.max(8, clientX - w - pad) : clientX + pad;
  const top = clientY + pad + h > window.innerHeight ? Math.max(8, window.innerHeight - h - 8) : clientY + pad;
  els.trackThumbTooltip.style.left = `${Math.round(left)}px`;
  els.trackThumbTooltip.style.top = `${Math.round(top)}px`;
}

function closeTrackMatchDialog() {
  hideTrackThumbTooltip();
  if (els.trackMatchOverlay) els.trackMatchOverlay.hidden = true;
  trackMatchState.points = [];
  trackMatchState.selectedPhotos = [];
  trackMatchState.lastResult = null;
}

function formatTrackSpeed(speedMps) {
  if (!Number.isFinite(speedMps)) return '—';
  const kmh = speedMps * 3.6;
  if (kmh < 0.5) return '静止';
  if (kmh >= 100) return `${Math.round(kmh)} km/h`;
  return `${kmh.toFixed(1)} km/h`;
}

function recomputeAndRenderTrackMatch() {
  const matcher = window.FutoTrackMatcher;
  if (!matcher || !els.trackTimelineBody) return;

  const photoOffsetMin = Number(els.trackPhotoTzSelect?.value) || 0;
  const trackOffsetMin = Number(els.trackFileTzSelect?.value) || 0;
  const shiftMin = Number(els.trackClockShiftMin?.value) || 0;
  const shiftSec = Number(els.trackClockShiftSec?.value) || 0;
  const clockShiftSec = shiftMin * 60 + shiftSec;

  const result = matcher.matchPhotosToTrack(trackMatchState.selectedPhotos, trackMatchState.points, {
    photoOffsetMin,
    trackOffsetMin,
    detectedOffsetMin: trackMatchState.detectedOffsetMin,
    clockShiftSec,
  });
  trackMatchState.lastResult = result;

  // 统计摘要栏
  if (els.trackMatchSummary) {
    const s = result.stats;
    const sampledTrackCount = result.timelineRows.filter((r) => r.kind === 'track').length;
    els.trackMatchSummary.replaceChildren();
    const makePill = (text, cls = '') => {
      const span = document.createElement('span');
      span.className = `track-stat-pill${cls ? ` ${cls}` : ''}`;
      span.textContent = text;
      return span;
    };
    els.trackMatchSummary.append(
      makePill(`可匹配 ${s.matched} / ${s.total} 张`, s.matched > 0 ? 'is-ok' : 'is-warn'),
      makePill(`精确 ${s.exact} · 吸附 ${s.snap} · 插值 ${s.interpolate} · 端点 ${s.boundary}`, 'is-muted'),
      makePill(`超窗跳过 ${s.skipped} · 无时间 ${s.noTime}`, s.skipped > 0 ? 'is-warn' : 'is-muted'),
      makePill(`采样展示 ${sampledTrackCount} / ${trackMatchState.points.length} 航点`, 'is-muted')
    );
  }

  // 三列对照表（全部使用 textContent，防 XSS）
  const fragment = document.createDocumentFragment();
  for (const row of result.timelineRows) {
    const tr = document.createElement('tr');
    const tdPhoto = document.createElement('td');
    const tdRef = document.createElement('td');
    const tdTrack = document.createElement('td');

    if (row.kind === 'photo') {
      const m = row.match;
      const photo = m.photo;
      const isMatched = ['exact', 'snap', 'interpolate', 'boundary'].includes(m.status);
      tr.className = `track-row-photo${isMatched ? '' : ' is-unmatched'}`;

      const photoBox = document.createElement('div');
      photoBox.className = 'track-photo-cell';

      const nameEl = document.createElement('span');
      nameEl.className = `track-photo-name${m.status === 'no-time' ? ' is-no-time' : ''}`;
      nameEl.textContent = photo.fileName || photo.title || '未命名照片';
      nameEl.title = photo.fileName || '';
      nameEl.addEventListener('mouseenter', (e) => showTrackThumbTooltip(photo, e.clientX, e.clientY));
      nameEl.addEventListener('mousemove', (e) => showTrackThumbTooltip(photo, e.clientX, e.clientY));
      nameEl.addEventListener('mouseleave', hideTrackThumbTooltip);

      const timeEl = document.createElement('span');
      timeEl.className = 'track-time-mono';
      timeEl.textContent =
        m.status === 'no-time'
          ? '无 EXIF 拍摄时间'
          : matcher.formatUtcInOffset(m.photoUtcMs, photoOffsetMin);

      photoBox.append(nameEl, timeEl);
      tdPhoto.append(photoBox);

      const refBox = document.createElement('div');
      refBox.className = 'track-ref-cell';
      const refTop = document.createElement('div');
      refTop.className = 'track-ref-top';

      const refTime = document.createElement('span');
      refTime.className = 'track-time-mono';
      refTime.textContent =
        m.status === 'no-time' ? '—' : matcher.formatUtcInOffset(m.photoUtcMs, photoOffsetMin);

      const statusInfo = TRACK_STATUS_META[m.status] || TRACK_STATUS_META.skipped;
      const badge = document.createElement('span');
      badge.className = `track-badge ${statusInfo.cls}`;
      badge.textContent = statusInfo.label;

      refTop.append(refTime, badge);
      refBox.append(refTop);

      if (isMatched && Number.isFinite(m.matchedLat) && Number.isFinite(m.matchedLon)) {
        const coordsEl = document.createElement('span');
        coordsEl.className = 'track-matched-coords';
        const altStr = Number.isFinite(m.matchedEle) ? ` · ${m.matchedEle.toFixed(1)} m` : '';
        coordsEl.textContent = `${m.matchedLat.toFixed(5)}, ${m.matchedLon.toFixed(5)}${altStr}`;
        refBox.append(coordsEl);
      }
      tdRef.append(refBox);

      tdTrack.textContent = '—';
    } else {
      const pt = row.point;
      tr.className = 'track-row-track';
      tdPhoto.textContent = '—';

      const refTime = document.createElement('span');
      refTime.className = 'track-time-mono';
      refTime.textContent = matcher.formatUtcInOffset(pt.utcMs, photoOffsetMin);
      tdRef.append(refTime);

      const ptBox = document.createElement('div');
      ptBox.className = 'track-point-cell';

      const ptTime = document.createElement('span');
      ptTime.className = 'track-time-mono';
      ptTime.textContent = matcher.formatUtcInOffset(pt.utcMs, photoOffsetMin);

      const ptMeta = document.createElement('div');
      ptMeta.className = 'track-point-meta';

      const coordText = document.createElement('span');
      const altText = Number.isFinite(pt.ele) ? ` · ${pt.ele.toFixed(1)} m` : '';
      coordText.textContent = `${pt.lat.toFixed(5)}, ${pt.lon.toFixed(5)}${altText}`;

      const speedTag = document.createElement('span');
      speedTag.className = 'track-speed-tag';
      speedTag.textContent = formatTrackSpeed(pt.speedMps);

      ptMeta.append(coordText, speedTag);
      ptBox.append(ptTime, ptMeta);
      tdTrack.append(ptBox);
    }

    tr.append(tdPhoto, tdRef, tdTrack);
    fragment.append(tr);
  }

  els.trackTimelineBody.replaceChildren(fragment);
  if (els.trackMatchApply) {
    const count = result.stats.matched;
    els.trackMatchApply.disabled = count === 0;
    els.trackMatchApply.textContent = `确认应用（${count} 张）`;
  }
}

async function handleImportTrackForSelection() {
  if (busy.save || busy.open) return;
  if (!api?.openAndParseTrack || !window.FutoTrackMatcher) {
    showToast('当前环境不支持导入轨迹文件', 'warning', 2600);
    return;
  }

  const indices = Array.from(state.selectedIndices)
    .filter((i) => i >= 0 && i < state.photos.length)
    .sort((a, b) => a - b);
  if (indices.length === 0) {
    showToast('请先选择需要匹配 GPS 的照片', 'info', 2400);
    return;
  }

  const loadingCount = indices.filter((i) => state.photos[i]?.loadStatus === 'loading').length;
  const readyItems = indices
    .filter((i) => state.photos[i] && state.photos[i].loadStatus !== 'loading')
    .map((i) => ({ photoIndex: i, photo: state.photos[i] }));

  const validTimeCount = readyItems.filter((item) => Number.isFinite(item.photo.takenWallMs)).length;
  if (validTimeCount === 0) {
    showToast('选中的照片均未就绪或缺少有效 EXIF 拍摄时间，无法匹配轨迹', 'warning', 3200);
    return;
  }

  if (loadingCount > 0) {
    showToast(`已跳过 ${loadingCount} 张仍在读取元数据的照片`, 'info', 2600);
  }

  let parsed = null;
  try {
    parsed = await api.openAndParseTrack();
  } catch (error) {
    showToast(`读取轨迹失败：${getErrorMessage(error)}`, 'error', 3600);
    return;
  }
  if (!parsed || parsed.canceled) return;
  if (!parsed.ok) {
    showToast(parsed.error || '轨迹文件解析失败', 'error', 4200);
    return;
  }

  // 默认照片时区：若首张照片 EXIF 带 OffsetTimeOriginal 则使用之，否则使用当前系统时区。
  const systemOffsetMin = -new Date().getTimezoneOffset();
  const firstWithOffset = readyItems.find((item) => Number.isFinite(item.photo.takenOffsetMin));
  const defaultPhotoOffsetMin = firstWithOffset ? firstWithOffset.photo.takenOffsetMin : systemOffsetMin;

  trackMatchState.fileName = parsed.fileName || '轨迹文件';
  trackMatchState.format = String(parsed.format || 'gpx').toUpperCase();
  trackMatchState.detectedOffsetMin = Number.isFinite(parsed.detectedOffsetMin) ? parsed.detectedOffsetMin : 0;
  trackMatchState.points = Array.isArray(parsed.points) ? parsed.points : [];
  trackMatchState.selectedPhotos = readyItems;

  if (els.trackMatchSubtitle) {
    els.trackMatchSubtitle.textContent =
      `${trackMatchState.fileName}（${trackMatchState.format} · ${parsed.pointCount} 个航点）· 已选 ${readyItems.length} 张照片`;
  }

  populateTrackTimezoneSelect(els.trackPhotoTzSelect, defaultPhotoOffsetMin);
  populateTrackTimezoneSelect(els.trackFileTzSelect, trackMatchState.detectedOffsetMin);
  if (els.trackClockShiftMin) els.trackClockShiftMin.value = '0';
  if (els.trackClockShiftSec) els.trackClockShiftSec.value = '0';

  recomputeAndRenderTrackMatch();
  if (els.trackMatchOverlay) els.trackMatchOverlay.hidden = false;
  if (els.trackTimelineWrap) els.trackTimelineWrap.scrollTop = 0;
}

function confirmApplyTrackMatch() {
  const result = trackMatchState.lastResult;
  if (!result || !Array.isArray(result.matches)) return;

  // 按 filePath 或对象引用重新定位当前 state.photos 下标，防止弹窗期间发生排序或失败项移除导致索引错位。
  const indexByPath = new Map();
  state.photos.forEach((photo, idx) => {
    if (photo?.filePath) indexByPath.set(normalizeClientPathKey(photo.filePath), idx);
  });

  const historyItems = [];
  for (const m of result.matches) {
    if (!['exact', 'snap', 'interpolate', 'boundary'].includes(m.status)) continue;
    let currentIndex = -1;
    if (m.photo?.filePath) {
      const hit = indexByPath.get(normalizeClientPathKey(m.photo.filePath));
      if (hit !== undefined) currentIndex = hit;
    }
    if (currentIndex < 0 && m.photo) {
      currentIndex = state.photos.indexOf(m.photo);
    }
    const photo = currentIndex >= 0 ? state.photos[currentIndex] : null;
    if (!photo || photo.loadStatus === 'loading') continue;
    if (!Number.isFinite(m.matchedLat) || !Number.isFinite(m.matchedLon)) continue;

    const afterTemp = {
      latitude: Number(m.matchedLat.toFixed(6)),
      longitude: Number(m.matchedLon.toFixed(6)),
      altitude: Number.isFinite(m.matchedEle) ? Number(m.matchedEle.toFixed(1)) : null,
    };
    const beforeTemp = photo.tempGps ? { ...photo.tempGps } : null;
    if (
      beforeTemp &&
      beforeTemp.latitude === afterTemp.latitude &&
      beforeTemp.longitude === afterTemp.longitude &&
      beforeTemp.altitude === afterTemp.altitude
    ) {
      continue;
    }
    historyItems.push({
      index: currentIndex,
      before: { tempGps: beforeTemp },
      after: { tempGps: afterTemp },
    });
  }

  closeTrackMatchDialog();
  if (historyItems.length === 0) {
    showToast('选中照片的临时 GPS 未发生变化', 'info', 2400);
    return;
  }

  historyItems.forEach((item) => {
    const photo = state.photos[item.index];
    if (photo) photo.tempGps = { ...item.after.tempGps };
  });
  pushHistoryEntry({ label: '轨迹匹配 GPS', items: historyItems });
  refreshAfterGpsChange();
  showToast(`已通过轨迹匹配为 ${historyItems.length} 张照片赋临时 GPS（未写入文件，支持撤销）`, 'success', 3600);
}

function showFilmstripContextMenu(clientX, clientY) {
  const menu = els.filmstripContextMenu;
  if (!menu) return;
  hideMapContextMenu();
  const caps = getSelectionGpsCapabilities();
  const hasAny =
    caps.canCopy ||
    caps.canPaste ||
    caps.canCancelCopy ||
    caps.canInput ||
    caps.canImportTrack ||
    caps.canReloadGps ||
    caps.canClear;
  if (!hasAny) {
    hideFilmstripContextMenu();
    return;
  }
  if (els.filmCtxCopyGps) els.filmCtxCopyGps.hidden = !caps.canCopy;
  if (els.filmCtxPasteGps) {
    els.filmCtxPasteGps.hidden = !caps.canPaste;
    if (els.filmCtxPasteMeta && copiedGps) {
      const alt = Number.isFinite(copiedGps.altitude) ? ` · ${Number(copiedGps.altitude).toFixed(1)} m` : '';
      els.filmCtxPasteMeta.textContent = `${formatContextCoords(copiedGps.latitude, copiedGps.longitude)}${alt}`;
    }
  }
  if (els.filmCtxCancelCopyGps) els.filmCtxCancelCopyGps.hidden = !caps.canCancelCopy;
  if (els.filmCtxInputGps) els.filmCtxInputGps.hidden = !caps.canInput;
  if (els.filmCtxImportTrack) els.filmCtxImportTrack.hidden = !caps.canImportTrack;
  if (els.filmCtxReloadGps) els.filmCtxReloadGps.hidden = !caps.canReloadGps;
  if (els.filmCtxClearGps) els.filmCtxClearGps.hidden = !caps.canClear;
  if (els.filmCtxSep) {
    els.filmCtxSep.hidden =
      !(caps.canInput || caps.canImportTrack || caps.canReloadGps || caps.canClear) ||
      !(caps.canCopy || caps.canPaste || caps.canCancelCopy);
  }

  menu.hidden = false;
  const margin = 8;
  const width = menu.offsetWidth || 210;
  const height = menu.offsetHeight || 120;
  const left = Math.min(Math.max(margin, clientX), Math.max(margin, window.innerWidth - width - margin));
  const top = Math.min(Math.max(margin, clientY), Math.max(margin, window.innerHeight - height - margin));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function copySelectedGps() {
  hideFilmstripContextMenu();
  const caps = getSelectionGpsCapabilities();
  if (!caps.canCopy) {
    showToast('仅支持复制单张含 GPS 照片，或坐标完全相同的多张照片', 'info', 2600);
    return;
  }
  const gps = getPhotoGps(state.photos[caps.indices[0]]);
  copiedGps = {
    latitude: Number(gps.latitude),
    longitude: Number(gps.longitude),
    altitude: Number.isFinite(gps.altitude) ? Number(gps.altitude) : null,
  };
  updateCopiedGpsUI();
  syncHistoryState();
  const alt = Number.isFinite(copiedGps.altitude) ? `，海拔 ${copiedGps.altitude.toFixed(1)} m` : '';
  showToast(`已复制 GPS 信息：${formatContextCoords(copiedGps.latitude, copiedGps.longitude)}${alt}`, 'success', 2600);
}

function cancelCopiedGps() {
  hideFilmstripContextMenu();
  if (!copiedGps) return;
  copiedGps = null;
  updateCopiedGpsUI();
  syncHistoryState();
  showToast('已取消复制 GPS 信息', 'info', 2000);
}

function pasteGpsToSelected() {
  hideFilmstripContextMenu();
  if (busy.save) {
    showToast('正在保存 GPS，请稍候', 'info', 1800);
    return;
  }
  if (!copiedGps || state.photos.length === 0) return;
  const target = {
    latitude: copiedGps.latitude,
    longitude: copiedGps.longitude,
    altitude: Number.isFinite(copiedGps.altitude) ? Number(copiedGps.altitude) : null,
  };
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

  if (items.length > 0) {
    items.forEach((item) => {
      const photo = state.photos[item.index];
      if (photo) photo.tempGps = { ...item.after.tempGps };
    });
    pushHistoryEntry({ label: '粘贴 GPS 信息', items });
  }

  // 粘贴后清空已复制的 GPS 信息并隐藏顶部提示。
  copiedGps = null;
  updateCopiedGpsUI();
  refreshAfterGpsChange();

  const altText = Number.isFinite(target.altitude) ? `，海拔 ${target.altitude.toFixed(1)} m` : '';
  showToast(
    items.length > 0
      ? `已粘贴 GPS 至 ${items.length} 张照片${altText}（未写入文件）`
      : '所选照片已使用该坐标，已清空复制信息',
    'success',
    3000
  );
}

async function clearSelectedGps() {
  hideFilmstripContextMenu();
  if (folderProgressiveLoading) {
    showToast('正在载入照片信息，请等待完成后再清除 GPS', 'warning', 2600);
    return;
  }
  if (busy.save || busy.open) return;
  const caps = getSelectionGpsCapabilities();
  if (!caps.canClear) return;

  const targets = [];
  for (const index of caps.indices) {
    const photo = state.photos[index];
    const gpsState = getPhotoGpsState(photo);
    if (!hasValidGps(gpsState.gps)) continue;
    const clearDisk = Boolean(photo.isLocal && photo.filePath && hasValidGps(getBasePhotoGps(photo)));
    targets.push({ index, filePath: photo.filePath || '', clearDisk, gpsSource: photo.gpsSource || null });
  }
  if (targets.length === 0) return;

  const diskCount = targets.filter((t) => t.clearDisk).length;
  if (diskCount > 0 && !(await ensureExifToolReady())) return;

  let confirmed = false;
  try {
    if (api?.confirmClearGps) {
      const res = await api.confirmClearGps({ total: targets.length, diskCount });
      confirmed = Boolean(res?.confirmed);
    } else {
      confirmed = window.confirm(`确定清除 ${targets.length} 张照片的 GPS 坐标吗？此操作不可逆。`);
    }
  } catch {
    confirmed = false;
  }
  if (!confirmed) return;

  setBusy('save', true);
  try {
    const res = api?.clearGpsFiles
      ? await api.clearGpsFiles({ items: targets })
      : { ok: true, results: targets.map((t) => ({ index: t.index, ok: true })) };
    const results = Array.isArray(res?.results) ? res.results : [];
    const clearedIndices = new Set();
    let failedCount = 0;
    let rawEmbeddedCount = 0;
    let rawXmpClearedCount = 0;
    results.forEach((item) => {
      const photo = Number.isInteger(item?.index) ? state.photos[item.index] : null;
      if (item?.ok && photo) {
        photo.tempGps = null;
        photo.gps = null;
        photo.gpsSource = null;
        photo.hasGps = false;
        if (photo.location) photo.location = null;
        clearedIndices.add(item.index);
      } else {
        if (item?.rawEmbedded) {
          rawEmbeddedCount += 1;
          if (item?.xmpCleared && photo) {
            rawXmpClearedCount += 1;
            photo.tempGps = null;
            if (item.embeddedGps && hasValidGps(item.embeddedGps)) {
              photo.gps = { ...item.embeddedGps };
              photo.gpsSource = 'raw';
              photo.hasGps = true;
            }
            clearedIndices.add(item.index);
          }
        }
        failedCount += 1;
      }
    });

    if (clearedIndices.size > 0) {
      stripSavedFromHistory(clearedIndices);
      refreshAllThumbPins();
      syncHistoryState();
      if (state.photos.length > 0) {
        updateSelection({ animatePreview: false, scrollThumb: false, focusMap: true });
      }
    }
    if (rawEmbeddedCount > 0 && clearedIndices.size === 0) {
      showToast(`${rawEmbeddedCount} 张 RAW 原文件自带 GPS，程序不会修改 RAW 原文件`, 'warning', 3800);
    } else if (rawXmpClearedCount > 0) {
      showToast(
        `已清除 ${rawXmpClearedCount} 张伴生 .xmp 的 GPS，但 RAW 原片内部仍自带 GPS（程序不会修改 RAW 原文件）`,
        'warning',
        4400
      );
    } else if (failedCount > 0) {
      showToast(`已清除 ${clearedIndices.size} 张照片的 GPS，${failedCount} 张未清除`, 'warning', 3600);
    } else {
      showToast(`已清除 ${clearedIndices.size} 张照片的 GPS 坐标与海拔`, 'success', 2800);
    }
  } catch (error) {
    showToast(`清除 GPS 失败：${getErrorMessage(error)}`, 'error', 3600);
  } finally {
    setBusy('save', false);
  }
}

/** 临时 GPS 发生变化后刷新胶片条图标、地图 Marker、EXIF 表格与菜单状态。 */
function refreshAfterGpsChange() {
  refreshAllThumbPins();
  syncHistoryState();
  if (state.photos.length > 0) {
    updateSelection({ animatePreview: false, scrollThumb: false, focusMap: true });
  }
}

/** 切换文件夹时清空临时赋值历史、分组 Marker 与右键菜单。 */
function resetGpsSession() {
  history.undoStack = [];
  history.redoStack = [];
  copiedGps = null;
  updateCopiedGpsUI();
  hideMapContextMenu();
  hideFilmstripContextMenu();
  clearGroupMarkers();
  clearSelectionMarkers();
  syncHistoryState();
}
