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

function cancelTrackDialogReverseLookup() {
  trackReverseSessionToken += 1;
}

/**
 * GPX / KML 对话框批量反查：
 * 1. 先批量命中前端缓存、主进程本地离线库与持久化远程缓存（毫秒级完成）；
 * 2. 若仍有未命中项（如纯远程模式），在后台按顺序逐条触发主进程 2 秒/次限速反查并实时回填，不阻塞界面。
 */
async function startTrackDialogReverseLookup(coordsList, onCoordResolved) {
  const token = ++trackReverseSessionToken;
  if (!isReverseGeocodeEnabled() || !api?.reverseGeocodeBatch || !Array.isArray(coordsList) || coordsList.length === 0) {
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

  if (toQuery.length === 0) return;

  let batchRes = null;
  try {
    batchRes = await api.reverseGeocodeBatch(toQuery, { allowRemote: false });
  } catch {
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

  // 纯远程模式或离线未命中项：后台顺序逐条请求（主进程内置 2 秒/次限速 + 磁盘持久化缓存），不阻塞操作。
  const pending = Array.isArray(batchRes.pending) ? batchRes.pending : [];
  for (const item of pending) {
    if (token !== trackReverseSessionToken || !isReverseGeocodeEnabled()) return;
    try {
      const single = await api.reverseGeocode(item.lat, item.lon, { allowRemote: true });
      if (token !== trackReverseSessionToken || !isReverseGeocodeEnabled()) return;
      if (single?.ok && single.display) {
        putRendererReverseCache(item.lat, item.lon, single.display);
        if (typeof onCoordResolved === 'function') onCoordResolved(item.coordId, single.display);
      }
    } catch {
      // 单个点失败继续处理后续点。
    }
  }
}
