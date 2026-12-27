'use strict';

const { app, screen, session, safeStorage } = require('electron');
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CACHE_DEFAULT_LIMIT_MB,
  PREVIEW_DIRNAME,
  MAP_PROVIDER_ZOOM,
  MAP_ZOOM_FALLBACK,
  getErrorMessage,
  writeFileAtomic,
} = require('./constants');
const { toFiniteNumberOrNull } = require('./metadata');

const SETTINGS_FILE = 'settings.json';
const MAP_STATE_FILE = 'map-state.json';
const FALLBACK_KEY_FILE = '.futogeo-fallback.key';
const SECRET_DPAPI_PREFIX = 'enc:dpapi:';
const SECRET_AES_PREFIX = 'enc:aes:';
const SECRET_AES_V2_MARKER = 'v2:';
const EXIFTOOL_MIN_MAJOR = 13;

function parseExifToolVersion(rawOutput) {
  const text = typeof rawOutput === 'string' ? rawOutput.trim() : '';
  if (!text) return null;
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return null;
  return { raw: match[0], major, minor };
}

function isExifToolVersionSupported(versionOrOutput, minMajor = EXIFTOOL_MIN_MAJOR) {
  const parsed =
    versionOrOutput && typeof versionOrOutput === 'object'
      ? versionOrOutput
      : parseExifToolVersion(versionOrOutput);
  return Boolean(parsed && Number.isFinite(parsed.major) && parsed.major >= minMajor);
}

const fallbackKeyCache = new Map();

function getLegacyFallbackCipherKey() {
  let user = 'local';
  try {
    user = os.userInfo().username || 'local';
  } catch {
    user = 'local';
  }
  const seed = `futogeo-secret-v1|${os.hostname()}|${user}|${process.platform}`;
  return crypto.createHash('sha256').update(seed, 'utf8').digest();
}

/**
 * 降级 AES-256-GCM 随机密钥：仅在 safeStorage 不可用时使用。
 * 首次生成 32 字节随机密钥并保存至用户配置目录受限文件（0600），避免可推导的固定种子。
 */
function getFallbackCipherKey() {
  let baseDir = '';
  try {
    baseDir = app?.getPath?.('userData') || '';
  } catch {
    baseDir = '';
  }
  if (!baseDir) return getLegacyFallbackCipherKey();

  const keyPath = path.join(baseDir, FALLBACK_KEY_FILE);
  if (fallbackKeyCache.has(keyPath)) return fallbackKeyCache.get(keyPath);

  try {
    if (fsSync.existsSync(keyPath)) {
      const hex = fsSync.readFileSync(keyPath, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        const keyBuf = Buffer.from(hex, 'hex');
        fallbackKeyCache.set(keyPath, keyBuf);
        return keyBuf;
      }
    }
    const freshKey = crypto.randomBytes(32);
    fsSync.mkdirSync(baseDir, { recursive: true });
    fsSync.writeFileSync(keyPath, freshKey.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    try {
      fsSync.chmodSync(keyPath, 0o600);
    } catch {
      // Windows 忽略 chmod。
    }
    fallbackKeyCache.set(keyPath, freshKey);
    return freshKey;
  } catch {
    return getLegacyFallbackCipherKey();
  }
}

// 缓存已加密的明文 -> 密文映射，确保同步退出落盘（will-quit）时不触发已弃用的 safeStorage 同步 API。
const encryptedSecretCache = new Map();

function encryptSecretAes(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getFallbackCipherKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SECRET_AES_PREFIX}${SECRET_AES_V2_MARKER}${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function decryptSecretAesWithKey(parts, keyBuf) {
  const iv = Buffer.from(parts[0], 'base64');
  const tag = Buffer.from(parts[1], 'base64');
  const data = Buffer.from(parts[2], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function decryptSecretAes(stored) {
  try {
    const body = stored.slice(SECRET_AES_PREFIX.length);
    if (body.startsWith(SECRET_AES_V2_MARKER)) {
      const parts = body.slice(SECRET_AES_V2_MARKER.length).split(':');
      if (parts.length !== 3) return { value: '', wasPlaintext: false, failed: true };
      const plain = decryptSecretAesWithKey(parts, getFallbackCipherKey());
      return { value: plain, wasPlaintext: false };
    }
    // 兼容旧版确定性密钥密文（v1），读取成功后标记为待升级以便下次自动重加密
    const parts = body.split(':');
    if (parts.length !== 3) return { value: '', wasPlaintext: false, failed: true };
    const plain = decryptSecretAesWithKey(parts, getLegacyFallbackCipherKey());
    return { value: plain, wasPlaintext: true };
  } catch {
    return { value: '', wasPlaintext: false, failed: true };
  }
}

/**
 * 异步加密敏感凭据（天地图/Mapbox Token、代理密码）：
 * 仅使用 Electron 推荐的异步 API（isAsyncEncryptionAvailable / encryptStringAsync），
 * 不可用时降级为 AES-256-GCM，彻底消除 Electron 45 弃用警告且永不以明文落盘。
 */
async function encryptSecretAsync(plain) {
  if (typeof plain !== 'string' || !plain) return '';
  if (plain.startsWith(SECRET_DPAPI_PREFIX) || plain.startsWith(SECRET_AES_PREFIX)) return plain;
  if (encryptedSecretCache.has(plain)) return encryptedSecretCache.get(plain);
  try {
    if (
      safeStorage &&
      typeof safeStorage.isAsyncEncryptionAvailable === 'function' &&
      typeof safeStorage.encryptStringAsync === 'function' &&
      (await safeStorage.isAsyncEncryptionAvailable())
    ) {
      const buf = await safeStorage.encryptStringAsync(plain);
      const out = `${SECRET_DPAPI_PREFIX}${buf.toString('base64')}`;
      encryptedSecretCache.set(plain, out);
      return out;
    }
  } catch {
    // 回退到 AES-256-GCM。
  }
  const out = encryptSecretAes(plain);
  encryptedSecretCache.set(plain, out);
  return out;
}

/**
 * 同步加密兜底（仅用于 will-quit 同步落盘）：优先复用已异步加密的缓存密文，否则使用 AES-256-GCM，
 * 绝不调用已弃用的 safeStorage.encryptString。
 */
function encryptSecret(plain) {
  if (typeof plain !== 'string' || !plain) return '';
  if (plain.startsWith(SECRET_DPAPI_PREFIX) || plain.startsWith(SECRET_AES_PREFIX)) return plain;
  if (encryptedSecretCache.has(plain)) return encryptedSecretCache.get(plain);
  const out = encryptSecretAes(plain);
  encryptedSecretCache.set(plain, out);
  return out;
}

/**
 * 异步解密敏感凭据（优先 safeStorage.decryptStringAsync）；兼容旧版明文配置并自动升级为密文，
 * 跨机器 DPAPI 解密失败时安全置空而不崩溃。
 */
async function decryptSecretAsync(stored) {
  if (typeof stored !== 'string' || !stored) return { value: '', wasPlaintext: false };
  if (stored.startsWith(SECRET_DPAPI_PREFIX)) {
    try {
      if (safeStorage && typeof safeStorage.decryptStringAsync === 'function') {
        const buf = Buffer.from(stored.slice(SECRET_DPAPI_PREFIX.length), 'base64');
        const plain = await safeStorage.decryptStringAsync(buf);
        if (plain) encryptedSecretCache.set(plain, stored);
        return { value: plain, wasPlaintext: false };
      }
    } catch {
      // 便携目录跨电脑或账户变更导致无法解密时安全置空。
    }
    return { value: '', wasPlaintext: false, failed: true };
  }
  if (stored.startsWith(SECRET_AES_PREFIX)) {
    const res = decryptSecretAes(stored);
    if (res.value) encryptedSecretCache.set(res.value, stored);
    return res;
  }
  return { value: stored, wasPlaintext: true };
}

/** 同步解密（用于纯 AES 或兼容同步测试，不调用已弃用的 safeStorage.decryptString）。 */
function decryptSecret(stored) {
  if (typeof stored !== 'string' || !stored) return { value: '', wasPlaintext: false };
  if (stored.startsWith(SECRET_DPAPI_PREFIX)) {
    return { value: '', wasPlaintext: false, failed: true };
  }
  if (stored.startsWith(SECRET_AES_PREFIX)) {
    const res = decryptSecretAes(stored);
    if (res.value) encryptedSecretCache.set(res.value, stored);
    return res;
  }
  return { value: stored, wasPlaintext: true };
}

async function decryptRawSettingsSecretsAsync(raw) {
  if (!raw || typeof raw !== 'object') return { raw, migrated: false };
  const copy = JSON.parse(JSON.stringify(raw));
  let migrated = false;

  if (copy.mapServices?.tianditu && typeof copy.mapServices.tianditu.token === 'string' && copy.mapServices.tianditu.token) {
    const res = await decryptSecretAsync(copy.mapServices.tianditu.token);
    copy.mapServices.tianditu.token = res.value;
    if (res.wasPlaintext) migrated = true;
  }
  if (copy.mapServices?.mapbox && typeof copy.mapServices.mapbox.token === 'string' && copy.mapServices.mapbox.token) {
    const res = await decryptSecretAsync(copy.mapServices.mapbox.token);
    copy.mapServices.mapbox.token = res.value;
    if (res.wasPlaintext) migrated = true;
  }
  if (copy.general?.proxy && typeof copy.general.proxy.password === 'string' && copy.general.proxy.password) {
    const res = await decryptSecretAsync(copy.general.proxy.password);
    copy.general.proxy.password = res.value;
    if (res.wasPlaintext) migrated = true;
  }

  return { raw: copy, migrated };
}

function decryptRawSettingsSecrets(raw) {
  if (!raw || typeof raw !== 'object') return { raw, migrated: false };
  const copy = JSON.parse(JSON.stringify(raw));
  let migrated = false;

  if (copy.mapServices?.tianditu && typeof copy.mapServices.tianditu.token === 'string' && copy.mapServices.tianditu.token) {
    const res = decryptSecret(copy.mapServices.tianditu.token);
    copy.mapServices.tianditu.token = res.value;
    if (res.wasPlaintext) migrated = true;
  }
  if (copy.mapServices?.mapbox && typeof copy.mapServices.mapbox.token === 'string' && copy.mapServices.mapbox.token) {
    const res = decryptSecret(copy.mapServices.mapbox.token);
    copy.mapServices.mapbox.token = res.value;
    if (res.wasPlaintext) migrated = true;
  }
  if (copy.general?.proxy && typeof copy.general.proxy.password === 'string' && copy.general.proxy.password) {
    const res = decryptSecret(copy.general.proxy.password);
    copy.general.proxy.password = res.value;
    if (res.wasPlaintext) migrated = true;
  }

  return { raw: copy, migrated };
}

async function prepareSettingsForDiskAsync(source) {
  const copy = JSON.parse(JSON.stringify(source || DEFAULT_SETTINGS));
  if (copy.mapServices?.tianditu && typeof copy.mapServices.tianditu.token === 'string') {
    copy.mapServices.tianditu.token = await encryptSecretAsync(copy.mapServices.tianditu.token);
  }
  if (copy.mapServices?.mapbox && typeof copy.mapServices.mapbox.token === 'string') {
    copy.mapServices.mapbox.token = await encryptSecretAsync(copy.mapServices.mapbox.token);
  }
  if (copy.general?.proxy && typeof copy.general.proxy.password === 'string') {
    copy.general.proxy.password = await encryptSecretAsync(copy.general.proxy.password);
  }
  return copy;
}

function prepareSettingsForDisk(source) {
  const copy = JSON.parse(JSON.stringify(source || DEFAULT_SETTINGS));
  if (copy.mapServices?.tianditu && typeof copy.mapServices.tianditu.token === 'string') {
    copy.mapServices.tianditu.token = encryptSecret(copy.mapServices.tianditu.token);
  }
  if (copy.mapServices?.mapbox && typeof copy.mapServices.mapbox.token === 'string') {
    copy.mapServices.mapbox.token = encryptSecret(copy.mapServices.mapbox.token);
  }
  if (copy.general?.proxy && typeof copy.general.proxy.password === 'string') {
    copy.general.proxy.password = encryptSecret(copy.general.proxy.password);
  }
  return copy;
}

const DEFAULT_SETTINGS = {
  lastFolder: '',
  general: {
    configPathMode: 'userData',
    exifToolPath: '',
    folderBehavior: { mode: 'last', customPath: '' },
    cacheDir: '',
    cacheLimitMb: CACHE_DEFAULT_LIMIT_MB,
    proxy: { enabled: false, url: '', username: '', password: '' },
    lastDialogDir: '',
  },
  window: { x: null, y: null, width: 1440, height: 900, maximized: false },
  layout: { locked: false, leftRatio: 0.3, previewRatio: 0.5, filmstripHeight: 168, leftBottomTab: 'exif', exifLabelRatio: 0.33 },
  filmstrip: { sortBy: 'takenAt', sortOrder: 'asc' },
  mapServices: {
    defaultProvider: 'esri',
    defaultLayer: 'satellite',
    defaultSearchEngine: 'nominatim',
    preferLocalGazetteer: true,
    startupLocation: 'restore',
    startupScale: 'restore',
    autoSwitchRegion: true,
    domesticProvider: 'amap',
    overseasProvider: 'esri',
    autoGcjCorrection: true,
    enabledProviders: ['esri', 'osm', 'amap', 'tencent'],
    tianditu: { enabled: false, token: '', verified: false },
    mapbox: { enabled: false, token: '', style: 'streets-v11' },
    customXyz: { enabled: false, name: '', url: '', crs: 'wgs84' },
    elevation: { auto: true, source: 'auto', timeoutMs: 3500 },
    reverseGeocode: { enabled: false, useLocalDb: true, language: 'system', useTiandituForNonZh: false },
  },
};

function cloneDefaultSettings() {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
}

function clampSetting(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function cleanText(value, limit = 200) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

const STARTUP_SCALE_OPTIONS = new Set([
  'restore',
  'default',
  '50',
  '100',
  '200',
  '500',
  '1000',
  '2000',
  '5000',
  '10000',
  '20000',
  '50000',
  '100000',
  '500000',
]);

function sanitizeMapServices(raw) {
  const base = cloneDefaultSettings().mapServices;
  if (!raw || typeof raw !== 'object') return base;

  if (typeof raw.defaultProvider === 'string' && raw.defaultProvider.trim()) {
    base.defaultProvider = cleanText(raw.defaultProvider, 40);
  }
  base.defaultLayer = raw.defaultLayer === 'street' ? 'street' : 'satellite';
  base.defaultSearchEngine = raw.defaultSearchEngine === 'tianditu' ? 'tianditu' : 'nominatim';
  base.preferLocalGazetteer = raw.preferLocalGazetteer !== false;
  if (['restore', 'ip', 'timezone'].includes(raw.startupLocation)) {
    base.startupLocation = raw.startupLocation;
  }
  const scaleRaw = raw.startupScale !== undefined && raw.startupScale !== null ? String(raw.startupScale).trim() : '';
  if (STARTUP_SCALE_OPTIONS.has(scaleRaw)) {
    base.startupScale = scaleRaw;
  }
  base.autoSwitchRegion = raw.autoSwitchRegion !== false;
  base.domesticProvider = cleanText(raw.domesticProvider, 40) || 'amap';
  base.overseasProvider = cleanText(raw.overseasProvider, 40) || 'esri';
  base.autoGcjCorrection = raw.autoGcjCorrection !== false;

  if (Array.isArray(raw.enabledProviders)) {
    const builtIn = new Set(['esri', 'osm', 'amap', 'tencent']);
    const enabled = raw.enabledProviders.filter((id) => builtIn.has(id));
    if (enabled.length > 0) base.enabledProviders = enabled;
  }
  ['defaultProvider', 'domesticProvider', 'overseasProvider'].forEach((key) => {
    if (['esri', 'osm', 'amap', 'tencent'].includes(base[key]) && !base.enabledProviders.includes(base[key])) {
      base.enabledProviders.push(base[key]);
    }
  });

  if (raw.tianditu && typeof raw.tianditu === 'object') {
    base.tianditu.enabled = Boolean(raw.tianditu.enabled);
    base.tianditu.token = cleanText(raw.tianditu.token, 200);
    base.tianditu.verified = Boolean(raw.tianditu.verified && base.tianditu.token);
  }
  if (!base.tianditu.enabled || !base.tianditu.token || !base.tianditu.verified) {
    base.defaultSearchEngine = 'nominatim';
  }
  if (raw.mapbox && typeof raw.mapbox === 'object') {
    base.mapbox.enabled = Boolean(raw.mapbox.enabled);
    base.mapbox.token = cleanText(raw.mapbox.token, 300);
    const styles = new Set(['streets-v11', 'satellite-v9', 'outdoors-v11', 'light-v10', 'dark-v10']);
    if (styles.has(raw.mapbox.style)) base.mapbox.style = raw.mapbox.style;
  }
  if (raw.customXyz && typeof raw.customXyz === 'object') {
    base.customXyz.name = cleanText(raw.customXyz.name, 40);
    const rawUrl = cleanText(raw.customXyz.url, 1000);
    base.customXyz.url = /^https:\/\//i.test(rawUrl) ? rawUrl : '';
    base.customXyz.enabled = Boolean(raw.customXyz.enabled && base.customXyz.url);
    base.customXyz.crs = raw.customXyz.crs === 'gcj02' ? 'gcj02' : 'wgs84';
  }
  if (raw.elevation && typeof raw.elevation === 'object') {
    base.elevation.auto = raw.elevation.auto !== false;
    if (['open-meteo', 'opentopodata', 'auto'].includes(raw.elevation.source)) {
      base.elevation.source = raw.elevation.source;
    }
    base.elevation.timeoutMs = Math.round(clampSetting(raw.elevation.timeoutMs, 1000, 15000, 3500));
  }
  if (raw.reverseGeocode && typeof raw.reverseGeocode === 'object') {
    base.reverseGeocode.enabled = Boolean(raw.reverseGeocode.enabled);
    base.reverseGeocode.useLocalDb = raw.reverseGeocode.useLocalDb !== false;
    base.reverseGeocode.language = ['system', 'zh', 'en', 'ja'].includes(raw.reverseGeocode.language)
      ? raw.reverseGeocode.language
      : 'system';
    base.reverseGeocode.useTiandituForNonZh = Boolean(raw.reverseGeocode.useTiandituForNonZh);
  }
  return base;
}

function sanitizeSettings(raw) {
  const base = cloneDefaultSettings();
  if (!raw || typeof raw !== 'object') return base;

  if (typeof raw.lastFolder === 'string') {
    base.lastFolder = raw.lastFolder.trim();
  }

  const general = raw.general;
  if (general && typeof general === 'object') {
    base.general.configPathMode = general.configPathMode === 'portable' ? 'portable' : 'userData';
    base.general.exifToolPath = cleanText(general.exifToolPath, 500);
    const behavior = general.folderBehavior;
    if (behavior && typeof behavior === 'object') {
      base.general.folderBehavior.mode = ['last', 'pictures', 'custom'].includes(behavior.mode)
        ? behavior.mode
        : 'last';
      base.general.folderBehavior.customPath = cleanText(behavior.customPath, 500);
    }
    base.general.cacheDir = cleanText(general.cacheDir, 500);
    if (general.cacheLimitMb !== undefined && general.cacheLimitMb !== null) {
      const limitNum = Number(general.cacheLimitMb);
      base.general.cacheLimitMb =
        Number.isFinite(limitNum) && limitNum === 0
          ? 0
          : Math.round(clampSetting(limitNum, 100, 20480, CACHE_DEFAULT_LIMIT_MB));
    }
    if (general.proxy && typeof general.proxy === 'object') {
      const rawUrl = cleanText(general.proxy.url, 500);
      base.general.proxy = {
        enabled: Boolean(general.proxy.enabled),
        url: /^(https?|socks[45]?):\/\//i.test(rawUrl) ? rawUrl : rawUrl ? `http://${rawUrl}` : '',
        username: cleanText(general.proxy.username, 200),
        password: typeof general.proxy.password === 'string' ? general.proxy.password.slice(0, 200) : '',
      };
    }
    base.general.lastDialogDir = cleanText(general.lastDialogDir, 500);
  }

  const win = raw.window;
  if (win && typeof win === 'object') {
    const hasX = win.x !== null && win.x !== undefined && Number.isFinite(Number(win.x));
    const hasY = win.y !== null && win.y !== undefined && Number.isFinite(Number(win.y));
    const width = Number(win.width);
    const height = Number(win.height);
    if (Number.isFinite(width) && width >= 1080) base.window.width = Math.round(width);
    if (Number.isFinite(height) && height >= 700) base.window.height = Math.round(height);
    if (hasX && hasY) {
      base.window.x = Math.round(Number(win.x));
      base.window.y = Math.round(Number(win.y));
    }
    base.window.maximized = Boolean(win.maximized);
  }

  const layout = raw.layout;
  if (layout && typeof layout === 'object') {
    base.layout.locked = Boolean(layout.locked);
    base.layout.leftRatio = clampSetting(layout.leftRatio, 0.2, 0.4, 0.3);
    base.layout.previewRatio = clampSetting(layout.previewRatio, 0.15, 0.85, 0.5);
    base.layout.filmstripHeight = Math.round(clampSetting(layout.filmstripHeight, 132, 560, 168));
    base.layout.leftBottomTab = layout.leftBottomTab === 'explorer' ? 'explorer' : 'exif';
    base.layout.exifLabelRatio = clampSetting(layout.exifLabelRatio, 0.18, 0.65, 0.33);
  }

  const filmstrip = raw.filmstrip;
  if (filmstrip && typeof filmstrip === 'object') {
    base.filmstrip.sortBy = ['takenAt', 'name', 'hasGps'].includes(filmstrip.sortBy)
      ? filmstrip.sortBy
      : 'takenAt';
    base.filmstrip.sortOrder = filmstrip.sortOrder === 'desc' ? 'desc' : 'asc';
  }

  base.mapServices = sanitizeMapServices(raw.mapServices);
  return base;
}

function sanitizeMapState(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const providerId = typeof payload.providerId === 'string' && payload.providerId.trim()
    ? payload.providerId.trim().slice(0, 40)
    : 'esri';
  const rawLayer = payload.layer ?? payload.layerType;
  const layer = rawLayer === 'street' ? 'street' : 'satellite';
  const latitude = toFiniteNumberOrNull(payload.latitude ?? payload.center?.latitude);
  const longitude = toFiniteNumberOrNull(payload.longitude ?? payload.center?.longitude);
  const zoom = toFiniteNumberOrNull(payload.zoom);

  if (latitude === null || longitude === null || zoom === null) return null;
  if (latitude < -85.0511 || latitude > 85.0511) return null;
  if (longitude < -180 || longitude > 180) return null;

  const zoomRange = MAP_PROVIDER_ZOOM[providerId] || MAP_ZOOM_FALLBACK;
  const result = {
    providerId,
    layer,
    latitude: Number(latitude.toFixed(6)),
    longitude: Number(longitude.toFixed(6)),
    zoom: Math.max(zoomRange.minZoom, Math.min(zoomRange.maxZoom, Math.round(zoom))),
  };
  if (payload.lockProvider !== undefined) {
    result.lockProvider = Boolean(payload.lockProvider);
  }
  return result;
}

function createSettingsStore({ rootDir, runtime }) {
  const BOOT_USER_DATA = app.getPath('userData');
  const STORAGE_MODE_FILE = path.join(BOOT_USER_DATA, 'storage-mode.json');
  const EXIFTOOL_BIN_DIR = app.isPackaged
    ? path.join(path.dirname(process.execPath), 'bin')
    : path.join(rootDir, 'bin');

  function getPortableDataDir() {
    return path.join(path.dirname(process.execPath), 'FutoGeo-data');
  }

  function applyBootStorageMode() {
    try {
      const raw = JSON.parse(fsSync.readFileSync(STORAGE_MODE_FILE, 'utf8'));
      if (raw?.mode === 'portable') {
        const dir = getPortableDataDir();
        fsSync.mkdirSync(dir, { recursive: true });
        app.setPath('userData', dir);
      }
    } catch {
      // 没有标记或文件损坏时保持系统默认用户目录。
    }
  }
  applyBootStorageMode();

  let settings = cloneDefaultSettings();
  let settingsWriteTimer = null;
  let settingsWriteQueue = Promise.resolve();

  function getSettingsPath() {
    return path.join(app.getPath('userData'), SETTINGS_FILE);
  }

  async function loadSettingsAsync() {
    let migratedPlaintext = false;
    try {
      const parsed = JSON.parse(fsSync.readFileSync(getSettingsPath(), 'utf8'));
      const { raw, migrated } = await decryptRawSettingsSecretsAsync(parsed);
      migratedPlaintext = migrated;
      settings = sanitizeSettings(raw);
    } catch {
      settings = cloneDefaultSettings();
    }
    runtime.lastOpenedFolder = settings.lastFolder || '';
    runtime.layoutLocked = Boolean(settings.layout.locked);
    if (migratedPlaintext) {
      await persistSettingsAsync();
    }
    return settings;
  }

  function loadSettings() {
    let migratedPlaintext = false;
    try {
      const parsed = JSON.parse(fsSync.readFileSync(getSettingsPath(), 'utf8'));
      const { raw, migrated } = decryptRawSettingsSecrets(parsed);
      migratedPlaintext = migrated;
      settings = sanitizeSettings(raw);
    } catch {
      settings = cloneDefaultSettings();
    }
    runtime.lastOpenedFolder = settings.lastFolder || '';
    runtime.layoutLocked = Boolean(settings.layout.locked);
    if (migratedPlaintext) {
      persistSettings();
    }
    return settings;
  }

  function persistSettings() {
    try {
      const target = getSettingsPath();
      fsSync.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
      const diskPayload = prepareSettingsForDisk(settings);
      fsSync.writeFileSync(tmp, JSON.stringify(diskPayload, null, 2), 'utf8');
      fsSync.renameSync(tmp, target);
    } catch {
      // 忽略持久化失败。
    }
  }

  function persistSettingsAsync() {
    const target = getSettingsPath();
    const snapshot = JSON.parse(JSON.stringify(settings));
    const task = settingsWriteQueue.then(async () => {
      try {
        const diskPayload = await prepareSettingsForDiskAsync(snapshot);
        await writeFileAtomic(target, JSON.stringify(diskPayload, null, 2));
      } catch {
        // 忽略持久化失败。
      }
    });
    settingsWriteQueue = task.catch(() => {});
    return task;
  }

  function schedulePersistSettings(delay = 200) {
    if (settingsWriteTimer) clearTimeout(settingsWriteTimer);
    settingsWriteTimer = setTimeout(() => {
      settingsWriteTimer = null;
      void persistSettingsAsync();
    }, delay);
  }

  function flushSettings() {
    if (settingsWriteTimer) {
      clearTimeout(settingsWriteTimer);
      settingsWriteTimer = null;
    }
    persistSettings();
  }

  function applyStorageModeChange(nextMode) {
    const mode = nextMode === 'portable' ? 'portable' : 'userData';
    const currentDir = app.getPath('userData');
    const targetDir = mode === 'portable' ? getPortableDataDir() : BOOT_USER_DATA;
    try {
      fsSync.mkdirSync(targetDir, { recursive: true });
      const probe = path.join(targetDir, `.write-test-${process.pid}-${Date.now()}`);
      fsSync.writeFileSync(probe, 'ok', 'utf8');
      fsSync.rmSync(probe, { force: true });
    } catch (error) {
      return { ok: false, error: `配置目录不可写（${targetDir}）：${getErrorMessage(error)}` };
    }

    if (path.resolve(currentDir) !== path.resolve(targetDir)) {
      for (const fileName of [SETTINGS_FILE, MAP_STATE_FILE]) {
        const src = path.join(currentDir, fileName);
        const dst = path.join(targetDir, fileName);
        if (fsSync.existsSync(src)) {
          try {
            fsSync.copyFileSync(src, dst);
          } catch {
            // 单个文件迁移失败时不阻断切换。
          }
        }
      }
    }

    try {
      fsSync.mkdirSync(BOOT_USER_DATA, { recursive: true });
      const tmp = `${STORAGE_MODE_FILE}.tmp.${process.pid}.${Date.now()}`;
      fsSync.writeFileSync(tmp, JSON.stringify({ mode }, null, 2), 'utf8');
      fsSync.renameSync(tmp, STORAGE_MODE_FILE);
    } catch (error) {
      return { ok: false, error: `无法写入配置路径标记：${getErrorMessage(error)}` };
    }

    app.setPath('userData', targetDir);
    return { ok: true, dir: targetDir };
  }

  function getPreviewRoot() {
    const custom = settings.general?.cacheDir;
    return custom ? custom : path.join(os.tmpdir(), PREVIEW_DIRNAME);
  }

  function removePreviewSessionDirs(root, { skipActive = false } = {}) {
    if (!root || !fsSync.existsSync(root)) return;
    let entries = [];
    try {
      entries = fsSync.readdirSync(root, { withFileTypes: true });
    } catch {
      return;
    }
    const activeResolved = skipActive && runtime.activePreviewDir ? path.resolve(runtime.activePreviewDir) : '';
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('s-')) continue;
      const full = path.join(root, entry.name);
      if (activeResolved && path.resolve(full) === activeResolved) continue;
      try {
        fsSync.rmSync(full, { recursive: true, force: true });
      } catch {
        // 忽略清理失败。
      }
    }
  }

  function getBinExifToolInfo() {
    const isWin = process.platform === 'win32';
    const candidates = isWin
      ? [path.join(EXIFTOOL_BIN_DIR, 'exiftool.exe'), path.join(EXIFTOOL_BIN_DIR, 'exiftool(-k).exe')]
      : [path.join(EXIFTOOL_BIN_DIR, 'exiftool')];
    const exePath = candidates.find((candidate) => fsSync.existsSync(candidate)) || '';
    const filesDir = path.join(EXIFTOOL_BIN_DIR, 'exiftool_files');
    const hasFilesDir = !isWin || fsSync.existsSync(filesDir);
    if (exePath && hasFilesDir) {
      return { ok: true, path: exePath, binDir: EXIFTOOL_BIN_DIR, missing: '' };
    }
    const missing = [];
    if (!exePath) missing.push(isWin ? 'exiftool.exe（或 exiftool(-k).exe）' : 'exiftool');
    if (isWin && !hasFilesDir) missing.push('exiftool_files 目录');
    return {
      ok: false,
      path: exePath || candidates[0],
      binDir: EXIFTOOL_BIN_DIR,
      missing: missing.join('、'),
    };
  }

  let exifToolVersionCache = { key: '', version: '', versionMajor: null };

  async function detectExifToolVersionAsync(exePath) {
    if (!exePath) return { key: '', version: '', versionMajor: null };
    let key = exePath;
    try {
      const stat = await fs.stat(exePath);
      key = `${exePath}|${stat.size}|${Math.trunc(stat.mtimeMs)}`;
    } catch {
      return { key: '', version: '', versionMajor: null };
    }
    if (exifToolVersionCache.key === key) {
      return exifToolVersionCache;
    }
    const result = await new Promise((resolve) => {
      execFile(
        exePath,
        ['-ver'],
        { timeout: 5000, windowsHide: true, encoding: 'utf8' },
        (error, stdout) => {
          if (error) {
            resolve({ key, version: '', versionMajor: null });
            return;
          }
          const parsed = parseExifToolVersion(stdout);
          resolve({
            key,
            version: parsed ? parsed.raw : '',
            versionMajor: parsed ? parsed.major : null,
          });
        }
      );
    });
    exifToolVersionCache = result;
    return result;
  }

  function getExifToolStatus() {
    const info = getBinExifToolInfo();
    return {
      ok: info.ok,
      path: info.path,
      binDir: info.binDir,
      missing: info.missing,
    };
  }

  async function getExifToolStatusAsync() {
    const info = getBinExifToolInfo();
    if (!info.ok) {
      return {
        ok: false,
        path: info.path,
        binDir: info.binDir,
        missing: info.missing,
        version: '',
        versionMajor: null,
        versionSupported: false,
        versionOutdated: false,
        fingerprint: '',
      };
    }
    const ver = await detectExifToolVersionAsync(info.path);
    const versionSupported = isExifToolVersionSupported({
      raw: ver.version,
      major: ver.versionMajor,
    });
    return {
      ok: true,
      path: info.path,
      binDir: info.binDir,
      missing: '',
      version: ver.version,
      versionMajor: ver.versionMajor,
      versionSupported,
      versionOutdated: !versionSupported,
      fingerprint: ver.key,
    };
  }

  function getLastDialogDir() {
    return settings.general?.lastDialogDir || runtime.lastOpenedFolder || '';
  }

  function rememberDialogDir(targetPath) {
    if (!targetPath || typeof targetPath !== 'string') return;
    const cleaned = targetPath.trim();
    if (!cleaned) return;
    if (!settings.general) settings.general = cloneDefaultSettings().general;
    if (settings.general.lastDialogDir !== cleaned) {
      settings.general.lastDialogDir = cleaned;
      schedulePersistSettings(150);
    }
  }

  function getFolderDialogDefaultPath() {
    const behavior = settings.general?.folderBehavior;
    const candidates = [];
    if (behavior?.mode === 'custom') candidates.push(behavior.customPath);
    if (!behavior || behavior.mode === 'last') candidates.push(getLastDialogDir(), runtime.lastOpenedFolder);
    candidates.push(app.getPath('pictures'));
    return candidates.find((candidate) => candidate && fsSync.existsSync(candidate)) || app.getPath('pictures');
  }

  async function validateGeneralPaths(general) {
    if (general.cacheDir) {
      let stat = null;
      try {
        stat = fsSync.statSync(general.cacheDir);
      } catch {
        return { ok: false, error: `预览缓存目录不存在：${general.cacheDir}` };
      }
      if (!stat.isDirectory()) return { ok: false, error: '预览缓存路径必须是目录' };
      try {
        fsSync.accessSync(general.cacheDir, fsSync.constants.W_OK);
      } catch {
        return { ok: false, error: `预览缓存目录不可写：${general.cacheDir}` };
      }
    }
    return { ok: true };
  }

  function getInitialWindowBounds() {
    const saved = settings.window;
    const primaryWorkArea = screen.getPrimaryDisplay().workArea;
    const width = Math.min(saved.width, primaryWorkArea.width);
    const height = Math.min(saved.height, primaryWorkArea.height);

    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      const target = { x: saved.x, y: saved.y, width, height };
      const visibleOnAnyDisplay = screen.getAllDisplays().some((display) => {
        const area = display.workArea;
        const overlapX = Math.min(target.x + target.width, area.x + area.width) - Math.max(target.x, area.x);
        const overlapY = Math.min(target.y + target.height, area.y + area.height) - Math.max(target.y, area.y);
        return overlapX >= 120 && overlapY >= 80;
      });
      if (visibleOnAnyDisplay) return target;
    }

    return {
      x: Math.round(primaryWorkArea.x + (primaryWorkArea.width - width) / 2),
      y: Math.round(primaryWorkArea.y + (primaryWorkArea.height - height) / 2),
      width,
      height,
    };
  }

  function captureWindowState() {
    const mainWindow = runtime.mainWindow;
    if (!runtime.windowStateReady || !mainWindow || mainWindow.isDestroyed()) return;
    const maximized = mainWindow.isMaximized();
    settings.window.maximized = maximized;
    if (!maximized && !mainWindow.isMinimized()) {
      const bounds = mainWindow.getBounds();
      settings.window.x = bounds.x;
      settings.window.y = bounds.y;
      settings.window.width = bounds.width;
      settings.window.height = bounds.height;
    }
    schedulePersistSettings(250);
  }

  function getMapStatePath() {
    return path.join(app.getPath('userData'), MAP_STATE_FILE);
  }

  async function readMapState() {
    try {
      const raw = await fs.readFile(getMapStatePath(), 'utf8');
      return sanitizeMapState(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async function writeMapState(payload) {
    const clean = sanitizeMapState(payload);
    if (!clean) return { ok: false, error: '地图状态无效' };
    try {
      await writeFileAtomic(getMapStatePath(), JSON.stringify(clean, null, 2));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: getErrorMessage(error) };
    }
  }

  function applyProxySettings() {
    const proxy = settings.general?.proxy;
    if (!session?.defaultSession) return;
    if (proxy?.enabled && proxy.url) {
      session.defaultSession
        .setProxy({ proxyRules: proxy.url, proxyBypassRules: '<local>' })
        .catch(() => {});
    } else {
      session.defaultSession.setProxy({ mode: 'system' }).catch(() => {});
    }
  }

  return {
    BOOT_USER_DATA,
    getSettings: () => settings,
    setSettings: (next) => { settings = next; },
    getPortableDataDir,
    clampSetting,
    sanitizeSettings,
    sanitizeMapServices,
    loadSettings,
    loadSettingsAsync,
    persistSettings,
    persistSettingsAsync,
    schedulePersistSettings,
    flushSettings,
    applyStorageModeChange,
    getPreviewRoot,
    removePreviewSessionDirs,
    getBinExifToolInfo,
    getExifToolStatus,
    getExifToolStatusAsync,
    getLastDialogDir,
    rememberDialogDir,
    getFolderDialogDefaultPath,
    validateGeneralPaths,
    getInitialWindowBounds,
    captureWindowState,
    readMapState,
    writeMapState,
    applyProxySettings,
  };
}

module.exports = {
  DEFAULT_SETTINGS,
  EXIFTOOL_MIN_MAJOR,
  parseExifToolVersion,
  isExifToolVersionSupported,
  cloneDefaultSettings,
  clampSetting,
  sanitizeSettings,
  sanitizeMapServices,
  sanitizeMapState,
  encryptSecret,
  encryptSecretAsync,
  decryptSecret,
  decryptSecretAsync,
  prepareSettingsForDisk,
  prepareSettingsForDiskAsync,
  decryptRawSettingsSecrets,
  decryptRawSettingsSecretsAsync,
  createSettingsStore,
};
