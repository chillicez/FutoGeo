'use strict';

/* --------------------------------------------------------------------------
   临时坐标分组 Marker：同一坐标的所有临时赋值共用一个常驻 Marker，
   每个坐标随机分配一个常用颜色；点击 Marker 定位到对应照片 / 第一张照片。
   -------------------------------------------------------------------------- */

const GROUP_COLOR_COMMON = [
  { name: '红', main: '#ea4335', deep: '#b3261e', glow: 'rgba(234, 67, 53, 0.42)' },
  { name: '绿', main: '#34a853', deep: '#188038', glow: 'rgba(52, 168, 83, 0.4)' },
  { name: '紫', main: '#9334e6', deep: '#6a1bb8', glow: 'rgba(147, 52, 230, 0.38)' },
  { name: '青', main: '#0097a7', deep: '#006978', glow: 'rgba(0, 151, 167, 0.38)' },
  { name: '粉', main: '#e91e63', deep: '#ad1457', glow: 'rgba(233, 30, 99, 0.38)' },
  { name: '琥珀', main: '#f9a825', deep: '#c17900', glow: 'rgba(249, 168, 37, 0.42)' },
];
const GROUP_COLOR_EXTRA = [
  { name: '橙', main: '#fb8c00', deep: '#c65f00', glow: 'rgba(251, 140, 0, 0.4)' },
  { name: '靛蓝', main: '#5e35b1', deep: '#3f2382', glow: 'rgba(94, 53, 177, 0.38)' },
  { name: '青绿', main: '#00acc1', deep: '#007c91', glow: 'rgba(0, 172, 193, 0.38)' },
  { name: '棕', main: '#8d6e63', deep: '#5f4339', glow: 'rgba(141, 110, 99, 0.38)' },
];

/** 为新的临时坐标挑选颜色：优先在常用色中随机取未使用的颜色，避免一开始出现奇怪颜色。 */
function pickGroupColor(key) {
  const existing = groupColorByKey.get(key);
  if (existing) return existing;

  const usedNames = new Set(Array.from(groupColorByKey.values()).map((color) => color.name));
  let candidates = GROUP_COLOR_COMMON.filter((color) => !usedNames.has(color.name));
  if (candidates.length === 0) {
    candidates = GROUP_COLOR_EXTRA.filter((color) => !usedNames.has(color.name));
  }
  if (candidates.length === 0) {
    candidates = [...GROUP_COLOR_COMMON, ...GROUP_COLOR_EXTRA];
  }
  const color = candidates[Math.floor(Math.random() * candidates.length)];
  groupColorByKey.set(key, color);
  return color;
}

function getTempGpsGroupKey(gps) {
  return `${Number(gps.latitude).toFixed(6)},${Number(gps.longitude).toFixed(6)}`;
}

/** 按临时坐标聚合所有照片，返回坐标 key → { key, latitude, longitude, altitude, indices }。 */
function getTempGpsGroups() {
  const groups = new Map();
  state.photos.forEach((photo, index) => {
    const temp = photo?.tempGps;
    if (!hasValidGps(temp)) return;
    const key = getTempGpsGroupKey(temp);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        latitude: Number(temp.latitude),
        longitude: Number(temp.longitude),
        altitude: Number.isFinite(temp.altitude) ? Number(temp.altitude) : null,
        indices: [],
      };
      groups.set(key, group);
    }
    group.indices.push(index);
    if (group.altitude === null && Number.isFinite(temp.altitude)) {
      group.altitude = Number(temp.altitude);
    }
  });
  return groups;
}

function getCurrentTempGroupKey() {
  const photo = state.photos[state.selectedIndex];
  const temp = photo?.tempGps;
  if (!hasValidGps(temp)) return null;
  return getTempGpsGroupKey(temp);
}

function createGroupMarkerIcon(color, isCurrent) {
  const style = `--pin-main:${color.main};--pin-deep:${color.deep};--pin-glow:${color.glow};`;
  return L.divIcon({
    className: 'futo-marker futo-group-marker',
    html:
      `<div class="futo-pin is-temp futo-group-pin${isCurrent ? ' is-current' : ''}" style="${style}">` +
      '<span class="futo-pin-pulse"></span><span class="futo-pin-body"><span class="futo-pin-dot"></span></span></div>',
    iconSize: [36, 36],
    iconAnchor: [18, 34],
  });
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function describeGroupTooltip(group) {
  const count = group.indices.length;
  const first = group.indices[0] + 1;
  const title = count > 1 ? `临时坐标 · ${count} 张照片（第 ${first} 张起）` : `临时坐标 · 第 ${first} 张照片`;
  const altitude = Number.isFinite(group.altitude) ? ` · 海拔 ${Number(group.altitude).toFixed(1)} m` : '';
  const coords = `${formatCoord(group.latitude, 'N', 'S')}, ${formatCoord(group.longitude, 'E', 'W')}`;
  return `<strong>${escapeHtml(title)}</strong><br>${escapeHtml(coords + altitude)}<br>点击定位到胶片条`;
}

/** 点击分组 Marker：选中该坐标对应的照片（多张时主选中第一张），并把胶片条滚动到第一张。 */
function handleGroupMarkerClick(key) {
  const group = getTempGpsGroups().get(key);
  if (!group || group.indices.length === 0) return;
  const nextSelection = new Set(group.indices.filter((index) => index >= 0 && index < state.photos.length));
  if (nextSelection.size === 0) return;

  const firstIndex = Math.min(...nextSelection);
  state.selectedIndex = firstIndex;
  state.selectedIndices = nextSelection;
  state.selectionAnchor = firstIndex;
  updateSelection({ animatePreview: true, scrollThumb: true, focusMap: false });
}

/** 根据当前临时赋值同步所有分组 Marker：新增、移动、更新颜色 / 高亮 / 提示，并移除已无赋值的坐标。 */
function syncGroupMarkers() {
  if (!map) return;
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) return;
  const groups = getTempGpsGroups();
  const currentKey = getCurrentTempGroupKey();

  groupMarkers.forEach((marker, key) => {
    if (!groups.has(key)) {
      marker.remove();
      groupMarkers.delete(key);
    }
  });

  groups.forEach((group, key) => {
    const color = pickGroupColor(key);
    const isCurrent = key === currentKey;
    const latlng = toProviderLatLng(mapProvider, group.latitude, group.longitude);
    const iconState = `${isCurrent ? 'current' : 'idle'}|${color.main}`;
    const tooltip = describeGroupTooltip(group);
    let marker = groupMarkers.get(key);

    if (!marker) {
      marker = L.marker(latlng, {
        icon: createGroupMarkerIcon(color, isCurrent),
        interactive: true,
        draggable: true,
        keyboard: false,
        zIndexOffset: isCurrent ? 900 : 700,
      }).addTo(map);
      marker.__futoKey = key;
      marker.__futoIconState = iconState;
      marker.__futoTooltip = tooltip;
      marker.bindTooltip(tooltip, {
        direction: 'top',
        offset: [0, -32],
        opacity: 0.96,
        className: 'futo-marker-tip',
      });
      let origLatLng = null;
      marker.on('dragstart', () => {
        origLatLng = marker.getLatLng();
      });
      marker.on('drag', () => {
        updateLiveDragCoordReadout(marker.getLatLng());
      });
      marker.on('dragend', () => {
        const currentGroup = getTempGpsGroups().get(marker.__futoKey);
        const indices = currentGroup ? currentGroup.indices : [];
        applyMarkerDragResult(indices, marker.getLatLng(), { marker, origLatLng });
      });
      marker.on('click', () => {
        if (Date.now() - lastMarkerDragEndAt < 250) return;
        handleGroupMarkerClick(marker.__futoKey);
      });
      groupMarkers.set(key, marker);
      return;
    }

    marker.setLatLng(latlng);
    if (marker.__futoIconState !== iconState) {
      marker.setIcon(createGroupMarkerIcon(color, isCurrent));
      marker.setZIndexOffset(isCurrent ? 900 : 700);
      marker.__futoIconState = iconState;
    }
    if (marker.__futoTooltip !== tooltip) {
      marker.setTooltipContent(tooltip);
      marker.__futoTooltip = tooltip;
    }
  });
}

function clearGroupMarkers() {
  groupMarkers.forEach((marker) => marker.remove());
  groupMarkers.clear();
  groupColorByKey.clear();
}

/* --------------------------------------------------------------------------
   多选照片 GPS Marker、网格聚合与点击闪烁胶片条缩略图
   -------------------------------------------------------------------------- */

function getSelectedGpsItems() {
  const indices = Array.from(state.selectedIndices)
    .filter((index) => index >= 0 && index < state.photos.length)
    .sort((a, b) => a - b);
  const items = [];
  for (const index of indices) {
    const photo = state.photos[index];
    const gpsState = getPhotoGpsState(photo);
    if (hasValidGps(gpsState.gps)) {
      items.push({ index, photo, gps: gpsState.gps, gpsState });
    }
  }
  return items;
}

function clearSelectionMarkers() {
  selectionMarkers.forEach((marker) => marker.remove());
  selectionMarkers.clear();
}

function setMapLockZoom(locked, { toast = '' } = {}) {
  mapLockZoom = Boolean(locked);
  if (els.mapLockZoomCheck) els.mapLockZoomCheck.checked = mapLockZoom;
  if (toast) showToast(toast, 'info', 2600);
}

function setMapLockProvider(locked) {
  mapLockProvider = Boolean(locked);
  if (els.mapLockProviderCheck) els.mapLockProviderCheck.checked = mapLockProvider;
}

function pulseThumbs(indices) {
  if (!Array.isArray(indices) || indices.length === 0) return;
  if (pulseTimer) {
    window.clearTimeout(pulseTimer);
    pulseTimer = 0;
  }
  const reduced = prefersReducedMotion();
  const className = reduced ? 'is-pulse-static' : 'is-pulse';

  forEachVisibleThumb((el) => {
    el.classList.remove('is-pulse', 'is-pulse-static');
  });

  const sorted = [...indices].sort((a, b) => a - b);
  scrollToThumbIndex(sorted[0], {
    behavior: reduced ? 'auto' : 'smooth',
    align: 'center',
  });

  // 强制重排以保证连续点击同一 Marker 也能重新触发闪烁动画。
  void els.filmstripTrack.offsetWidth;

  sorted.forEach((index) => {
    const thumb = getThumbElement(index);
    thumb?.classList.add(className);
  });

  pulseTimer = window.setTimeout(() => {
    pulseTimer = 0;
    sorted.forEach((index) => {
      const thumb = getThumbElement(index);
      thumb?.classList.remove('is-pulse', 'is-pulse-static');
    });
  }, reduced ? 1000 : 1550);
}

function createSelectionMarkerIcon(color, count, isTemp = false) {
  const isCluster = count > 1;
  const style = `--pin-main:${color.main};--pin-deep:${color.deep};--pin-glow:${color.glow};`;
  const badge = isCluster ? `<span class="futo-sel-count">${count}</span>` : '';
  return L.divIcon({
    className: 'futo-marker futo-selection-marker',
    html:
      `<div class="futo-pin futo-group-pin futo-sel-pin${isTemp ? ' is-temp' : ''}${isCluster ? ' is-cluster' : ''}" style="${style}">` +
      '<span class="futo-pin-pulse"></span><span class="futo-pin-body"><span class="futo-pin-dot"></span></span>' +
      `${badge}</div>`,
    iconSize: [36, 36],
    iconAnchor: [18, 34],
  });
}

function describeSelectionTooltip(cluster, { draggable = false } = {}) {
  const count = cluster.items.length;
  const first = cluster.items[0];
  const coords = `${formatCoord(cluster.latitude, 'N', 'S')}, ${formatCoord(cluster.longitude, 'E', 'W')}`;
  if (count > 1) {
    const hint = draggable ? '同坐标 · 可直接拖动调整或点击闪烁提示' : '点击在胶片条中闪烁提示';
    return (
      `<strong>${escapeHtml(`已选 ${count} 张照片（第 ${first.index + 1} 张起）`)}</strong>` +
      `<br>${escapeHtml(coords)}<br>${hint}`
    );
  }
  return (
    `<strong>${escapeHtml(`#${formatIndex(first.index)} ${first.photo.title}`)}</strong>` +
    `<br>${escapeHtml(coords)}<br>点击在胶片条中闪烁提示`
  );
}

/**
 * 判断聚合桶内所有照片坐标是否在小数点后 5 位完全相同：
 * 同坐标照片无论放大多少倍都无法拆分，允许整体拖动并同步修改全部照片坐标。
 */
function areClusterCoordsIdentical(items) {
  if (!Array.isArray(items) || items.length <= 1) return true;
  const ref = items[0]?.gps;
  if (!hasValidGps(ref)) return false;
  const refLat = Number(ref.latitude).toFixed(5);
  const refLng = Number(ref.longitude).toFixed(5);
  return items.every((item) => {
    const g = item?.gps;
    return hasValidGps(g) && Number(g.latitude).toFixed(5) === refLat && Number(g.longitude).toFixed(5) === refLng;
  });
}

/**
 * 同步多选照片的 GPS Marker：
 * - 仅当选中照片中含 GPS 的数量 >= 2 时显示；
 * - 已由临时分组 Marker 覆盖的坐标不重复绘制；
 * - 使用 O(n) 屏幕像素网格分桶聚合位置很近的照片。
 */
function syncSelectionMarkers() {
  if (!map) return;
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) return;
  const selectedGps = getSelectedGpsItems();
  if (selectedGps.length <= 1) {
    clearSelectionMarkers();
    return;
  }

  // 避免与常驻的临时分组 Marker 重叠遮挡。
  const tempKeys = new Set(getTempGpsGroups().keys());
  const candidates = selectedGps.filter((item) => {
    if (item.gpsState.isTemp && tempKeys.has(getTempGpsGroupKey(item.gps))) return false;
    return true;
  });

  if (candidates.length === 0) {
    clearSelectionMarkers();
    return;
  }

  const buckets = new Map();
  for (const item of candidates) {
    const latlng = toProviderLatLng(mapProvider, item.gps.latitude, item.gps.longitude);
    const point = map.latLngToContainerPoint(latlng);
    const gx = Math.floor(point.x / CLUSTER_PIXEL_SIZE);
    const gy = Math.floor(point.y / CLUSTER_PIXEL_SIZE);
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
  const clusters = Array.from(buckets.values()).map((bucket) => {
    const count = bucket.items.length;
    return {
      key: bucket.key,
      items: bucket.items,
      firstIndex: bucket.items[0].index,
      latitude: bucket.sumLat / count,
      longitude: bucket.sumLng / count,
    };
  });
  clusters.sort((a, b) => a.firstIndex - b.firstIndex);

  clearSelectionMarkers();
  clusters.forEach((cluster, idx) => {
    const color = palette[idx % palette.length];
    const latlng = toProviderLatLng(mapProvider, cluster.latitude, cluster.longitude);
    const count = cluster.items.length;
    const anyTemp = cluster.items.some((item) => item.gpsState.isTemp);
    const isCluster = count > 1;
    const canDrag = !isCluster || areClusterCoordsIdentical(cluster.items);
    const marker = L.marker(latlng, {
      icon: createSelectionMarkerIcon(color, count, anyTemp),
      interactive: true,
      draggable: canDrag,
      keyboard: false,
      zIndexOffset: 800 + Math.min(count, 50),
    }).addTo(map);
    marker.bindTooltip(describeSelectionTooltip(cluster, { draggable: canDrag }), {
      direction: 'top',
      offset: [0, -32],
      opacity: 0.96,
      className: 'futo-marker-tip',
    });
    const indices = cluster.items.map((item) => item.index);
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
        applyMarkerDragResult(indices, marker.getLatLng(), { marker, origLatLng });
      });
    }
    marker.on('click', () => {
      if (Date.now() - lastMarkerDragEndAt < 250) return;
      pulseThumbs(indices);
    });
    selectionMarkers.set(cluster.key, marker);
  });
}

/**
 * 多选超过 1 张含 GPS 照片时自动调整视野：
 * - 跨国多选以主选中照片（否则第一张含 GPS）决定底图；
 * - 若当前「锁定比例」无法容纳全部选中照片，自动解除锁定并取消勾选。
 */
function focusMapOnSelection(selectedGps, primaryPhotoGps) {
  if (!map || selectedGps.length <= 1) return;
  userFocusedMap = true;
  startupInitialFocusPending = false;
  autoSwitchProviderForGps(primaryPhotoGps || selectedGps[0].gps);

  const lats = selectedGps.map((item) => item.gps.latitude);
  const lngs = selectedGps.map((item) => item.gps.longitude);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const latSpan = maxLat - minLat;
  const lngSpan = maxLng - minLng;

  const latlngs = selectedGps.map((item) => toProviderLatLng(mapProvider, item.gps.latitude, item.gps.longitude));
  const bounds = L.latLngBounds(latlngs);
  const extremeSpan = lngSpan > 160 || latSpan > 110;
  // 计算当前视口真正能容纳全部选中照片的最大缩放级别（仅受底图 maxZoom 限制，不被 MAP_PHOTO_ZOOM=14 截断）
  const rawBoundsZoom = extremeSpan
    ? mapProvider.minZoom
    : map.getBoundsZoom(bounds, false, L.point(64, 64));
  const maxFitZoom = extremeSpan
    ? mapProvider.minZoom
    : Math.min(mapProvider.maxZoom, Math.max(mapProvider.minZoom, rawBoundsZoom));
  // 未锁定比例时：若当前本来就放大在高于 14 级观察细节，且照片彼此接近，保留当前缩放上限避免强行缩回 Z14
  const currentZoom = map.getZoom();
  const targetMaxZoom = Math.min(mapProvider.maxZoom, Math.max(MAP_PHOTO_ZOOM, currentZoom));

  if (mapLockZoom && maxFitZoom < currentZoom - 0.01) {
    setMapLockZoom(false, { toast: '所选照片范围超出当前比例，已自动解除比例锁定' });
  }

  const reduced =
    prefersReducedMotion() || (typeof isPreviewExpanded === 'function' && isPreviewExpanded());
  if (extremeSpan) {
    const center = bounds.getCenter();
    if (reduced) map.setView(center, mapProvider.minZoom, { animate: false });
    else map.flyTo(center, mapProvider.minZoom, { duration: 0.7, easeLinearity: 0.25 });
    return;
  }

  if (mapLockZoom) {
    const center = bounds.getCenter();
    const zoom = Math.min(mapProvider.maxZoom, Math.max(mapProvider.minZoom, map.getZoom()));
    if (reduced) map.setView(center, zoom, { animate: false });
    else map.flyTo(center, zoom, { duration: 0.65, easeLinearity: 0.25 });
    return;
  }

  if (reduced) {
    map.fitBounds(bounds, { padding: [48, 48], maxZoom: targetMaxZoom, animate: false });
  } else {
    map.flyToBounds(bounds, { padding: [48, 48], maxZoom: targetMaxZoom, duration: 0.75 });
  }
}

function updateZoomUI() {
  if (!map) return;
  const zoom = map.getZoom();
  els.zoomReadout.textContent = `Z${Number.isInteger(zoom) ? zoom : zoom.toFixed(1)}`;
  els.zoomInBtn.disabled = zoom >= mapProvider.maxZoom - 0.01;
  els.zoomOutBtn.disabled = zoom <= mapProvider.minZoom + 0.01;
}

function getMapStateSnapshot() {
  if (!map) return null;
  const center = fromProviderLatLng(mapProvider, map.getCenter());
  return {
    providerId: mapProvider.id,
    layer: mapLayerType,
    latitude: center.latitude,
    longitude: center.longitude,
    zoom: map.getZoom(),
    lockProvider: Boolean(mapLockProvider),
  };
}

function scheduleSaveMapState(delay = MAP_STATE_SAVE_DELAY) {
  if (!map) return;
  // 轨迹地图预览期间不向磁盘写入临时预览视野与自动切换的底图，防止污染 map-state.json
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) return;
  if (mapStateSaveTimer) window.clearTimeout(mapStateSaveTimer);
  mapStateSaveTimer = window.setTimeout(() => {
    mapStateSaveTimer = 0;
    const snapshot = getMapStateSnapshot();
    if (snapshot && api?.saveMapState) {
      api.saveMapState(snapshot).catch(() => {});
    }
  }, delay);
}

function flushMapState() {
  if (mapStateSaveTimer) {
    window.clearTimeout(mapStateSaveTimer);
    mapStateSaveTimer = 0;
  }
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) return;
  const snapshot = getMapStateSnapshot();
  if (snapshot && api?.saveMapState) {
    api.saveMapState(snapshot).catch(() => {});
  }
}

/** 选中含 GPS 的照片：在坐标处显示 Marker，并平滑移动到该点、缩放至 14。 */
/** 按照片所在区域自动切换国内外底图（仅在当前接口与区域不匹配时切换）。 */
function autoSwitchProviderForGps(gps) {
  if (mapLockProvider || !mapServices?.autoSwitchRegion || !gps) return;
  const inChina = !isOutOfChina(gps.latitude, gps.longitude);
  const preferredId = inChina ? mapServices.domesticProvider : mapServices.overseasProvider;
  const fallbackIds = inChina ? ['amap', 'tencent'] : ['esri', 'osm'];

  const providers = getAvailableProviders();
  const target =
    providers.find((provider) => provider.id === preferredId) ||
    fallbackIds.map((id) => providers.find((provider) => provider.id === id)).find(Boolean) ||
    providers.find((provider) => inChina ? provider.crs === 'gcj02' : provider.crs === 'wgs84');
  if (target && target.id !== mapProvider.id) applyProvider(target.id, mapLayerType);
}

function focusMapOnGps(gps, variant = 'normal', { showMarker = true } = {}) {
  if (!map) return;
  userFocusedMap = true;
  autoSwitchProviderForGps(gps);
  if (showMarker) showActiveMarker(gps, variant);
  const latlng = toProviderLatLng(mapProvider, gps.latitude, gps.longitude);
  const useStartupScale = startupInitialFocusPending;
  startupInitialFocusPending = false;
  const targetZoom = mapLockZoom
    ? Math.min(mapProvider.maxZoom, Math.max(mapProvider.minZoom, map.getZoom()))
    : resolveDefaultZoom(mapProvider, gps.latitude);
  const sameSpot = map.getCenter().distanceTo(latlng) < 2 && Math.abs(map.getZoom() - targetZoom) < 0.01;
  if (sameSpot) return;
  if (useStartupScale || prefersReducedMotion() || (typeof isPreviewExpanded === 'function' && isPreviewExpanded())) {
    map.setView(latlng, targetZoom, { animate: false });
  } else {
    map.flyTo(latlng, targetZoom, { duration: 0.85, easeLinearity: 0.25 });
  }
}

function setMapLayer(layerType) {
  if (!map) return;
  const next = layerType === 'street' ? 'street' : 'satellite';
  if (next === mapLayerType) return;
  mapLayerType = next;
  setTileLayer(mapProvider, mapLayerType);
  scheduleSaveMapState(0);
}

function applyProvider(providerId, layerType = mapLayerType, { save = true } = {}) {
  if (!map) return;
  const nextProvider = getProvider(providerId);
  const nextLayer = layerType === 'street' ? 'street' : 'satellite';
  if (nextProvider.id === mapProvider.id && nextLayer === mapLayerType) return;

  const canonical = fromProviderLatLng(mapProvider, map.getCenter());
  const zoom = Math.min(nextProvider.maxZoom, Math.max(nextProvider.minZoom, map.getZoom()));

  mapProvider = nextProvider;
  mapLayerType = nextLayer;
  map.setMinZoom(mapProvider.minZoom);
  map.setMaxZoom(mapProvider.maxZoom);
  setTileLayer(mapProvider, mapLayerType);

  const target = toProviderLatLng(mapProvider, canonical.latitude, canonical.longitude);
  map.setView(target, zoom, { animate: false });

  if (activeMarker) {
    const photo = state.photos[state.selectedIndex];
    const gps = getPhotoGps(photo);
    if (gps) activeMarker.setLatLng(toProviderLatLng(mapProvider, gps.latitude, gps.longitude));
  }
  // 切换地图接口（如 WGS-84 ↔ GCJ-02）后，同步重算所有临时坐标分组 Marker 与多选 Marker 的位置。
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
    renderTrackPreviewOnMap({ fitView: false });
  } else {
    syncGroupMarkers();
    syncSelectionMarkers();
  }
  if (searchMarker && searchResultGps) {
    searchMarker.setLatLng(toProviderLatLng(mapProvider, searchResultGps.latitude, searchResultGps.longitude));
  }
  updateZoomUI();
  if (save) scheduleSaveMapState(0);
}

function resetMapView() {
  if (!map) return;
  if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
    renderTrackPreviewOnMap({ fitView: true });
    return;
  }
  userFocusedMap = true;
  startupInitialFocusPending = false;
  const photo = state.photos[state.selectedIndex];
  const gps = getPhotoGps(photo);
  const reduced = prefersReducedMotion();
  const selectedGps = getSelectedGpsItems();
  if (selectedGps.length > 1) {
    // 多选且有超过 1 张含 GPS 照片时：由多选/聚合 Marker 展示，并按需调整视野。
    clearActiveMarker();
    focusMapOnSelection(selectedGps, gps);
    syncSelectionMarkers();
    return;
  }
  clearSelectionMarkers();

  if (gps) {
    const latlng = toProviderLatLng(mapProvider, gps.latitude, gps.longitude);
    const zoom = resolveDefaultZoom(mapProvider, gps.latitude);
    if (reduced) map.setView(latlng, zoom, { animate: false });
    else map.flyTo(latlng, zoom, { duration: 0.6, easeLinearity: 0.25 });
    return;
  }
  if (homeView) {
    const latlng = toProviderLatLng(mapProvider, homeView.latitude, homeView.longitude);
    const zoom = Math.min(mapProvider.maxZoom, Math.max(mapProvider.minZoom, homeView.zoom || MAP_DEFAULT_ZOOM));
    if (reduced) map.setView(latlng, zoom, { animate: false });
    else map.flyTo(latlng, zoom, { duration: 0.6, easeLinearity: 0.25 });
  }
}

function bindMapEvents() {
  if (!map) return;
  map.on('zoomend', () => {
    updateZoomUI();
    if (typeof isTrackMapPreviewActive === 'function' && isTrackMapPreviewActive()) {
      syncTrackPreviewMarkersOnly();
    } else {
      syncSelectionMarkers();
    }
    scheduleSaveMapState();
  });
  map.on('moveend', () => scheduleSaveMapState());
  map.on('dragstart', () => {
    userFocusedMap = true;
    startupInitialFocusPending = false;
  });

  // 右键菜单：在地图任意位置右键弹出「将选中照片添加到该坐标」。
  map.on('contextmenu', handleMapContextMenu);
  map.on('click', hideMapContextMenu);
  map.on('movestart zoomstart', hideMapContextMenu);

  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(() => {
      if (map) map.invalidateSize({ animate: false });
    });
    observer.observe(els.mapViewport);
  } else {
    window.addEventListener('resize', () => map?.invalidateSize({ animate: false }));
  }
}

/**
 * 根据「初始地图比例」设置计算程序启动时的 Leaflet 缩放级别：
 * - 'restore'：优先恢复上次关闭时的缩放级别，无记录时使用程序默认（MAP_DEFAULT_ZOOM）
 * - 'default'：始终使用程序默认（MAP_DEFAULT_ZOOM）
 * - 数值（米，如 '50' ~ '500000'）：按当前纬度与比例尺基准宽度（约 100px）换算缩放级别，
 *   若超出底图支持的最大分辨率则自动夹取到底图 maxZoom。
 */
function resolveStartupZoom(provider, latitude, savedZoom = null) {
  const minZ = Number.isFinite(provider?.minZoom) ? provider.minZoom : 3;
  const maxZ = Number.isFinite(provider?.maxZoom) ? provider.maxZoom : 18;
  const clampZ = (z) => Math.min(maxZ, Math.max(minZ, z));
  const mode = String(mapServices?.startupScale || 'restore');

  if (mode === 'restore') {
    const hasSaved =
      savedZoom !== null && savedZoom !== undefined && savedZoom !== '' && Number.isFinite(Number(savedZoom));
    return hasSaved ? clampZ(Number(savedZoom)) : clampZ(MAP_DEFAULT_ZOOM);
  }
  if (mode === 'default') {
    return clampZ(MAP_DEFAULT_ZOOM);
  }

  const meters = Number(mode);
  if (Number.isFinite(meters) && meters > 0) {
    const latRad = ((Number.isFinite(Number(latitude)) ? Number(latitude) : 0) * Math.PI) / 180;
    const cosLat = Math.max(0.1, Math.cos(latRad));
    const computed = Math.round(Math.log2((156543.03392 * cosLat * 100) / meters));
    return clampZ(computed);
  }
  return clampZ(MAP_DEFAULT_ZOOM);
}

/**
 * 「默认地图比例」：程序启动之外，点击照片、国内外底图切换、搜索定位、点击坐标条、复位按钮等
 * 所有定位 / 移动地图的操作都遵循该比例（多选适配视野、手动缩放、轨迹预览除外）。
 * 'restore' 模式沿用上次关闭时的缩放级别（无记录时为 MAP_PHOTO_ZOOM）。
 */
function resolveDefaultZoom(provider, latitude) {
  const minZ = Number.isFinite(provider?.minZoom) ? provider.minZoom : 3;
  const maxZ = Number.isFinite(provider?.maxZoom) ? provider.maxZoom : 18;
  const mode = String(mapServices?.startupScale || 'restore');
  if (mode === 'restore') {
    const z = Number.isFinite(Number(startupSavedZoom)) && startupSavedZoom !== null ? Number(startupSavedZoom) : MAP_PHOTO_ZOOM;
    return Math.min(maxZ, Math.max(minZ, z));
  }
  return resolveStartupZoom(provider, latitude, startupSavedZoom);
}

/** 初次运行：尝试通过 IP 粗略定位显示当前位置；失败则显示计算机时区的大城市。不添加 Marker。 */
async function resolveInitialLocation(fallback, savedZoom = null) {
  let current = null;
  try {
    current = await api?.getCurrentLocation?.();
  } catch {
    current = null;
  }
  if (userFocusedMap || !map) return;

  if (current && Number.isFinite(current.latitude) && Number.isFinite(current.longitude)) {
    const { latitude, longitude } = current;
    const targetZoom = resolveStartupZoom(mapProvider, latitude, savedZoom);
    homeView = { latitude, longitude, zoom: targetZoom };
    map.setView(toProviderLatLng(mapProvider, latitude, longitude), targetZoom, { animate: false });
    updateZoomUI();
    scheduleSaveMapState(0);
    const place = [current.city, current.country].filter(Boolean).join('，') || '当前位置';
    showToast(`已根据网络定位显示当前位置附近：${place}`, 'info', 3400);
    return;
  }

  const fallbackZoom = resolveStartupZoom(mapProvider, fallback.latitude, savedZoom);
  homeView = { latitude: fallback.latitude, longitude: fallback.longitude, zoom: fallbackZoom };
  map.setView(
    toProviderLatLng(mapProvider, fallback.latitude, fallback.longitude),
    fallbackZoom,
    { animate: false }
  );
  updateZoomUI();
  scheduleSaveMapState(0);
  showToast(`未能获取当前位置，已显示时区城市：${fallback.name}`, 'info', 3600);
}

async function initMap() {
  if (!window.L) {
    showToast('地图组件加载失败，请检查 vendor/leaflet 资源', 'error', 4000);
    return;
  }

  const fallback = getTimezoneCity();
  let saved = null;
  try {
    saved = await api?.getMapState?.();
  } catch {
    saved = null;
  }

  let initialCenter;
  let initialZoom;
  const savedLat = Number(saved?.latitude ?? saved?.center?.latitude);
  const savedLng = Number(saved?.longitude ?? saved?.center?.longitude);
  const savedZoom =
    saved?.zoom !== null && saved?.zoom !== undefined && saved?.zoom !== '' && Number.isFinite(Number(saved?.zoom))
      ? Number(saved.zoom)
      : null;
  startupSavedZoom = savedZoom;
  startupInitialFocusPending = false;
  setMapLockProvider(Boolean(saved?.lockProvider));
  if (saved && Number.isFinite(savedLat) && Number.isFinite(savedLng)) {
    mapProvider = getProvider(saved.providerId);
    const savedLayer = saved.layer ?? saved.layerType;
    mapLayerType = savedLayer === 'street' ? 'street' : 'satellite';
    initialCenter = { latitude: savedLat, longitude: savedLng };
    initialZoom = resolveStartupZoom(mapProvider, initialCenter.latitude, savedZoom);
    homeView = { latitude: initialCenter.latitude, longitude: initialCenter.longitude, zoom: initialZoom };
  } else {
    mapProvider = getProvider(mapServices?.defaultProvider || MAP_DEFAULT_PROVIDER);
    mapLayerType = mapServices?.defaultLayer === 'street' ? 'street' : 'satellite';
    initialCenter = { latitude: fallback.latitude, longitude: fallback.longitude };
    initialZoom = resolveStartupZoom(mapProvider, initialCenter.latitude, savedZoom);
    homeView = { latitude: initialCenter.latitude, longitude: initialCenter.longitude, zoom: initialZoom };
  }

  map = L.map(els.leafletMap, {
    center: toProviderLatLng(mapProvider, initialCenter.latitude, initialCenter.longitude),
    zoom: initialZoom,
    minZoom: mapProvider.minZoom,
    maxZoom: mapProvider.maxZoom,
    zoomControl: false,
    attributionControl: false,
    worldCopyJump: true,
  });

  populateProviderSelect();
  setTileLayer(mapProvider, mapLayerType);
  L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 130 }).addTo(map);
  bindMapEvents();
  updateZoomUI();

  const startupLocation = mapServices?.startupLocation || 'restore';
  if (startupLocation === 'ip') {
    resolveInitialLocation(fallback, savedZoom);
  } else if (startupLocation === 'timezone') {
    if (saved) {
      const tzZoom = resolveStartupZoom(mapProvider, fallback.latitude, savedZoom);
      homeView = { latitude: fallback.latitude, longitude: fallback.longitude, zoom: tzZoom };
      map.setView(toProviderLatLng(mapProvider, fallback.latitude, fallback.longitude), tzZoom, {
        animate: false,
      });
      updateZoomUI();
    }
    showToast(`已显示时区城市：${fallback.name}`, 'info', 3000);
  } else if (!saved) {
    // 「恢复上次位置」在没有历史记录时先尝试 IP，失败回退时区城市。
    resolveInitialLocation(fallback, savedZoom);
  }
}
