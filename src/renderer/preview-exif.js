'use strict';

/* --------------------------------------------------------------------------
   选中状态与各区域渲染（含预解码零闪烁预览图切换与相邻照片预热）
   -------------------------------------------------------------------------- */

const PREVIEW_PRELOAD_CACHE_LIMIT = 8;
const previewPreloadCache = new Map(); // src -> { img, readyPromise }
let previewSwapToken = 0;
let previewNeighborTimer = 0;

function clearPreviewPreloadCache() {
  previewSwapToken += 1;
  if (previewNeighborTimer) {
    window.clearTimeout(previewNeighborTimer);
    previewNeighborTimer = 0;
  }
  previewPreloadCache.clear();
}

function preloadSinglePreviewUrl(src) {
  if (!src || typeof Image !== 'function' || src === FALLBACK_PREVIEW) return null;
  if (previewPreloadCache.has(src)) {
    const existing = previewPreloadCache.get(src);
    previewPreloadCache.delete(src);
    previewPreloadCache.set(src, existing);
    return existing;
  }
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
  const readyPromise = (
    typeof img.decode === 'function'
      ? img.decode()
      : new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
        })
  ).then(
    () => true,
    () => false
  );
  const entry = { img, readyPromise };
  previewPreloadCache.set(src, entry);
  while (previewPreloadCache.size > PREVIEW_PRELOAD_CACHE_LIMIT) {
    const oldestKey = previewPreloadCache.keys().next().value;
    if (oldestKey === undefined) break;
    previewPreloadCache.delete(oldestKey);
  }
  return entry;
}

function schedulePreloadAdjacentPreviews(centerIndex) {
  if (typeof Image !== 'function' || state.photos.length <= 1) return;
  if (previewNeighborTimer) window.clearTimeout(previewNeighborTimer);
  previewNeighborTimer = window.setTimeout(() => {
    previewNeighborTimer = 0;
    const total = state.photos.length;
    if (total <= 1) return;
    const inTrackPreview = typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive();
    const neighborIndices = [];
    if (inTrackPreview && Array.isArray(trackMatchState?.participantOrderedIndices)) {
      const list = trackMatchState.participantOrderedIndices;
      const pos = list.indexOf(centerIndex);
      if (pos !== -1 && list.length > 1) {
        neighborIndices.push(list[(pos + 1) % list.length], list[(pos - 1 + list.length) % list.length]);
      }
    } else {
      neighborIndices.push((centerIndex + 1) % total, (centerIndex - 1 + total) % total);
    }
    for (const idx of neighborIndices) {
      const p = state.photos[idx];
      if (p?.src && p.src !== FALLBACK_PREVIEW) {
        preloadSinglePreviewUrl(p.src);
      }
    }
  }, 24);
}

/**
 * 后台预解码后再原子替换 #previewImage.src：
 * 解码完成前保持上一张照片稳定显示（不清空纹路、不塌陷宽高、不做半透明背景闪烁），
 * 彻底消除大图放大浏览与常规切换时的白屏/灰底闪烁。
 */
function setPreviewImageSmooth(targetSrc, altText = '') {
  if (!els.previewImage) return;
  const src = targetSrc || FALLBACK_PREVIEW;
  els.previewImage.alt = altText;

  if (els.previewImage.getAttribute('src') === src && els.previewImage.dataset.fallback !== '1') {
    previewSwapToken += 1;
    return;
  }

  if (typeof Image !== 'function' || src === FALLBACK_PREVIEW) {
    previewSwapToken += 1;
    delete els.previewImage.dataset.fallback;
    els.previewImage.src = src;
    return;
  }

  const token = ++previewSwapToken;
  const entry = preloadSinglePreviewUrl(src);
  if (!entry || (entry.img.complete && entry.img.naturalWidth > 0)) {
    delete els.previewImage.dataset.fallback;
    els.previewImage.src = src;
    return;
  }

  void entry.readyPromise.then((ok) => {
    if (token !== previewSwapToken || !els.previewImage) return;
    if (ok) {
      delete els.previewImage.dataset.fallback;
      els.previewImage.src = src;
    } else {
      els.previewImage.dataset.fallback = '1';
      els.previewImage.src = FALLBACK_PREVIEW;
    }
  });
}

function updateActionState() {
  const tempCount = state.photos.filter((photo) => hasValidGps(photo?.tempGps)).length;
  const inTrackPreview = typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive();

  els.openFolderBtn.disabled = busy.open || busy.save || inTrackPreview;
  els.saveGpsBtn.disabled = busy.open || busy.save || folderProgressiveLoading || inTrackPreview || tempCount === 0;
  syncFilmstripSortUI();
  if (inTrackPreview) {
    els.saveGpsBtn.title = '正在地图预览轨迹，请先点击顶部「应用」或「返回」';
  } else if (busy.save) {
    els.saveGpsBtn.title = '正在保存 GPS…';
  } else if (folderProgressiveLoading) {
    els.saveGpsBtn.title = '正在后台读取照片信息，完成后可保存 GPS';
  } else if (tempCount > 0) {
    els.saveGpsBtn.title = `将 ${tempCount} 张照片的临时坐标写入文件（常规格式与 DNG 写原文件，专有 RAW 写同名 XMP 伴生文件）`;
  } else {
    els.saveGpsBtn.title = '暂无坐标赋值：请先在地图上右键将选中照片添加到坐标';
  }
}

function setBusy(kind, value) {
  busy[kind] = value;
  els.openFolderBtn.classList.toggle('is-busy', busy.open);
  els.saveGpsBtn.classList.toggle('is-busy', busy.save);
  updateActionState();
}

function formatPreviewLocationText(photo) {
  if (!photo) return '—';
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
    const previewInfo =
      typeof getTrackPreviewGpsForPhoto === 'function' ? getTrackPreviewGpsForPhoto(photo) : null;
    const previewGps = previewInfo?.gps || null;
    if (!previewGps) return previewInfo?.label || '未匹配轨迹坐标';
    const base = `${formatCoord(previewGps.latitude, 'N', 'S')}, ${formatCoord(previewGps.longitude, 'E', 'W')}（${previewInfo.label}）`;
    const place =
      typeof getCachedReversePlace === 'function'
        ? getCachedReversePlace(previewGps.latitude, previewGps.longitude)
        : '';
    return place ? `${base} · ${place}` : base;
  }

  const loc = photo.location;
  const gpsState = getPhotoGpsState(photo);
  const gps = gpsState.gps;
  if (!gps) return '无 GPS 信息';
  const place =
    typeof getCachedReversePlace === 'function' ? getCachedReversePlace(gps.latitude, gps.longitude) : '';
  if (loc && !gpsState.isTemp) {
    return place && place !== loc.name ? `${loc.name} · ${place}` : loc.name;
  }
  const base = `${formatCoord(gps.latitude, 'N', 'S')}, ${formatCoord(gps.longitude, 'E', 'W')}${gpsState.isTemp ? '（临时）' : ''}`;
  return place ? `${base} · ${place}` : base;
}

function refreshActivePreviewLocation(photo = state.photos[state.selectedIndex]) {
  if (!photo || state.mode === 'empty') return;
  const placeLabel = formatPreviewLocationText(photo);
  if (els.previewLocation) {
    els.previewLocation.textContent = placeLabel;
    els.previewLocation.title = placeLabel;
  }
  if (els.previewImage) {
    els.previewImage.alt = `${photo.title}${placeLabel ? ` — ${placeLabel}` : ''}`;
  }
}

function applyModeUI() {
  const isLocal = state.mode === 'local';
  const isEmpty = state.mode === 'empty';
  document.body.classList.toggle('is-local', isLocal);
  document.body.classList.toggle('is-empty', isEmpty);
  if (els.albumName) els.albumName.textContent = state.albumName;
  if (els.mapChip) els.mapChip.hidden = isEmpty;

  if (els.previewEmpty) els.previewEmpty.hidden = !isEmpty;
  if (els.exifEmpty) els.exifEmpty.hidden = !isEmpty;
  if (els.filmstripEmpty) els.filmstripEmpty.hidden = !isEmpty;
  if (els.previewImage) els.previewImage.style.visibility = isEmpty ? 'hidden' : '';
  if (els.previewPrevBtn) els.previewPrevBtn.hidden = isEmpty;
  if (els.previewNextBtn) els.previewNextBtn.hidden = isEmpty;
  if (els.previewCaption) els.previewCaption.hidden = isEmpty;
  if (typeof syncPreviewNavButtons === 'function') syncPreviewNavButtons();
}

function buildExifRows(photo) {
  const trackPreview =
    typeof getTrackPreviewGpsForPhoto === 'function' ? getTrackPreviewGpsForPhoto(photo) : null;
  const gpsState = getPhotoGpsState(photo);
  const gps = trackPreview ? trackPreview.gps : gpsState.gps;
  const suffix = trackPreview
    ? `（${trackPreview.label}）`
    : gpsState.isTemp
      ? '（临时）'
      : '';
  const place =
    gps && typeof getCachedReversePlace === 'function' ? getCachedReversePlace(gps.latitude, gps.longitude) : '';
  const gpsText = gps
    ? `${formatCoord(gps.latitude, 'N', 'S')}, ${formatCoord(gps.longitude, 'E', 'W')}${suffix}`
    : trackPreview
      ? trackPreview.label || '无匹配坐标'
      : photo.isLocal
        ? '无 GPS 信息'
        : '—';
  const altitudeText =
    gps && Number.isFinite(gps.altitude) ? `${Number(gps.altitude).toFixed(1)} m${suffix}` : '—';

  return [
    ['文件名', photo.fileName || '—', 'is-mono'],
    ['拍摄时间', photo.takenAt || '—', 'is-mono'],
    ['相机型号', photo.camera || '—', ''],
    ['镜头', photo.lens || '—', ''],
    ['光圈', photo.aperture || '—', 'is-mono'],
    ['快门速度', photo.shutter || '—', 'is-mono'],
    ['ISO', photo.iso || '—', 'is-mono'],
    ['焦距', photo.focal || '—', 'is-mono'],
    ['尺寸与大小', `${photo.dimensions || '—'} · ${photo.fileSize || '—'}`, 'is-mono'],
    ['经纬度', gpsText, 'is-mono', place || ''],
    ['海拔', altitudeText, 'is-mono'],
  ];
}

function renderSpotCoordsWithPlace(el, coordText, place) {
  if (!el) return;
  if (!place) {
    el.textContent = coordText;
    return;
  }
  const line1 = document.createTextNode(coordText);
  const line2 = document.createElement('span');
  line2.className = 'coord-place-line';
  line2.textContent = place;
  el.replaceChildren(line1, line2);
}

function renderExif(photo) {
  const rows = buildExifRows(photo);
  const trackPreview =
    typeof getTrackPreviewGpsForPhoto === 'function' ? getTrackPreviewGpsForPhoto(photo) : null;
  const gpsState = getPhotoGpsState(photo);
  const hasGps = trackPreview ? Boolean(trackPreview.gps) : Boolean(gpsState.gps);
  const isTempLike = trackPreview ? Boolean(trackPreview.gps) : gpsState.isTemp;
  const fragment = document.createDocumentFragment();

  rows.forEach(([label, value, valueClass, subLine], index) => {
    const tr = document.createElement('tr');
    if (hasGps && index === 9) {
      tr.className = isTempLike ? 'is-gps is-gps-temp' : 'is-gps';
    } else if (isTempLike && index === 10) {
      tr.className = 'is-gps-temp';
    }

    const labelCell = document.createElement('td');
    labelCell.textContent = EXIF_LABELS[index] || label;

    const valueCell = document.createElement('td');
    if (valueClass) valueCell.className = valueClass;
    if (subLine) {
      valueCell.classList.add('has-multiline');
      const mainText = document.createTextNode(value);
      const placeSpan = document.createElement('span');
      placeSpan.className = 'exif-place-line';
      placeSpan.textContent = subLine;
      valueCell.append(mainText, placeSpan);
      valueCell.title = `${value}\n${subLine}`;
    } else {
      valueCell.textContent = value;
      valueCell.title = value;
    }

    tr.append(labelCell, valueCell);
    fragment.append(tr);
  });

  els.exifTableBody.replaceChildren(fragment);
  els.exifBody.scrollTop = 0;
}

function updateMapHeaderCoordChip() {
  if (!els.mapCoordChip || !els.mapHeaderCoords) return;
  const indices = Array.from(state.selectedIndices).filter((i) => i >= 0 && i < state.photos.length);
  if (indices.length === 0) {
    headerTargetGps = null;
    els.mapCoordChip.hidden = true;
    return;
  }
  const gpsList = indices.map((i) => getPhotoGps(state.photos[i]));
  if (!gpsList.every((item) => hasValidGps(item))) {
    headerTargetGps = null;
    els.mapCoordChip.hidden = true;
    return;
  }
  const ref = gpsList[0];
  const refLat = Number(ref.latitude).toFixed(6);
  const refLng = Number(ref.longitude).toFixed(6);
  const allSame = gpsList.every(
    (item) => Number(item.latitude).toFixed(6) === refLat && Number(item.longitude).toFixed(6) === refLng
  );
  if (!allSame) {
    headerTargetGps = null;
    els.mapCoordChip.hidden = true;
    return;
  }
  headerTargetGps = { latitude: Number(ref.latitude), longitude: Number(ref.longitude) };
  const place = typeof getCachedReversePlace === 'function' ? getCachedReversePlace(ref.latitude, ref.longitude) : '';
  const coordStr = `${formatCoord(ref.latitude, 'N', 'S')} · ${formatCoord(ref.longitude, 'E', 'W')}`;
  els.mapHeaderCoords.textContent = place ? `${coordStr} · ${place}` : coordStr;
  els.mapCoordChip.hidden = false;
}

function refreshActivePhotoSpotlightPlace() {
  const photo = state.photos[state.selectedIndex];
  if (!photo) return;
  const gpsState = getPhotoGpsState(photo);
  const gps = gpsState.gps;
  if (!gps) return;
  const lat = formatCoord(gps.latitude, 'N', 'S');
  const lng = formatCoord(gps.longitude, 'E', 'W');
  const place = typeof getCachedReversePlace === 'function' ? getCachedReversePlace(gps.latitude, gps.longitude) : '';
  if (els.mapSpotCoords) {
    renderSpotCoordsWithPlace(els.mapSpotCoords, `${lat}, ${lng}`, place);
  }
  refreshActivePreviewLocation(photo);
  if (!place && typeof requestActivePhotoReverseGeocode === 'function') {
    const reqLat = gps.latitude;
    const reqLng = gps.longitude;
    requestActivePhotoReverseGeocode(reqLat, reqLng, () => {
      const curr = state.photos[state.selectedIndex];
      const currGps = curr ? getPhotoGpsState(curr).gps : null;
      if (!currGps || currGps.latitude !== reqLat || currGps.longitude !== reqLng) return;
      renderExif(curr);
      updateMapHeaderCoordChip();
      refreshActivePhotoSpotlightPlace();
      refreshActivePreviewLocation(curr);
    });
  }
}

function loadSearchHistory() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(SEARCH_HISTORY_KEY) || '[]');
    if (Array.isArray(raw)) {
      searchHistory = raw.filter((item) => typeof item === 'string' && item.trim()).slice(0, SEARCH_HISTORY_LIMIT);
    }
  } catch {
    searchHistory = [];
  }
}

function saveSearchHistoryItem(query) {
  const q = String(query || '').trim();
  if (!q) return;
  searchHistory = [q, ...searchHistory.filter((item) => item !== q)].slice(0, SEARCH_HISTORY_LIMIT);
  try {
    window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(searchHistory));
  } catch {
    // 忽略存储失败。
  }
}

function hideSearchDropdown() {
  if (els.mapSearchDropdown) els.mapSearchDropdown.hidden = true;
}

function showSearchHistoryDropdown() {
  if (!els.mapSearchDropdown) return;
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
    hideSearchDropdown();
    return;
  }
  if (searchHistory.length === 0) {
    hideSearchDropdown();
    return;
  }
  els.mapSearchDropdown.replaceChildren();
  const header = document.createElement('div');
  header.className = 'map-search-header';
  header.textContent = '搜索历史';
  els.mapSearchDropdown.append(header);
  for (const term of searchHistory) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'map-search-item';
    btn.textContent = term;
    btn.addEventListener('click', () => {
      if (els.mapSearchInput) els.mapSearchInput.value = term;
      void performMapSearch(term);
    });
    els.mapSearchDropdown.append(btn);
  }
  els.mapSearchDropdown.hidden = false;
}

function selectSearchResult(item) {
  if (!map || !item) return;
  hideSearchDropdown();
  userFocusedMap = true;
  startupInitialFocusPending = false;
  searchResultGps = {
    latitude: Number(item.latitude),
    longitude: Number(item.longitude),
    name: String(item.name || ''),
  };

  const latlng = toProviderLatLng(mapProvider, searchResultGps.latitude, searchResultGps.longitude);
  if (searchMarker) {
    searchMarker.setLatLng(latlng);
    searchMarker.setTooltipContent(`<strong>${escapeHtml(searchResultGps.name || '搜索位置')}</strong>`);
  } else {
    searchMarker = L.marker(latlng, {
      icon: L.divIcon({
        className: 'futo-search-marker',
        html: '<div class="futo-search-pin"><div class="futo-search-diamond"><span class="futo-search-core"></span></div></div>',
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      }),
      interactive: true,
      keyboard: false,
      zIndexOffset: 950,
    }).addTo(map);
    searchMarker.bindTooltip(`<strong>${escapeHtml(searchResultGps.name || '搜索位置')}</strong>`, {
      direction: 'top',
      offset: [0, -16],
      opacity: 0.96,
      className: 'futo-marker-tip',
    });
  }

  if (els.searchCoordChip && els.searchHeaderCoords) {
    updateSearchCoordChipUI();
  }

  const zoom = resolveDefaultZoom(mapProvider, searchResultGps.latitude);
  if (prefersReducedMotion()) map.setView(latlng, zoom, { animate: false });
  else map.flyTo(latlng, zoom, { duration: 0.75 });
  showToast(`已定位到：${searchResultGps.name || '搜索位置'}`, 'info', 2400);
}

function updateSearchCoordChipUI() {
  if (!els.searchCoordChip || !els.searchHeaderCoords) return;
  if (!searchResultGps) {
    els.searchCoordChip.hidden = true;
    return;
  }
  const lat = searchResultGps.latitude;
  const lng = searchResultGps.longitude;
  const placeName = searchResultGps.name ? `${searchResultGps.name} · ` : '';
  const revPlace = typeof getCachedReversePlace === 'function' ? getCachedReversePlace(lat, lng) : '';
  const revSuffix = revPlace && revPlace !== searchResultGps.name ? ` · ${revPlace}` : '';
  const text = `搜索：${placeName}${formatCoord(lat, 'N', 'S')} · ${formatCoord(lng, 'E', 'W')}${revSuffix}`;
  els.searchHeaderCoords.textContent = text;
  els.searchCoordChip.title = text;
  els.searchCoordChip.hidden = false;
  if (!revPlace && typeof requestReverseGeocodeOnce === 'function') {
    requestReverseGeocodeOnce(lat, lng, () => {
      if (searchResultGps && searchResultGps.latitude === lat && searchResultGps.longitude === lng) {
        updateSearchCoordChipUI();
      }
    });
  }
}

function showSearchResultsDropdown(results, { message = '', localResults = [], remoteNotice = '', source = 'remote' } = {}) {
  if (!els.mapSearchDropdown) return;
  els.mapSearchDropdown.replaceChildren();
  const remoteList = Array.isArray(results) ? results : [];
  const localList = Array.isArray(localResults) ? localResults : [];

  const appendItems = (list) => {
    for (const item of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'map-search-item';
      const title = document.createElement('span');
      title.textContent = item.name;
      btn.append(title);
      if (item.detail) {
        const detail = document.createElement('span');
        detail.className = 'map-search-item-detail';
        detail.textContent = item.detail;
        btn.append(detail);
      }
      btn.addEventListener('click', () => selectSearchResult(item));
      els.mapSearchDropdown.append(btn);
    }
  };

  if (remoteList.length === 0 && localList.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'map-search-empty';
    empty.textContent = message || '未找到匹配地点';
    els.mapSearchDropdown.append(empty);
    els.mapSearchDropdown.hidden = false;
    return;
  }

  if (remoteNotice && localList.length > 0) {
    const notice = document.createElement('div');
    notice.className = 'map-search-notice';
    notice.textContent = remoteNotice;
    els.mapSearchDropdown.append(notice);

    const divider = document.createElement('div');
    divider.className = 'map-search-divider';
    divider.textContent = '本地索引';
    els.mapSearchDropdown.append(divider);

    appendItems(localList);
    els.mapSearchDropdown.hidden = false;
    return;
  }

  if (remoteList.length > 0) {
    const header = document.createElement('div');
    header.className = 'map-search-header';
    header.textContent =
      source === 'local-exact' ? `本地索引结果（${remoteList.length}）` : `搜索结果（${remoteList.length}）`;
    els.mapSearchDropdown.append(header);
    appendItems(remoteList);
  }

  if (localList.length > 0) {
    const divider = document.createElement('div');
    divider.className = 'map-search-divider';
    divider.textContent = '本地索引';
    els.mapSearchDropdown.append(divider);
    appendItems(localList);
  }

  els.mapSearchDropdown.hidden = false;
}

async function performMapSearch(explicitQuery) {
  if (mapSearchBusy) return;
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) return;
  const query = String(explicitQuery ?? els.mapSearchInput?.value ?? '').trim();
  if (!query) {
    showSearchHistoryDropdown();
    return;
  }
  const engine = els.mapSearchEngine?.value === 'tianditu' ? 'tianditu' : 'nominatim';
  const preferLocal = mapServices?.preferLocalGazetteer !== false;
  if (!preferLocal && engine === 'tianditu' && !mapServices?.tianditu?.token?.trim()) {
    showToast('请先在「设置 → 地图服务」中填写天地图 Token', 'warning', 3200);
    return;
  }
  if (!api?.searchPlace) return;

  mapSearchBusy = true;
  if (els.mapSearchBtn) {
    els.mapSearchBtn.disabled = true;
    els.mapSearchBtn.textContent = '搜索中';
  }
  try {
    saveSearchHistoryItem(query);
    const res = await api.searchPlace(engine, query);
    if (!res?.ok) {
      showToast(res?.error || '搜索失败', res?.missingToken ? 'warning' : 'error', 3400);
      if (res?.error) showSearchResultsDropdown([], { message: res.error });
      return;
    }
    const results = Array.isArray(res.results) ? res.results : [];
    const localResults = Array.isArray(res.localResults) ? res.localResults : [];
    if (results.length === 1 && localResults.length === 0 && !res.remoteNotice) {
      selectSearchResult(results[0]);
      return;
    }
    showSearchResultsDropdown(results, {
      message: res.message,
      localResults,
      remoteNotice: res.remoteNotice || '',
      source: res.source || 'remote',
    });
  } catch (error) {
    showToast(`搜索失败：${getErrorMessage(error)}`, 'error', 3200);
  } finally {
    mapSearchBusy = false;
    if (els.mapSearchBtn) {
      els.mapSearchBtn.disabled = false;
      els.mapSearchBtn.textContent = '搜索';
    }
  }
}

function updateMap(photo, { focusMap = true } = {}) {
  updateMapHeaderCoordChip();
  const loc = photo.location;
  const gpsState = getPhotoGpsState(photo);
  const gps = gpsState.gps;
  const total = state.photos.length;
  let gpsCount = 0;
  let tempCount = 0;
  for (let i = 0; i < total; i += 1) {
    const itemState = getPhotoGpsState(state.photos[i]);
    if (itemState.gps) gpsCount += 1;
    if (itemState.isTemp) tempCount += 1;
  }
  const chipText = tempCount
    ? `${gpsCount} 张含 GPS（${tempCount} 张临时）· 共 ${total} 张`
    : `${gpsCount} 张含 GPS · 共 ${total} 张`;

  els.mapChipText.textContent = chipText;
  els.mapSpotlight?.classList.toggle('is-temp', gpsState.isTemp);

  const selectedGps = getSelectedGpsItems();
  if (selectedGps.length > 1) {
    // 多选且有超过 1 张含 GPS 照片时：由多选/聚合 Marker 展示，并按需调整视野。
    clearActiveMarker();
    if (focusMap) focusMapOnSelection(selectedGps, gps);
    syncSelectionMarkers();
    return;
  }
  clearSelectionMarkers();

  if (gps) {
    const lat = formatCoord(gps.latitude, 'N', 'S');
    const lng = formatCoord(gps.longitude, 'E', 'W');
    if (gpsState.isTemp) {
      els.mapSpotKicker.textContent = gpsState.isOverride ? '临时 GPS · 覆盖原坐标' : '临时 GPS · 尚未写入照片';
      els.mapSpotTitle.textContent = photo.title;
    } else {
      els.mapSpotKicker.textContent = photo.isLocal ? '当前照片 GPS' : '当前照片位置';
      els.mapSpotTitle.textContent = loc ? loc.name : photo.title;
    }
    const place = typeof getCachedReversePlace === 'function' ? getCachedReversePlace(gps.latitude, gps.longitude) : '';
    renderSpotCoordsWithPlace(els.mapSpotCoords, `${lat}, ${lng}`, place);
    if (!place && typeof requestActivePhotoReverseGeocode === 'function') {
      const reqLat = gps.latitude;
      const reqLng = gps.longitude;
      requestActivePhotoReverseGeocode(reqLat, reqLng, () => {
        const curr = state.photos[state.selectedIndex];
        const currGps = curr ? getPhotoGpsState(curr).gps : null;
        if (!currGps || currGps.latitude !== reqLat || currGps.longitude !== reqLng) return;
        renderExif(curr);
        updateMapHeaderCoordChip();
        refreshActivePhotoSpotlightPlace();
        refreshActivePreviewLocation(curr);
      });
    }
    if (gpsState.isTemp) {
      // 临时赋值坐标由常驻的分组 Marker 表示，避免与当前照片 Marker 重叠。
      clearActiveMarker();
      if (focusMap) focusMapOnGps(gps, 'normal', { showMarker: false });
    } else if (focusMap) {
      focusMapOnGps(gps, getMarkerVariant(gpsState));
    } else {
      // 保存 GPS 落盘等 focusMap: false 场景下不移动视野，但必须立即渲染/更新实心 Marker。
      showActiveMarker(gps, getMarkerVariant(gpsState));
    }
    return;
  }

  els.mapSpotKicker.textContent = '未记录位置';
  els.mapSpotTitle.textContent = photo.isLocal ? '该照片不含 GPS 数据' : '等待读取 EXIF';
  els.mapSpotCoords.textContent = photo.isLocal ? 'EXIF 中未找到经纬度信息' : '当前照片尚未解析 GPS 信息';
  clearActiveMarker();
}

function updateSelection({ scrollThumb = false, focusMap = true } = {}) {
  const photo = state.photos[state.selectedIndex];
  if (!photo) return;

  const total = state.photos.length;
  const placeLabel = formatPreviewLocationText(photo);
  const altText = `${photo.title}${placeLabel ? ` — ${placeLabel}` : ''}`;

  setPreviewImageSmooth(photo.src || FALLBACK_PREVIEW, altText);
  schedulePreloadAdjacentPreviews(state.selectedIndex);

  // 视口优先调度：若当前点选照片仍在后台排队，立即 P0 插队提取元数据与高清预览。
  if (folderProgressiveLoading && photo.loadStatus === 'loading' && folderLoadSessionId && api?.prioritizeFolderLoad) {
    void api.prioritizeFolderLoad({
      sessionId: folderLoadSessionId,
      activeIndex: state.selectedIndex,
    });
  } else if (photo.needsFullPreview && photo.filePath && !photo._fetchingFullPreview && api?.getHighResPreview) {
    // 两级渐进：当前点选的 RAW 仅加载了轻量缩略图时，后台按需提取高清 PreviewImage 预解码后无缝替换。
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
          setPreviewImageSmooth(res.previewUrl, els.previewImage.alt);
        }
      })
      .catch(() => {
        photo._fetchingFullPreview = false;
      });
  }

  els.previewCounter.textContent = `${formatIndex(state.selectedIndex)} / ${String(total).padStart(2, '0')}`;
  els.previewIndex.textContent = formatIndex(state.selectedIndex);
  els.previewTitle.textContent = photo.title;
  els.previewLocation.textContent = placeLabel;
  els.previewLocation.title = placeLabel;
  if (typeof syncPreviewNavButtons === 'function') syncPreviewNavButtons();

  forEachVisibleThumb((thumb, index) => {
    const active = index === state.selectedIndex;
    const selected = state.selectedIndices.has(index);
    thumb.classList.toggle('is-active', active);
    thumb.classList.toggle('is-selected', selected);
    thumb.setAttribute('aria-selected', selected ? 'true' : 'false');
  });

  updateFilmCount();

  if (scrollThumb) {
    scrollActiveThumb();
  }

  renderExif(photo);
  updateMap(photo, { focusMap });
  syncGroupMarkers();
  updateActionState();
  syncHistoryState();
  document.title = `${photo.title} · ${state.albumName} — FutoGeo`;

  window.requestAnimationFrame(updateStripButtons);
}

function selectPhoto(index, { scrollThumb = true, animatePreview = true } = {}) {
  const total = state.photos.length;
  if (total === 0) return;
  startupInitialFocusPending = false;

  const nextIndex = ((index % total) + total) % total;
  const samePrimary = nextIndex === state.selectedIndex;
  const alreadySingle = state.selectedIndices.size === 1 && state.selectedIndices.has(nextIndex);
  if (samePrimary && alreadySingle) {
    if (scrollThumb) scrollActiveThumb();
    return;
  }

  state.selectedIndex = nextIndex;
  state.selectedIndices = new Set([nextIndex]);
  state.selectionAnchor = nextIndex;
  updateSelection({ animatePreview: samePrimary ? false : animatePreview, scrollThumb });
}

/**
 * 胶片条点击：
 * - 普通点击：单选；
 * - Ctrl / Cmd + 点击：切换该张的选中状态（至少保留一张）；
 * - Shift + 点击：从上次点击的锚点到当前张连选。
 */
function handleThumbClick(index, event) {
  const total = state.photos.length;
  if (total === 0) return;
  startupInitialFocusPending = false;

  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
    if (!isPhotoInTrackPreview(index)) return;
    selectPhotoInTrackMapPreview(index, { pulseMarker: true, scrollThumb: false });
    return;
  }

  if (event.shiftKey) {
    const anchor = Math.min(Math.max(state.selectionAnchor ?? state.selectedIndex, 0), total - 1);
    const start = Math.min(anchor, index);
    const end = Math.max(anchor, index);
    const next = new Set();
    for (let i = start; i <= end; i += 1) next.add(i);

    state.selectedIndices = next;
    state.selectedIndex = index;
    updateSelection({ animatePreview: true, scrollThumb: false });
    return;
  }

  if (event.ctrlKey || event.metaKey) {
    const next = new Set(state.selectedIndices);

    if (next.has(index)) {
      // 仅剩一张时不允许取消，保证始终有主预览图。
      if (next.size === 1) {
        state.selectedIndex = index;
        state.selectionAnchor = index;
        updateSelection({ animatePreview: false, scrollThumb: false });
        return;
      }
      next.delete(index);
      if (index === state.selectedIndex) {
        state.selectedIndex = Math.max(...next);
      }
    } else {
      next.add(index);
      state.selectedIndex = index;
    }

    state.selectedIndices = next;
    state.selectionAnchor = index;
    updateSelection({ animatePreview: true, scrollThumb: false });
    return;
  }

  selectPhoto(index, { scrollThumb: false, animatePreview: true });
}

function selectAllPhotos() {
  const total = state.photos.length;
  if (total === 0) return;
  const next = new Set();
  for (let i = 0; i < total; i += 1) next.add(i);
  state.selectedIndices = next;
  state.selectionAnchor = 0;
  updateSelection({ animatePreview: false, scrollThumb: false });
}

function deselectAllPhotos() {
  if (state.selectedIndices.size === 0) return;
  state.selectedIndices = new Set();
  forEachVisibleThumb((thumb) => {
    thumb.classList.remove('is-active', 'is-selected');
    thumb.setAttribute('aria-selected', 'false');
  });
  updateMapHeaderCoordChip();
  clearActiveMarker();
  clearSelectionMarkers();
  updateFilmCount();
  updateActionState();
  syncHistoryState();
}

function stepPhoto(delta) {
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
    stepPhotoInTrackMapPreview(delta);
    return;
  }
  selectPhoto(state.selectedIndex + delta);
}
