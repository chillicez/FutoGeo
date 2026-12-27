'use strict';

/* --------------------------------------------------------------------------
   渲染层坐标反查（逆地理编码）客户端：
   - 维护量化坐标缓存与单点防抖，避免快速翻页积压远程请求；
   - 支持 GPX / KML 预览对话框批量预查（本地库与缓存秒出）+ 纯远程后台 2 秒/次非阻塞渐进填充；
   - 仅用于界面文本展示，绝不修改照片 GPS 或写入磁盘。
   -------------------------------------------------------------------------- */

const rendererReverseGeoCache = new Map(); // cacheKey -> display string
let activePhotoReverseDebounceTimer = 0;
let activePhotoReverseToken = 0;
let trackReverseSessionToken = 0;
const trackRemoteQueue = new Map(); // coordId -> { coordId, lat, lon }
let trackRemoteDrainRunning = false;
let trackRemoteSubscriber = null; // { wantedIds: Set, doneIds: Set, total: number, onCoordResolved, onProgress }

function getEffectiveReverseLanguage(cfg = mapServices?.reverseGeocode) {
  const configured = cfg?.language || 'system';
  if (configured === 'zh' || configured === 'en' || configured === 'ja') return configured;
  const navLang = String(navigator?.language || '').toLowerCase();
  if (navLang.startsWith('zh')) return 'zh';
  if (navLang.startsWith('ja')) return 'ja';
  if (navLang.startsWith('en')) return 'en';
  return 'en';
}

function isReverseGeocodeEnabled() {
  return Boolean(mapServices?.reverseGeocode?.enabled);
}

function makeRendererReverseKey(lat, lon) {
  const revCfg = mapServices?.reverseGeocode || {};
  const lang = getEffectiveReverseLanguage(revCfg);
  const tdt = lang !== 'zh' && revCfg.useTiandituForNonZh ? '|tdt' : '';
  return `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}|${lang}${tdt}`;
}

function makeCoordBucketId(lat, lon) {
  return `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
}

function getCachedReversePlace(lat, lon) {
  if (!isReverseGeocodeEnabled()) return '';
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return '';
  return rendererReverseGeoCache.get(makeRendererReverseKey(lat, lon)) || '';
}

function putRendererReverseCache(lat, lon, display) {
  if (!display) return;
  const key = makeRendererReverseKey(lat, lon);
  if (rendererReverseGeoCache.has(key)) rendererReverseGeoCache.delete(key);
  rendererReverseGeoCache.set(key, display);
  if (rendererReverseGeoCache.size > 2000) {
    const oldest = rendererReverseGeoCache.keys().next().value;
    if (oldest !== undefined) rendererReverseGeoCache.delete(oldest);
  }
}

function clearRendererReverseGeoCache() {
  rendererReverseGeoCache.clear();
  activePhotoReverseToken += 1;
  trackReverseSessionToken += 1;
  trackRemoteQueue.clear();
  trackRemoteSubscriber = null;
  if (activePhotoReverseDebounceTimer) {
    window.clearTimeout(activePhotoReverseDebounceTimer);
    activePhotoReverseDebounceTimer = 0;
  }
}

/**
 * 为当前选中照片请求坐标反查（自动防抖并忽略过期响应）。
 * 若命中前端缓存则立即返回字符串；否则后台异步查询并在完成后回调 onResolved(display)。
 */
function requestActivePhotoReverseGeocode(lat, lon, onResolved) {
  if (activePhotoReverseDebounceTimer) {
    window.clearTimeout(activePhotoReverseDebounceTimer);
    activePhotoReverseDebounceTimer = 0;
  }
  if (!isReverseGeocodeEnabled() || !api?.reverseGeocode) return '';
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return '';

  const cached = getCachedReversePlace(lat, lon);
  if (cached) return cached;

  const token = ++activePhotoReverseToken;
  const delay = mapServices?.reverseGeocode?.useLocalDb !== false ? 30 : 250;
  activePhotoReverseDebounceTimer = window.setTimeout(async () => {
    activePhotoReverseDebounceTimer = 0;
    try {
      const res = await api.reverseGeocode(Number(lat), Number(lon), { allowRemote: true });
      if (token !== activePhotoReverseToken || !isReverseGeocodeEnabled()) return;
      if (res?.ok && res.display) {
        putRendererReverseCache(lat, lon, res.display);
        if (typeof onResolved === 'function') onResolved(res.display);
      }
    } catch {
      // 反查失败静默忽略，保留经纬度显示。
    }
  }, delay);
  return '';
}

/** 独立轻量反查（供搜索结果、复制坐标等辅助位置使用，不干扰当前照片防抖）。 */
function requestReverseGeocodeOnce(lat, lon, onResolved) {
  if (!isReverseGeocodeEnabled() || !api?.reverseGeocode) return '';
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return '';
  const cached = getCachedReversePlace(lat, lon);
  if (cached) return cached;
  const targetKey = makeRendererReverseKey(lat, lon);
  void api
    .reverseGeocode(Number(lat), Number(lon), { allowRemote: true })
    .then((res) => {
      if (!isReverseGeocodeEnabled() || makeRendererReverseKey(lat, lon) !== targetKey) return;
      if (res?.ok && res.display) {
        putRendererReverseCache(lat, lon, res.display);
        if (typeof onResolved === 'function') onResolved(res.display);
      }
    })
    .catch(() => {});
  return '';
}

/**
 * 胶片条悬浮窗专用坐标反查：
 * - 本地/缓存模式（allowRemote: false）：立即命中离线库与持久化缓存，零网络排队；
 * - 远程模式（allowRemote: true）：携带 dropIfRateLimited: true，触发 2 秒限速时直接跳过不入队。
 */
function requestHoverReverseGeocode(lat, lon, { allowRemote = false, onResolved = null } = {}) {
  if (!isReverseGeocodeEnabled() || !api?.reverseGeocode) return '';
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return '';
  const cached = getCachedReversePlace(lat, lon);
  if (cached) return cached;
  const targetKey = makeRendererReverseKey(lat, lon);
  void api
    .reverseGeocode(Number(lat), Number(lon), {
      allowRemote: Boolean(allowRemote),
      dropIfRateLimited: Boolean(allowRemote),
    })
    .then((res) => {
      if (!isReverseGeocodeEnabled() || makeRendererReverseKey(lat, lon) !== targetKey) return;
      if (res?.ok && res.display) {
        putRendererReverseCache(lat, lon, res.display);
        if (typeof onResolved === 'function') onResolved(res.display, res);
      }
    })
    .catch(() => {});
  return '';
}

function cancelTrackDialogReverseLookup() {
  trackReverseSessionToken += 1;
  trackRemoteSubscriber = null;
  trackRemoteQueue.clear();
}

function notifyTrackRemoteProgress(sub) {
  if (sub && typeof sub.onProgress === 'function') {
    sub.onProgress({ done: sub.doneIds.size, total: sub.total });
  }
}

async function drainTrackRemoteQueue() {
  if (trackRemoteDrainRunning) return;
  trackRemoteDrainRunning = true;
  try {
    while (trackRemoteQueue.size > 0) {
      if (!isReverseGeocodeEnabled() || !trackRemoteSubscriber) {
        trackRemoteQueue.clear();
        break;
      }
      // 优先取当前订阅者仍在等待的坐标；已不再需要的直接跳过
      let nextItem = null;
      for (const [cid, entry] of trackRemoteQueue.entries()) {
        if (trackRemoteSubscriber.wantedIds.has(cid)) {
          nextItem = entry;
          trackRemoteQueue.delete(cid);
          break;
        }
        trackRemoteQueue.delete(cid);
      }
      if (!nextItem) break;

      const cached = getCachedReversePlace(nextItem.lat, nextItem.lon);
      if (cached) {
        const sub = trackRemoteSubscriber;
        if (sub && sub.wantedIds.has(nextItem.coordId)) {
          sub.doneIds.add(nextItem.coordId);
          if (typeof sub.onCoordResolved === 'function') sub.onCoordResolved(nextItem.coordId, cached);
          notifyTrackRemoteProgress(sub);
        }
        continue;
      }

      try {
        const single = await api.reverseGeocode(nextItem.lat, nextItem.lon, { allowRemote: true });
        if (!isReverseGeocodeEnabled()) break;
        if (single?.ok && single.display) {
          putRendererReverseCache(nextItem.lat, nextItem.lon, single.display);
        }
        const sub = trackRemoteSubscriber;
        if (sub && sub.wantedIds.has(nextItem.coordId)) {
          sub.doneIds.add(nextItem.coordId);
          if (single?.ok && single.display && typeof sub.onCoordResolved === 'function') {
            sub.onCoordResolved(nextItem.coordId, single.display);
          }
          notifyTrackRemoteProgress(sub);
        }
      } catch {
        const sub = trackRemoteSubscriber;
        if (sub && sub.wantedIds.has(nextItem.coordId)) {
          sub.doneIds.add(nextItem.coordId);
          notifyTrackRemoteProgress(sub);
        }
      }
    }
  } finally {
    trackRemoteDrainRunning = false;
  }
}

/**
 * GPX / KML 对话框批量反查：
 * 1. 先批量命中前端缓存、主进程本地离线库与持久化远程缓存（毫秒级完成）；
 * 2. 若仍有未命中项（如纯远程模式），将坐标并入去重后的后台限速队列，重算时自动复用队列并汇报进度。
 */
async function startTrackDialogReverseLookup(coordsList, onCoordResolved, onProgress) {
  const token = ++trackReverseSessionToken;
  if (!isReverseGeocodeEnabled() || !api?.reverseGeocodeBatch || !Array.isArray(coordsList) || coordsList.length === 0) {
    if (typeof onProgress === 'function') onProgress({ done: 0, total: 0 });
    return;
  }

  const toQuery = [];
  const seen = new Set();
  for (const item of coordsList) {
    const lat = Number(item?.lat);
    const lon = Number(item?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const coordId = makeCoordBucketId(lat, lon);
    if (seen.has(coordId)) continue;
    seen.add(coordId);

    const cached = getCachedReversePlace(lat, lon);
    if (cached) {
      if (typeof onCoordResolved === 'function') onCoordResolved(coordId, cached);
    } else {
      toQuery.push({ coordId, lat, lon });
    }
  }

  if (toQuery.length === 0) {
    if (typeof onProgress === 'function') onProgress({ done: 0, total: 0 });
    return;
  }

  let batchRes = null;
  try {
    batchRes = await api.reverseGeocodeBatch(toQuery, { allowRemote: false });
  } catch {
    if (typeof onProgress === 'function') onProgress({ done: 0, total: 0 });
    return;
  }
  if (token !== trackReverseSessionToken || !isReverseGeocodeEnabled() || !batchRes?.ok) return;

  const hits = batchRes.results || {};
  for (const item of toQuery) {
    const hit = hits[item.coordId];
    if (hit?.display) {
      putRendererReverseCache(item.lat, item.lon, hit.display);
      if (typeof onCoordResolved === 'function') onCoordResolved(item.coordId, hit.display);
    }
  }

  const pending = Array.isArray(batchRes.pending) ? batchRes.pending : [];
  if (pending.length === 0) {
    trackRemoteSubscriber = null;
    if (typeof onProgress === 'function') onProgress({ done: 0, total: 0 });
    return;
  }

  const wantedIds = new Set();
  for (const item of pending) {
    wantedIds.add(item.coordId);
    if (!trackRemoteQueue.has(item.coordId)) {
      trackRemoteQueue.set(item.coordId, { coordId: item.coordId, lat: item.lat, lon: item.lon });
    }
  }
  trackRemoteSubscriber = {
    wantedIds,
    doneIds: new Set(),
    total: wantedIds.size,
    onCoordResolved,
    onProgress,
  };
  notifyTrackRemoteProgress(trackRemoteSubscriber);
  void drainTrackRemoteQueue();
}
