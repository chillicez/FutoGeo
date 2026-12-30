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
  manual: { label: '手动精调', cls: 'track-badge-manual' },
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
  manualOverrides: new Map(), // photoKey -> { lat, lon, ele }
  effectiveCacheVersion: 0,
  effectiveCache: null,
  mapPreviewActive: false,
  pendingSortAfterPreview: false,
  prevLeftBottomTab: 'exif',
  savedSelection: null,
  savedMapView: null,
  participantIndexSet: new Set(),
  participantOrderedIndices: [],
};

// 记录刚点击「应用」时仍可能有异步海拔查询在途的手动精调项，用于迟到海拔静默回填
const appliedManualOverrides = new Map(); // photoKey -> { folderPath, filePath, lat, lon, historyItem }

function invalidateEffectiveTrackCache() {
  trackMatchState.effectiveCacheVersion += 1;
  trackMatchState.effectiveCache = null;
}

function deferSortAfterTrackMapPreview() {
  trackMatchState.pendingSortAfterPreview = true;
}

// 地图预览态图层句柄
let trackPreviewHaloLine = null;
let trackPreviewDashedLine = null;
let trackPreviewDotsGroup = null;
const trackPreviewMarkers = new Map(); // clusterKey -> L.Marker
const trackPreviewMarkerByPhotoIndex = new Map(); // photoIndex -> L.Marker
let trackMarkerPulseTimer = 0;
let trackRecomputeDebounceTimer = 0;

function escapeCssAttrValue(value) {
  const str = String(value ?? '');
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(str);
  }
  return str.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

function scheduleRecomputeTrackMatch(delayMs = 240) {
  if (trackRecomputeDebounceTimer) {
    window.clearTimeout(trackRecomputeDebounceTimer);
  }
  trackRecomputeDebounceTimer = window.setTimeout(() => {
    trackRecomputeDebounceTimer = 0;
    recomputeAndRenderTrackMatch();
  }, Math.max(0, Number(delayMs) || 0));
}

function isTrackMapPreviewActive() {
  return Boolean(trackMatchState.mapPreviewActive);
}

function hasUnappliedTrackMatchSession() {
  const dialogOpen = Boolean(els.trackMatchOverlay && !els.trackMatchOverlay.hidden);
  return Boolean(trackMatchState.mapPreviewActive || (dialogOpen && trackMatchState.points.length > 0));
}

function setTrackPreviewUiFrozen(frozen) {
  const isFrozen = Boolean(frozen);
  document.body.classList.toggle('is-track-preview', isFrozen);

  if (isFrozen) {
    if (typeof filmstripExpanded !== 'undefined' && filmstripExpanded && typeof setFilmstripExpanded === 'function') {
      setFilmstripExpanded(false);
    }
    if (els.copiedGpsBanner) els.copiedGpsBanner.hidden = true;
    if (els.searchCoordChip) els.searchCoordChip.hidden = true;
    if (typeof searchMarker !== 'undefined' && searchMarker && map && map.hasLayer(searchMarker)) {
      searchMarker.remove();
    }
    if (typeof hideSearchDropdown === 'function') hideSearchDropdown();
    if (els.mapSearchInput && document.activeElement === els.mapSearchInput) {
      els.mapSearchInput.blur();
    }
    if (els.mapSearchEngine) els.mapSearchEngine.disabled = true;
    if (els.mapSearchInput) els.mapSearchInput.disabled = true;
    if (els.mapSearchBtn) els.mapSearchBtn.disabled = true;
    if (els.mapSearchBox) els.mapSearchBox.title = '轨迹地图预览中，退出预览后可搜索地点';

    if (els.mapLockZoomCheck) {
      els.mapLockZoomCheck.disabled = true;
      els.mapLockZoomCheck.parentElement?.setAttribute('title', '轨迹地图预览中暂不适用锁定比例');
    }

    if (els.stripExpandBtn) {
      els.stripExpandBtn.disabled = true;
      els.stripExpandBtn.title = '轨迹地图预览中不可展开网格视图';
    }
    if (els.stripFailPopover) els.stripFailPopover.hidden = true;
    if (els.stripFailBadge) els.stripFailBadge.disabled = true;
    if (els.stripHintText) {
      els.stripHintText.textContent = '点击参与照片定位标记 · 拖动单点标记可精调';
    }
    if (els.exifTabExplorer) {
      els.exifTabExplorer.disabled = true;
      els.exifTabExplorer.title = '轨迹地图预览中，退出预览后可切换资源管理器';
    }
    if (typeof syncPreviewNavButtons === 'function') {
      syncPreviewNavButtons();
    } else {
      const singleOnly = trackMatchState.participantOrderedIndices.length <= 1;
      if (els.previewPrevBtn) els.previewPrevBtn.disabled = singleOnly;
      if (els.previewNextBtn) els.previewNextBtn.disabled = singleOnly;
    }
    return;
  }

  if (typeof updateCopiedGpsUI === 'function') updateCopiedGpsUI();
  if (typeof searchResultGps !== 'undefined' && hasValidGps(searchResultGps)) {
    if (typeof searchMarker !== 'undefined' && searchMarker && map) {
      searchMarker.setLatLng(toProviderLatLng(mapProvider, searchResultGps.latitude, searchResultGps.longitude));
      if (!map.hasLayer(searchMarker)) searchMarker.addTo(map);
    }
    if (typeof updateSearchCoordChipUI === 'function') updateSearchCoordChipUI();
  }
  if (els.mapSearchEngine) els.mapSearchEngine.disabled = false;
  if (els.mapSearchInput) els.mapSearchInput.disabled = false;
  if (els.mapSearchBtn) {
    els.mapSearchBtn.disabled = Boolean(typeof mapSearchBusy !== 'undefined' && mapSearchBusy);
  }
  if (els.mapSearchBox) els.mapSearchBox.title = '';

  if (els.mapLockZoomCheck) {
    els.mapLockZoomCheck.disabled = false;
    els.mapLockZoomCheck.parentElement?.setAttribute('title', '锁定当前地图缩放比例，切换照片时仅移动中心点');
  }

  if (els.stripExpandBtn) {
    els.stripExpandBtn.disabled = false;
    els.stripExpandBtn.title = '展开网格视图';
  }
  if (els.stripFailBadge) els.stripFailBadge.disabled = false;
  if (els.stripHintText) {
    els.stripHintText.textContent = 'Ctrl / Shift 多选 · 滚轮横向浏览';
  }
  if (els.exifTabExplorer) {
    els.exifTabExplorer.disabled = false;
    els.exifTabExplorer.title = '';
  }
  if (typeof syncPreviewNavButtons === 'function') {
    syncPreviewNavButtons();
  } else {
    if (els.previewPrevBtn) els.previewPrevBtn.disabled = false;
    if (els.previewNextBtn) els.previewNextBtn.disabled = false;
  }
}

function getTrackPhotoKey(photo, fallbackIndex = -1) {
  if (photo?.filePath) return `path:${normalizeClientPathKey(photo.filePath)}`;
  if (photo?.id) return `id:${photo.id}`;
  return `idx:${fallbackIndex}`;
}

function resolveCurrentPhotoIndex(photo, fallbackIndex = -1) {
  if (photo?.filePath) {
    const idx = getPhotoIndexByPath(photo.filePath);
    if (Number.isInteger(idx)) return idx;
  }
  if (photo) {
    const direct = state.photos.indexOf(photo);
    if (direct >= 0) return direct;
  }
  return fallbackIndex >= 0 && fallbackIndex < state.photos.length ? fallbackIndex : -1;
}

function rebuildTrackParticipantIndices() {
  invalidateEffectiveTrackCache();
  trackMatchState.participantIndexSet.clear();
  trackMatchState.participantOrderedIndices = [];
  for (const item of trackMatchState.selectedPhotos) {
    const idx = resolveCurrentPhotoIndex(item.photo, item.photoIndex);
    if (idx >= 0 && !trackMatchState.participantIndexSet.has(idx)) {
      trackMatchState.participantIndexSet.add(idx);
      trackMatchState.participantOrderedIndices.push(idx);
    }
  }
  trackMatchState.participantOrderedIndices.sort((a, b) => a - b);
}

function isPhotoInTrackPreview(index) {
  return trackMatchState.participantIndexSet.has(index);
}

function getEffectiveTrackMatchesBundle() {
  const cached = trackMatchState.effectiveCache;
  if (
    cached &&
    cached.version === trackMatchState.effectiveCacheVersion &&
    cached.photosRef === state.photos &&
    cached.photosLen === state.photos.length
  ) {
    return cached;
  }

  const rawMatches = Array.isArray(trackMatchState.lastResult?.matches) ? trackMatchState.lastResult.matches : [];
  const matches = [];
  const byKey = new Map();
  const byIndex = new Map();

  for (const m of rawMatches) {
    const currentIndex = resolveCurrentPhotoIndex(m.photo, m.photoIndex);
    const key = getTrackPhotoKey(m.photo, currentIndex);
    const override = trackMatchState.manualOverrides.get(key);
    const resolvedIndex = currentIndex >= 0 ? currentIndex : m.photoIndex;
    const item =
      override && Number.isFinite(override.lat) && Number.isFinite(override.lon)
        ? {
            ...m,
            photoIndex: resolvedIndex,
            autoStatus: m.status,
            status: 'manual',
            matchedLat: override.lat,
            matchedLon: override.lon,
            matchedEle: Number.isFinite(override.ele) ? override.ele : null,
            photoKey: key,
          }
        : {
            ...m,
            photoIndex: resolvedIndex,
            photoKey: key,
          };
    matches.push(item);
    byKey.set(key, item);
    if (resolvedIndex >= 0) byIndex.set(resolvedIndex, item);
  }

  const bundle = {
    version: trackMatchState.effectiveCacheVersion,
    photosRef: state.photos,
    photosLen: state.photos.length,
    matches,
    byKey,
    byIndex,
  };
  trackMatchState.effectiveCache = bundle;
  return bundle;
}

function getEffectiveTrackMatches() {
  return getEffectiveTrackMatchesBundle().matches;
}

function countEffectiveTrackMatches(effectiveMatches = getEffectiveTrackMatches()) {
  const matchedStatuses = new Set(['exact', 'snap', 'interpolate', 'boundary', 'manual']);
  let matched = 0;
  let manual = 0;
  for (const m of effectiveMatches) {
    if (matchedStatuses.has(m.status)) matched += 1;
    if (m.status === 'manual') manual += 1;
  }
  return { matched, manual, total: effectiveMatches.length };
}

/** 供左下角 EXIF 表在轨迹地图预览态下实时展示当前照片的预览坐标。 */
function getTrackPreviewGpsForPhoto(photo, photoIndex = -1) {
  if (!isTrackMapPreviewActive() || !photo) return null;
  const bundle = getEffectiveTrackMatchesBundle();
  const resolvedIdx = Number.isInteger(photoIndex) && photoIndex >= 0 ? photoIndex : resolveCurrentPhotoIndex(photo, -1);
  const key = getTrackPhotoKey(photo, resolvedIdx);
  const hit = bundle.byKey.get(key) || (resolvedIdx >= 0 ? bundle.byIndex.get(resolvedIdx) : null);
  if (!hit) return null;
  const matchedStatuses = new Set(['exact', 'snap', 'interpolate', 'boundary', 'manual']);
  if (!matchedStatuses.has(hit.status) || !Number.isFinite(hit.matchedLat) || !Number.isFinite(hit.matchedLon)) {
    return { gps: null, label: hit.status === 'no-time' ? '无拍摄时间' : '超窗未匹配' };
  }
  return {
    gps: {
      latitude: hit.matchedLat,
      longitude: hit.matchedLon,
      altitude: Number.isFinite(hit.matchedEle) ? hit.matchedEle : null,
    },
    label: hit.status === 'manual' ? '手动精调预览' : '轨迹匹配预览',
  };
}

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

function clearTrackPreviewMapLayers() {
  if (trackMarkerPulseTimer) {
    window.clearTimeout(trackMarkerPulseTimer);
    trackMarkerPulseTimer = 0;
  }
  if (trackPreviewHaloLine) {
    trackPreviewHaloLine.remove();
    trackPreviewHaloLine = null;
  }
  if (trackPreviewDashedLine) {
    trackPreviewDashedLine.remove();
    trackPreviewDashedLine = null;
  }
  if (trackPreviewDotsGroup) {
    trackPreviewDotsGroup.remove();
    trackPreviewDotsGroup = null;
  }
  trackPreviewMarkers.forEach((m) => m.remove());
  trackPreviewMarkers.clear();
  trackPreviewMarkerByPhotoIndex.clear();
}

function updateTrackPreviewTopbarUI() {
  if (!els.trackPreviewBar) return;
  if (!trackMatchState.mapPreviewActive) {
    els.trackPreviewBar.hidden = true;
    return;
  }
  const counts = countEffectiveTrackMatches();
  const manualNote = counts.manual > 0 ? `（含精调 ${counts.manual} 张）` : '';
  if (els.trackPreviewStatus) {
    els.trackPreviewStatus.textContent = `轨迹预览：已匹配 ${counts.matched} / ${counts.total} 张${manualNote}`;
  }
  if (els.trackPreviewApplyBtn) {
    els.trackPreviewApplyBtn.disabled = counts.matched === 0;
    els.trackPreviewApplyBtn.textContent = `应用（${counts.matched} 张）`;
  }
  els.trackPreviewBar.hidden = false;
}

function exitTrackMapPreviewMode({ restoreSelection = true, restoreTab = true, restoreMapView = true } = {}) {
  if (!trackMatchState.mapPreviewActive) return;
  trackMatchState.mapPreviewActive = false;
  clearTrackPreviewMapLayers();
  updateTrackPreviewTopbarUI();
  setTrackPreviewUiFrozen(false);

  if (restoreMapView && trackMatchState.savedMapView && map) {
    const sv = trackMatchState.savedMapView;
    applyProvider(sv.providerId, sv.layer, { save: false });
    const target = toProviderLatLng(mapProvider, sv.latitude, sv.longitude);
    const zoom = Math.min(mapProvider.maxZoom, Math.max(mapProvider.minZoom, sv.zoom));
    map.setView(target, zoom, { animate: false });
    updateZoomUI();
  }

  if (restoreTab && typeof setLeftBottomTab === 'function') {
    setLeftBottomTab(trackMatchState.prevLeftBottomTab || 'exif', { persist: false });
  }
  if (restoreSelection && trackMatchState.savedSelection) {
    const saved = trackMatchState.savedSelection;
    if (state.photos.length > 0) {
      let resolvedSelected = -1;
      if (saved.selectedPath) {
        const hit = getPhotoIndexByPath(saved.selectedPath);
        if (Number.isInteger(hit) && hit >= 0 && hit < state.photos.length) resolvedSelected = hit;
      }
      if (resolvedSelected < 0) {
        resolvedSelected = Math.max(0, Math.min(saved.selectedIndex, state.photos.length - 1));
      }
      state.selectedIndex = resolvedSelected;

      const validSet = new Set();
      if (Array.isArray(saved.selectedPaths) && saved.selectedPaths.length > 0) {
        for (const p of saved.selectedPaths) {
          const hit = getPhotoIndexByPath(p);
          if (Number.isInteger(hit) && hit >= 0 && hit < state.photos.length) validSet.add(hit);
        }
      }
      if (validSet.size === 0 && saved.selectedIndices) {
        for (const i of saved.selectedIndices) {
          if (i >= 0 && i < state.photos.length) validSet.add(i);
        }
      }
      state.selectedIndices = validSet.size > 0 ? validSet : new Set([state.selectedIndex]);

      let resolvedAnchor = -1;
      if (saved.anchorPath) {
        const hit = getPhotoIndexByPath(saved.anchorPath);
        if (Number.isInteger(hit) && hit >= 0 && hit < state.photos.length) resolvedAnchor = hit;
      }
      state.selectionAnchor =
        resolvedAnchor >= 0
          ? resolvedAnchor
          : Math.max(0, Math.min(saved.selectionAnchor ?? state.selectedIndex, state.photos.length - 1));
    }
  }

  const shouldSortNow = trackMatchState.pendingSortAfterPreview;
  trackMatchState.pendingSortAfterPreview = false;
  if (shouldSortNow && state.photos.length > 1 && typeof sortPhotosInPlace === 'function') {
    sortPhotosInPlace({ scrollSelected: true });
  } else {
    renderVirtualFilmstrip({ forceUpdate: true });
    if (state.photos.length > 0) {
      updateSelection({ animatePreview: false, scrollThumb: false, focusMap: false });
    } else {
      headerTargetGps = null;
      if (els.mapCoordChip) els.mapCoordChip.hidden = true;
    }
  }
  syncGroupMarkers();
  syncSelectionMarkers();
  updateActionState();
  syncHistoryState();
}

function closeTrackMatchDialog(options) {
  const restoreMapView = !options || typeof options !== 'object' || options.restoreMapView !== false;
  if (typeof setPreviewExpanded === 'function') setPreviewExpanded(false);
  hideTrackThumbTooltip();
  if (trackRecomputeDebounceTimer) {
    window.clearTimeout(trackRecomputeDebounceTimer);
    trackRecomputeDebounceTimer = 0;
  }
  if (typeof cancelTrackDialogReverseLookup === 'function') {
    cancelTrackDialogReverseLookup();
  }
  if (els.trackMatchOverlay) els.trackMatchOverlay.hidden = true;
  if (trackMatchState.mapPreviewActive) {
    exitTrackMapPreviewMode({ restoreSelection: true, restoreTab: true, restoreMapView });
  }
  trackMatchState.points = [];
  trackMatchState.selectedPhotos = [];
  trackMatchState.lastResult = null;
  trackMatchState.manualOverrides.clear();
  invalidateEffectiveTrackCache();
  trackMatchState.pendingSortAfterPreview = false;
  trackMatchState.participantIndexSet.clear();
  trackMatchState.participantOrderedIndices = [];
  trackMatchState.savedSelection = null;
  trackMatchState.savedMapView = null;
  syncHistoryState();
}

function formatTrackSpeed(speedMps) {
  if (!Number.isFinite(speedMps)) return '—';
  const kmh = speedMps * 3.6;
  if (kmh < 0.5) return '静止';
  if (kmh >= 100) return `${Math.round(kmh)} km/h`;
  return `${kmh.toFixed(1)} km/h`;
}

function recomputeAndRenderTrackMatch() {
  if (trackRecomputeDebounceTimer) {
    window.clearTimeout(trackRecomputeDebounceTimer);
    trackRecomputeDebounceTimer = 0;
  }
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
  invalidateEffectiveTrackCache();

  const { byKey: effectiveByKey, matches: effectiveMatches } = getEffectiveTrackMatchesBundle();
  const counts = countEffectiveTrackMatches(effectiveMatches);

  // 统计摘要栏
  let reverseStatusPill = null;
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
    const pills = [
      makePill(`可应用 ${counts.matched} / ${s.total} 张`, counts.matched > 0 ? 'is-ok' : 'is-warn'),
      makePill(`精确 ${s.exact} · 吸附 ${s.snap} · 插值 ${s.interpolate} · 端点 ${s.boundary}`, 'is-muted'),
    ];
    if (counts.manual > 0) {
      pills.push(makePill(`地图手动精调 ${counts.manual} 张`, 'is-ok'));
    }
    pills.push(
      makePill(`超窗跳过 ${s.skipped} · 无时间 ${s.noTime}`, s.skipped > 0 ? 'is-warn' : 'is-muted'),
      makePill(`采样展示 ${sampledTrackCount} / ${trackMatchState.points.length} 航点`, 'is-muted')
    );
    reverseStatusPill = makePill('', 'is-muted');
    reverseStatusPill.hidden = true;
    pills.push(reverseStatusPill);
    els.trackMatchSummary.append(...pills);
  }

  // 三列对照表（全部使用 textContent，防 XSS）
  const fragment = document.createDocumentFragment();
  const reverseCoordsToLookup = [];
  const reverseEnabled = typeof isReverseGeocodeEnabled === 'function' && isReverseGeocodeEnabled();
  const makePlaceNode = (lat, lon) => {
    if (!reverseEnabled) return null;
    const coordId = makeCoordBucketId(lat, lon);
    reverseCoordsToLookup.push({ lat, lon });
    const placeEl = document.createElement('span');
    placeEl.className = 'track-place-name';
    placeEl.dataset.revCoord = coordId;
    const cached = typeof getCachedReversePlace === 'function' ? getCachedReversePlace(lat, lon) : '';
    placeEl.textContent = cached || '';
    placeEl.hidden = !cached;
    return placeEl;
  };
  for (const row of result.timelineRows) {
    const tr = document.createElement('tr');
    const tdPhoto = document.createElement('td');
    const tdRef = document.createElement('td');
    const tdTrack = document.createElement('td');

    if (row.kind === 'photo') {
      const rawMatch = row.match;
      const photo = rawMatch.photo;
      const photoKey = getTrackPhotoKey(photo, rawMatch.photoIndex);
      const m = effectiveByKey.get(photoKey) || rawMatch;
      const isMatched = ['exact', 'snap', 'interpolate', 'boundary', 'manual'].includes(m.status);
      tr.className = `track-row-photo${isMatched ? '' : ' is-unmatched'}`;

      const photoBox = document.createElement('div');
      photoBox.className = 'track-photo-cell';
      photoBox.addEventListener('mouseenter', (e) => showTrackThumbTooltip(photo, e.clientX, e.clientY));
      photoBox.addEventListener('mousemove', (e) => showTrackThumbTooltip(photo, e.clientX, e.clientY));
      photoBox.addEventListener('mouseleave', hideTrackThumbTooltip);

      const nameEl = document.createElement('span');
      nameEl.className = `track-photo-name${m.status === 'no-time' ? ' is-no-time' : ''}`;
      nameEl.textContent = photo.fileName || photo.title || '未命名照片';
      nameEl.title = '鼠标悬停预览缩略图';

      const timeEl = document.createElement('span');
      timeEl.className = 'track-time-mono';
      timeEl.textContent =
        rawMatch.status === 'no-time'
          ? '无 EXIF 拍摄时间'
          : matcher.formatUtcInOffset(rawMatch.photoUtcMs, photoOffsetMin);

      photoBox.append(nameEl, timeEl);
      tdPhoto.append(photoBox);

      const refBox = document.createElement('div');
      refBox.className = 'track-ref-cell';
      const refTop = document.createElement('div');
      refTop.className = 'track-ref-top';

      const refTime = document.createElement('span');
      refTime.className = 'track-time-mono';
      refTime.textContent =
        rawMatch.status === 'no-time' ? '—' : matcher.formatUtcInOffset(rawMatch.photoUtcMs, photoOffsetMin);

      const statusInfo = TRACK_STATUS_META[m.status] || TRACK_STATUS_META.skipped;
      const badge = document.createElement('span');
      badge.className = `track-badge ${statusInfo.cls}`;
      badge.textContent = statusInfo.label;

      refTop.append(refTime, badge);

      if (m.status === 'manual') {
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'track-manual-reset';
        resetBtn.textContent = '↺ 恢复自动';
        resetBtn.title = '取消地图手动精调，恢复为轨迹自动匹配结果';
        resetBtn.addEventListener('click', () => {
          trackMatchState.manualOverrides.delete(photoKey);
          invalidateEffectiveTrackCache();
          recomputeAndRenderTrackMatch();
        });
        refTop.append(resetBtn);
      }

      refBox.append(refTop);

      if (isMatched && Number.isFinite(m.matchedLat) && Number.isFinite(m.matchedLon)) {
        const coordsEl = document.createElement('span');
        coordsEl.className = 'track-matched-coords';
        const altStr = Number.isFinite(m.matchedEle) ? ` · ${m.matchedEle.toFixed(1)} m` : '';
        coordsEl.textContent = `${m.matchedLat.toFixed(5)}, ${m.matchedLon.toFixed(5)}${altStr}`;
        refBox.append(coordsEl);
        const placeEl = makePlaceNode(m.matchedLat, m.matchedLon);
        if (placeEl) refBox.append(placeEl);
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
      const trackPlaceEl = makePlaceNode(pt.lat, pt.lon);
      if (trackPlaceEl) ptBox.append(trackPlaceEl);
      tdTrack.append(ptBox);
    }

    tr.append(tdPhoto, tdRef, tdTrack);
    fragment.append(tr);
  }

  els.trackTimelineBody.replaceChildren(fragment);
  if (reverseEnabled && reverseCoordsToLookup.length > 0 && typeof startTrackDialogReverseLookup === 'function') {
    void startTrackDialogReverseLookup(
      reverseCoordsToLookup,
      (coordId, display) => {
        if (!els.trackTimelineBody || !display) return;
        els.trackTimelineBody
          .querySelectorAll(`.track-place-name[data-rev-coord="${escapeCssAttrValue(coordId)}"]`)
          .forEach((node) => {
            node.textContent = display;
            node.hidden = false;
          });
      },
      ({ done, total }) => {
        if (!reverseStatusPill) return;
        if (total > 0 && done < total) {
          reverseStatusPill.textContent = `正在补齐地名 ${done}/${total}`;
          reverseStatusPill.hidden = false;
        } else {
          reverseStatusPill.hidden = true;
        }
      }
    );
  } else if (typeof cancelTrackDialogReverseLookup === 'function') {
    cancelTrackDialogReverseLookup();
  }
  if (els.trackMatchApply) {
    els.trackMatchApply.disabled = counts.matched === 0;
    els.trackMatchApply.textContent = `确认应用（${counts.matched} 张）`;
  }
  if (els.trackMatchMapPreviewBtn) {
    els.trackMatchMapPreviewBtn.disabled = trackMatchState.points.length === 0;
  }
}

function describeTrackPreviewTooltip(cluster) {
  const count = cluster.items.length;
  const first = cluster.items[0];
  const coords = `${formatCoord(cluster.latitude, 'N', 'S')}, ${formatCoord(cluster.longitude, 'E', 'W')}`;
  if (count > 1) {
    return (
      `<strong>${escapeHtml(`轨迹预览 · ${count} 张照片（#${formatIndex(first.index)} 起）`)}</strong>` +
      `<br>${escapeHtml(coords)}<br>点击闪烁对应照片（放大拆开后可单张拖动精调）`
    );
  }
  const tag = first.status === 'manual' ? '手动精调' : '轨迹匹配';
  const alt = Number.isFinite(first.gps.altitude) ? ` · ${first.gps.altitude.toFixed(1)} m` : '';
  return (
    `<strong>${escapeHtml(`#${formatIndex(first.index)} ${first.photo.title}（${tag}）`)}</strong>` +
    `<br>${escapeHtml(coords + alt)}<br>点击闪烁照片 · 按住拖动可精调位置`
  );
}

function applyTrackPreviewMarkerDrag(itemsOrItem, newLatLng, { marker, origLatLng } = {}) {
  const targets = (Array.isArray(itemsOrItem) ? itemsOrItem : [itemsOrItem]).filter(Boolean);
  if (targets.length === 0) {
    if (marker && origLatLng) marker.setLatLng(origLatLng);
    return;
  }
  if (busy.save || busy.open) {
    if (marker && origLatLng) marker.setLatLng(origLatLng);
    showToast('正在执行其他文件操作，请稍候再调整位置', 'info', 2000);
    return;
  }
  const wgs = fromProviderLatLng(mapProvider, newLatLng);
  if (!wgs || !Number.isFinite(wgs.latitude) || !Number.isFinite(wgs.longitude)) {
    if (marker && origLatLng) marker.setLatLng(origLatLng);
    return;
  }
  const resolvedTargets = [];
  for (const item of targets) {
    const currentIndex = resolveCurrentPhotoIndex(item.photo, item.index);
    if (currentIndex >= 0 && state.photos[currentIndex]) {
      resolvedTargets.push({ item, currentIndex });
    }
  }
  if (resolvedTargets.length === 0) {
    if (marker && origLatLng) marker.setLatLng(origLatLng);
    return;
  }
  const lat = Math.max(-90, Math.min(90, Number(wgs.latitude.toFixed(6))));
  const lon = Math.max(-180, Math.min(180, Number(wgs.longitude.toFixed(6))));

  for (const { item } of resolvedTargets) {
    const prev = trackMatchState.manualOverrides.get(item.photoKey);
    const initialEle = prev && Number.isFinite(prev.ele) ? prev.ele : item.gps.altitude;
    trackMatchState.manualOverrides.set(item.photoKey, { lat, lon, ele: initialEle });
  }
  invalidateEffectiveTrackCache();
  lastMarkerDragEndAt = Date.now();

  const primary = resolvedTargets[0];
  syncTrackPreviewMarkersOnly();
  updateTrackPreviewTopbarUI();
  selectPhotoInTrackMapPreview(primary.currentIndex, { pulseMarker: false, scrollThumb: false });
  showToast(
    resolvedTargets.length > 1
      ? `已精调同坐标 ${resolvedTargets.length} 张照片位置（点击顶部“应用”后生效）`
      : `已精调「${primary.item.photo.fileName || primary.item.photo.title}」位置（点击顶部“应用”后生效）`,
    'info',
    2600
  );

  if (api?.getElevation && mapServices?.elevation?.auto !== false) {
    const folderAtDrag = currentFolderPathClient;
    const targetSnapshots = resolvedTargets.map(({ item, currentIndex }) => ({
      photoKey: item.photoKey,
      photo: item.photo,
      currentIndex,
    }));
    api
      .getElevation(lat, lon)
      .then((res) => {
        if (!res?.ok || !Number.isFinite(res.elevation)) return;
        if (currentFolderPathClient !== folderAtDrag) return;
        const roundedEle = Number(res.elevation.toFixed(1));

        let updatedPreview = false;
        let updatedApplied = false;
        for (const snap of targetSnapshots) {
          // 情况 A：仍处于地图预览态，或已返回轨迹对照弹窗但尚未点击「应用」
          const curr = trackMatchState.manualOverrides.get(snap.photoKey);
          if (curr && curr.lat === lat && curr.lon === lon) {
            curr.ele = roundedEle;
            updatedPreview = true;
            continue;
          }

          // 情况 B：用户在海拔返回前已点击「应用」写入 tempGps，若该照片仍保持此次精调坐标则静默补齐海拔并刷新草稿
          const applied = appliedManualOverrides.get(snap.photoKey);
          if (applied && applied.folderPath === currentFolderPathClient && applied.lat === lat && applied.lon === lon) {
            appliedManualOverrides.delete(snap.photoKey);
            const idx = applied.filePath ? getPhotoIndexByPath(applied.filePath) : resolveCurrentPhotoIndex(snap.photo, -1);
            const photo = Number.isInteger(idx) && idx >= 0 ? state.photos[idx] : null;
            if (photo?.tempGps && photo.tempGps.latitude === lat && photo.tempGps.longitude === lon) {
              photo.tempGps.altitude = roundedEle;
              if (applied.historyItem?.after?.tempGps) {
                applied.historyItem.after.tempGps.altitude = roundedEle;
              }
              updatedApplied = true;
            }
          }
        }

        if (updatedPreview) {
          invalidateEffectiveTrackCache();
          if (trackMatchState.mapPreviewActive) {
            syncTrackPreviewMarkersOnly();
            const liveIdx = resolveCurrentPhotoIndex(primary.item.photo, primary.currentIndex);
            if (liveIdx >= 0 && state.selectedIndex === liveIdx && state.photos[liveIdx]) {
              renderExif(state.photos[liveIdx]);
              selectPhotoInTrackMapPreview(liveIdx, { pulseMarker: false, scrollThumb: false });
            }
          } else if (els.trackMatchOverlay && !els.trackMatchOverlay.hidden) {
            recomputeAndRenderTrackMatch();
          }
        }
        if (updatedApplied) {
          refreshAfterGpsChange();
        }
      })
      .catch(() => {});
  }
}

/** 仅同步轨迹预览态的实心聚合 / 单点可拖动 Marker（随地图缩放与底图切换实时刷新）。 */
function syncTrackPreviewMarkersOnly() {
  if (!map || !trackMatchState.mapPreviewActive) return;
  trackPreviewMarkers.forEach((m) => m.remove());
  trackPreviewMarkers.clear();
  trackPreviewMarkerByPhotoIndex.clear();

  const matchedStatuses = new Set(['exact', 'snap', 'interpolate', 'boundary', 'manual']);
  const candidates = [];
  for (const m of getEffectiveTrackMatches()) {
    if (!matchedStatuses.has(m.status)) continue;
    if (!Number.isFinite(m.matchedLat) || !Number.isFinite(m.matchedLon)) continue;
    const index = resolveCurrentPhotoIndex(m.photo, m.photoIndex);
    const photo = index >= 0 ? state.photos[index] : null;
    if (!photo) continue;
    candidates.push({
      index,
      photo,
      photoKey: m.photoKey,
      status: m.status,
      gps: {
        latitude: m.matchedLat,
        longitude: m.matchedLon,
        altitude: Number.isFinite(m.matchedEle) ? m.matchedEle : null,
      },
    });
  }

  if (candidates.length === 0) return;

  const buckets = new Map();
  for (const item of candidates) {
    const latlng = toProviderLatLng(mapProvider, item.gps.latitude, item.gps.longitude);
    const pt = map.latLngToContainerPoint(latlng);
    const gx = Math.floor(pt.x / CLUSTER_PIXEL_SIZE);
    const gy = Math.floor(pt.y / CLUSTER_PIXEL_SIZE);
    const bucketKey = `${gx}:${gy}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = { key: bucketKey, items: [], sumLat: 0, sumLng: 0 };
      buckets.set(bucketKey, bucket);
    }
    bucket.items.push(item);
    bucket.sumLat += item.gps.latitude;
    bucket.sumLng += item.gps.longitude;
  }

  const palette = [...GROUP_COLOR_COMMON, ...GROUP_COLOR_EXTRA];
  const clusters = Array.from(buckets.values()).map((b) => ({
    key: b.key,
    items: b.items,
    firstIndex: b.items[0].index,
    latitude: b.sumLat / b.items.length,
    longitude: b.sumLng / b.items.length,
  }));
  clusters.sort((a, b) => a.firstIndex - b.firstIndex);

  clusters.forEach((cluster, idx) => {
    const color = palette[idx % palette.length];
    const count = cluster.items.length;
    const isCluster = count > 1;
    const canDrag =
      !isCluster ||
      (typeof areClusterCoordsIdentical === 'function' && areClusterCoordsIdentical(cluster.items));
    const latlng = toProviderLatLng(mapProvider, cluster.latitude, cluster.longitude);
    // 预览态统一采用实心 Marker（isTemp = false）
    const marker = L.marker(latlng, {
      icon: createSelectionMarkerIcon(color, count, false),
      interactive: true,
      draggable: canDrag,
      keyboard: false,
      zIndexOffset: 850 + Math.min(count, 50),
    }).addTo(map);

    marker.bindTooltip(describeTrackPreviewTooltip(cluster), {
      direction: 'top',
      offset: [0, -32],
      opacity: 0.96,
      className: 'futo-marker-tip',
    });

    const clusterItems = cluster.items;
    clusterItems.forEach((item) => trackPreviewMarkerByPhotoIndex.set(item.index, marker));

    if (!canDrag) {
      bindClusterNoDragHint(marker, count);
    } else {
      let origLatLng = null;
      marker.on('dragstart', () => {
        origLatLng = marker.getLatLng();
      });
      marker.on('drag', () => {
        updateLiveDragCoordReadout(marker.getLatLng());
      });
      marker.on('dragend', () => {
        applyTrackPreviewMarkerDrag(clusterItems, marker.getLatLng(), { marker, origLatLng });
      });
    }

    marker.on('click', () => {
      if (Date.now() - lastMarkerDragEndAt < 250) return;
      const liveIndices = clusterItems
        .map((item) => resolveCurrentPhotoIndex(item.photo, item.index))
        .filter((i) => i >= 0);
      if (liveIndices.length === 0) return;
      selectPhotoInTrackMapPreview(liveIndices[0], { pulseMarker: false, scrollThumb: true });
      pulseThumbs(liveIndices);
    });

    trackPreviewMarkers.set(cluster.key, marker);
  });
}

/** 在地图上绘制虚线轨迹、采样小圆点与实心照片预览 Marker。 */
function renderTrackPreviewOnMap({ fitView = false } = {}) {
  if (!map || !trackMatchState.mapPreviewActive || !window.FutoTrackMatcher) return;
  clearTrackPreviewMapLayers();

  const result = trackMatchState.lastResult;
  const effectiveMatches = getEffectiveTrackMatches();
  const trackPts = window.FutoTrackMatcher.buildPreviewTrackPoints(
    result?.effectiveTrackPoints || [],
    effectiveMatches
  );

  // 自动按首个匹配照片或首航点切换国内外底图，确保国内坐标系纠偏对齐道路
  const firstMatched = effectiveMatches.find(
    (m) => Number.isFinite(m.matchedLat) && Number.isFinite(m.matchedLon)
  );
  const anchorGps = firstMatched
    ? { latitude: firstMatched.matchedLat, longitude: firstMatched.matchedLon }
    : trackPts[0]
      ? { latitude: trackPts[0].lat, longitude: trackPts[0].lon }
      : null;
  if (fitView && anchorGps) {
    autoSwitchProviderForGps(anchorGps);
  }

  const allBoundsLatLngs = [];

  if (trackPts.length >= 2) {
    const polyLatLngs = trackPts.map((pt) => toProviderLatLng(mapProvider, pt.lat, pt.lon));
    allBoundsLatLngs.push(...polyLatLngs);
    trackPreviewHaloLine = L.polyline(polyLatLngs, {
      color: '#ffffff',
      weight: 5.5,
      opacity: 0.78,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false,
    }).addTo(map);
    trackPreviewDashedLine = L.polyline(polyLatLngs, {
      color: '#2563eb',
      weight: 3,
      opacity: 0.9,
      dashArray: '7, 7',
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false,
    }).addTo(map);
  } else if (trackPts.length === 1) {
    allBoundsLatLngs.push(toProviderLatLng(mapProvider, trackPts[0].lat, trackPts[0].lon));
  }

  // 对话框中采样展示的轨迹航点以轻量小圆点标出，便于对照
  const sampledRows = Array.isArray(result?.timelineRows)
    ? result.timelineRows.filter((r) => r.kind === 'track' && r.point)
    : [];
  if (sampledRows.length > 0) {
    trackPreviewDotsGroup = L.layerGroup().addTo(map);
    for (const r of sampledRows) {
      const pt = r.point;
      const ll = toProviderLatLng(mapProvider, pt.lat, pt.lon);
      L.circleMarker(ll, {
        radius: 3.2,
        color: '#ffffff',
        weight: 1.3,
        fillColor: '#1d4ed8',
        fillOpacity: 0.9,
        interactive: false,
      }).addTo(trackPreviewDotsGroup);
    }
  }

  for (const m of effectiveMatches) {
    if (Number.isFinite(m.matchedLat) && Number.isFinite(m.matchedLon)) {
      allBoundsLatLngs.push(toProviderLatLng(mapProvider, m.matchedLat, m.matchedLon));
    }
  }

  if (fitView && allBoundsLatLngs.length > 0) {
    userFocusedMap = true;
    if (allBoundsLatLngs.length === 1) {
      map.setView(allBoundsLatLngs[0], Math.min(mapProvider.maxZoom, 15), { animate: false });
    } else {
      const bounds = L.latLngBounds(allBoundsLatLngs);
      map.fitBounds(bounds, {
        padding: [52, 52],
        maxZoom: Math.min(mapProvider.maxZoom, 17),
        animate: false,
      });
    }
    updateZoomUI();
  }

  syncTrackPreviewMarkersOnly();
}

/** 胶片条点选照片时，令对应的地图预览 Marker（或所在聚合点）轻微闪烁两下。 */
function pulseTrackPreviewMarkerForPhoto(photoIndex) {
  if (!map || !trackMatchState.mapPreviewActive) return;
  const preview = getTrackPreviewGpsForPhoto(state.photos[photoIndex]);
  if (!preview?.gps) {
    showToast('该照片尚未匹配到轨迹坐标（可点击顶部“返回”微调时区或时钟）', 'info', 2400);
    return;
  }

  const targetLatLng = toProviderLatLng(mapProvider, preview.gps.latitude, preview.gps.longitude);
  if (!map.getBounds().pad(-0.08).contains(targetLatLng)) {
    map.panTo(targetLatLng, { animate: !prefersReducedMotion(), duration: 0.45 });
  }

  const marker = trackPreviewMarkerByPhotoIndex.get(photoIndex);
  const el = marker?.getElement?.();
  const pin = el?.querySelector?.('.futo-pin');
  if (!pin) return;

  if (trackMarkerPulseTimer) {
    window.clearTimeout(trackMarkerPulseTimer);
    trackMarkerPulseTimer = 0;
  }
  document.querySelectorAll('.futo-pin.is-marker-pulse').forEach((node) => {
    node.classList.remove('is-marker-pulse');
  });
  void pin.offsetWidth;
  pin.classList.add('is-marker-pulse');
  trackMarkerPulseTimer = window.setTimeout(() => {
    trackMarkerPulseTimer = 0;
    pin.classList.remove('is-marker-pulse');
  }, 1200);
}

/** 轨迹地图预览态下切换查看参与匹配的照片（更新左上大图、左下 EXIF 与顶部坐标，可触发 Marker 闪烁）。 */
function selectPhotoInTrackMapPreview(photoIndex, { pulseMarker = true, scrollThumb = false } = {}) {
  if (!trackMatchState.mapPreviewActive) return;
  if (!isPhotoInTrackPreview(photoIndex)) return;
  const photo = state.photos[photoIndex];
  if (!photo) return;

  state.selectedIndex = photoIndex;
  state.selectedIndices = new Set([photoIndex]);
  state.selectionAnchor = photoIndex;

  const previewInfo = getTrackPreviewGpsForPhoto(photo);
  const previewGps = previewInfo?.gps || null;
  const placeLabel =
    typeof formatPreviewLocationText === 'function'
      ? formatPreviewLocationText(photo)
      : previewGps
        ? `${formatCoord(previewGps.latitude, 'N', 'S')}, ${formatCoord(previewGps.longitude, 'E', 'W')}（${previewInfo.label}）`
        : previewInfo?.label || '未匹配轨迹坐标';

  const altText = `${photo.title} — ${placeLabel}`;
  if (typeof setPreviewImageSmooth === 'function') {
    setPreviewImageSmooth(photo.src || FALLBACK_PREVIEW, altText);
  } else if (els.previewImage) {
    delete els.previewImage.dataset.fallback;
    els.previewImage.src = photo.src || FALLBACK_PREVIEW;
    els.previewImage.alt = altText;
  }
  if (typeof schedulePreloadAdjacentPreviews === 'function') {
    schedulePreloadAdjacentPreviews(photoIndex);
  }
  if (photo.needsFullPreview && photo.filePath && !photo._fetchingFullPreview && api?.getHighResPreview) {
    photo._fetchingFullPreview = true;
    const targetPath = photo.filePath;
    void api
      .getHighResPreview(targetPath)
      .then((res) => {
        photo._fetchingFullPreview = false;
        if (!res?.ok || !res.previewUrl) return;
        photo.src = res.previewUrl;
        photo.previewKind = res.previewKind || 'embedded';
        photo.needsFullPreview = false;
        const activePhoto = state.photos[state.selectedIndex];
        if (activePhoto && activePhoto.filePath === targetPath && els.previewImage) {
          if (typeof setPreviewImageSmooth === 'function') {
            setPreviewImageSmooth(res.previewUrl, els.previewImage.alt);
          } else {
            delete els.previewImage.dataset.fallback;
            els.previewImage.src = res.previewUrl;
          }
        }
      })
      .catch(() => {
        photo._fetchingFullPreview = false;
      });
  }
  if (els.previewCounter) {
    const subPos = trackMatchState.participantOrderedIndices.indexOf(photoIndex);
    const subTotal = trackMatchState.participantOrderedIndices.length;
    els.previewCounter.textContent =
      subPos >= 0
        ? `预览 ${formatIndex(subPos)} / ${String(subTotal).padStart(2, '0')}（#${formatIndex(photoIndex)}）`
        : `${formatIndex(photoIndex)} / ${String(state.photos.length).padStart(2, '0')}`;
  }
  if (els.previewIndex) els.previewIndex.textContent = formatIndex(photoIndex);
  if (els.previewTitle) els.previewTitle.textContent = photo.title;
  if (els.previewLocation) {
    els.previewLocation.textContent = placeLabel;
    els.previewLocation.title = placeLabel;
  }

  forEachVisibleThumb((thumb, idx) => {
    const active = idx === photoIndex;
    thumb.classList.toggle('is-active', active);
    thumb.classList.toggle('is-selected', active);
    thumb.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  if (scrollThumb) {
    scrollToThumbIndex(photoIndex, { behavior: prefersReducedMotion() ? 'auto' : 'smooth', align: 'center' });
  }

  renderExif(photo);

  // 同步顶部照片坐标胶囊与左下角地图信息卡
  if (previewGps) {
    const place =
      typeof getCachedReversePlace === 'function'
        ? getCachedReversePlace(previewGps.latitude, previewGps.longitude)
        : '';
    headerTargetGps = { latitude: previewGps.latitude, longitude: previewGps.longitude };
    if (els.mapHeaderCoords) {
      const base = `${previewGps.latitude.toFixed(5)}, ${previewGps.longitude.toFixed(5)}`;
      els.mapHeaderCoords.textContent = place ? `${base} · ${place}` : base;
    }
    if (els.mapCoordChip) els.mapCoordChip.hidden = false;
    if (els.mapSpotKicker) els.mapSpotKicker.textContent = previewInfo.label;
    if (els.mapSpotTitle) els.mapSpotTitle.textContent = photo.title;
    if (els.mapSpotCoords) {
      const alt = Number.isFinite(previewGps.altitude) ? ` · ${previewGps.altitude.toFixed(1)} m` : '';
      const baseSpot = `${formatCoord(previewGps.latitude, 'N', 'S')}, ${formatCoord(previewGps.longitude, 'E', 'W')}${alt}`;
      if (typeof renderSpotCoordsWithPlace === 'function') {
        renderSpotCoordsWithPlace(els.mapSpotCoords, baseSpot, place);
      } else {
        els.mapSpotCoords.textContent = place ? `${baseSpot} · ${place}` : baseSpot;
      }
    }
    if (!place && typeof requestActivePhotoReverseGeocode === 'function') {
      const reqLat = previewGps.latitude;
      const reqLng = previewGps.longitude;
      requestActivePhotoReverseGeocode(reqLat, reqLng, () => {
        if (!trackMatchState.mapPreviewActive || state.selectedIndex !== photoIndex) return;
        selectPhotoInTrackMapPreview(photoIndex, { pulseMarker: false, scrollThumb: false });
      });
    }
  } else {
    headerTargetGps = null;
    if (els.mapCoordChip) els.mapCoordChip.hidden = true;
    if (els.mapSpotKicker) els.mapSpotKicker.textContent = '轨迹预览';
    if (els.mapSpotTitle) els.mapSpotTitle.textContent = photo.title;
    if (els.mapSpotCoords) els.mapSpotCoords.textContent = previewInfo?.label || '未匹配到轨迹坐标';
  }

  if (pulseMarker) {
    pulseTrackPreviewMarkerForPhoto(photoIndex);
  }
}

function stepPhotoInTrackMapPreview(delta) {
  const list = trackMatchState.participantOrderedIndices;
  if (!trackMatchState.mapPreviewActive || list.length === 0) return;
  const pos = list.indexOf(state.selectedIndex);
  const nextPos = pos === -1 ? 0 : (pos + delta + list.length) % list.length;
  selectPhotoInTrackMapPreview(list[nextPos], { pulseMarker: true, scrollThumb: true });
}

function enterTrackMapPreview() {
  if (!trackMatchState.lastResult || trackMatchState.points.length === 0) return;
  hideTrackThumbTooltip();
  rebuildTrackParticipantIndices();
  if (trackMatchState.participantOrderedIndices.length === 0) return;

  if (!trackMatchState.savedMapView && map) {
    const center = fromProviderLatLng(mapProvider, map.getCenter());
    trackMatchState.savedMapView = {
      providerId: mapProvider.id,
      layer: mapLayerType,
      latitude: center.latitude,
      longitude: center.longitude,
      zoom: map.getZoom(),
    };
  }

  trackMatchState.prevLeftBottomTab = typeof leftBottomTab === 'string' ? leftBottomTab : 'exif';
  const selectedPaths = [];
  for (const idx of state.selectedIndices) {
    const p = state.photos[idx];
    if (p?.filePath) selectedPaths.push(normalizeClientPathKey(p.filePath));
  }
  const activePhoto = state.photos[state.selectedIndex];
  const anchorPhoto = state.photos[state.selectionAnchor];
  trackMatchState.savedSelection = {
    selectedIndex: state.selectedIndex,
    selectedIndices: new Set(state.selectedIndices),
    selectionAnchor: state.selectionAnchor,
    selectedPath: activePhoto?.filePath ? normalizeClientPathKey(activePhoto.filePath) : '',
    selectedPaths,
    anchorPath: anchorPhoto?.filePath ? normalizeClientPathKey(anchorPhoto.filePath) : '',
  };

  if (els.trackMatchOverlay) els.trackMatchOverlay.hidden = true;

  // 先切回 EXIF 标签再置入预览锁，并统一冻结无关工作台控件与主进程菜单
  if (typeof setLeftBottomTab === 'function') {
    setLeftBottomTab('exif', { persist: false });
  }
  trackMatchState.mapPreviewActive = true;
  setTrackPreviewUiFrozen(true);

  // 暂时隐藏常规模式的普通 Marker，只保留干净的轨迹预览图层
  hideMapContextMenu();
  hideFilmstripContextMenu();
  clearActiveMarker();
  clearGroupMarkers();
  clearSelectionMarkers();

  updateTrackPreviewTopbarUI();
  updateActionState();
  syncHistoryState();
  renderVirtualFilmstrip({ forceUpdate: true });

  const firstParticipant = trackMatchState.participantOrderedIndices[0];
  renderTrackPreviewOnMap({ fitView: true });
  selectPhotoInTrackMapPreview(firstParticipant, { pulseMarker: false, scrollThumb: true });
}

function returnFromTrackMapPreviewToDialog() {
  if (!trackMatchState.mapPreviewActive) return;
  if (typeof setPreviewExpanded === 'function') setPreviewExpanded(false);
  exitTrackMapPreviewMode({ restoreSelection: true, restoreTab: true, restoreMapView: true });
  recomputeAndRenderTrackMatch();
  if (els.trackMatchOverlay) els.trackMatchOverlay.hidden = false;
  syncHistoryState();
}

async function handleImportTrackForSelection() {
  if (busy.save || busy.open) return;
  if (folderProgressiveLoading) {
    showToast('正在后台读取照片信息，请等待读取完成（或点击“× 停止”）后再导入轨迹', 'warning', 2800);
    return;
  }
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
  trackMatchState.manualOverrides.clear();
  invalidateEffectiveTrackCache();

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
  syncHistoryState();
}

function confirmApplyTrackMatch() {
  if (busy.save || busy.open) {
    showToast('正在执行其他文件操作，请稍候再应用轨迹', 'info', 2000);
    return;
  }
  const appliedFromMapPreview = Boolean(trackMatchState.mapPreviewActive);
  const effectiveMatches = getEffectiveTrackMatches();
  if (effectiveMatches.length === 0) return;

  appliedManualOverrides.clear();

  // 按 filePath 或对象引用重新定位当前 state.photos 下标，防止弹窗期间发生排序或失败项移除导致索引错位。
  const indexByPath = new Map();
  state.photos.forEach((photo, idx) => {
    if (photo?.filePath) indexByPath.set(normalizeClientPathKey(photo.filePath), idx);
  });

  const historyItems = [];
  for (const m of effectiveMatches) {
    if (!['exact', 'snap', 'interpolate', 'boundary', 'manual'].includes(m.status)) continue;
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
    const historyItem = {
      index: currentIndex,
      before: { tempGps: beforeTemp },
      after: { tempGps: afterTemp },
    };
    historyItems.push(historyItem);
    if (m.status === 'manual' && m.photoKey) {
      appliedManualOverrides.set(m.photoKey, {
        folderPath: currentFolderPathClient,
        filePath: photo.filePath || '',
        lat: afterTemp.latitude,
        lon: afterTemp.longitude,
        historyItem,
      });
    }
  }

  closeTrackMatchDialog({ restoreMapView: !appliedFromMapPreview });
  if (appliedFromMapPreview && typeof scheduleSaveMapState === 'function') {
    scheduleSaveMapState(0);
  }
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
  if (isTrackMapPreviewActive()) return;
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
    caps.canConvertGcjToWgs ||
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
  if (els.filmCtxConvertGcjToWgs) els.filmCtxConvertGcjToWgs.hidden = !caps.canConvertGcjToWgs;
  if (els.filmCtxReloadGps) els.filmCtxReloadGps.hidden = !caps.canReloadGps;
  if (els.filmCtxClearGps) els.filmCtxClearGps.hidden = !caps.canClear;
  if (els.filmCtxSep) {
    els.filmCtxSep.hidden =
      !(caps.canInput || caps.canImportTrack || caps.canConvertGcjToWgs || caps.canReloadGps || caps.canClear) ||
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

async function copySelectedGps() {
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
  const clipText = `${copiedGps.latitude.toFixed(6)}, ${copiedGps.longitude.toFixed(6)}`;
  let clipOk = true;
  if (api?.writeClipboardText) {
    try {
      const res = await api.writeClipboardText(clipText);
      clipOk = Boolean(res?.ok);
    } catch {
      clipOk = false;
    }
  } else if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(clipText);
    } catch {
      clipOk = false;
    }
  }
  updateCopiedGpsUI();
  syncHistoryState();
  const alt = Number.isFinite(copiedGps.altitude) ? `，海拔 ${copiedGps.altitude.toFixed(1)} m` : '';
  if (clipOk) {
    showToast(`已复制 GPS 信息：${clipText}${alt}（已同步到系统剪贴板）`, 'success', 2800);
  } else {
    showToast(`已在应用内复制 GPS 信息：${clipText}${alt}（写入系统剪贴板失败）`, 'warning', 3200);
  }
}

function cancelCopiedGps() {
  hideFilmstripContextMenu();
  if (isTrackMapPreviewActive()) return;
  if (!copiedGps) return;
  copiedGps = null;
  updateCopiedGpsUI();
  syncHistoryState();
  showToast('已取消应用内复制的 GPS 信息（系统剪贴板内容需手动清除）', 'info', 2400);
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
  if (trackMatchState.mapPreviewActive) {
    closeTrackMatchDialog();
  }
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
