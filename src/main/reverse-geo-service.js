'use strict';

/**
 * 主进程坐标反查（逆地理编码）独立服务模块：
 * - 离线库（data/reverse/）采用「manifest + GLOBAL/countries 常驻 + 按国家懒加载 + LRU 最多 3 国」策略，
 *   将常驻堆内存从全量 ~165 MB 压缩至 ~15-35 MB，关闭功能或本地库时立即释放至 0 MB；
 * - Fallback 顺序：本地离线库 -> 天地图（仅中国坐标，中文或用户显式勾选非中文时允许返回中文）-> OSM Nominatim；
 * - 远程反查严格限制最快 2 秒/次（串行队列 + 并发去重），所有远程结果持久化缓存至 reverse-geo-cache.json。
 */

const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const core = require('../shared/reverse-geocode-core');
const { isOutOfChina } = require('../shared/coords');
const { version: APP_VERSION } = require('../../package.json');

const REVERSE_CACHE_FILE = 'reverse-geo-cache.json';
const MAX_LOADED_COUNTRIES = 6;
const MAX_MEM_CACHE = 2000;
const MAX_DISK_REMOTE_CACHE = 5000;
const DEFAULT_REMOTE_MIN_INTERVAL_MS = 2000;
const REMOTE_TIMEOUT_MS = 6500;
const BBOX_PAD_DEG = 0.2;
const DEFAULT_USER_AGENT = `FutoGeo/${APP_VERSION || '1.0.0'} (+https://github.com/chillicez/FutoGeo)`;

function resolveEffectiveLang(configuredLang, systemLocale = '') {
  if (configuredLang === 'zh' || configuredLang === 'en' || configuredLang === 'ja') {
    return configuredLang;
  }
  const loc = String(systemLocale || '').trim().toLowerCase();
  if (loc.startsWith('zh')) return 'zh';
  if (loc.startsWith('ja')) return 'ja';
  if (loc.startsWith('en')) return 'en';
  return 'en';
}

function isRoughlyInJapan(lat, lon, jpBbox = null) {
  if (!isOutOfChina(lat, lon)) return false;
  // 排除朝鲜半岛主体区域，避免韩国坐标在纯远程模式下被误判为日本
  if (lat >= 33.1 && lat <= 43.0 && lon >= 124.0 && lon <= 129.6) return false;
  if (Array.isArray(jpBbox) && jpBbox.length >= 4) {
    return isPointInPaddedBbox(lon, lat, jpBbox, 0.1);
  }
  return lat >= 24.0 && lat <= 45.6 && lon >= 122.9 && lon <= 154.0;
}

function hasLatinOnlySegment(display) {
  if (typeof display !== 'string' || !display) return false;
  return display
    .split(' · ')
    .map((s) => s.trim())
    .some((seg) => /[A-Za-z]/.test(seg) && /^[A-Za-z0-9\s,'\-./()]+$/.test(seg));
}

function getOsmAcceptLanguage(lang, { inJapan = false } = {}) {
  if (lang === 'zh') {
    return inJapan ? 'zh-CN,zh;q=0.95,ja;q=0.9,en;q=0.3' : 'zh-CN,zh;q=0.9,en;q=0.5';
  }
  if (lang === 'ja') return 'ja,en;q=0.6';
  return 'en';
}

function formatTiandituAddress(data) {
  const result = data?.result;
  if (!result || typeof result !== 'object') return '';
  const comp = result.addressComponent || {};
  const parts = [];
  const pushUnique = (val) => {
    const s = typeof val === 'string' ? val.trim() : '';
    if (!s) return;
    if (parts.length > 0 && parts[parts.length - 1] === s) return;
    parts.push(s);
  };
  pushUnique(comp.nation);
  pushUnique(comp.province);
  pushUnique(comp.city);
  pushUnique(comp.county);
  pushUnique(comp.town);
  if (parts.length > 0) return parts.join(' · ');
  const formatted = typeof result.formatted_address === 'string' ? result.formatted_address.trim() : '';
  return formatted.slice(0, 120);
}

function formatOsmAddress(data) {
  if (!data || typeof data !== 'object' || data.error) return '';
  const addr = data.address;
  if (addr && typeof addr === 'object') {
    const parts = [];
    const pushUnique = (val) => {
      const s = typeof val === 'string' ? val.trim() : '';
      if (!s) return;
      if (parts.length > 0 && parts[parts.length - 1] === s) return;
      parts.push(s);
    };
    pushUnique(addr.country);
    pushUnique(addr.state || addr.province || addr.region || addr.state_district);
    pushUnique(addr.city || addr.town || addr.municipality || addr.county);
    pushUnique(addr.city_district || addr.district || addr.suburb || addr.borough || addr.village);
    if (parts.length > 0) return parts.join(' · ');
  }
  const raw = typeof data.display_name === 'string' ? data.display_name.trim() : '';
  return raw.slice(0, 120);
}

function isPointInPaddedBbox(lon, lat, bbox, pad = BBOX_PAD_DEG) {
  if (!Array.isArray(bbox) || bbox.length < 4) return false;
  const [minLon, minLat, maxLon, maxLat] = bbox;
  if (lat < minLat - pad || lat > maxLat + pad) return false;
  if (lon >= minLon - pad && lon <= maxLon + pad) return true;
  if (lon + 360 >= minLon - pad && lon + 360 <= maxLon + pad) return true;
  if (lon - 360 >= minLon - pad && lon - 360 <= maxLon + pad) return true;
  return false;
}

function createReverseGeoService({
  dataDir,
  getSettings,
  getUserDataDir,
  getSystemLocale,
  fetchJsonWithTimeout,
  remoteMinIntervalMs = DEFAULT_REMOTE_MIN_INTERVAL_MS,
  maxLoadedCountries = MAX_LOADED_COUNTRIES,
  userAgent = DEFAULT_USER_AGENT,
}) {
  const resolvedDataDir = path.resolve(dataDir);

  // 按国家懒加载离线索引状态（异步读盘 + 失败缓存 + 并发去重）
  let indexGeneration = 0;
  let manifest = null;
  let manifestLoadFailed = false;
  let manifestLoadPromise = null;
  let globalCountriesShard = null;
  let globalAdmin1Shard = null;
  let globalAdmin1Failed = false;
  let globalAdmin1Promise = null;
  const loadedCountryShards = new Map(); // cc -> { admin1?, admin2?, admin3? } (已解码分片对象)
  const failedCountries = new Set();
  const loadingCountries = new Map(); // cc -> Promise<boolean>
  const countryLruOrder = []; // 最近使用在末尾

  // 结果内存 LRU 缓存（含本地与远程结果）
  const memCache = new Map(); // fullKey -> { display, source, accuracy, lang }

  // 持久化远程结果缓存（reverse-geo-cache.json）
  let diskCacheLoadedDir = '';
  const diskRemoteCache = new Map(); // fullKey -> { display, source, lang, ts }
  let diskSaveTimer = null;
  let diskSaveQueue = Promise.resolve();
  let diskSaveGeneration = 0;

  // 远程严格限速队列（默认最快 2 秒一次）与并发去重
  let remoteQueue = Promise.resolve();
  let remoteQueuePendingCount = 0;
  let lastRemoteRequestAt = 0;
  const inFlightRemote = new Map(); // fullKey -> Promise

  function getDiskCachePath() {
    const dir = typeof getUserDataDir === 'function' ? getUserDataDir() : '';
    return dir ? path.join(dir, REVERSE_CACHE_FILE) : '';
  }

  function ensureDiskCacheLoaded() {
    const dir = typeof getUserDataDir === 'function' ? getUserDataDir() : '';
    if (!dir || diskCacheLoadedDir === dir) return;
    diskCacheLoadedDir = dir;
    diskRemoteCache.clear();
    try {
      const raw = JSON.parse(fsSync.readFileSync(path.join(dir, REVERSE_CACHE_FILE), 'utf8'));
      if (raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object') {
        const pairs = Object.entries(raw.entries).sort(
          (a, b) => (Number(a[1]?.ts) || 0) - (Number(b[1]?.ts) || 0)
        );
        const start = Math.max(0, pairs.length - MAX_DISK_REMOTE_CACHE);
        for (let i = start; i < pairs.length; i += 1) {
          const [key, val] = pairs[i];
          if (val && typeof val.display === 'string' && val.display) {
            diskRemoteCache.set(key, {
              display: val.display,
              source: val.source || 'remote',
              lang: val.lang || 'en',
              ts: Number(val.ts) || Date.now(),
            });
          }
        }
      }
    } catch {
      // 缓存文件不存在或损坏时忽略。
    }
  }

  function serializeDiskCache() {
    const entries = {};
    for (const [k, v] of diskRemoteCache.entries()) {
      entries[k] = v;
    }
    return JSON.stringify({ version: 1, entries }, null, 2);
  }

  function scheduleDiskCacheSave() {
    diskSaveGeneration += 1;
    const scheduledGen = diskSaveGeneration;
    if (diskSaveTimer) clearTimeout(diskSaveTimer);
    diskSaveTimer = setTimeout(() => {
      diskSaveTimer = null;
      if (scheduledGen !== diskSaveGeneration) return;
      const target = getDiskCachePath();
      if (!target) return;
      const content = serializeDiskCache();
      const task = diskSaveQueue.then(async () => {
        if (scheduledGen !== diskSaveGeneration) return;
        const tmp = `${target}.tmp.${process.pid}.${scheduledGen}.${Date.now()}`;
        try {
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(tmp, content, 'utf8');
          if (scheduledGen !== diskSaveGeneration) {
            await fs.rm(tmp, { force: true }).catch(() => {});
            return;
          }
          await fs.rename(tmp, target);
        } catch {
          await fs.rm(tmp, { force: true }).catch(() => {});
        }
      });
      diskSaveQueue = task.catch(() => {});
    }, 1200);
    if (typeof diskSaveTimer.unref === 'function') diskSaveTimer.unref();
  }

  function flushRemoteCacheSync() {
    diskSaveGeneration += 1;
    if (diskSaveTimer) {
      clearTimeout(diskSaveTimer);
      diskSaveTimer = null;
    }
    if (diskRemoteCache.size === 0) return;
    const target = getDiskCachePath();
    if (!target) return;
    const tmp = `${target}.tmp.${process.pid}.sync.${Date.now()}`;
    try {
      fsSync.mkdirSync(path.dirname(target), { recursive: true });
      fsSync.writeFileSync(tmp, serializeDiskCache(), 'utf8');
      fsSync.renameSync(tmp, target);
    } catch {
      try {
        fsSync.rmSync(tmp, { force: true });
      } catch {
        // 忽略。
      }
    }
  }

  function putMemCache(key, entry) {
    if (memCache.has(key)) memCache.delete(key);
    memCache.set(key, entry);
    if (memCache.size > MAX_MEM_CACHE) {
      const oldest = memCache.keys().next().value;
      if (oldest !== undefined) memCache.delete(oldest);
    }
  }

  function putDiskRemoteCache(key, entry) {
    ensureDiskCacheLoaded();
    if (diskRemoteCache.has(key)) diskRemoteCache.delete(key);
    diskRemoteCache.set(key, {
      display: entry.display,
      source: entry.source,
      lang: entry.lang,
      ts: Date.now(),
    });
    while (diskRemoteCache.size > MAX_DISK_REMOTE_CACHE) {
      const oldest = diskRemoteCache.keys().next().value;
      if (oldest !== undefined) diskRemoteCache.delete(oldest);
    }
    scheduleDiskCacheSave();
  }

  async function ensureManifestAndGlobalCountries() {
    if (manifestLoadFailed) return false;
    if (manifest && globalCountriesShard) return true;
    if (manifestLoadPromise) return manifestLoadPromise;
    const gen = indexGeneration;
    manifestLoadPromise = (async () => {
      try {
        const manifestPath = path.join(resolvedDataDir, 'manifest.json');
        const manifestRaw = await fs.readFile(manifestPath, 'utf8');
        const parsedManifest = JSON.parse(manifestRaw);
        const gcMeta = parsedManifest?.global?.countries;
        let decodedGlobalCountries = null;
        if (gcMeta?.file) {
          const gcRaw = await fs.readFile(path.join(resolvedDataDir, gcMeta.file), 'utf8');
          decodedGlobalCountries = core.decodeShard(JSON.parse(gcRaw));
        }
        if (gen !== indexGeneration) return false;
        manifest = parsedManifest;
        globalCountriesShard = decodedGlobalCountries;
        if (!manifest || !globalCountriesShard) {
          manifestLoadFailed = true;
          return false;
        }
        return true;
      } catch (err) {
        if (gen === indexGeneration) {
          manifestLoadFailed = true;
          manifest = null;
          globalCountriesShard = null;
          console.warn('[reverse-geo] 离线反查 manifest/全球国家分片加载失败:', err?.message || err);
        }
        return false;
      } finally {
        if (gen === indexGeneration) manifestLoadPromise = null;
      }
    })();
    return manifestLoadPromise;
  }

  async function ensureGlobalAdmin1() {
    if (globalAdmin1Shard) return globalAdmin1Shard;
    if (globalAdmin1Failed) return null;
    if (globalAdmin1Promise) return globalAdmin1Promise;
    const gaMeta = manifest?.global?.admin1;
    if (!gaMeta?.file) return null;
    const gen = indexGeneration;
    globalAdmin1Promise = (async () => {
      try {
        const raw = JSON.parse(await fs.readFile(path.join(resolvedDataDir, gaMeta.file), 'utf8'));
        const decoded = core.decodeShard(raw);
        if (gen !== indexGeneration) return null;
        globalAdmin1Shard = decoded;
        return globalAdmin1Shard;
      } catch (err) {
        if (gen === indexGeneration) {
          globalAdmin1Failed = true;
          console.warn('[reverse-geo] 离线反查 GLOBAL/admin1 加载失败:', err?.message || err);
        }
        return null;
      } finally {
        if (gen === indexGeneration) globalAdmin1Promise = null;
      }
    })();
    return globalAdmin1Promise;
  }

  function touchCountryLru(cc) {
    const pos = countryLruOrder.indexOf(cc);
    if (pos !== -1) countryLruOrder.splice(pos, 1);
    countryLruOrder.push(cc);
    const limit = Math.max(1, Number(maxLoadedCountries) || MAX_LOADED_COUNTRIES);
    while (countryLruOrder.length > limit) {
      const evictCc = countryLruOrder.shift();
      if (evictCc) loadedCountryShards.delete(evictCc);
    }
  }

  async function ensureCountryLoaded(cc) {
    if (!manifest?.countries?.[cc] || failedCountries.has(cc)) return false;
    if (loadedCountryShards.has(cc)) {
      touchCountryLru(cc);
      return true;
    }
    if (loadingCountries.has(cc)) {
      return loadingCountries.get(cc);
    }
    const entry = manifest.countries[cc];
    const gen = indexGeneration;
    const task = (async () => {
      const decodedLevels = {};
      try {
        for (const [level, meta] of Object.entries(entry.shards || {})) {
          if (!meta?.file) continue;
          const raw = JSON.parse(await fs.readFile(path.join(resolvedDataDir, meta.file), 'utf8'));
          decodedLevels[level] = core.decodeShard(raw);
        }
      } catch (err) {
        if (gen === indexGeneration) {
          failedCountries.add(cc);
          console.warn(`[reverse-geo] 离线反查分片 ${cc} 加载失败:`, err?.message || err);
        }
        return false;
      }
      if (gen !== indexGeneration) return false;
      if (Object.keys(decodedLevels).length === 0) {
        failedCountries.add(cc);
        return false;
      }
      loadedCountryShards.set(cc, decodedLevels);
      touchCountryLru(cc);
      return true;
    })().finally(() => {
      if (gen === indexGeneration) loadingCountries.delete(cc);
    });
    loadingCountries.set(cc, task);
    return task;
  }

  function releaseOfflineIndex() {
    indexGeneration += 1;
    manifest = null;
    manifestLoadFailed = false;
    manifestLoadPromise = null;
    globalCountriesShard = null;
    globalAdmin1Shard = null;
    globalAdmin1Failed = false;
    globalAdmin1Promise = null;
    loadedCountryShards.clear();
    failedCountries.clear();
    loadingCountries.clear();
    countryLruOrder.length = 0;
    memCache.clear();
  }

  async function warmUp() {
    const revCfg = getSettings?.()?.mapServices?.reverseGeocode || {};
    if (!revCfg.enabled || revCfg.useLocalDb === false) return false;
    return ensureManifestAndGlobalCountries();
  }

  async function queryOffline(lat, lon, lang) {
    if (!(await ensureManifestAndGlobalCountries())) return null;

    const countryNames = new Map();
    for (const [cc, entry] of Object.entries(manifest.countries || {})) {
      if (entry && entry.name) countryNames.set(cc, entry.name);
    }

    // 1. 先用常驻的 GLOBAL/countries 极速定位所属国（<0.1ms），避免 US/FR 等跨洋领土超大 bbox 误触发无关国家加载
    const probeRes = core.reverseGeocode(
      {
        manifest,
        countries: globalCountriesShard,
        admin1: null,
        detail: new Map(),
        detailList: [],
        countryNames,
      },
      lat,
      lon,
      { lang, crs: 'wgs84' }
    );
    const probeCc = probeRes?.ok ? probeRes.country?.code || '' : '';

    const candidateCcs = [];
    if (probeCc && manifest.countries?.[probeCc]) {
      candidateCcs.push(probeCc);
    }
    // 针对飞地/紧邻边境（例如瑞士境内德国飞地 Büsingen）：若未直接命中精细国，补充加载小跨度 bbox 候选国
    if (candidateCcs.length === 0) {
      for (const [cc, entry] of Object.entries(manifest.countries || {})) {
        if (!isPointInPaddedBbox(lon, lat, entry.bbox)) continue;
        const spanLon = Array.isArray(entry.bbox) ? Math.abs(entry.bbox[2] - entry.bbox[0]) : 360;
        if (spanLon < 80 || !probeCc) {
          candidateCcs.push(cc);
        }
      }
    }

    // 按需加载候选国家分片（受 LRU 上限保护）
    const detail = new Map();
    const detailList = [];
    for (const cc of candidateCcs) {
      if (await ensureCountryLoaded(cc)) {
        const entry = loadedCountryShards.get(cc);
        if (entry) {
          detail.set(cc, entry);
          if (entry.admin1 && entry.admin1.bbox) {
            detailList.push({ cc, admin1: entry.admin1, bbox: entry.admin1.bbox });
          }
        }
      }
    }

    // 若不在任何精细覆盖国范围内，按需加载 GLOBAL/admin1 兜底
    const needGlobalAdmin1 = candidateCcs.length === 0;
    const index = {
      manifest,
      countries: globalCountriesShard,
      admin1: needGlobalAdmin1 ? await ensureGlobalAdmin1() : globalAdmin1Shard,
      detail,
      detailList,
      countryNames,
    };

    let res = core.reverseGeocode(index, lat, lon, { lang, crs: 'wgs84' });

    // 若候选精细国未命中但落在了其他非精细覆盖国，补加载 GLOBAL/admin1 再查一次
    if (res?.ok && res.country?.code && !detail.has(res.country.code) && !res.admin1 && !globalAdmin1Shard) {
      index.admin1 = await ensureGlobalAdmin1();
      if (index.admin1) {
        res = core.reverseGeocode(index, lat, lon, { lang, crs: 'wgs84' });
      }
    }

    if (res?.ok && res.accuracy !== core.ACCURACY.NONE && res.display) {
      return {
        ok: true,
        display: res.display,
        source: 'local',
        accuracy: res.accuracy,
        lang,
      };
    }
    return null;
  }

  function isRemoteRateLimitedNow() {
    if (remoteQueuePendingCount > 0) return true;
    const interval = Math.max(0, Number(remoteMinIntervalMs) || 0);
    if (interval <= 0) return false;
    return Date.now() - lastRemoteRequestAt < interval;
  }

  function enqueueRemote(taskFn) {
    remoteQueuePendingCount += 1;
    const run = async () => {
      try {
        const interval = Math.max(0, Number(remoteMinIntervalMs) || 0);
        const waitMs = Math.max(0, interval - (Date.now() - lastRemoteRequestAt));
        if (waitMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        lastRemoteRequestAt = Date.now();
        return await taskFn();
      } finally {
        remoteQueuePendingCount = Math.max(0, remoteQueuePendingCount - 1);
      }
    };
    const next = remoteQueue.then(run, run);
    remoteQueue = next.catch(() => {});
    return next;
  }

  function isPointInJapan(lat, lon) {
    if (globalCountriesShard && manifest) {
      const probe = core.reverseGeocode(
        {
          manifest,
          countries: globalCountriesShard,
          admin1: null,
          detail: new Map(),
          detailList: [],
          countryNames: new Map(),
        },
        lat,
        lon,
        { lang: 'en', crs: 'wgs84' }
      );
      if (probe?.ok && probe.country?.code) {
        return probe.country.code === 'JP';
      }
    }
    return isRoughlyInJapan(lat, lon, manifest?.countries?.JP?.bbox || null);
  }

  async function queryRemoteChain(lat, lon, lang, settings) {
    const mapCfg = settings?.mapServices || {};
    const revCfg = mapCfg.reverseGeocode || {};
    const tdtCfg = mapCfg.tianditu || {};
    const hasTianditu = Boolean(tdtCfg.enabled && tdtCfg.token && String(tdtCfg.token).trim());
    const inChina = !isOutOfChina(lat, lon);
    const allowTianditu = hasTianditu && inChina && (lang === 'zh' || Boolean(revCfg.useTiandituForNonZh));

    if (allowTianditu) {
      try {
        const postStr = JSON.stringify({
          lon: Number(lon.toFixed(6)),
          lat: Number(lat.toFixed(6)),
          ver: 1,
        });
        const tdtUrl = `https://api.tianditu.gov.cn/geocoder?postStr=${encodeURIComponent(postStr)}&type=geocode&tk=${encodeURIComponent(String(tdtCfg.token).trim())}`;
        const data = await enqueueRemote(() =>
          fetchJsonWithTimeout(tdtUrl, REMOTE_TIMEOUT_MS, { headers: { 'User-Agent': userAgent } })
        );
        const display = formatTiandituAddress(data);
        if (display) {
          return { ok: true, display, source: 'tianditu', accuracy: 'remote', lang };
        }
      } catch {
        // 天地图反查失败时降级到 OSM Nominatim。
      }
    }

    const inJapan = isPointInJapan(lat, lon);
    try {
      const fetchOsm = async (acceptLang) => {
        const osmUrl =
          `https://nominatim.openstreetmap.org/reverse?format=jsonv2` +
          `&lat=${encodeURIComponent(lat.toFixed(6))}` +
          `&lon=${encodeURIComponent(lon.toFixed(6))}` +
          `&zoom=14&addressdetails=1` +
          `&accept-language=${encodeURIComponent(acceptLang)}`;
        const data = await enqueueRemote(() =>
          fetchJsonWithTimeout(osmUrl, REMOTE_TIMEOUT_MS, { headers: { 'User-Agent': userAgent } })
        );
        return formatOsmAddress(data);
      };

      let display = await fetchOsm(getOsmAcceptLanguage(lang, { inJapan }));
      // 中文环境下日本坐标：若 OSM 返回结果中仍有纯英文段，优先再以日语请求替换英文段
      if (display && lang === 'zh' && inJapan && hasLatinOnlySegment(display)) {
        try {
          const jaDisplay = await fetchOsm('ja');
          if (jaDisplay && !hasLatinOnlySegment(jaDisplay)) {
            display = jaDisplay;
          }
        } catch {
          // 日语补查失败时保留已有结果。
        }
      }
      if (display) {
        return { ok: true, display, source: 'osm', accuracy: 'remote', lang };
      }
    } catch {
      // OSM 失败时返回空结果，不阻塞调用方。
    }
    return { ok: true, display: '', source: 'none', accuracy: 'none', lang };
  }

  function buildFullCacheKey(lat, lon, lang, settings) {
    const base = core.quantizeKey(lat, lon, lang, core.DEFAULT_CACHE_DIGITS);
    const revCfg = settings?.mapServices?.reverseGeocode || {};
    const tdtSuffix = lang !== 'zh' && revCfg.useTiandituForNonZh ? '|tdt' : '';
    return `${base}${tdtSuffix}`;
  }

  async function reverseGeocode(latRaw, lonRaw, { allowRemote = true, dropIfRateLimited = false } = {}) {
    const lat = Number(latRaw);
    const lon = Number(lonRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return { ok: false, error: '无效坐标' };
    }

    const settings = getSettings();
    const revCfg = settings?.mapServices?.reverseGeocode || {};
    if (!revCfg.enabled) {
      return { ok: true, disabled: true, display: '' };
    }

    const systemLocale = typeof getSystemLocale === 'function' ? getSystemLocale() : '';
    const lang = resolveEffectiveLang(revCfg.language, systemLocale);
    const fullKey = buildFullCacheKey(lat, lon, lang, settings);

    // 1. 远程持久化缓存优先级最高（远程地名通常比本地行政区更精细，且避免重复发远程请求）
    //    若中文环境下日本坐标的旧缓存含纯英文段，自动视为失效以重新获取日文优先结果。
    ensureDiskCacheLoaded();
    if (diskRemoteCache.has(fullKey)) {
      const diskHit = diskRemoteCache.get(fullKey);
      const staleJpEnglish = lang === 'zh' && isPointInJapan(lat, lon) && hasLatinOnlySegment(diskHit.display);
      if (!staleJpEnglish) {
        const entry = { display: diskHit.display, source: diskHit.source, accuracy: 'remote', lang: diskHit.lang };
        putMemCache(fullKey, entry);
        return { ok: true, ...entry, cacheKey: fullKey, fromCache: true };
      }
      diskRemoteCache.delete(fullKey);
    }

    // 2. 内存缓存命中
    if (memCache.has(fullKey)) {
      const hit = memCache.get(fullKey);
      return { ok: true, ...hit, cacheKey: fullKey, fromCache: true };
    }

    // 3. 本地离线行政区库（若启用）
    if (revCfg.useLocalDb !== false) {
      const offlineHit = await queryOffline(lat, lon, lang);
      if (offlineHit && offlineHit.display) {
        putMemCache(fullKey, offlineHit);
        return { ...offlineHit, cacheKey: fullKey, fromCache: false };
      }
    }

    // 4. 批量预查模式不触发远程排队，交由调用方按需逐条异步拉取
    if (!allowRemote) {
      return { ok: true, display: '', pendingRemote: true, cacheKey: fullKey, lang };
    }

    // 5. 并发去重 + 严格 2 秒限速远程查询（天地图 -> OSM）
    if (inFlightRemote.has(fullKey)) {
      return inFlightRemote.get(fullKey);
    }

    // 悬停预览等低优先级请求在远程限速窗口内直接跳过，不入队积压。
    if (dropIfRateLimited && isRemoteRateLimitedNow()) {
      return { ok: true, display: '', rateLimited: true, cacheKey: fullKey, lang };
    }

    const promise = queryRemoteChain(lat, lon, lang, settings)
      .then((res) => {
        if (res?.ok && res.display) {
          putMemCache(fullKey, res);
          putDiskRemoteCache(fullKey, res);
        }
        return { ...res, cacheKey: fullKey, fromCache: false };
      })
      .finally(() => {
        inFlightRemote.delete(fullKey);
      });

    inFlightRemote.set(fullKey, promise);
    return promise;
  }

  async function reverseGeocodeBatch(points, { allowRemote = false } = {}) {
    const list = Array.isArray(points) ? points : [];
    const results = {};
    const pending = [];
    const seen = new Set();

    for (const item of list) {
      const lat = Number(item?.lat ?? item?.latitude);
      const lon = Number(item?.lon ?? item?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const coordId = `${lat.toFixed(4)},${lon.toFixed(4)}`;
      if (seen.has(coordId)) continue;
      seen.add(coordId);

      const res = await reverseGeocode(lat, lon, { allowRemote });
      if (res?.disabled) {
        return { ok: true, disabled: true, results: {}, pending: [] };
      }
      if (res?.ok && res.display) {
        results[coordId] = { display: res.display, source: res.source || 'local' };
      } else if (res?.pendingRemote) {
        pending.push({ coordId, lat, lon });
      }
    }
    return { ok: true, results, pending };
  }

  function getLoadedCountries() {
    return [...countryLruOrder];
  }

  return {
    resolveEffectiveLang: (lang) =>
      resolveEffectiveLang(lang, typeof getSystemLocale === 'function' ? getSystemLocale() : ''),
    reverseGeocode,
    reverseGeocodeBatch,
    warmUp,
    releaseOfflineIndex,
    flushRemoteCacheSync,
    getLoadedCountries,
  };
}

module.exports = {
  resolveEffectiveLang,
  isRoughlyInJapan,
  hasLatinOnlySegment,
  formatTiandituAddress,
  formatOsmAddress,
  createReverseGeoService,
};
