'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, net, screen, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const UTIF = require('utif');
const { PNG } = require('pngjs');
const { MAX_TRACK_FILE_BYTES, parseTrackContent } = require('./track-parser');

const isMac = process.platform === 'darwin';

/** 支持的图片扩展名（含常见 RAW 与 DNG）。 */
const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.bmp',
  '.png',
  '.tif',
  '.tiff',
  '.dng',
  '.cr2',
  '.cr3',
  '.nef',
  '.arw',
  '.raf',
  '.orf',
  '.rw2',
]);

/** 需要从文件中提取内嵌预览图的 RAW / DNG 扩展名。 */
const RAW_EXTENSIONS = new Set(['.dng', '.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2']);
/**
 * 需要写入同名 XMP 伴生文件的专有 RAW 扩展名。
 * DNG 不在此列：按照 Adobe 的约定 DNG 是自包含格式，Lightroom / Camera Raw 会把 XMP 元
 * 数据直接写进 DNG 文件本身，通常忽略外部 .xmp，因此 DNG 走「直接写原文件」分支。
 */
const SIDECAR_RAW_EXTENSIONS = new Set(['.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2']);
const TIFF_EXTENSIONS = new Set(['.tif', '.tiff']);

const EXIFTOOL_BIN_DIR = app.isPackaged
  ? path.join(path.dirname(process.execPath), 'bin')
  : path.join(__dirname, 'bin');
const BUNDLED_EXIFTOOL_PATH = path.join(EXIFTOOL_BIN_DIR, process.platform === 'win32' ? 'exiftool.exe' : 'exiftool');
const EXIFTOOL_DOWNLOAD_URL = 'https://exiftool.org/';
const BACKUP_DIRNAME = '.futogeo-backup';
const GPS_DRAFT_FILE = 'unsaved-gps-draft.json';
const PREVIEW_DIRNAME = 'futogeo-previews';
const CACHE_ITEMS_DIRNAME = 'items';
const CACHE_INDEX_FILE = 'cache-index.json';
const CACHE_TAIL_SAMPLE_BYTES = 256 * 1024;
const CACHE_MID_SAMPLE_BYTES = 64 * 1024;
const CACHE_DEFAULT_LIMIT_MB = 1024;
const CACHE_EVICT_TARGET_RATIO = 0.85;
/** 首次启动时的默认用户目录；portal 切换标记始终写在这里。 */
const BOOT_USER_DATA = app.getPath('userData');
const STORAGE_MODE_FILE = path.join(BOOT_USER_DATA, 'storage-mode.json');

/** portable 模式的数据目录：可执行文件所在目录下的 FutoGeo-data。 */
function getPortableDataDir() {
  return path.join(path.dirname(process.execPath), 'FutoGeo-data');
}

/** 启动时根据持久化的模式标记切换 userData；必须在 loadSettings() 之前执行。 */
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

const THUMBNAIL_WIDTH = 368;
const MIN_PREVIEW_WIDTH = 1280;
/** 预览图提取并发数：限制同时运行的 ExifTool 进程，避免大文件夹加载时阻塞界面。 */
const PROCESS_CONCURRENCY = 5;
/**
 * 单次 ExifTool 调用超时（毫秒）：超时后终止子进程并把明确错误带回渲染层。
 * 可用环境变量 FUTOGEO_EXIFTOOL_TIMEOUT 覆盖，便于排查慢速磁盘或大文件场景。
 */
const EXIFTOOL_TIMEOUT_MS = Math.max(1000, Number(process.env.FUTOGEO_EXIFTOOL_TIMEOUT) || 60000);
/** 元数据分批读取的批大小：避免大目录一次性把所有路径塞给同一个 ExifTool 进程。 */
const METADATA_BATCH_SIZE = 40;
/** 地图缩放范围：与 renderer.js 中 MAP_PROVIDERS 的 minZoom / maxZoom 保持一致。 */
const MAP_PROVIDER_ZOOM = {
  esri: { minZoom: 3, maxZoom: 19 },
  osm: { minZoom: 3, maxZoom: 19 },
  amap: { minZoom: 3, maxZoom: 18 },
  tencent: { minZoom: 3, maxZoom: 18 },
  tianditu: { minZoom: 3, maxZoom: 18 },
  mapbox: { minZoom: 3, maxZoom: 19 },
  custom: { minZoom: 3, maxZoom: 19 },
};
const MAP_ZOOM_FALLBACK = { minZoom: 3, maxZoom: 19 };
/** 当前活跃的 ExifTool 子进程，用于超时与用户取消时统一终止。 */
const activeExifToolChildren = new Set();

/** @type {BrowserWindow | null} */
let mainWindow = null;
let lastOpenedFolder = '';
/** 当前已打开的文件夹；关闭文件夹后为空，与「上次打开的文件夹」区分。 */
let currentFolderPath = '';
/** 当前文件夹的加载快照，用于刷新时按 size + modifiedAt 增量比对并复用预览图。 */
let folderSnapshot = null;
/** 文件夹刷新 / 关闭期间防止并发操作。 */
let folderBusy = false;
/** 渐进式加载会话 ID：每次打开/关闭/切换文件夹自增，用于立即中止旧后台任务。 */
let currentLoadSessionId = 0;
let folderLoading = false;
let activePreviewDir = '';
let previewRootReady = false;
/** 是否锁定窗口各区域比例（锁定后禁止拖动分隔条调整大小）。 */
let layoutLocked = false;

/* --------------------------------------------------------------------------
   应用设置持久化：上次文件夹、窗口位置与大小、布局比例与锁定状态
   -------------------------------------------------------------------------- */

const SETTINGS_FILE = 'settings.json';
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
  layout: { locked: false, leftRatio: 0.3, previewRatio: 0.5, filmstripHeight: 168, leftBottomTab: 'exif' },
  filmstrip: { sortBy: 'takenAt', sortOrder: 'asc' },
  mapServices: {
    defaultProvider: 'esri',
    defaultLayer: 'satellite',
    defaultSearchEngine: 'nominatim',
    preferLocalGazetteer: true,
    startupLocation: 'restore',
    autoSwitchRegion: true,
    domesticProvider: 'amap',
    overseasProvider: 'esri',
    autoGcjCorrection: true,
    enabledProviders: ['esri', 'osm', 'amap', 'tencent'],
    tianditu: { enabled: false, token: '', verified: false },
    mapbox: { enabled: false, token: '', style: 'streets-v11' },
    customXyz: { enabled: false, name: '', url: '', crs: 'wgs84' },
    elevation: { auto: true, source: 'auto', timeoutMs: 3500 },
  },
};

let settings = cloneDefaultSettings();
let settingsWriteTimer = null;
/** 窗口显示并稳定后才开始记录位置与大小，避免启动恢复过程本身改写已保存的值。 */
let windowStateReady = false;
/** 渲染层是否存在尚未写入照片的临时 GPS 赋值（退出前提示）。 */
let gpsDirty = false;
/** 是否正在执行批量保存 GPS。 */
let gpsSaving = false;
/** 用户是否已请求取消当前批量保存（收到后停止后续项并终止在途 ExifTool）。 */
let saveCancelled = false;
let forceClose = false;
let closePromptOpen = false;
/** 防止「切换文件夹」未保存确认框被重复弹出。 */
let switchPromptOpen = false;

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

/** 校验「地图服务」设置，未提供的字段回退默认值。 */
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
  base.autoSwitchRegion = raw.autoSwitchRegion !== false;
  base.domesticProvider = cleanText(raw.domesticProvider, 40) || 'amap';
  base.overseasProvider = cleanText(raw.overseasProvider, 40) || 'esri';
  base.autoGcjCorrection = raw.autoGcjCorrection !== false;

  if (Array.isArray(raw.enabledProviders)) {
    const builtIn = new Set(['esri', 'osm', 'amap', 'tencent']);
    const enabled = raw.enabledProviders.filter((id) => builtIn.has(id));
    // 至少保留一个内置源，避免主界面接口下拉为空。
    if (enabled.length > 0) base.enabledProviders = enabled;
  }
  // 三个「默认底图」若选了内置源，则自动确保它处于启用状态，避免设置了却用不上。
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
    base.customXyz.enabled = Boolean(raw.customXyz.enabled);
    base.customXyz.name = cleanText(raw.customXyz.name, 40);
    const rawUrl = cleanText(raw.customXyz.url, 1000);
    // 与渲染层 CSP (img-src ... https:) 保持一致，仅允许 HTTPS 瓦片地址。
    base.customXyz.url = /^https:\/\//i.test(rawUrl) ? rawUrl : '';
    base.customXyz.crs = raw.customXyz.crs === 'gcj02' ? 'gcj02' : 'wgs84';
  }
  if (raw.elevation && typeof raw.elevation === 'object') {
    base.elevation.auto = raw.elevation.auto !== false;
    if (['open-meteo', 'opentopodata', 'auto'].includes(raw.elevation.source)) {
      base.elevation.source = raw.elevation.source;
    }
    base.elevation.timeoutMs = Math.round(clampSetting(raw.elevation.timeoutMs, 500, 15000, 3500));
  }

  return base;
}

function getSettingsPath() {
  return path.join(app.getPath('userData'), SETTINGS_FILE);
}

function loadSettings() {
  try {
    const raw = fsSync.readFileSync(getSettingsPath(), 'utf8');
    settings = sanitizeSettings(JSON.parse(raw));
  } catch {
    settings = cloneDefaultSettings();
  }
  lastOpenedFolder = settings.lastFolder || '';
  layoutLocked = Boolean(settings.layout.locked);
}

let settingsWritePending = false;
let settingsWriteDirty = false;

async function writeFileAtomic(targetPath, content) {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, content, 'utf8');
  await fs.rename(tmpPath, targetPath);
}

function persistSettings() {
  try {
    const targetPath = getSettingsPath();
    fsSync.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.${process.pid}.tmp`;
    fsSync.writeFileSync(tmpPath, JSON.stringify(settings, null, 2), 'utf8');
    fsSync.renameSync(tmpPath, targetPath);
  } catch {
    // 忽略设置写入失败，不影响主流程。
  }
}

function persistSettingsAsync() {
  if (settingsWritePending) {
    settingsWriteDirty = true;
    return;
  }
  settingsWritePending = true;
  settingsWriteDirty = false;
  const targetPath = getSettingsPath();
  const content = JSON.stringify(settings, null, 2);
  writeFileAtomic(targetPath, content)
    .catch(() => {
      // 忽略设置写入失败，不影响主流程。
    })
    .finally(() => {
      settingsWritePending = false;
      if (settingsWriteDirty) {
        settingsWriteDirty = false;
        persistSettingsAsync();
      }
    });
}

/** 切换配置保存位置：写启动标记、迁移已有配置、切换 userData。返回 { ok, error }。 */
function applyStorageModeChange(nextMode) {
  const from = app.getPath('userData');
  const to = nextMode === 'portable' ? getPortableDataDir() : BOOT_USER_DATA;
  if (to === from) {
    try {
      fsSync.mkdirSync(BOOT_USER_DATA, { recursive: true });
      fsSync.writeFileSync(STORAGE_MODE_FILE, JSON.stringify({ mode: nextMode }, null, 2), 'utf8');
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `无法写入配置路径标记：${getErrorMessage(error)}` };
    }
  }
  try {
    fsSync.mkdirSync(to, { recursive: true });
    // 探测目标目录可写性，避免受保护目录（如 Program Files）静默失败。
    const probe = path.join(to, `.futogeo-write-test-${process.pid}`);
    fsSync.writeFileSync(probe, '', 'utf8');
    fsSync.unlinkSync(probe);
  } catch (error) {
    return {
      ok: false,
      error: `无法写入目标配置目录（${to}）：${getErrorMessage(error)}。如位于受保护目录，请改用管理员权限或系统默认用户目录。`,
    };
  }
  try {
    [SETTINGS_FILE, MAP_STATE_FILE].forEach((name) => {
      const source = path.join(from, name);
      if (fsSync.existsSync(source)) fsSync.copyFileSync(source, path.join(to, name));
    });
  } catch (error) {
    return { ok: false, error: `迁移配置文件失败：${getErrorMessage(error)}` };
  }
  try {
    fsSync.mkdirSync(BOOT_USER_DATA, { recursive: true });
    fsSync.writeFileSync(STORAGE_MODE_FILE, JSON.stringify({ mode: nextMode }, null, 2), 'utf8');
  } catch (error) {
    return { ok: false, error: `写入配置路径标记失败：${getErrorMessage(error)}` };
  }
  app.setPath('userData', to);
  return { ok: true };
}

function getPreviewRoot() {
  return path.join(settings.general?.cacheDir || os.tmpdir(), PREVIEW_DIRNAME);
}

/** 只删除 futogeo-previews 下由本程序创建的 s-* 会话目录，避免误删用户自定义目录里的其他内容。 */
function removePreviewSessionDirs(root, { skipActive = false } = {}) {
  let removed = 0;
  try {
    const entries = fsSync.readdirSync(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^s-\d+-[0-9a-f]{6}$/.test(entry.name)) continue;
      const target = path.join(root, entry.name);
      if (skipActive && target === activePreviewDir) continue;
      fsSync.rmSync(target, { recursive: true, force: true });
      removed += 1;
    }
  } catch {
    // 目录不存在或已被清理时视为成功。
  }
  return removed;
}

function getBinExifToolInfo() {
  if (process.platform === 'win32') {
    const candidates = ['exiftool.exe', 'exiftool(-k).exe'];
    const found = candidates.map((name) => path.join(EXIFTOOL_BIN_DIR, name)).find((p) => fsSync.existsSync(p)) || '';
    const filesDir = path.join(EXIFTOOL_BIN_DIR, 'exiftool_files');
    let hasFilesDir = false;
    try {
      hasFilesDir = fsSync.existsSync(filesDir) && fsSync.statSync(filesDir).isDirectory();
    } catch {
      hasFilesDir = false;
    }
    if (!found) {
      return { ok: false, path: '', binDir: EXIFTOOL_BIN_DIR, reason: 'missing-exe', missing: 'exiftool.exe 或 exiftool(-k).exe' };
    }
    if (!hasFilesDir) {
      return { ok: false, path: found, binDir: EXIFTOOL_BIN_DIR, reason: 'missing-deps', missing: 'exiftool_files 依赖目录' };
    }
    return { ok: true, path: found, binDir: EXIFTOOL_BIN_DIR };
  }
  const unixPath = path.join(EXIFTOOL_BIN_DIR, 'exiftool');
  if (!fsSync.existsSync(unixPath)) {
    return { ok: false, path: '', binDir: EXIFTOOL_BIN_DIR, reason: 'missing-exe', missing: 'exiftool' };
  }
  return { ok: true, path: unixPath, binDir: EXIFTOOL_BIN_DIR };
}

function getExifToolExecutable() {
  const info = getBinExifToolInfo();
  return info.path || BUNDLED_EXIFTOOL_PATH;
}

function getExifToolStatus() {
  const info = getBinExifToolInfo();
  return {
    ok: info.ok,
    configured: info.ok,
    path: info.path,
    binDir: info.binDir,
    reason: info.reason || '',
    missing: info.missing || '',
    downloadUrl: EXIFTOOL_DOWNLOAD_URL,
  };
}

function getLastDialogDir() {
  const dir = settings.general?.lastDialogDir;
  return dir && fsSync.existsSync(dir) ? dir : '';
}

function rememberDialogDir(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath) return;
  let dir = targetPath;
  try {
    if (!fsSync.statSync(targetPath).isDirectory()) dir = path.dirname(targetPath);
  } catch {
    dir = path.dirname(targetPath);
  }
  settings.general.lastDialogDir = dir;
  schedulePersistSettings(0);
}

function getFolderDialogDefaultPath() {
  const behavior = settings.general?.folderBehavior;
  const candidates = [];
  if (behavior?.mode === 'custom') candidates.push(behavior.customPath);
  if (!behavior || behavior.mode === 'last') candidates.push(getLastDialogDir(), lastOpenedFolder);
  candidates.push(app.getPath('pictures'));
  return candidates.find((candidate) => candidate && fsSync.existsSync(candidate)) || app.getPath('pictures');
}

/** 校验通用设置里的外部路径（ExifTool 已固定在 bin 目录，仅校验缓存目录）。 */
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

function getErrorMessage(error) {
  return error && typeof error.message === 'string' ? error.message : String(error || '');
}

function schedulePersistSettings(delay = 200) {
  if (settingsWriteTimer) clearTimeout(settingsWriteTimer);
  settingsWriteTimer = setTimeout(() => {
    settingsWriteTimer = null;
    persistSettingsAsync();
  }, delay);
}

function flushSettings() {
  if (settingsWriteTimer) {
    clearTimeout(settingsWriteTimer);
    settingsWriteTimer = null;
  }
  persistSettings();
}

/** 计算启动窗口位置与大小：恢复上次状态，并确保窗口仍在可见屏幕范围内。 */
function getInitialWindowBounds() {
  const saved = settings.window;
  const primary = screen.getPrimaryDisplay();
  const workArea = primary.workArea;
  const defaultWidth = Math.min(1440, workArea.width);
  const defaultHeight = Math.min(900, workArea.height);
  const minW = Math.min(1080, workArea.width);
  const minH = Math.min(700, workArea.height);
  const centered = {
    x: Math.round(workArea.x + (workArea.width - defaultWidth) / 2),
    y: Math.round(workArea.y + (workArea.height - defaultHeight) / 2),
    width: defaultWidth,
    height: defaultHeight,
  };

  if (!Number.isFinite(saved.x) || !Number.isFinite(saved.y)) return centered;

  const width = Math.max(minW, Math.min(saved.width, workArea.width));
  const height = Math.max(minH, Math.min(saved.height, workArea.height));
  const candidate = { x: saved.x, y: saved.y, width, height };

  const visible = screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    const overlapX = Math.min(candidate.x + candidate.width, area.x + area.width) - Math.max(candidate.x, area.x);
    const overlapY = Math.min(candidate.y + candidate.height, area.y + area.height) - Math.max(candidate.y, area.y);
    return overlapX >= 120 && overlapY >= 80;
  });

  return visible ? candidate : centered;
}

/** 记录当前窗口位置与大小（最大化时保存还原后的正常尺寸）。 */
function captureWindowState() {
  if (!windowStateReady) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
  const maximized = mainWindow.isMaximized();
  const bounds = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
  settings.window = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    maximized,
  };
  schedulePersistSettings();
}

/* --------------------------------------------------------------------------
   原生菜单与窗口
   -------------------------------------------------------------------------- */

function sendMenuAction(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function buildApplicationMenu() {
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [];

  if (isMac) {
    template.push({
      label: app.name,
      submenu: [
        { role: 'about', label: '关于 FutoGeo' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 FutoGeo' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '显示全部' },
        { type: 'separator' },
        { role: 'quit', label: '退出 FutoGeo' },
      ],
    });
  }

  template.push(
    {
      label: '文件',
      submenu: [
        {
          label: '打开文件夹…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction('menu:open-folder'),
        },
        {
          id: 'file-close-folder',
          label: '关闭文件夹',
          enabled: false,
          click: () => sendMenuAction('menu:close-folder'),
        },
        {
          id: 'file-refresh-folder',
          label: '刷新当前文件夹',
          enabled: false,
          click: () => sendMenuAction('menu:refresh-folder'),
        },
        {
          id: 'file-save-gps',
          label: '保存 GPS 到文件',
          accelerator: 'CmdOrCtrl+S',
          enabled: false,
          click: () => sendMenuAction('menu:save-gps'),
        },
        { type: 'separator' },
        {
          id: 'file-settings',
          label: '设置…',
          accelerator: 'CmdOrCtrl+,',
          click: () => sendMenuAction('menu:settings'),
        },
        {
          id: 'file-about',
          label: '关于 FutoGeo…',
          click: () => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            const version = app.getVersion();
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于 FutoGeo',
              message: `FutoGeo v${version}`,
              detail: [
                '轻量级照片 GPS 地理标记桌面工具',
                '',
                `Electron：${process.versions.electron}`,
                `Chromium：${process.versions.chrome}`,
                `Node.js：${process.versions.node}`,
                `平台：${process.platform} (${process.arch})`,
                '许可协议：MITNC-1.0 (LicenseRef-MITNC-1.0)',
              ].join('\n'),
              buttons: ['确定'],
              defaultId: 0,
              noLink: true,
            }).catch(() => {});
          },
        },
        { type: 'separator' },
        isMac
          ? { role: 'close', label: '关闭窗口' }
          : { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        {
          id: 'edit-undo',
          label: '撤销',
          accelerator: 'CmdOrCtrl+Z',
          enabled: false,
          click: () => sendMenuAction('menu:undo'),
        },
        {
          id: 'edit-redo',
          label: '重做',
          accelerator: 'CmdOrCtrl+Shift+Z',
          enabled: false,
          click: () => sendMenuAction('menu:redo'),
        },
        { type: 'separator' },
        {
          id: 'edit-copy-gps',
          label: '复制 GPS 信息',
          enabled: false,
          click: () => sendMenuAction('menu:copy-gps'),
        },
        {
          id: 'edit-paste-gps',
          label: '粘贴 GPS 信息',
          enabled: false,
          click: () => sendMenuAction('menu:paste-gps'),
        },
        {
          id: 'edit-cancel-copy-gps',
          label: '取消复制',
          enabled: false,
          click: () => sendMenuAction('menu:cancel-copy-gps'),
        },
        { type: 'separator' },
        {
          id: 'edit-input-gps',
          label: '输入/修改 GPS 坐标…',
          enabled: false,
          click: () => sendMenuAction('menu:input-gps'),
        },
        {
          id: 'edit-import-track',
          label: '导入 GPX / KML 匹配 GPS…',
          enabled: false,
          click: () => sendMenuAction('menu:import-track'),
        },
        {
          id: 'edit-clear-gps',
          label: '清除 GPS 坐标',
          enabled: false,
          click: () => sendMenuAction('menu:clear-gps'),
        },
      ],
    }
  );
  // 仅在开发模式下开放「重新加载」与「开发者工具」，避免生产环境误操作丢失未保存内存状态。
  const viewSubmenu = [];
  if (process.argv.includes('--dev')) {
    viewSubmenu.push(
      { role: 'reload', label: '重新加载' },
      { role: 'toggleDevTools', label: '开发者工具' },
      { type: 'separator' }
    );
  }
  viewSubmenu.push(
    { role: 'resetZoom', label: '实际大小' },
    { role: 'zoomIn', label: '放大' },
    { role: 'zoomOut', label: '缩小' },
    { type: 'separator' },
    {
      label: '锁定窗口比例',
      type: 'checkbox',
      checked: layoutLocked,
      click: (menuItem) => {
        layoutLocked = Boolean(menuItem.checked);
        settings.layout.locked = layoutLocked;
        persistSettings();
        sendMenuAction('menu:lock-layout', layoutLocked);
      },
    },
    { type: 'separator' },
    { role: 'togglefullscreen', label: '切换全屏' }
  );

  template.push(
    {
      label: '视图',
      submenu: viewSubmenu,
    }
  );

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  syncSaveGpsMenu();
}

/** 同步「保存 GPS 到文件」菜单项：仅当存在临时坐标赋值且未在保存/加载时可点击。 */
function syncSaveGpsMenu() {
  const menu = Menu.getApplicationMenu();
  const item = menu?.getMenuItemById('file-save-gps');
  if (item) item.enabled = gpsDirty && !gpsSaving && !folderLoading;
}

/** 同步「关闭文件夹 / 刷新当前文件夹」菜单项。 */
function syncFolderMenu() {
  const menu = Menu.getApplicationMenu();
  const closeItem = menu?.getMenuItemById('file-close-folder');
  const refreshItem = menu?.getMenuItemById('file-refresh-folder');
  if (closeItem) closeItem.enabled = Boolean(currentFolderPath) && !folderBusy;
  if (refreshItem) refreshItem.enabled = Boolean(currentFolderPath) && !folderBusy && !folderLoading;
}

/**
 * 统一的「有未保存 GPS 赋值」确认弹窗，供退出程序与切换文件夹复用。
 * @param {'退出' | '切换文件夹'} verb 用于按钮文案与提示的动作名称。
 * @returns {Promise<boolean>} true 表示用户确认放弃当前内存中的临时赋值。
 */
async function confirmDiscardUnsavedGps(verb) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  try {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['取消', `仍然${verb}`],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: '有未保存的 GPS 赋值',
      message: '有临时 GPS 赋值尚未写入照片',
      detail: `这些赋值目前只保存在内存中，${verb}后会全部丢失。确定仍要${verb}吗？`,
    });
    return response === 1;
  } catch {
    return false;
  }
}

/**
 * 关闭文件夹 / 刷新前的三选一确认：保存 GPS、直接继续、取消操作。
 * @param {'关闭文件夹' | '刷新文件夹'} verb 用于按钮文案的动作名称。
 * @returns {Promise<'save' | 'discard' | 'cancel'>}
 */
async function confirmUnsavedGpsAction(verb) {
  if (!mainWindow || mainWindow.isDestroyed()) return 'cancel';
  try {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['取消', `不保存并${verb}`, `保存 GPS 并${verb}`],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: '有未保存的 GPS 赋值',
      message: `有临时 GPS 赋值尚未写入照片，${verb}前要如何处理？`,
      detail: `这些赋值目前只保存在内存中，${verb}后会被清除。选择「保存 GPS」会先写入文件再继续。`,
    });
    return response === 2 ? 'save' : response === 1 ? 'discard' : 'cancel';
  } catch {
    return 'cancel';
  }
}

function createWindow() {
  const bounds = getInitialWindowBounds();
  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    minWidth: Math.min(1080, primaryWorkArea.width),
    minHeight: Math.min(700, primaryWorkArea.height),
    show: false,
    title: 'FutoGeo',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: '#e8ebef',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  // 统一通过 setBounds 恢复位置与大小，避免不同 DPI 下构造参数与系统窗口边界出现偏差累积。
  mainWindow.setBounds(bounds);

  mainWindow.setMenuBarVisibility(true);

  // 页面只加载本地文件，禁止任何新窗口与跳转。
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  mainWindow.once('ready-to-show', () => {
    if (settings.window.maximized) {
      mainWindow?.maximize();
    }
    mainWindow?.show();
    setTimeout(() => {
      windowStateReady = true;
    }, 600);
  });

  // 记忆窗口位置与大小（移动 / 缩放 / 最大化状态变化时防抖保存）。
  ['resize', 'move', 'maximize', 'unmaximize'].forEach((eventName) => {
    mainWindow.on(eventName, captureWindowState);
  });

  mainWindow.on('close', (event) => {
    captureWindowState();
    flushSettings();
    if (forceClose || !gpsDirty) return;
    event.preventDefault();
    if (closePromptOpen) return;
    closePromptOpen = true;
    confirmDiscardUnsavedGps('退出')
      .then((confirmed) => {
        closePromptOpen = false;
        if (confirmed && mainWindow && !mainWindow.isDestroyed()) {
          forceClose = true;
          mainWindow.close();
        }
      })
      .catch(() => {
        closePromptOpen = false;
      });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

/* --------------------------------------------------------------------------
   ExifTool 常驻进程封装（-stay_open True -@ -，固定在 bin 目录）
   -------------------------------------------------------------------------- */

function assertExifToolAvailable() {
  const info = getBinExifToolInfo();
  if (!info.ok) {
    const detail = info.missing
      ? `请在 ${info.binDir} 目录放入 ${info.missing}`
      : `请检查 ${info.binDir} 目录中的 ExifTool`;
    const error = new Error(`未检测到可用的 ExifTool：${detail}`);
    error.code = 'EXIFTOOL_NOT_CONFIGURED';
    throw error;
  }
  return info.path;
}

class ExifToolDaemon {
  constructor() {
    this.child = null;
    this.executable = '';
    this.stdoutChunks = [];
    this.stdoutTail = Buffer.alloc(0);
    this.stderrChunks = [];
    this.seq = 0;
    this.current = null;
    this.queue = Promise.resolve();
  }

  ensureStarted() {
    const executable = assertExifToolAvailable();
    if (this.child && this.executable === executable && this.child.exitCode === null && !this.child.killed) {
      return this.child;
    }
    this.forceKill();
    const child = spawn(executable, ['-stay_open', 'True', '-@', '-'], {
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      windowsHide: true,
    });
    this.child = child;
    this.executable = executable;
    this.stdoutChunks = [];
    this.stdoutTail = Buffer.alloc(0);
    this.stderrChunks = [];
    activeExifToolChildren.add(child);

    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return;
      this.stdoutChunks.push(chunk);
      // 仅在尾部滑动窗口中查找 {ready<id>}，避免大 RAW 预览提取时反复全量 Buffer.concat（O(n²)）。
      const mergedTail = this.stdoutTail.length > 0 ? Buffer.concat([this.stdoutTail, chunk]) : chunk;
      const windowLimit = 128;
      this.stdoutTail = mergedTail.length > windowLimit ? mergedTail.subarray(mergedTail.length - windowLimit) : mergedTail;
      this.tryResolveCurrent(mergedTail);
    });
    child.stderr.on('data', (chunk) => {
      if (this.child !== child) return;
      this.stderrChunks.push(chunk);
    });
    child.stdin.on('error', () => {});
    child.on('error', (error) => {
      if (this.child !== child) return;
      this.handleCrash(error);
    });
    child.on('close', (code) => {
      activeExifToolChildren.delete(child);
      if (this.child !== child) return;
      this.handleCrash(new Error(`ExifTool 进程意外退出（退出码 ${code}）`));
    });
    return child;
  }

  tryResolveCurrent(tailWindow) {
    const job = this.current;
    if (!job) return;
    const marker = Buffer.from(`{ready${job.id}}`, 'ascii');
    if (tailWindow.indexOf(marker) === -1) return;

    const full = Buffer.concat(this.stdoutChunks);
    const idx = full.lastIndexOf(marker);
    if (idx === -1) return;
    const stdout = full.subarray(0, idx);
    this.stdoutChunks = [];
    this.stdoutTail = Buffer.alloc(0);
    const stderr = Buffer.concat(this.stderrChunks).toString('utf8');
    this.stderrChunks = [];

    // 清理可能夹带的 Perl locale warning 后判断是否出现 Error:。
    const hasError = stderr
      .split(/\r?\n/)
      .some((line) => /^Error:/i.test(line.trim()));

    this.current = null;
    clearTimeout(job.timer);
    job.resolve({ code: hasError ? 1 : 0, stdout, stderr });
  }

  handleCrash(error) {
    const job = this.current;
    this.current = null;
    this.child = null;
    this.stdoutChunks = [];
    this.stdoutTail = Buffer.alloc(0);
    this.stderrChunks = [];
    if (job) {
      clearTimeout(job.timer);
      job.reject(error);
    }
  }

  forceKill() {
    const child = this.child;
    this.child = null;
    this.stdoutChunks = [];
    this.stdoutTail = Buffer.alloc(0);
    this.stderrChunks = [];
    if (child) {
      activeExifToolChildren.delete(child);
      killChild(child);
    }
    if (this.current) {
      const job = this.current;
      this.current = null;
      clearTimeout(job.timer);
      const err = new Error('ExifTool 执行已取消');
      err.code = 'EXIFTOOL_CANCELLED';
      job.reject(err);
    }
  }

  stop() {
    const child = this.child;
    this.child = null;
    if (!child) return;
    activeExifToolChildren.delete(child);
    try {
      child.stdin.write('-stay_open\nFalse\n', 'utf8');
      child.stdin.end();
    } catch {
      // 忽略。
    }
    const timer = setTimeout(() => killChild(child), 500);
    if (typeof timer.unref === 'function') timer.unref();
  }

  run(args, { input = '', timeoutMs = EXIFTOOL_TIMEOUT_MS } = {}) {
    const execute = () =>
      new Promise((resolve, reject) => {
        let child;
        try {
          child = this.ensureStarted();
        } catch (error) {
          reject(error);
          return;
        }
        const id = ++this.seq;
        // 将原有 ['-charset', 'filename=UTF8', '-@', '-'] + input 展开为 stay_open 单条指令。
        const flatArgs = [];
        for (let i = 0; i < args.length; i += 1) {
          if (args[i] === '-@' && args[i + 1] === '-') {
            i += 1;
            continue;
          }
          flatArgs.push(args[i]);
        }
        if (input) {
          input.split(/\r?\n/).forEach((line) => {
            if (line.length > 0) flatArgs.push(line);
          });
        }
        flatArgs.push(`-execute${id}`);
        this.stdoutChunks = [];
        this.stdoutTail = Buffer.alloc(0);
        this.stderrChunks = [];

        const timer = setTimeout(() => {
          if (this.current?.id !== id) return;
          const error = new Error(`ExifTool 执行超时（${Math.round(timeoutMs / 1000)} 秒）`);
          error.code = 'EXIFTOOL_TIMEOUT';
          error.timeoutMs = timeoutMs;
          this.current = null;
          this.forceKill();
          reject(error);
        }, timeoutMs);

        this.current = { id, resolve, reject, timer };
        try {
          child.stdin.write(`${flatArgs.join('\n')}\n`, 'utf8');
        } catch (error) {
          this.handleCrash(error);
        }
      });

    const next = this.queue.then(execute, execute);
    this.queue = next.catch(() => {});
    return next;
  }
}

const exifToolDaemon = new ExifToolDaemon();

/** 终止所有在途 ExifTool 子进程（用户取消保存时调用）。 */
function killActiveExifTool() {
  exifToolDaemon.forceKill();
  for (const child of activeExifToolChildren) {
    try {
      child.kill();
    } catch {
      // 已退出的进程忽略。
    }
  }
}

/**
 * 通过 bin/ 目录下的 ExifTool 常驻进程（-stay_open True -@ -）执行命令。
 */
function runExifTool(args, options = {}) {
  return exifToolDaemon.run(args, options);
}

/** 终止单个 ExifTool 子进程，超时后兜底强杀。 */
function killChild(child) {
  try {
    child.kill();
  } catch {
    return;
  }
  const fallback = setTimeout(() => {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    } catch {
      // 忽略。
    }
  }, 1500);
  if (typeof fallback.unref === 'function') fallback.unref();
}

/** 用 `-j -n` 读取一批文件的元数据（纯数字经纬度）。 */
async function readExifBatchOnce(filePaths) {
  const input = `${filePaths.join('\n')}\n`;
  const { stdout, stderr } = await runExifTool(['-j', '-n', '-charset', 'filename=UTF8', '-@', '-'], { input });
  const text = stdout.toString('utf8').trim();

  if (!text) {
    throw new Error(stderr.trim() || 'ExifTool 未返回元数据');
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`ExifTool 输出无法解析：${stderr.trim() || text.slice(0, 120)}`);
  }

  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * 分批读取元数据：大目录不再一次性把所有路径交给单个 ExifTool 进程。
 * 每批完成后回调 onProgress，供渲染层更新 Loading 遮罩文案。
 */
async function readExifBatch(filePaths, { batchSize = METADATA_BATCH_SIZE, onProgress } = {}) {
  if (filePaths.length === 0) return [];
  const size = Math.max(1, Number(batchSize) || METADATA_BATCH_SIZE);
  const entries = [];

  for (let start = 0; start < filePaths.length; start += size) {
    const batch = filePaths.slice(start, start + size);
    entries.push(...(await readExifBatchOnce(batch)));
    if (typeof onProgress === 'function') {
      onProgress({ current: Math.min(start + size, filePaths.length), total: filePaths.length });
    }
  }

  return entries;
}

/** 解析 ExifTool `-j -n` 返回的二进制占位符字节数，如 `(Binary data 1590391 bytes, use -b option to extract)`。 */
function parseBinaryDataSize(value) {
  if (typeof value !== 'string') return null;
  const match = /\(Binary data (\d+) bytes/i.exec(value);
  return match ? Number(match[1]) : null;
}

/**
 * 读取单个 RAW/DNG 的内嵌预览图：
 * 若元数据中已包含 PreviewImage / JpgFromRaw / ThumbnailImage 的字节大小，
 * 直接按字节数从大到小排序提取，避免无谓的多次 ExifTool 冷启动。
 */
async function extractEmbeddedPreview(filePath, meta = null) {
  const input = `${filePath}\n`;
  const defaultTags = ['PreviewImage', 'JpgFromRaw', 'ThumbnailImage'];
  let tags = defaultTags;

  let sortedBySize = false;
  if (meta && typeof meta === 'object') {
    const sized = defaultTags
      .map((tag) => ({ tag, bytes: parseBinaryDataSize(meta[tag]) }))
      .filter((entry) => Number.isFinite(entry.bytes) && entry.bytes >= 256)
      .sort((a, b) => b.bytes - a.bytes);
    if (sized.length > 0) {
      tags = sized.map((entry) => entry.tag);
      sortedBySize = true;
    } else if (defaultTags.every((tag) => meta[tag] === undefined)) {
      // 元数据已明确没有任何已知内嵌预览标签，跳过无谓的子进程调用。
      return null;
    }
  }

  let best = null;
  let bestWidth = 0;

  for (const tag of tags) {
    let stdout;
    try {
      ({ stdout } = await runExifTool(['-b', `-${tag}`, '-charset', 'filename=UTF8', '-@', '-'], { input }));
    } catch {
      continue;
    }

    if (stdout.length < 256) continue;

    let kind = detectImageType(stdout);
    let buffer = stdout;

    if (kind === 'tif') {
      try {
        buffer = decodeTiffToPng(stdout);
        kind = 'png';
      } catch {
        continue;
      }
    }
    if (kind !== 'jpg' && kind !== 'png') continue;

    const width = getImageWidth(buffer);
    if (width > bestWidth) {
      best = { buffer, ext: kind === 'jpg' ? 'jpg' : 'png' };
      bestWidth = width;
    }
    // 仅当确实按字节数降序排序时，首个有效的大图即可直接返回；否则继续比较宽度。
    if (bestWidth >= MIN_PREVIEW_WIDTH || sortedBySize) break;
  }

  return best;
}

function getImageWidth(buffer) {
  try {
    const image = nativeImage.createFromBuffer(buffer);
    if (!image.isEmpty()) {
      const width = image.getSize().width;
      if (width > 0) return width;
    }
  } catch {
    // 解码尺寸失败时退回按字节数估算。
  }
  return buffer.length;
}

/* --------------------------------------------------------------------------
   元数据整理
   -------------------------------------------------------------------------- */

function pickText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function firstNumber(...values) {
  for (const value of values) {
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) return Math.round(num);
  }
  return null;
}

function trimNumber(value, digits = 2) {
  return String(Number(Number(value).toFixed(digits)));
}

function formatExifDate(value) {
  const text = pickText(value);
  if (!text) return null;
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(text);
  if (match) return `${match[1]}-${match[2]}-${match[3]} ${match[4]}`;
  return text;
}

function parseExifDateMs(value) {
  const text = pickText(value);
  if (!text) return null;
  const match = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?/.exec(text);
  if (match) {
    const [, y, mo, d, h, mi, s, frac, tz] = match;
    const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
    if (tz) {
      const isoTz = tz === 'Z' ? 'Z' : tz.includes(':') ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`;
      const parsed = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}.${String(ms).padStart(3, '0')}${isoTz}`);
      return Number.isFinite(parsed) ? parsed : null;
    }
    const localMs = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms).getTime();
    return Number.isFinite(localMs) ? localMs : null;
  }
  const fallback = Date.parse(text);
  return Number.isFinite(fallback) ? fallback : null;
}

function formatCamera(make, model) {
  const brand = pickText(make);
  const name = pickText(model);
  if (!brand && !name) return null;
  if (!brand) return name;
  if (!name) return brand;

  const brandHead = brand.split(/\s+/)[0].toLowerCase();
  if (name.toLowerCase().includes(brandHead)) return name;
  return `${brand} ${name}`;
}

function formatAperture(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `f/${trimNumber(num, 2)}`;
}

function formatShutter(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds >= 1) return `${trimNumber(seconds, 1)} s`;
  const denominator = Math.round(1 / seconds);
  if (denominator <= 1) return `${trimNumber(seconds, 2)} s`;
  return `1/${denominator} s`;
}

function formatIso(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `ISO ${Math.round(num)}`;
}

function formatFocal(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `${trimNumber(num, 1)} mm`;
}

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function parseGps(meta) {
  const source = meta || {};
  const latitude = toFiniteNumberOrNull(source.GPSLatitude);
  const longitude = toFiniteNumberOrNull(source.GPSLongitude);
  if (latitude === null || longitude === null) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  // 注意：0° 纬度 / 经度是合法坐标（赤道与本初子午线），不能当作「无 GPS」过滤掉。

  let altitude = toFiniteNumberOrNull(source.GPSAltitude);
  if (altitude !== null && Number(source.GPSAltitudeRef) === 1) {
    altitude = -Math.abs(altitude);
  }

  return { latitude, longitude, altitude };
}

function parseExifWallClockMs(value) {
  const text = pickText(value);
  if (!text) return null;
  const match = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/.exec(text);
  if (!match) return null;
  const ms = match[7] ? Number(match[7].slice(0, 3).padEnd(3, '0')) : 0;
  const wallMs = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    ms
  );
  return Number.isFinite(wallMs) ? wallMs : null;
}

function parseExifOffsetMinutes(value) {
  const text = pickText(value);
  if (!text) return null;
  if (text.toUpperCase() === 'Z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(text);
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h > 14 || min > 59) return null;
  return sign * (h * 60 + min);
}

function buildExifSummary(meta, fallbackSize) {
  const source = meta || {};
  const width = firstNumber(source.ImageWidth, source.ExifImageWidth);
  const height = firstNumber(source.ImageHeight, source.ExifImageHeight);
  const rawDate = source.DateTimeOriginal || source.CreateDate || source.ModifyDate;
  const rawOffset = source.OffsetTimeOriginal || source.OffsetTimeDigitized || source.OffsetTime;

  return {
    takenAt: formatExifDate(rawDate),
    takenAtMs: parseExifDateMs(rawDate),
    takenWallMs: parseExifWallClockMs(rawDate),
    takenOffsetMin: parseExifOffsetMinutes(rawOffset),
    camera: formatCamera(source.Make, source.Model),
    lens: pickText(source.LensModel) || pickText(source.Lens),
    aperture: formatAperture(source.FNumber),
    shutter: formatShutter(source.ExposureTime),
    iso: formatIso(source.ISO),
    focal: formatFocal(source.FocalLength),
    width,
    height,
    dimensions: width && height ? `${width} × ${height}` : null,
    fileType: pickText(source.FileType),
    fileSizeBytes: Number.isFinite(Number(source.FileSize)) ? Number(source.FileSize) : fallbackSize ?? null,
  };
}

/* --------------------------------------------------------------------------
   文件夹扫描与图片处理
   -------------------------------------------------------------------------- */

async function scanImageFolder(folderPath) {
  const entries = await fs.readdir(folderPath, { withFileTypes: true });
  const imageNames = entries
    .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));

  const images = (
    await mapWithConcurrency(imageNames, 16, async (name) => {
      const fullPath = path.join(folderPath, name);
      try {
        const stat = await fs.stat(fullPath);
        const modifiedAtMs = Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0;
        const createdAtMs = Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0 ? stat.birthtimeMs : modifiedAtMs;
        return {
          name,
          path: fullPath,
          url: pathToFileURL(fullPath).href,
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          modifiedAtMs,
          createdAtMs,
        };
      } catch {
        // 忽略扫描期间被移除或无法读取的文件。
        return null;
      }
    })
  ).filter(Boolean);
  return images;
}

function normalizePathKey(filePath) {
  const normalized = path.resolve(filePath).replace(/\\/g, '/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** 根据文件头识别图片类型。 */
function detectImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2a && buffer[3] === 0x00) return 'tif';
  if (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0x00 && buffer[3] === 0x2a) return 'tif';
  return null;
}

/** 用 utif 解码 TIFF 像素并编码为 PNG（供无内嵌预览的 TIFF/DNG 显示）。 */
function decodeTiffToPng(buffer) {
  const ifds = UTIF.decode(buffer);
  if (!ifds || ifds.length === 0) throw new Error('TIFF 中没有可解码的图像');

  const ifd = ifds[0];
  UTIF.decodeImage(buffer, ifd);
  const rgba = UTIF.toRGBA8(ifd);

  const width = Number(ifd.width) || (ifd.t256 && ifd.t256[0]) || 0;
  const height = Number(ifd.height) || (ifd.t257 && ifd.t257[0]) || 0;
  if (!width || !height) throw new Error('无法确定 TIFF 图像尺寸');

  const png = new PNG({ width, height });
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  return PNG.sync.write(png, { colorType: 2 });
}

/** 生成 ASCII 安全的临时文件名，避免中文路径出现在临时文件 URL 中。 */
function buildTempName(filePath, suffix, ext) {
  const hash = crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 10);
  const base = path
    .basename(filePath, path.extname(filePath))
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24) || 'image';
  return `${base}-${hash}${suffix}.${ext}`;
}

/** 用 Electron nativeImage 异步写入胶片条缩略图（JPEG）。 */
async function writeThumbnail(sourcePath, thumbPath) {
  const image = nativeImage.createFromPath(sourcePath);
  if (image.isEmpty()) return false;

  const size = image.getSize();
  if (!size.width || !size.height) return false;

  const resized = size.width > THUMBNAIL_WIDTH ? image.resize({ width: THUMBNAIL_WIDTH, quality: 'good' }) : image;
  const jpeg = resized.toJPEG(82);
  if (!jpeg || jpeg.length === 0) return false;

  await fs.writeFile(thumbPath, jpeg);
  return true;
}

/* --------------------------------------------------------------------------
   持久化预览缓存（方案 A：文件身份 + 尾/中采样哈希，仅改 EXIF 不失效 + LRU 上限）
   -------------------------------------------------------------------------- */

let cacheIndex = { version: 1, entries: {} };
let cacheIndexLoadedRoot = '';

function getCacheItemsDir() {
  return path.join(getPreviewRoot(), CACHE_ITEMS_DIRNAME);
}

function getCacheIndexPath() {
  return path.join(getPreviewRoot(), CACHE_INDEX_FILE);
}

function loadCacheIndexSync() {
  const root = getPreviewRoot();
  if (cacheIndexLoadedRoot === root) return cacheIndex;
  cacheIndexLoadedRoot = root;
  try {
    const raw = JSON.parse(fsSync.readFileSync(getCacheIndexPath(), 'utf8'));
    if (raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object') {
      cacheIndex = { version: 1, entries: raw.entries };
      return cacheIndex;
    }
  } catch {
    // 索引不存在或损坏时从空开始。
  }
  cacheIndex = { version: 1, entries: {} };
  return cacheIndex;
}

function saveCacheIndexSync() {
  const root = getPreviewRoot();
  const targetPath = getCacheIndexPath();
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fsSync.mkdirSync(root, { recursive: true });
    fsSync.writeFileSync(tmpPath, JSON.stringify(cacheIndex, null, 2), 'utf8');
    fsSync.renameSync(tmpPath, targetPath);
  } catch {
    try {
      fsSync.rmSync(tmpPath, { force: true });
    } catch {
      // 忽略临时文件清理失败。
    }
  }
}

let cacheIndexSaveQueue = Promise.resolve();

function saveCacheIndexAsync() {
  const root = getPreviewRoot();
  const content = JSON.stringify(cacheIndex, null, 2);
  const task = cacheIndexSaveQueue.then(async () => {
    try {
      await writeFileAtomic(path.join(root, CACHE_INDEX_FILE), content);
    } catch {
      // 忽略索引写入失败。
    }
  });
  cacheIndexSaveQueue = task.catch(() => {});
  return task;
}

/** 校验缓存文件名仅位于 itemsDir 内，防止 cache-index.json 被篡改导致路径遍历删除。 */
function safeResolveCacheFile(itemsDir, fileName) {
  if (typeof fileName !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(fileName) || fileName === '.' || fileName === '..') {
    return null;
  }
  const resolvedDir = path.resolve(itemsDir);
  const resolvedTarget = path.resolve(resolvedDir, fileName);
  if (!resolvedTarget.startsWith(resolvedDir + path.sep)) return null;
  return resolvedTarget;
}

function buildCacheKey(normalizedPath) {
  return crypto.createHash('sha1').update(normalizedPath).digest('hex').slice(0, 16);
}

/**
 * 计算文件内容采样哈希（方案 A）：
 * 读取文件尾部 256 KB + 中间 64 KB（跳过头部 EXIF 区域），避免仅修改 EXIF 时触发重提预览/缩略图。
 */
async function computeContentHash(filePath, fileSize) {
  const hash = crypto.createHash('sha1');
  if (!Number.isFinite(fileSize) || fileSize <= 0) return hash.digest('hex');

  let handle = null;
  try {
    handle = await fs.open(filePath, 'r');
    const tailLen = Math.min(CACHE_TAIL_SAMPLE_BYTES, fileSize);
    const tailOffset = Math.max(0, fileSize - tailLen);
    const tailBuf = Buffer.allocUnsafe(tailLen);
    const tailRead = await handle.read(tailBuf, 0, tailLen, tailOffset);
    hash.update(tailBuf.subarray(0, tailRead.bytesRead));

    if (fileSize > CACHE_TAIL_SAMPLE_BYTES + CACHE_MID_SAMPLE_BYTES) {
      const midOffset = Math.max(0, Math.floor((fileSize - CACHE_MID_SAMPLE_BYTES) / 2));
      const midBuf = Buffer.allocUnsafe(CACHE_MID_SAMPLE_BYTES);
      const midRead = await handle.read(midBuf, 0, CACHE_MID_SAMPLE_BYTES, midOffset);
      hash.update(midBuf.subarray(0, midRead.bytesRead));
    }
    return hash.digest('hex');
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** LRU 淘汰：总体积超过 cacheLimitMb（0 为不限制）时，删除最久未使用的条目直到降至上限的 85%。 */
function enforceCacheLimitSync() {
  const limitMb = Number(settings.general?.cacheLimitMb ?? CACHE_DEFAULT_LIMIT_MB);
  if (!Number.isFinite(limitMb) || limitMb <= 0) return 0;
  const limitBytes = limitMb * 1024 * 1024;
  const targetBytes = Math.floor(limitBytes * CACHE_EVICT_TARGET_RATIO);

  loadCacheIndexSync();
  const itemsDir = getCacheItemsDir();
  const pairs = Object.entries(cacheIndex.entries);
  let totalBytes = 0;
  for (const [, entry] of pairs) {
    totalBytes += Math.max(0, Number(entry?.bytes) || 0);
  }
  if (totalBytes <= limitBytes) return 0;

  pairs.sort((a, b) => (Number(a[1]?.lastUsedAt) || 0) - (Number(b[1]?.lastUsedAt) || 0));
  let evicted = 0;
  for (const [key, entry] of pairs) {
    if (totalBytes <= targetBytes) break;
    if (entry?.previewFile) {
      const target = safeResolveCacheFile(itemsDir, entry.previewFile);
      if (target) try { fsSync.rmSync(target, { force: true }); } catch { /* 忽略 */ }
    }
    if (entry?.thumbFile) {
      const target = safeResolveCacheFile(itemsDir, entry.thumbFile);
      if (target) try { fsSync.rmSync(target, { force: true }); } catch { /* 忽略 */ }
    }
    totalBytes -= Math.max(0, Number(entry?.bytes) || 0);
    delete cacheIndex.entries[key];
    evicted += 1;
  }
  if (evicted > 0) saveCacheIndexSync();
  return evicted;
}

function getCacheStats() {
  loadCacheIndexSync();
  const entries = Object.values(cacheIndex.entries);
  let bytes = 0;
  for (const entry of entries) {
    bytes += Math.max(0, Number(entry?.bytes) || 0);
  }
  return { ok: true, bytes, count: entries.length, root: getPreviewRoot() };
}

async function preparePreviewRoot() {
  const root = getPreviewRoot();
  const itemsDir = getCacheItemsDir();
  await fs.mkdir(itemsDir, { recursive: true });
  loadCacheIndexSync();
  previewRootReady = true;
}

async function createPreviewSession() {
  await preparePreviewRoot();
  return getCacheItemsDir();
}

async function getFileSizeSafe(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.size;
  } catch {
    return 0;
  }
}

function updateCacheEntryMetadataAfterSave(filePath, nextSize, nextModifiedAt) {
  loadCacheIndexSync();
  const key = normalizePathKey(filePath);
  const entry = cacheIndex.entries[key];
  if (!entry) return;
  entry.size = nextSize;
  entry.modifiedAt = nextModifiedAt;
  entry.lastUsedAt = Date.now();
  saveCacheIndexAsync();
}

async function processImage(image, meta, previewDir) {
  const ext = path.extname(image.path).toLowerCase();
  const isRaw = RAW_EXTENSIONS.has(ext);
  const isTiff = TIFF_EXTENSIONS.has(ext);
  const gps = parseGps(meta);
  const orientation = Number(meta?.Orientation) || 0;
  const key = normalizePathKey(image.path);

  loadCacheIndexSync();
  const existing = cacheIndex.entries[key];
  const needsPreviewFile = isRaw || isTiff;

  // 两级命中检查：1) size+mtime+orientation 零 I/O 命中；2) 仅改 EXIF 时尾/中采样哈希命中。
  let contentHash = '';
  let cacheHit = false;
  if (existing && existing.thumbFile && (!needsPreviewFile || existing.previewFile)) {
    const thumbFull = safeResolveCacheFile(previewDir, existing.thumbFile) || '';
    const previewFull = existing.previewFile ? safeResolveCacheFile(previewDir, existing.previewFile) || '' : '';
    const filesExist =
      Boolean(thumbFull) &&
      fsSync.existsSync(thumbFull) &&
      (!needsPreviewFile || (Boolean(previewFull) && fsSync.existsSync(previewFull)));

    if (filesExist && (Number(existing.orientation) || 0) === orientation) {
      if (existing.size === image.size && existing.modifiedAt === image.modifiedAt) {
        cacheHit = true;
      } else if (existing.contentHash) {
        contentHash = await computeContentHash(image.path, image.size);
        if (contentHash && contentHash === existing.contentHash) {
          cacheHit = true;
          existing.size = image.size;
          existing.modifiedAt = image.modifiedAt;
        }
      }
    }

    if (cacheHit) {
      existing.lastUsedAt = Date.now();
      const previewUrl = needsPreviewFile
        ? previewFull
          ? pathToFileURL(previewFull).href
          : null
        : image.url;
      return {
        name: image.name,
        path: image.path,
        url: image.url,
        previewUrl,
        thumbnailUrl: pathToFileURL(thumbFull).href,
        previewKind: existing.previewKind || (needsPreviewFile ? 'embedded' : 'original'),
        size: image.size,
        modifiedAt: image.modifiedAt,
        modifiedAtMs: image.modifiedAtMs,
        createdAtMs: image.createdAtMs,
        exif: buildExifSummary(meta, image.size),
        gps,
        gpsSource: gps ? (meta?.__futoGpsSource || (SIDECAR_RAW_EXTENSIONS.has(ext) ? 'raw' : 'exif')) : null,
        hasGps: Boolean(gps),
      };
    }
  }

  // 缓存未命中：生成预览与缩略图，写入持久化 items/ 目录并记录内容指纹。
  const cacheKey = existing?.cacheKey || buildCacheKey(key);
  let previewUrl = null;
  let previewPath = null;
  let previewFile = '';
  let previewKind = 'none';

  if (!isRaw && !isTiff) {
    // JPG / PNG / BMP 浏览器可直接显示，预览使用原图。
    previewUrl = image.url;
    previewKind = 'original';
  } else {
    const embedded = await extractEmbeddedPreview(image.path, meta);
    if (embedded) {
      previewFile = `${cacheKey}-preview.${embedded.ext}`;
      previewPath = path.join(previewDir, previewFile);
      await fs.writeFile(previewPath, embedded.buffer);
      previewUrl = pathToFileURL(previewPath).href;
      previewKind = 'embedded';
    } else if (isTiff || ext === '.dng') {
      // 无内嵌预览的 TIFF / DNG：直接解码像素并转为 PNG。
      try {
        const source = await fs.readFile(image.path);
        const png = decodeTiffToPng(source);
        previewFile = `${cacheKey}-preview.png`;
        previewPath = path.join(previewDir, previewFile);
        await fs.writeFile(previewPath, png);
        previewUrl = pathToFileURL(previewPath).href;
        previewKind = 'converted';
      } catch {
        previewUrl = null;
        previewPath = null;
        previewFile = '';
        previewKind = 'none';
      }
    }
  }

  let thumbnailUrl = previewUrl;
  let thumbFile = '';
  const candidateThumbFile = `${cacheKey}-thumb.jpg`;
  const thumbPath = path.join(previewDir, candidateThumbFile);
  try {
    const thumbSource = previewPath || image.path;
    if (await writeThumbnail(thumbSource, thumbPath)) {
      thumbFile = candidateThumbFile;
      thumbnailUrl = pathToFileURL(thumbPath).href;
    }
  } catch {
    // 缩略图生成失败时退回使用预览图。
  }

  if (thumbFile || previewFile) {
    if (!contentHash) contentHash = await computeContentHash(image.path, image.size);
    const bytes =
      (previewFile ? await getFileSizeSafe(path.join(previewDir, previewFile)) : 0) +
      (thumbFile ? await getFileSizeSafe(thumbPath) : 0);
    cacheIndex.entries[key] = {
      cacheKey,
      size: image.size,
      modifiedAt: image.modifiedAt,
      contentHash,
      orientation,
      previewFile,
      previewKind,
      thumbFile,
      bytes,
      lastUsedAt: Date.now(),
    };
  }

  return {
    name: image.name,
    path: image.path,
    url: image.url,
    previewUrl,
    thumbnailUrl,
    previewKind,
    size: image.size,
    modifiedAt: image.modifiedAt,
    modifiedAtMs: image.modifiedAtMs,
    createdAtMs: image.createdAtMs,
    exif: buildExifSummary(meta, image.size),
    gps,
    gpsSource: gps ? (meta?.__futoGpsSource || (SIDECAR_RAW_EXTENSIONS.has(ext) ? 'raw' : 'exif')) : null,
    hasGps: Boolean(gps),
  };
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function run() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(workers);
  return results;
}

/** 查找与 RAW 同目录同名的 XMP 伴生文件（兼容 .xmp / .XMP）。 */
function findSidecarPath(filePath) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  const lower = path.join(dir, `${base}.xmp`);
  if (fsSync.existsSync(lower)) return lower;
  const upper = path.join(dir, `${base}.XMP`);
  if (fsSync.existsSync(upper)) return upper;
  return null;
}

/** 同步采集专有 RAW 伴生 XMP 的状态快照（存在性 + 大小 + mtimeMs + SHA-1），用于写入前检测外部改写。 */
function captureXmpSnapshotSync(filePath) {
  if (!filePath || !SIDECAR_RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    return null;
  }
  const sidecarPath = findSidecarPath(filePath);
  if (!sidecarPath) {
    return { exists: false, path: '', size: 0, mtimeMs: 0, sha1: '' };
  }
  try {
    const stat = fsSync.statSync(sidecarPath);
    const buf = fsSync.readFileSync(sidecarPath);
    const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
    return {
      exists: true,
      path: sidecarPath,
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      sha1,
    };
  } catch {
    return { exists: false, path: sidecarPath, size: 0, mtimeMs: 0, sha1: '' };
  }
}

/** 异步采集专有 RAW 伴生 XMP 的状态快照。 */
async function captureXmpSnapshotAsync(filePath) {
  if (!filePath || !SIDECAR_RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    return null;
  }
  const sidecarPath = findSidecarPath(filePath);
  if (!sidecarPath) {
    return { exists: false, path: '', size: 0, mtimeMs: 0, sha1: '' };
  }
  try {
    const [stat, buf] = await Promise.all([fs.stat(sidecarPath), fs.readFile(sidecarPath)]);
    const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
    return {
      exists: true,
      path: sidecarPath,
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      sha1,
    };
  } catch {
    return { exists: false, path: sidecarPath, size: 0, mtimeMs: 0, sha1: '' };
  }
}

/**
 * 在写入或清除伴生 .xmp 前检测是否被外部程序改写 / 新建 / 删除。
 * 若检测到外部变更，弹窗逐张确认（支持「本次操作不再询问」勾选），确认后先重新载入最新 .xmp 再继续写入。
 */
async function verifyAndReloadExternalXmp(filePath, opLabel, batchState) {
  const curr = await captureXmpSnapshotAsync(filePath);
  const itemKey = normalizePathKey(filePath);
  const snapEntry = folderSnapshot?.images?.find((entry) => normalizePathKey(entry.path) === itemKey) || null;
  const prev = snapEntry?.xmpSnapshot || null;

  if (!prev || !curr) {
    return { action: 'proceed', reloaded: false, currentXmp: curr };
  }

  let changeDesc = '';
  if (!prev.exists && curr.exists) {
    changeDesc = '外部程序新建了同名 .xmp 伴生文件';
  } else if (prev.exists && !curr.exists) {
    changeDesc = '外部程序删除了同名 .xmp 伴生文件';
  } else if (prev.exists && curr.exists && (prev.size !== curr.size || prev.sha1 !== curr.sha1)) {
    changeDesc = '外部程序修改了同名 .xmp 伴生文件的内容';
  }

  if (!changeDesc) {
    return { action: 'proceed', reloaded: false, currentXmp: curr };
  }

  if (!batchState.autoReloadAll && mainWindow && !mainWindow.isDestroyed()) {
    const fileName = path.basename(curr.path || prev.path || filePath);
    const { response, checkboxChecked } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '检测到 XMP 已被外部修改',
      message: `文件「${fileName}」在载入后已被外部程序改动`,
      detail: `检测结果：${changeDesc}。\n\n选择「重新载入并继续」将先读取磁盘最新 XMP（保留外部程序写入的其他标签），再执行本次${opLabel}操作。`,
      buttons: ['重新载入并继续', '跳过此张', '取消本次操作'],
      defaultId: 0,
      cancelId: 1,
      checkboxLabel: '不再询问（仅限本次操作，后续改动文件自动重新载入并写入）',
      checkboxChecked: false,
      noLink: true,
    });
    if (response === 2) {
      batchState.canceled = true;
      return { action: 'cancel', reloaded: false, reason: changeDesc, currentXmp: curr };
    }
    if (response === 1) {
      return { action: 'skip', reloaded: false, reason: changeDesc, currentXmp: curr };
    }
    if (checkboxChecked) {
      batchState.autoReloadAll = true;
    }
  }

  // 重新载入磁盘最新 XMP 元数据并同步快照基准，再交由调用方执行写入/清除。
  if (curr.exists && curr.path) {
    try {
      const reloadedMeta = await readExifBatchOnce([curr.path]);
      const latestEntry = Array.isArray(reloadedMeta) ? reloadedMeta[0] : null;
      const latestGps = parseGps(latestEntry);
      if (snapEntry) {
        snapEntry.xmpSnapshot = curr;
        if (snapEntry.result) {
          snapEntry.result = {
            ...snapEntry.result,
            gps: latestGps || snapEntry.result.gps,
            gpsSource: latestGps ? 'xmp' : snapEntry.result.gpsSource,
            hasGps: Boolean(latestGps || snapEntry.result.gps),
          };
          snapEntry.signature = buildImageSignature(snapEntry.result);
        }
      }
    } catch {
      if (snapEntry) snapEntry.xmpSnapshot = curr;
    }
  } else if (snapEntry) {
    snapEntry.xmpSnapshot = curr;
  }

  return { action: 'proceed', reloaded: true, reason: changeDesc, currentXmp: curr };
}

/** 读取 RAW 伴生 XMP 中的 GPS，并合并到对应图片的元数据（其余 EXIF 仍来自 RAW 本身）。 */
async function applyRawSidecarGps(images, byPath, byName, onProgress) {
  const rawImages = images.filter((image) =>
    SIDECAR_RAW_EXTENSIONS.has(path.extname(image.path).toLowerCase())
  );
  if (rawImages.length === 0) return;

  const pairs = [];
  for (const image of rawImages) {
    const sidecar = findSidecarPath(image.path);
    if (sidecar) pairs.push({ image, sidecar });
  }
  if (pairs.length === 0) return;

  try {
    const sidecarMetadata = await readExifBatch(pairs.map((pair) => pair.sidecar), {
      onProgress: (payload) => onProgress?.({ stage: 'sidecar', ...payload }),
    });
    const bySidecar = new Map();
    for (const entry of sidecarMetadata) {
      if (entry?.SourceFile) bySidecar.set(normalizePathKey(entry.SourceFile), entry);
    }

    for (const pair of pairs) {
      const entry = bySidecar.get(normalizePathKey(pair.sidecar));
      const gps = parseGps(entry);
      if (!gps) continue;
      const key = normalizePathKey(pair.image.path);
      const base = byPath.get(key) || byName.get(pair.image.name.toLowerCase()) || {
        SourceFile: pair.image.path,
        FileName: pair.image.name,
      };
      const merged = {
        ...base,
        GPSLatitude: gps.latitude,
        GPSLongitude: gps.longitude,
        GPSAltitude: gps.altitude,
        GPSAltitudeRef: gps.altitude !== null && gps.altitude < 0 ? 1 : 0,
        __futoGpsSource: 'xmp',
      };
      byPath.set(key, merged);
      byName.set(pair.image.name.toLowerCase(), merged);
    }
  } catch {
    // 伴生文件读取失败时忽略，继续使用 RAW 自身的元数据。
  }
}

/** 图片改动指纹：大小 + 修改时间（若存在伴生 .xmp 则一并纳入），用于刷新时判断是否需要重新读取。 */
function buildImageSignature(image) {
  let sig = `${image.size}|${image.modifiedAt}`;
  if (image.path && SIDECAR_RAW_EXTENSIONS.has(path.extname(image.path).toLowerCase())) {
    const sidecar = findSidecarPath(image.path);
    if (sidecar) {
      try {
        const stat = fsSync.statSync(sidecar);
        sig += `|xmp:${stat.size}:${stat.mtime.toISOString()}`;
      } catch {
        // 读取伴生文件状态失败时忽略。
      }
    }
  }
  return sig;
}

/**
 * 增量刷新当前文件夹：按 size + modifiedAt 比对快照，未变化的图片直接复用已处理结果与预览图，
 * 仅对新增 / 变化的图片重新读取元数据并生成预览；被删除的文件自然从结果中消失。
 * 复用同一个 previewDir，保证未变化图片的 previewUrl / thumbnailUrl 仍然有效。
 */
async function refreshFolderImages(onProgress) {
  const folderPath = currentFolderPath;
  if (!folderPath) return { images: [], previewDir: '', stats: null };

  const scanned = await scanImageFolder(folderPath);
  if (scanned.length === 0) {
    currentFolderPath = '';
    folderSnapshot = null;
    activePreviewDir = '';
    syncFolderMenu();
    await saveCacheIndexAsync();
    removePreviewSessionDirs(getPreviewRoot());
    return { images: [], previewDir: '', stats: { reused: 0, refreshed: 0, removed: 0, total: 0 } };
  }

  const snapshot = folderSnapshot && folderSnapshot.path === normalizePathKey(folderPath) ? folderSnapshot : null;
  const oldByKey = new Map();
  if (snapshot) {
    for (const image of snapshot.images) oldByKey.set(normalizePathKey(image.path), image);
  }

  const reused = [];
  const changed = [];
  const scannedKeys = new Set();
  for (const image of scanned) {
    const key = normalizePathKey(image.path);
    scannedKeys.add(key);
    const old = oldByKey.get(key);
    if (old && old.signature === buildImageSignature(image) && old.result) reused.push(old.result);
    else changed.push(image);
  }
  let removed = 0;
  for (const key of oldByKey.keys()) if (!scannedKeys.has(key)) removed += 1;

  // 复用当前会话目录，避免未变化图片的预览图 URL 失效。
  let previewDir = activePreviewDir;
  if (!previewDir) previewDir = await createPreviewSession();

  const processedChanged = [];
  if (changed.length > 0) {
    const metadata = await readExifBatch(changed.map((image) => image.path), {
      onProgress: (payload) => onProgress?.({ stage: 'metadata', ...payload }),
    });
    const byPath = new Map();
    const byName = new Map();
    for (const entry of metadata) {
      if (!entry) continue;
      if (entry.SourceFile) byPath.set(normalizePathKey(entry.SourceFile), entry);
      if (entry.FileName) byName.set(String(entry.FileName).toLowerCase(), entry);
    }
    await applyRawSidecarGps(changed, byPath, byName, onProgress);

    processedChanged.push(
      ...(await mapWithConcurrency(changed, PROCESS_CONCURRENCY, async (image, index) => {
        const meta = byPath.get(normalizePathKey(image.path)) || byName.get(image.name.toLowerCase()) || null;
        let result;
        try {
          result = await processImage(image, meta, previewDir);
        } catch (error) {
          const gps = parseGps(meta);
          const asOriginal = TIFF_EXTENSIONS.has(path.extname(image.name).toLowerCase());
          result = {
            name: image.name,
            path: image.path,
            url: image.url,
            previewUrl: asOriginal ? null : image.url,
            thumbnailUrl: asOriginal ? null : image.url,
            previewKind: asOriginal ? 'none' : 'original',
            size: image.size,
            modifiedAt: image.modifiedAt,
            exif: buildExifSummary(meta, image.size),
            gps,
            hasGps: Boolean(gps),
            warning: error instanceof Error ? error.message : String(error),
          };
        }
        onProgress?.({ stage: 'preview', current: index + 1, total: changed.length, detail: image.name });
        return result;
      }))
    );
  }

  // 保持扫描顺序合并：优先用新处理结果，否则复用旧结果。
  const changedByKey = new Map(processedChanged.map((image) => [normalizePathKey(image.path), image]));
  const images = scanned
    .map((image) => {
      const key = normalizePathKey(image.path);
      return changedByKey.get(key) || oldByKey.get(key)?.result || null;
    })
    .filter(Boolean);

  folderSnapshot = {
    path: normalizePathKey(folderPath),
    previewDir,
    images: images.map((image) => ({
      path: image.path,
      signature: buildImageSignature(image),
      xmpSnapshot: captureXmpSnapshotSync(image.path),
      result: image,
    })),
  };

  await saveCacheIndexAsync();
  enforceCacheLimitSync();
  return {
    images,
    previewDir,
    stats: { reused: reused.length, refreshed: processedChanged.length, removed, total: images.length },
  };
}

/** 校验 ExifTool 返回的元数据是否代表有效图片（拦截伪装扩展名或严重损坏文件）。 */
function validateImageMeta(meta) {
  if (!meta) return { ok: false, reason: '未能读取文件元数据' };
  if (meta.Error) return { ok: false, reason: String(meta.Error).slice(0, 120) };
  const fileType = typeof meta.FileType === 'string' ? meta.FileType.trim() : '';
  const mime = typeof meta.MIMEType === 'string' ? meta.MIMEType.trim().toLowerCase() : '';
  if (!fileType) return { ok: false, reason: '无法识别的图片格式' };
  if (mime && !mime.startsWith('image/')) {
    return { ok: false, reason: `不是有效的图片文件（检测到 ${mime}）` };
  }
  return { ok: true };
}

/** 构造阶段 1 立即返回的占位项；若缓存已命中 size+mtime 则预填 URL 减少闪烁。 */
function buildInitialPlaceholders(scannedImages) {
  loadCacheIndexSync();
  const itemsDir = getCacheItemsDir();
  return scannedImages.map((image) => {
    const ext = path.extname(image.path).toLowerCase();
    const isRawOrTiff = RAW_EXTENSIONS.has(ext) || TIFF_EXTENSIONS.has(ext);
    const key = normalizePathKey(image.path);
    const cached = cacheIndex.entries[key];
    let thumbnailUrl = null;
    let previewUrl = null;
    if (cached && cached.size === image.size && cached.modifiedAt === image.modifiedAt && cached.thumbFile) {
      const thumbPath = safeResolveCacheFile(itemsDir, cached.thumbFile);
      if (thumbPath && fsSync.existsSync(thumbPath)) {
        thumbnailUrl = pathToFileURL(thumbPath).href;
      }
      if (isRawOrTiff && cached.previewFile) {
        const previewPath = safeResolveCacheFile(itemsDir, cached.previewFile);
        if (previewPath && fsSync.existsSync(previewPath)) {
          previewUrl = pathToFileURL(previewPath).href;
        }
      } else if (!isRawOrTiff) {
        previewUrl = image.url;
      }
    }
    return {
      name: image.name,
      path: image.path,
      url: image.url,
      size: image.size,
      modifiedAt: image.modifiedAt,
      modifiedAtMs: image.modifiedAtMs,
      createdAtMs: image.createdAtMs,
      previewUrl,
      thumbnailUrl,
      previewKind: 'none',
      exif: null,
      gps: null,
      gpsSource: null,
      hasGps: false,
      loadStatus: 'loading',
    };
  });
}

/**
 * 阶段 2：后台分批读取 EXIF、伴生 XMP 并提取预览/缩略图，实时推送给渲染层。
 * 每次迭代检查 sessionId，切换/关闭文件夹时立即停止。
 */
async function populateFolderSession(sessionId, folderPath, scannedImages, sender) {
  const send = (channel, payload) => {
    if (sessionId !== currentLoadSessionId) return;
    if (sender && !sender.isDestroyed()) sender.send(channel, payload);
  };

  folderLoading = true;
  syncFolderMenu();
  syncSaveGpsMenu();

  const validResults = [];
  const failedItems = [];
  const total = scannedImages.length;
  let processedCount = 0;

  try {
    const previewDir = await createPreviewSession();
    if (sessionId !== currentLoadSessionId) return;
    activePreviewDir = previewDir;

    const batchSize = 10;
    for (let start = 0; start < total; start += batchSize) {
      if (sessionId !== currentLoadSessionId) {
        await saveCacheIndexAsync();
        return;
      }
      if (start > 0) await new Promise((resolve) => setImmediate(resolve));
      const chunk = scannedImages.slice(start, start + batchSize);

      let metadata = [];
      try {
        metadata = await readExifBatchOnce(chunk.map((img) => img.path));
      } catch (err) {
        // 整批读取失败时记录该批全部失败，继续处理后续批次。
        const reason = getErrorMessage(err) || 'ExifTool 读取失败';
        for (const image of chunk) {
          failedItems.push({ path: image.path, name: image.name, reason });
          processedCount += 1;
        }
        send('folder:item-failed', { sessionId, items: chunk.map((image) => ({ path: image.path, name: image.name, reason })), current: processedCount, total });
        continue;
      }

      if (sessionId !== currentLoadSessionId) return;
      const byPath = new Map();
      const byName = new Map();
      for (const entry of metadata) {
        if (!entry) continue;
        if (entry.SourceFile) byPath.set(normalizePathKey(entry.SourceFile), entry);
        if (entry.FileName) byName.set(String(entry.FileName).toLowerCase(), entry);
      }

      await applyRawSidecarGps(chunk, byPath, byName);
      if (sessionId !== currentLoadSessionId) return;

      const batchReady = [];
      const batchFailed = [];

      await mapWithConcurrency(chunk, 2, async (image) => {
        if (sessionId !== currentLoadSessionId) return;
        const meta = byPath.get(normalizePathKey(image.path)) || byName.get(image.name.toLowerCase()) || null;
        const validCheck = validateImageMeta(meta);
        if (!validCheck.ok) {
          const fail = { path: image.path, name: image.name, reason: validCheck.reason };
          batchFailed.push(fail);
          failedItems.push(fail);
          processedCount += 1;
          return;
        }
        try {
          const result = await processImage(image, meta, previewDir);
          if (sessionId !== currentLoadSessionId) return;
          if (!result.thumbnailUrl && !result.previewUrl) {
            const fail = { path: image.path, name: image.name, reason: '无法生成预览图或缩略图' };
            batchFailed.push(fail);
            failedItems.push(fail);
          } else {
            const ready = { ...result, loadStatus: 'ready' };
            batchReady.push(ready);
            validResults.push(ready);
          }
        } catch (error) {
          const fail = { path: image.path, name: image.name, reason: getErrorMessage(error) || '处理图片失败' };
          batchFailed.push(fail);
          failedItems.push(fail);
        }
        processedCount += 1;
      });

      if (sessionId !== currentLoadSessionId) return;
      if (batchReady.length > 0) {
        send('folder:item-batch', { sessionId, items: batchReady, current: processedCount, total });
      }
      if (batchFailed.length > 0) {
        send('folder:item-failed', { sessionId, items: batchFailed, current: processedCount, total });
      }
    }

    if (sessionId !== currentLoadSessionId) return;
    await saveCacheIndexAsync();
    enforceCacheLimitSync();

    // 保持原始扫描顺序写入快照。
    const resultByKey = new Map(validResults.map((img) => [normalizePathKey(img.path), img]));
    const orderedValid = scannedImages
      .map((img) => resultByKey.get(normalizePathKey(img.path)))
      .filter(Boolean);

    if (orderedValid.length === 0) {
      currentFolderPath = '';
      folderSnapshot = null;
      activePreviewDir = '';
    } else {
      folderSnapshot = {
        path: normalizePathKey(folderPath),
        previewDir: activePreviewDir,
        images: orderedValid.map((image) => ({
          path: image.path,
          signature: buildImageSignature(image),
          xmpSnapshot: captureXmpSnapshotSync(image.path),
          result: image,
        })),
      };
    }

    folderLoading = false;
    syncFolderMenu();
    syncSaveGpsMenu();
    send('folder:load-complete', {
      sessionId,
      folderPath,
      total,
      loadedCount: orderedValid.length,
      failedItems,
    });
  } catch (error) {
    if (sessionId === currentLoadSessionId) {
      folderLoading = false;
      syncFolderMenu();
      syncSaveGpsMenu();
      send('folder:load-complete', {
        sessionId,
        folderPath,
        total,
        loadedCount: validResults.length,
        failedItems,
        error: getErrorMessage(error),
      });
    }
  }
}

/** 关闭当前文件夹：清空加载快照，递增 sessionId 中止后台加载任务，保留持久化缓存。 */
async function closeCurrentFolder() {
  currentLoadSessionId += 1;
  folderLoading = false;
  currentFolderPath = '';
  folderSnapshot = null;
  activePreviewDir = '';
  syncFolderMenu();
  syncSaveGpsMenu();
}

/* --------------------------------------------------------------------------
   地图状态持久化与当前位置（IP 粗略定位）
   -------------------------------------------------------------------------- */

const MAP_STATE_FILE = 'map-state.json';
const GEO_LOOKUP_TIMEOUT = 3500;
const GEO_ENDPOINTS = [
  'https://get.geojs.io/v1/ip/geo.json',
  'https://ipwho.is/',
  'https://ipapi.co/json/',
];

function sanitizeMapState(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const providerId = typeof payload.providerId === 'string' ? payload.providerId.trim().slice(0, 32) : '';
  const layerType = payload.layerType === 'street' || payload.layerType === 'satellite' ? payload.layerType : '';
  const latitude = toFiniteNumberOrNull(payload.center?.latitude);
  const longitude = toFiniteNumberOrNull(payload.center?.longitude);
  const zoom = toFiniteNumberOrNull(payload.zoom);

  if (!providerId || !layerType) return null;
  if (latitude === null || latitude < -90 || latitude > 90) return null;
  if (longitude === null || longitude < -180 || longitude > 180) return null;
  if (zoom === null) return null;
  // 按接口的实际可用范围夹取，与 renderer.js 的 MAP_PROVIDERS.minZoom/maxZoom 保持一致，
  // 避免保存 2/20 这类 Leaflet 永远不会产生的缩放值。
  const range = MAP_PROVIDER_ZOOM[providerId] || MAP_ZOOM_FALLBACK;
  const boundedZoom = Math.min(range.maxZoom, Math.max(range.minZoom, zoom));

  return {
    version: 1,
    providerId,
    layerType,
    center: { latitude, longitude },
    zoom: Math.round(boundedZoom * 100) / 100,
    updatedAt: new Date().toISOString(),
  };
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
  const state = sanitizeMapState(payload);
  if (!state) return { ok: false, error: '地图状态数据无效' };
  try {
    await writeFileAtomic(getMapStatePath(), JSON.stringify(state, null, 2));
    return { ok: true, updatedAt: state.updatedAt };
  } catch (error) {
    return { ok: false, error: `保存地图状态失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = GEO_LOOKUP_TIMEOUT) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // 使用 Electron net.fetch 以自动复用 session.defaultSession 的代理配置与认证回调。
    const response = await net.fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 带超时的通用 fetch（走 Electron net.fetch 自动应用代理，用于搜索/海拔/瓦片连通性测试）。 */
async function fetchResponseWithTimeout(url, timeoutMs = 6000, { headers = {}, throwOnHttpError = true } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await net.fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'image/avif,image/webp,image/*,*/*;q=0.8', ...headers },
    });
    if (throwOnHttpError && !response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeGeoResult(data) {
  if (!data || typeof data !== 'object' || data.success === false || data.error) return null;
  const latitude = Number(data.latitude);
  const longitude = Number(data.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null;
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
  return {
    latitude,
    longitude,
    city: String(data.city || '').slice(0, 80),
    region: String(data.region || '').slice(0, 80),
    country: String(data.country || data.country_name || '').slice(0, 80),
    source: 'ip',
  };
}

/** 通过公开 IP 定位接口粗略获取当前位置；全部失败时返回 null。 */
async function resolveIpLocation() {
  const attempts = GEO_ENDPOINTS.map((url) =>
    fetchJsonWithTimeout(url)
      .then((data) => {
        const normalized = normalizeGeoResult(data);
        if (!normalized) throw new Error('定位数据无效');
        return normalized;
      })
  );
  try {
    return await Promise.any(attempts);
  } catch {
    return null;
  }
}

/** 通过公开海拔接口查询地面海拔（米）；服务源与超时由「地图服务」设置决定。 */
async function resolveElevation(latitude, longitude) {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null;
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;

  const elevationConfig = settings.mapServices.elevation;
  const timeoutMs = elevationConfig.timeoutMs;
  const lat = latitude.toFixed(6);
  const lng = longitude.toFixed(6);
  const attempts = [];

  if (elevationConfig.source === 'auto' || elevationConfig.source === 'open-meteo') {
    attempts.push(
      fetchJsonWithTimeout(`https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lng}`, timeoutMs).then(
        (data) => {
          const value = Array.isArray(data?.elevation) ? Number(data.elevation[0]) : NaN;
          if (!Number.isFinite(value)) throw new Error('海拔数据无效');
          return value;
        }
      )
    );
  }
  if (elevationConfig.source === 'auto' || elevationConfig.source === 'opentopodata') {
    attempts.push(
      fetchJsonWithTimeout(`https://api.opentopodata.org/v1/srtm90m?locations=${lat},${lng}`, timeoutMs).then(
        (data) => {
          const value = Number(data?.results?.[0]?.elevation);
          if (!Number.isFinite(value)) throw new Error('海拔数据无效');
          return value;
        }
      )
    );
  }
  if (attempts.length === 0) return null;

  try {
    return await Promise.any(attempts);
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------------------
   GPS 写入文件（常规格式与 DNG 写原文件，专有 RAW 写同名 XMP 伴生文件）
   -------------------------------------------------------------------------- */

/** 把 ExifTool 异常转成可回传给渲染层的错误文本与超时标记。 */
function getGpsDraftPath(folderPath) {
  const key = normalizePathKey(folderPath || '');
  if (!key) return '';
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  return path.join(app.getPath('userData'), `unsaved-gps-${hash}.json`);
}

function safeRealpathSync(p) {
  try {
    return fsSync.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isPathInsideCurrentFolder(targetPath) {
  if (!currentFolderPath || typeof targetPath !== 'string' || !targetPath) return false;
  const root = safeRealpathSync(currentFolderPath);
  const resolved = safeRealpathSync(targetPath);
  const ext = path.extname(resolved).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(ext)) return false;
  const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const normTarget = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  // 使用 path.relative 兼容磁盘根目录（如 C:\ 或 /），并结合 realpath 防止符号链接越界。
  const rel = path.relative(normRoot, normTarget);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function describeExifToolError(error) {
  const timedOut = Boolean(error && error.code === 'EXIFTOOL_TIMEOUT');
  const canceled = Boolean(error && error.code === 'EXIFTOOL_CANCELLED');
  return {
    error: error instanceof Error ? error.message : String(error),
    timedOut,
    canceled,
  };
}

function extractExifToolError(stderr, stdout, code) {
  const lines = `${stderr || ''}\n${stdout || ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^perl: warning:/i.test(line) && !/^are supported and installed/i.test(line));
  const errorLine = lines.find((line) => /^(Error|Warning):/i.test(line)) || lines[lines.length - 1];
  return errorLine || `ExifTool 退出码 ${code}`;
}

/** 常规图片（JPG / PNG / TIFF 等）的 EXIF GPS 参数：使用绝对值 + Ref 标签保证负坐标正确。 */
function buildExifGpsArgs(latitude, longitude, altitude) {
  const args = [
    `-GPSLatitude=${Math.abs(latitude).toFixed(8)}`,
    `-GPSLatitudeRef=${latitude >= 0 ? 'N' : 'S'}`,
    `-GPSLongitude=${Math.abs(longitude).toFixed(8)}`,
    `-GPSLongitudeRef=${longitude >= 0 ? 'E' : 'W'}`,
  ];
  if (Number.isFinite(altitude)) {
    args.push(`-GPSAltitude=${Math.abs(altitude).toFixed(2)}`);
    args.push(`-GPSAltitudeRef#=${altitude >= 0 ? 0 : 1}`);
  } else {
    args.push('-GPSAltitude=');
    args.push('-GPSAltitudeRef=');
  }
  args.push('-GPSMapDatum=WGS-84');
  return args;
}

/** XMP 伴生文件的 GPS 参数：XMP 使用有符号经纬度，海拔通过 AltitudeRef 表示正负。 */
function buildXmpGpsArgs(latitude, longitude, altitude) {
  const args = [
    `-GPSLatitude=${latitude.toFixed(8)}`,
    `-GPSLongitude=${longitude.toFixed(8)}`,
  ];
  if (Number.isFinite(altitude)) {
    args.push(`-GPSAltitude=${Math.abs(altitude).toFixed(2)}`);
    args.push(`-GPSAltitudeRef#=${altitude >= 0 ? 0 : 1}`);
  } else {
    args.push('-GPSAltitude=');
    args.push('-GPSAltitudeRef=');
  }
  args.push('-GPSMapDatum=WGS-84');
  return args;
}

async function removeDirIfEmpty(dirPath) {
  try {
    const entries = await fs.readdir(dirPath);
    if (entries.length === 0) await fs.rmdir(dirPath);
  } catch {
    // 忽略。
  }
}

/**
 * 直写文件的原子备份：先复制到同目录 .futogeo-backup/ 下；
 * 写入成功则删除备份及空目录；失败/超时/异常则自动还原原文件并清理备份。
 */
async function withFileBackup(filePath, fn) {
  const backupDir = path.join(path.dirname(filePath), BACKUP_DIRNAME);
  const backupPath = path.join(backupDir, `${path.basename(filePath)}.${process.pid}.${Date.now()}.bak`);
  let backupCreated = false;
  try {
    await fs.mkdir(backupDir, { recursive: true });
    await fs.copyFile(filePath, backupPath);
    backupCreated = true;
    const result = await fn();
    if (result && result.ok) {
      await fs.rm(backupPath, { force: true }).catch(() => {});
      await removeDirIfEmpty(backupDir);
      return result;
    }
    await fs.copyFile(backupPath, filePath);
    await fs.rm(backupPath, { force: true }).catch(() => {});
    await removeDirIfEmpty(backupDir);
    return result;
  } catch (error) {
    if (backupCreated) {
      let restored = false;
      try {
        await fs.copyFile(backupPath, filePath);
        restored = true;
      } catch {
        restored = false;
      }
      if (restored) {
        await fs.rm(backupPath, { force: true }).catch(() => {});
        await removeDirIfEmpty(backupDir);
      } else {
        const backupErr = new Error(`${getErrorMessage(error)}（自动还原失败，已保留备份文件：${backupPath}）`);
        backupErr.code = error?.code;
        throw backupErr;
      }
    }
    throw error;
  }
}

/** 直接写入常规图片原文件（带原子备份），保留其他 EXIF 数据不变。 */
async function saveRegularFileGps(filePath, latitude, longitude, altitude) {
  const args = ['-overwrite_original', ...buildExifGpsArgs(latitude, longitude, altitude), filePath];
  try {
    return await withFileBackup(filePath, async () => {
      const { code, stdout, stderr } = await runExifTool(['-charset', 'filename=UTF8', '-@', '-'], {
        input: `${args.join('\n')}\n`,
      });
      if (code !== 0) {
        return { ok: false, kind: 'original', targetPath: filePath, error: extractExifToolError(stderr, stdout.toString('utf8'), code) };
      }
      return { ok: true, kind: 'original', targetPath: filePath };
    });
  } catch (error) {
    return { ok: false, kind: 'original', targetPath: filePath, ...describeExifToolError(error) };
  }
}

/** 用 stdin 参数文件执行一次 ExifTool 命令，返回退出信息与错误文本。 */
async function runExifToolArgs(args) {
  const { code, stdout, stderr } = await runExifTool(['-charset', 'filename=UTF8', '-@', '-'], {
    input: `${args.join('\n')}\n`,
  });
  return { code, error: extractExifToolError(stderr, stdout.toString('utf8'), code) };
}

/**
 * 专有 RAW：不修改原文件，创建或更新同目录同名 .xmp 伴生文件（保留其中已有 XMP 标签）。
 * 新建时拆成两步：先从 RAW 复制 XMP 生成伴生文件，再单独写入 GPS。
 * 单次命令里同时做 -o + -tagsFromFile + 写 GPS，在带复杂 MakerNotes 的相机上可能漏写或报错；
 * 第二步失败会删除刚生成的半成品，避免留下不可用的伴生文件。
 */
async function saveRawSidecarGps(filePath, latitude, longitude, altitude, batchState = { autoReloadAll: false, canceled: false }) {
  const check = await verifyAndReloadExternalXmp(filePath, '写入 GPS', batchState);
  if (check.action === 'cancel') {
    return { ok: false, kind: 'xmp-sidecar', canceled: true, error: '检测到 XMP 被外部修改，已取消本次保存' };
  }
  if (check.action === 'skip') {
    return { ok: false, kind: 'xmp-sidecar', skipped: true, error: `检测到${check.reason}，已跳过写入` };
  }

  const sidecarPath =
    findSidecarPath(filePath) ||
    path.join(path.dirname(filePath), `${path.basename(filePath, path.extname(filePath))}.xmp`);
  const gpsArgs = buildXmpGpsArgs(latitude, longitude, altitude);
  const isNew = !fsSync.existsSync(sidecarPath);

  try {
    if (isNew) {
      // 第一步：尝试从 RAW 抽取 XMP 生成伴生文件；若 RAW 本身无任何 XMP 标签，第二步会直接创建并写入 GPS。
      const created = await runExifToolArgs(['-o', sidecarPath, '-tagsFromFile', filePath, '-xmp:all', filePath]);
      if (created.code !== 0 || !fsSync.existsSync(sidecarPath)) {
        // 兜底：无 XMP 源标签时直接用最小 XMP 模板创建伴生文件，再写入 GPS。
        const emptyXmp =
          '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' +
          '<x:xmpmeta xmlns:x="adobe:ns:meta/">\n' +
          ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n' +
          '  <rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/"/>\n' +
          ' </rdf:RDF>\n' +
          '</x:xmpmeta>\n' +
          '<?xpacket end="w"?>\n';
        try {
          await fs.writeFile(sidecarPath, emptyXmp, 'utf8');
        } catch (writeError) {
          return {
            ok: false,
            kind: 'xmp-sidecar',
            targetPath: sidecarPath,
            error: created.error || `未能创建 XMP 伴生文件：${getErrorMessage(writeError)}`,
          };
        }
      }

      // 第二步：向新生成的伴生文件写入 GPS；失败时清理半成品。
      const written = await runExifToolArgs(['-overwrite_original', ...gpsArgs, sidecarPath]);
      if (written.code !== 0) {
        await fs.rm(sidecarPath, { force: true }).catch(() => {});
        return {
          ok: false,
          kind: 'xmp-sidecar',
          targetPath: sidecarPath,
          error: written.error || '写入 GPS 失败，已清理未完成的伴生文件',
        };
      }
      return { ok: true, kind: 'xmp-sidecar', targetPath: sidecarPath, xmpReloaded: Boolean(check.reloaded) };
    }

    // 已有伴生文件：带原子备份原地写入 GPS，保留其他 XMP 标签。
    return await withFileBackup(sidecarPath, async () => {
      const written = await runExifToolArgs(['-overwrite_original', ...gpsArgs, sidecarPath]);
      if (written.code !== 0) {
        return { ok: false, kind: 'xmp-sidecar', targetPath: sidecarPath, error: written.error };
      }
      return { ok: true, kind: 'xmp-sidecar', targetPath: sidecarPath, xmpReloaded: Boolean(check.reloaded) };
    });
  } catch (error) {
    if (isNew) await fs.rm(sidecarPath, { force: true }).catch(() => {});
    return {
      ok: false,
      kind: 'xmp-sidecar',
      targetPath: sidecarPath,
      ...describeExifToolError(error),
    };
  }
}

async function saveItemGps(item, batchState) {
  const latitude = Number(item?.latitude);
  const longitude = Number(item?.longitude);
  const altitude = item?.altitude === null || item?.altitude === undefined ? null : Number(item.altitude);

  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    return { ok: false, error: '纬度数据无效' };
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return { ok: false, error: '经度数据无效' };
  }
  if (altitude !== null && !Number.isFinite(altitude)) {
    return { ok: false, error: '海拔数据无效' };
  }

  const filePath = typeof item?.filePath === 'string' ? item.filePath : '';
  if (!filePath) {
    return { ok: false, error: '演示数据没有对应的磁盘文件，未写入' };
  }
  if (!isPathInsideCurrentFolder(filePath)) {
    return { ok: false, error: '文件路径不在当前打开的文件夹内或格式不支持' };
  }

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return { ok: false, error: '目标不是文件' };
  } catch {
    return { ok: false, error: '找不到原始文件' };
  }

  const ext = path.extname(filePath).toLowerCase();
  // DNG 按 Adobe 约定视为自包含格式，与常规图片一样直接写入文件本体。
  if (SIDECAR_RAW_EXTENSIONS.has(ext)) {
    return saveRawSidecarGps(filePath, latitude, longitude, altitude, batchState);
  }
  return saveRegularFileGps(filePath, latitude, longitude, altitude);
}

/* --------------------------------------------------------------------------
   IPC
   -------------------------------------------------------------------------- */

const EXPECTED_RENDERER_URL = pathToFileURL(path.join(__dirname, 'index.html')).href.toLowerCase();

function isTrustedIpcEvent(event) {
  const frameUrl = event?.senderFrame?.url;
  if (typeof frameUrl !== 'string' || !frameUrl) return false;
  const clean = frameUrl.split(/[?#]/)[0].toLowerCase();
  return clean === EXPECTED_RENDERER_URL;
}

function registerIpcHandlers() {
  // 通过词法作用域代理 ipcMain，统一为所有 handle / on 注入 senderFrame 来源校验（不修改原对象）。
  const rawIpcMain = ipcMain;
  const ipcMainGuarded = {
    handle(channel, listener) {
      return rawIpcMain.handle(channel, (event, ...args) => {
        if (!isTrustedIpcEvent(event)) {
          throw new Error('拒绝来自非本应用页面的 IPC 调用');
        }
        return listener(event, ...args);
      });
    },
    on(channel, listener) {
      return rawIpcMain.on(channel, (event, ...args) => {
        if (!isTrustedIpcEvent(event)) return;
        return listener(event, ...args);
      });
    },
  };
  return registerIpcHandlersWith(ipcMainGuarded);
}

function registerIpcHandlersWith(ipcMain) {
  ipcMain.handle('dialog:open-folder', async (event) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { canceled: true };
    }

    const defaultFolder = getFolderDialogDefaultPath();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择照片文件夹',
      buttonLabel: '打开文件夹',
      defaultPath: defaultFolder,
      properties: ['openDirectory'],
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }

    const folderPath = result.filePaths[0];

    // 与关闭窗口共用同一套未保存拦截：打开新文件夹会清空内存中的临时赋值与历史栈。
    // 放在用户选完目录之后确认，取消选择目录时不会多弹一次对话框。
    if (gpsDirty) {
      if (switchPromptOpen) return { canceled: true };
      switchPromptOpen = true;
      let confirmed = false;
      try {
        confirmed = await confirmDiscardUnsavedGps('切换文件夹');
      } finally {
        switchPromptOpen = false;
      }
      if (!confirmed) return { canceled: true };
    }

    rememberDialogDir(folderPath);

    try {
      // 用户确认切换后立即作废旧加载会话，避免旧后台任务继续占用 ExifTool 队列。
      currentLoadSessionId += 1;
      folderLoading = false;
      const scanned = await scanImageFolderSafe(folderPath);
      const sessionId = ++currentLoadSessionId;
      folderLoading = scanned.length > 0;
      lastOpenedFolder = folderPath;
      currentFolderPath = scanned.length > 0 ? folderPath : '';
      settings.lastFolder = folderPath;
      persistSettings();
      folderSnapshot = scanned.length > 0 ? { path: normalizePathKey(folderPath), previewDir: '', images: [] } : null;
      syncFolderMenu();
      syncSaveGpsMenu();

      if (scanned.length === 0) {
        return {
          canceled: false,
          sessionId,
          folderPath,
          folderName: path.basename(folderPath) || folderPath,
          images: [],
          progressive: false,
        };
      }

      const placeholders = buildInitialPlaceholders(scanned);
      void populateFolderSession(sessionId, folderPath, scanned, event.sender);

      return {
        canceled: false,
        sessionId,
        folderPath,
        folderName: path.basename(folderPath) || folderPath,
        images: placeholders,
        progressive: true,
      };
    } catch (error) {
      return {
        canceled: false,
        error: `无法读取该文件夹：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  });

  ipcMain.handle('folder:load-last', async (event) => {
    const folderPath = settings.lastFolder || '';
    if (!folderPath) return { ok: false, empty: true };
    try {
      const stat = await fs.stat(folderPath);
      if (!stat.isDirectory()) return { ok: false, empty: true };
    } catch {
      return { ok: false, empty: true };
    }
    if (!getBinExifToolInfo().ok) return { ok: false, empty: true, missingExifTool: true };
    try {
      const scanned = await scanImageFolder(folderPath);
      if (scanned.length === 0) return { ok: false, empty: true };
      const sessionId = ++currentLoadSessionId;
      folderLoading = true;
      lastOpenedFolder = folderPath;
      currentFolderPath = folderPath;
      folderSnapshot = { path: normalizePathKey(folderPath), previewDir: '', images: [] };
      syncFolderMenu();
      syncSaveGpsMenu();

      const placeholders = buildInitialPlaceholders(scanned);
      void populateFolderSession(sessionId, folderPath, scanned, event.sender);

      return {
        ok: true,
        sessionId,
        folderPath,
        folderName: path.basename(folderPath) || folderPath,
        images: placeholders,
        progressive: true,
      };
    } catch (error) {
      return { ok: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle('gps:save-draft', async (_event, payload) => {
    const folderPath = currentFolderPath;
    if (!folderPath) return { ok: true, cleared: false };
    const draftPath = getGpsDraftPath(folderPath);
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const safeItems = items.filter((item) => isPathInsideCurrentFolder(item?.filePath));
    if (safeItems.length === 0) {
      await fs.rm(draftPath, { force: true }).catch(() => {});
      return { ok: true, cleared: true };
    }
    try {
      await writeFileAtomic(
        draftPath,
        JSON.stringify({ version: 1, folderPath, updatedAt: new Date().toISOString(), items: safeItems }, null, 2)
      );
      return { ok: true };
    } catch (error) {
      return { ok: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle('gps:load-draft', async (_event, payload) => {
    const targetFolder = typeof payload?.folderPath === 'string' && payload.folderPath
      ? payload.folderPath
      : currentFolderPath;
    if (!targetFolder) return { ok: true, draft: null };
    const draftPath = getGpsDraftPath(targetFolder);
    try {
      const raw = JSON.parse(await fs.readFile(draftPath, 'utf8'));
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items) || raw.items.length === 0) {
        return { ok: true, draft: null };
      }
      if (!raw.folderPath || normalizePathKey(raw.folderPath) !== normalizePathKey(targetFolder)) {
        return { ok: true, draft: null };
      }
      return { ok: true, draft: raw };
    } catch {
      return { ok: true, draft: null };
    }
  });

  ipcMain.handle('gps:clear-draft', async (_event, payload) => {
    const targetFolder = typeof payload?.folderPath === 'string' && payload.folderPath
      ? payload.folderPath
      : currentFolderPath;
    if (!targetFolder) return { ok: true };
    const draftPath = getGpsDraftPath(targetFolder);
    await fs.rm(draftPath, { force: true }).catch(() => {});
    return { ok: true };
  });

  ipcMain.handle('gps:confirm-restore-draft', async (_event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { action: 'cancel', restore: false };
    const count = Number(payload?.count) || 0;
    if (count <= 0) return { action: 'cancel', restore: false };
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '发现未保存的 GPS 数据',
      message: `检测到该文件夹有 ${count} 张照片存在未保存的临时 GPS 数据`,
      detail: '是否载入这些临时 GPS 坐标继续编辑？选择「丢弃」将删除草稿文件；按 Esc 或取消将保留草稿不处理。',
      buttons: ['取消', '丢弃', '载入'],
      defaultId: 2,
      cancelId: 0,
      noLink: true,
    });
    const action = response === 2 ? 'restore' : response === 1 ? 'discard' : 'cancel';
    return { action, restore: action === 'restore' };
  });

  ipcMain.handle('folder:close', async () => {
    // 关闭 / 刷新需要用户确认的脏数据判断在渲染层完成；这里只负责释放主进程侧资源。
    await closeCurrentFolder();
    return { ok: true };
  });

  ipcMain.handle('folder:refresh', async (event) => {
    if (!currentFolderPath) return { canceled: true, error: '当前没有打开的文件夹' };
    if (folderBusy || folderLoading) return { canceled: true, error: '正在载入或刷新文件夹，请稍候' };
    folderBusy = true;
    syncFolderMenu();
    try {
      if (event.sender && !event.sender.isDestroyed()) {
        event.sender.send('folder:load-start', {
          folderPath: currentFolderPath,
          folderName: path.basename(currentFolderPath) || currentFolderPath,
          refresh: true,
        });
      }
      const { images, previewDir, stats } = await refreshFolderImages((payload) => {
        if (event.sender && !event.sender.isDestroyed()) event.sender.send('folder:load-progress', payload);
      });
      if (previewDir) activePreviewDir = previewDir;
      return {
        canceled: false,
        folderPath: currentFolderPath,
        folderName: path.basename(currentFolderPath) || currentFolderPath,
        images,
        stats,
      };
    } catch (error) {
      return {
        canceled: false,
        error: `无法刷新该文件夹：${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      folderBusy = false;
      syncFolderMenu();
    }
  });

  ipcMain.handle('gps:confirm-folder-action', async (_event, payload) => {
    const raw = typeof payload?.verb === 'string' ? payload.verb.trim() : '';
    const allowed = new Set(['关闭文件夹', '刷新文件夹', '切换文件夹']);
    const verb = allowed.has(raw) ? raw : '关闭文件夹';
    return { action: await confirmUnsavedGpsAction(verb) };
  });

  ipcMain.handle('layout:get-locked', () => layoutLocked);

  ipcMain.handle('layout:get-state', () => ({
    locked: layoutLocked,
    leftRatio: settings.layout.leftRatio,
    previewRatio: settings.layout.previewRatio,
    filmstripHeight: settings.layout.filmstripHeight,
    leftBottomTab: settings.layout.leftBottomTab === 'explorer' ? 'explorer' : 'exif',
  }));

  ipcMain.handle('layout:save-state', (_event, payload) => {
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: '布局状态无效' };
    }
    if (payload.leftRatio !== undefined) {
      settings.layout.leftRatio = clampSetting(payload.leftRatio, 0.2, 0.4, settings.layout.leftRatio);
    }
    if (payload.previewRatio !== undefined) {
      settings.layout.previewRatio = clampSetting(payload.previewRatio, 0.15, 0.85, settings.layout.previewRatio);
    }
    if (payload.filmstripHeight !== undefined) {
      settings.layout.filmstripHeight = Math.round(
        clampSetting(payload.filmstripHeight, 132, 560, settings.layout.filmstripHeight)
      );
    }
    if (payload.leftBottomTab === 'exif' || payload.leftBottomTab === 'explorer') {
      settings.layout.leftBottomTab = payload.leftBottomTab;
    }
    schedulePersistSettings(150);
    return { ok: true };
  });

  ipcMain.handle('filmstrip:get-sort', () => ({
    sortBy: settings.filmstrip?.sortBy || 'takenAt',
    sortOrder: settings.filmstrip?.sortOrder === 'desc' ? 'desc' : 'asc',
  }));

  ipcMain.handle('filmstrip:save-sort', (_event, payload) => {
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: '排序参数无效' };
    }
    const sortBy = ['takenAt', 'name', 'hasGps'].includes(payload.sortBy) ? payload.sortBy : 'takenAt';
    const sortOrder = payload.sortOrder === 'desc' ? 'desc' : 'asc';
    settings.filmstrip = { sortBy, sortOrder };
    schedulePersistSettings(150);
    return { ok: true, sortBy, sortOrder };
  });

  ipcMain.handle('map:get-state', async () => readMapState());

  ipcMain.handle('map:save-state', async (_event, payload) => writeMapState(payload));

  ipcMain.handle('settings:get-map-services', () => settings.mapServices);

  ipcMain.handle('settings:save-map-services', async (_event, payload) => {
    settings.mapServices = sanitizeMapServices(payload);
    persistSettings();
    return { ok: true, settings: settings.mapServices };
  });

  ipcMain.handle('settings:confirm-reset-tab', async (_event, payload) => {
    const tab = payload?.tab === 'general' ? 'general' : 'map';
    const label = tab === 'map' ? '地图服务' : '通用';
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '恢复默认设置',
      message: `确定将「${label}」标签页恢复为初始默认状态吗？`,
      detail: '仅影响当前标签页，未保存的修改会被替换；其他标签页保持不变。',
      buttons: ['取消', '恢复默认'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: result.response === 1 };
  });

  ipcMain.handle('settings:confirm-discard', async () => {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '放弃未保存的设置',
      message: '设置已修改但尚未保存，确定要放弃修改吗？',
      detail: '取消后本次修改不会写入 settings.json。',
      buttons: ['取消', '放弃修改'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: result.response === 1 };
  });

  ipcMain.handle('settings:get-general', () => settings.general);

  ipcMain.handle('settings:get-config-paths', () => ({
    defaultUserData: BOOT_USER_DATA,
    userData: BOOT_USER_DATA,
    portable: getPortableDataDir(),
    current: app.getPath('userData'),
  }));

  ipcMain.handle('settings:save-all', async (_event, payload) => {
    const previousMode = settings.general.configPathMode;
    const previousExifTool = settings.general.exifToolPath;
    const previousCacheDir = settings.general.cacheDir;
    const general = sanitizeSettings({
      ...settings,
      general: { ...settings.general, ...(payload?.general || {}) },
    }).general;
    const mapServices = sanitizeMapServices(payload?.mapServices || settings.mapServices);
    const skipExifToolCheck = general.exifToolPath === previousExifTool;
    const validation = await validateGeneralPaths(general, { skipExifToolCheck });
    if (!validation.ok) return { ok: false, error: validation.error };
    if (general.configPathMode !== previousMode) {
      const modeResult = applyStorageModeChange(general.configPathMode);
      if (!modeResult.ok) return { ok: false, error: modeResult.error };
    }
    settings.general = general;
    settings.mapServices = mapServices;
    if (general.cacheDir !== previousCacheDir) {
      previewRootReady = false;
      cacheIndexLoadedRoot = '';
    }
    applyProxySettings();
    persistSettings();
    return {
      ok: true,
      settings: { general: settings.general, mapServices: settings.mapServices },
      paths: {
        defaultUserData: BOOT_USER_DATA,
        userData: BOOT_USER_DATA,
        portable: getPortableDataDir(),
        current: app.getPath('userData'),
      },
    };
  });

  ipcMain.handle('exiftool:status', () => getExifToolStatus());

  ipcMain.handle('exiftool:confirm-setup', async () => {
    const info = getBinExifToolInfo();
    const missingText = info.missing || 'exiftool.exe / exiftool(-k).exe 及 exiftool_files 依赖目录';
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '缺少 ExifTool',
      message: `bin 目录中缺少可用的 ExifTool（${missingText}）`,
      detail: `请将 ExifTool 可执行文件及必要依赖放入以下目录后重试：\n${info.binDir}\n\n官方下载地址：${EXIFTOOL_DOWNLOAD_URL}`,
      buttons: ['确定', '打开官方下载页'],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });
    if (result.response === 1) {
      try { await shell.openExternal(EXIFTOOL_DOWNLOAD_URL); } catch { /* 忽略 */ }
    }
    return { confirmed: false, openedDownload: result.response === 1 };
  });

  ipcMain.handle('settings:choose-folder', async () => {
    const current = settings.general.folderBehavior?.customPath || '';
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择默认打开的照片文件夹',
      buttonLabel: '选择文件夹',
      defaultPath: getLastDialogDir() || current || app.getPath('pictures'),
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    const folderPath = result.filePaths[0];
    rememberDialogDir(folderPath);
    return { canceled: false, path: folderPath };
  });

  ipcMain.handle('settings:choose-cache-dir', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择预览缓存目录',
      buttonLabel: '选择目录',
      defaultPath: getLastDialogDir() || settings.general.cacheDir || os.tmpdir(),
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    const folderPath = result.filePaths[0];
    rememberDialogDir(folderPath);
    return { canceled: false, path: folderPath };
  });

  ipcMain.handle('settings:get-cache-stats', async () => getCacheStats());

  ipcMain.handle('settings:clear-cache', async () => {
    if (folderLoading) {
      return { ok: false, error: '正在载入照片，请等待完成后再清理缓存' };
    }
    const root = getPreviewRoot();
    let removed = removePreviewSessionDirs(root, { skipActive: true });
    const itemsDir = getCacheItemsDir();
    // 跳过当前已打开文件夹正在引用的缓存文件，避免裂图。
    const protectedKeys = new Set(
      (folderSnapshot?.images || []).map((entry) => normalizePathKey(entry.path))
    );
    for (const [key, entry] of Object.entries(cacheIndex.entries)) {
      if (protectedKeys.has(key)) continue;
      if (entry?.previewFile) {
        const target = safeResolveCacheFile(itemsDir, entry.previewFile);
        if (target && fsSync.existsSync(target)) {
          try { fsSync.rmSync(target, { force: true }); removed += 1; } catch { /* 忽略 */ }
        }
      }
      if (entry?.thumbFile) {
        const target = safeResolveCacheFile(itemsDir, entry.thumbFile);
        if (target && fsSync.existsSync(target)) {
          try { fsSync.rmSync(target, { force: true }); removed += 1; } catch { /* 忽略 */ }
        }
      }
      delete cacheIndex.entries[key];
    }
    if (protectedKeys.size === 0) {
      try {
        fsSync.rmSync(itemsDir, { recursive: true, force: true });
      } catch {
        // 目录不存在时忽略。
      }
    }
    cacheIndexLoadedRoot = root;
    saveCacheIndexSync();
    return { ok: true, removed, root, skippedActive: protectedKeys.size > 0 };
  });

  ipcMain.handle('open-external', async (_event, payload) => {
    const url = typeof payload?.url === 'string' ? payload.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) return { ok: false };
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('map:test-tianditu', async (_event, payload) => {
    const token = typeof payload?.token === 'string' ? payload.token.trim() : '';
    if (!token) return { ok: false, error: '请先填写天地图 Token' };
    const url = `https://t0.tianditu.gov.cn/DataServer?T=vec_w&x=6&y=3&l=3&tk=${encodeURIComponent(token)}`;
    // 天地图「浏览器端」Key 会校验 User-Agent，Node fetch 默认 UA 会被 403 拒绝。
    const ua =
      (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getUserAgent() : '') ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    try {
      const response = await fetchResponseWithTimeout(url, 6000, {
        headers: { 'User-Agent': ua },
        throwOnHttpError: false,
      });
      const contentType = response.headers.get?.('content-type') || '';
      if (!response.ok) {
        if (/json|text\/plain/i.test(contentType)) {
          const text = await response.text();
          try {
            const parsed = JSON.parse(text);
            const reason = parsed.resolve || parsed.msg || text.slice(0, 120);
            return { ok: false, error: `HTTP ${response.status}：${reason}` };
          } catch {
            return { ok: false, error: `HTTP ${response.status}：${text.slice(0, 120)}` };
          }
        }
        return { ok: false, error: `HTTP ${response.status}` };
      }
      if (/json|text\/plain/i.test(contentType)) {
        const text = await response.text();
        return { ok: false, error: `服务返回非瓦片内容：${text.slice(0, 120)}` };
      }
      await response.arrayBuffer();
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  let lastMapSearchAt = 0;
  let mapSearchQueue = Promise.resolve();
  const MAP_SEARCH_MIN_INTERVAL_MS = 1000;

  async function executeMapSearch(engine, query) {
    const trimmed = String(query || '').trim();
    if (!trimmed) return { ok: false, error: '请输入搜索关键词', results: [] };

    if (engine === 'tianditu') {
      const token = settings.mapServices?.tianditu?.token?.trim() || '';
      if (!token) {
        return { ok: false, missingToken: true, error: '请先在「设置 → 地图服务」中填写天地图 Token', results: [] };
      }
      const postStr = JSON.stringify({
        keyWord: trimmed,
        queryType: '1',
        start: '0',
        count: '6',
        level: '12',
        mapBound: '-180,-90,180,90',
      });
      const url = `https://api.tianditu.gov.cn/v2/search?postStr=${encodeURIComponent(postStr)}&type=query&tk=${encodeURIComponent(token)}`;
      const ua =
        (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getUserAgent() : '') ||
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
      const response = await fetchResponseWithTimeout(url, 8000, {
        headers: { 'User-Agent': ua, Accept: 'application/json' },
        throwOnHttpError: false,
      });
      const text = await response.text();
      if (!response.ok) {
        try {
          const parsed = JSON.parse(text);
          return { ok: false, error: `天地图搜索失败（HTTP ${response.status}）：${parsed.resolve || parsed.msg || text.slice(0, 100)}`, results: [] };
        } catch {
          return { ok: false, error: `天地图搜索失败（HTTP ${response.status}）`, results: [] };
        }
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        return { ok: false, error: '天地图返回格式无效', results: [] };
      }
      const results = [];
      const parseLonLat = (str) => {
        if (typeof str !== 'string') return null;
        const parts = str.split(/[\s,]+/).map(Number);
        if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
        const lng = parts[0];
        const lat = parts[1];
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
        return { latitude: lat, longitude: lng };
      };
      if (Array.isArray(data?.pois)) {
        for (const poi of data.pois) {
          const coords = parseLonLat(poi?.lonlat);
          if (!coords) continue;
          results.push({
            name: String(poi.name || trimmed).slice(0, 80),
            detail: String(poi.address || poi.city || '').slice(0, 120),
            latitude: coords.latitude,
            longitude: coords.longitude,
          });
        }
      }
      if (results.length === 0 && data?.area?.lonlat) {
        const coords = parseLonLat(data.area.lonlat);
        if (coords) {
          results.push({
            name: String(data.area.name || trimmed).slice(0, 80),
            detail: '行政区',
            latitude: coords.latitude,
            longitude: coords.longitude,
          });
        }
      }
      if (results.length === 0) {
        return { ok: true, results: [], message: '未找到匹配地点' };
      }
      return { ok: true, results: results.slice(0, 6) };
    }

    // 默认：OpenStreetMap Nominatim（WGS-84）
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=6&accept-language=zh-CN,en&q=${encodeURIComponent(trimmed)}`;
    const response = await fetchResponseWithTimeout(url, 8000, {
      headers: {
        'User-Agent': 'FutoGeo/0.1.0 (Electron desktop geotagging tool)',
        Accept: 'application/json',
      },
      throwOnHttpError: false,
    });
    if (!response.ok) {
      return { ok: false, error: `Nominatim 搜索失败（HTTP ${response.status}）`, results: [] };
    }
    const list = await response.json();
    if (!Array.isArray(list)) return { ok: false, error: 'Nominatim 返回格式无效', results: [] };
    const results = list
      .map((item) => {
        const lat = Number(item?.lat);
        const lng = Number(item?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        const display = String(item.display_name || '');
        const parts = display.split(',').map((s) => s.trim()).filter(Boolean);
        return {
          name: (parts[0] || item.name || trimmed).slice(0, 80),
          detail: parts.slice(1, 4).join('，').slice(0, 120),
          latitude: lat,
          longitude: lng,
        };
      })
      .filter(Boolean);
    return { ok: true, results, message: results.length === 0 ? '未找到匹配地点' : '' };
  }

  /* ------------------------------------------------------------------------
     本地地名库索引（data/gazetteer.json，支持中 / 日 / 英完全匹配与高门限近似推荐）
     ------------------------------------------------------------------------ */

  const GAZETTEER_APPROX_MIN_SCORE = 0.8;
  const GAZETTEER_TYPE_PRIORITY = { landmark: 4, city: 3, admin1: 2, country: 1 };
  let gazetteerIndexCache = null; // null = 未加载, false = 加载失败
  let gazetteerLoadPromise = null;

  function gcj02ToWgs84Main(gcjLat, gcjLon) {
    const a = 6378245.0;
    const ee = 0.00669342162296594323;
    const transformLat = (x, y) => {
      let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
      ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
      ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
      ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
      return ret;
    };
    const transformLon = (x, y) => {
      let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
      ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
      ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
      ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
      return ret;
    };
    let dLat = transformLat(gcjLon - 105.0, gcjLat - 35.0);
    let dLon = transformLon(gcjLon - 105.0, gcjLat - 35.0);
    const radLat = (gcjLat / 180.0) * Math.PI;
    let magic = Math.sin(radLat);
    magic = 1 - ee * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
    dLon = (dLon * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
    return { latitude: gcjLat - dLat, longitude: gcjLon - dLon };
  }

  function katakanaToHiragana(str) {
    return str.replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  }

  function normalizeGazetteerBase(str) {
    if (typeof str !== 'string') return '';
    return katakanaToHiragana(str.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' '));
  }

  function normalizeGazetteerCompact(str) {
    const base = normalizeGazetteerBase(str);
    if (!base) return '';
    return base
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[\s\-''’‘.,·•_/()（）]+/g, '');
  }

  function levenshteinDistance(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j += 1) prev[j] = j;
    for (let i = 1; i <= m; i += 1) {
      curr[0] = i;
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= n; j += 1) {
        const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
    }
    return prev[n];
  }

  async function loadGazetteerIndexAsync() {
    if (gazetteerIndexCache !== null) return gazetteerIndexCache || null;
    if (gazetteerLoadPromise) return gazetteerLoadPromise;
    const filePath = path.join(__dirname, 'data', 'gazetteer.json');
    gazetteerLoadPromise = (async () => {
      try {
        const text = await fs.readFile(filePath, 'utf8');
        const raw = JSON.parse(text);
        const rawEntries = Array.isArray(raw?.entries) ? raw.entries : [];
        const exactMap = new Map();
        const entries = [];

        const addExactKey = (key, record, matchRank) => {
          if (!key) return;
          let bucket = exactMap.get(key);
          if (!bucket) {
            bucket = [];
            exactMap.set(key, bucket);
          }
          bucket.push({ record, matchRank });
        };

        for (const item of rawEntries) {
          if (!item || typeof item !== 'object') continue;
          const crs = String(item.crs || 'wgs84').toLowerCase();
          if (crs !== 'wgs84' && crs !== 'gcj02') continue;
          const rawLat = Number(item.lat);
          const rawLon = Number(item.lon);
          if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) continue;
          if (rawLat < -90 || rawLat > 90 || rawLon < -180 || rawLon > 180) continue;
          if (rawLat === 0 && rawLon === 0) continue;

          const coords = crs === 'gcj02' ? gcj02ToWgs84Main(rawLat, rawLon) : { latitude: rawLat, longitude: rawLon };
          const name = String(item.name || '').trim();
          if (!name) continue;
          const fullName = typeof item.fullName === 'string' ? item.fullName.trim() : '';
          const aliases = Array.isArray(item.aliases) ? item.aliases.filter((a) => typeof a === 'string' && a.trim()) : [];

          const detailParts = [];
          if (item.admin1 && item.admin1 !== name) detailParts.push(String(item.admin1));
          if (item.countryName && item.countryName !== name && item.countryName !== item.admin1) {
            detailParts.push(String(item.countryName));
          }

          const termsSet = new Set();
          const terms = [];
          const pushTerm = (rawText, rank) => {
            const base = normalizeGazetteerBase(rawText);
            const compact = normalizeGazetteerCompact(rawText);
            if (base && !termsSet.has(base)) {
              termsSet.add(base);
              terms.push({ base, compact, rank });
            }
            return { base, compact };
          };

          const nameNorm = pushTerm(name, 3);
          const fullNorm = fullName ? pushTerm(fullName, 2) : null;
          const aliasNorms = aliases.map((a) => pushTerm(a, 1));

          const record = {
            id: String(item.id || ''),
            name,
            detail: detailParts.join(' · '),
            latitude: coords.latitude,
            longitude: coords.longitude,
            typePriority: GAZETTEER_TYPE_PRIORITY[item.type] || 0,
            importance: Number(item.importance) || 0,
            population: Number(item.population) || 0,
            terms,
          };
          entries.push(record);

          addExactKey(nameNorm.base, record, 3);
          if (nameNorm.compact && nameNorm.compact !== nameNorm.base) addExactKey(nameNorm.compact, record, 3);
          if (fullNorm) {
            addExactKey(fullNorm.base, record, 2);
            if (fullNorm.compact && fullNorm.compact !== fullNorm.base) addExactKey(fullNorm.compact, record, 2);
          }
          for (const an of aliasNorms) {
            addExactKey(an.base, record, 1);
            if (an.compact && an.compact !== an.base) addExactKey(an.compact, record, 1);
          }
        }

        gazetteerIndexCache = { entries, exactMap };
        return gazetteerIndexCache;
      } catch {
        gazetteerIndexCache = false;
        return null;
      } finally {
        gazetteerLoadPromise = null;
      }
    })();
    return gazetteerLoadPromise;
  }

  // 启动注册后在空闲时间异步预热离线地名库，避免首次搜索阻塞事件循环。
  setImmediate(() => {
    void loadGazetteerIndexAsync();
  });

  function toSearchItem(record) {
    return {
      name: record.name.slice(0, 80),
      detail: record.detail.slice(0, 120),
      latitude: record.latitude,
      longitude: record.longitude,
      source: 'local',
    };
  }

  async function searchGazetteerExact(query) {
    const index = await loadGazetteerIndexAsync();
    if (!index) return [];
    const qBase = normalizeGazetteerBase(query);
    const qCompact = normalizeGazetteerCompact(query);
    if (!qBase && !qCompact) return [];

    const matched = new Map();
    const collect = (key) => {
      if (!key) return;
      const bucket = index.exactMap.get(key);
      if (!bucket) return;
      for (const hit of bucket) {
        const prev = matched.get(hit.record.id);
        if (!prev || hit.matchRank > prev.matchRank) {
          matched.set(hit.record.id, hit);
        }
      }
    };
    collect(qBase);
    if (qCompact && qCompact !== qBase) collect(qCompact);

    return Array.from(matched.values())
      .sort((a, b) => {
        if (b.matchRank !== a.matchRank) return b.matchRank - a.matchRank;
        if (b.record.typePriority !== a.record.typePriority) return b.record.typePriority - a.record.typePriority;
        if (b.record.importance !== a.record.importance) return b.record.importance - a.record.importance;
        if (b.record.population !== a.record.population) return b.record.population - a.record.population;
        return a.record.name.length - b.record.name.length;
      })
      .slice(0, 8)
      .map((hit) => toSearchItem(hit.record));
  }

  function computeTermSimilarity(qBase, qCompact, term) {
    const tBase = term.base;
    const tCompact = term.compact || tBase;
    if (!qBase || !tBase) return 0;
    if (qBase === tBase || (qCompact && qCompact === tCompact)) return 1.0;

    const cjkRe = /[\u3040-\u30ff\u3400-\u9fff]/;
    const isCjk = cjkRe.test(qCompact || qBase);
    const q = qCompact || qBase;
    const t = tCompact;
    const minLen = Math.min(q.length, t.length);
    const maxLen = Math.max(q.length, t.length);
    if (minLen < 2) return 0;

    let best = 0;

    // 1. 前缀 / 包含匹配（按长度占比打分，短串命中长串不会虚高）
    if (t.startsWith(q) || q.startsWith(t)) {
      const ratio = minLen / maxLen;
      best = Math.max(best, 0.72 + 0.26 * ratio);
    } else if (t.includes(q) || q.includes(t)) {
      const ratio = minLen / maxLen;
      best = Math.max(best, 0.62 + 0.34 * ratio);
    }

    // 2. 归一化 Levenshtein 编辑距离（仅用于长度 >= 4，避免中文/日文 2-3 字短词单字替换误报）
    if (maxLen >= 4 && (!isCjk || minLen >= 4)) {
      if (Math.abs(q.length - t.length) <= Math.ceil(maxLen * 0.25)) {
        const dist = levenshteinDistance(q, t);
        const sim = 1 - dist / maxLen;
        if (sim > best) best = sim;
      }
    }

    return best;
  }

  async function searchGazetteerApprox(query, { minScore = GAZETTEER_APPROX_MIN_SCORE, limit = 2 } = {}) {
    const index = await loadGazetteerIndexAsync();
    if (!index) return [];
    const qBase = normalizeGazetteerBase(query);
    const qCompact = normalizeGazetteerCompact(query);
    if (!qBase || (qCompact || qBase).length < 2) return [];

    const scored = [];
    for (const record of index.entries) {
      let bestScore = 0;
      for (const term of record.terms) {
        const s = computeTermSimilarity(qBase, qCompact, term);
        if (s > bestScore) {
          bestScore = s;
          if (bestScore >= 0.99) break;
        }
      }
      if (bestScore > minScore) {
        scored.push({ record, score: bestScore });
      }
    }

    scored.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.005) return b.score - a.score;
      if (b.record.importance !== a.record.importance) return b.record.importance - a.record.importance;
      if (b.record.population !== a.record.population) return b.record.population - a.record.population;
      return b.record.typePriority - a.record.typePriority;
    });

    return scored.slice(0, limit).map((item) => toSearchItem(item.record));
  }

  ipcMain.handle('map:search-place', async (_event, payload) => {
    const engine = payload?.engine === 'tianditu' ? 'tianditu' : 'nominatim';
    const query = typeof payload?.query === 'string' ? payload.query.trim().slice(0, 200) : '';
    if (!query) return { ok: false, error: '请输入搜索关键词', results: [] };

    const preferLocal = settings.mapServices?.preferLocalGazetteer !== false;

    // 1. 优先使用本地数据库：完全匹配关键词或别名（部分匹配不算），命中则直接返回，不触发远程请求与限速。
    if (preferLocal) {
      const exactMatches = await searchGazetteerExact(query);
      if (exactMatches.length > 0) {
        return {
          ok: true,
          results: exactMatches,
          localResults: [],
          source: 'local-exact',
        };
      }
    }

    // 2. 本地未完全命中：调用远程搜索，并按需附加高门限（> 0.8）本地近似推荐。
    const task = mapSearchQueue.then(async () => {
      const waitMs = Math.max(0, lastMapSearchAt + MAP_SEARCH_MIN_INTERVAL_MS - Date.now());
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      lastMapSearchAt = Date.now();
      let remoteRes;
      try {
        remoteRes = await executeMapSearch(engine, query);
      } catch (error) {
        remoteRes = {
          ok: false,
          networkError: true,
          error: error instanceof Error ? error.message : String(error),
          results: [],
        };
      }

      if (!preferLocal) return remoteRes;

      const approxLocal = await searchGazetteerApprox(query, { minScore: GAZETTEER_APPROX_MIN_SCORE, limit: 2 });

      if (remoteRes?.ok) {
        const remoteList = Array.isArray(remoteRes.results) ? remoteRes.results : [];
        if (remoteList.length >= 2) {
          return {
            ok: true,
            results: remoteList,
            localResults: approxLocal,
            source: 'remote',
          };
        }
        if (remoteList.length === 1) {
          return {
            ok: true,
            results: remoteList,
            localResults: [],
            source: 'remote',
          };
        }
        // 远程返回 0 条结果
        if (approxLocal.length > 0) {
          return {
            ok: true,
            results: [],
            localResults: approxLocal,
            remoteNotice: '无远程结果',
            source: 'local-fallback',
          };
        }
        return remoteRes;
      }

      // 远程请求失败或无法连接网络
      if (approxLocal.length > 0) {
        const notice = remoteRes?.missingToken ? '未配置远程搜索 Token' : '无法连接网络（远程搜索失败）';
        return {
          ok: true,
          results: [],
          localResults: approxLocal,
          remoteNotice: notice,
          remoteError: remoteRes?.error || '',
          source: 'local-fallback',
        };
      }
      return remoteRes;
    });
    mapSearchQueue = task.catch(() => {});
    return task;
  });

  ipcMain.handle('location:get-current', async () => resolveIpLocation());

  ipcMain.handle('geo:get-elevation', async (_event, payload) => {
    const latitude = toFiniteNumberOrNull(payload?.latitude);
    const longitude = toFiniteNumberOrNull(payload?.longitude);
    if (latitude === null || longitude === null) return { ok: false };
    const elevation = await resolveElevation(latitude, longitude);
    if (elevation === null) return { ok: false };
    return { ok: true, elevation: Math.round(elevation * 10) / 10 };
  });

  ipcMain.handle('edit:set-state', (_event, payload) => {
    const menu = Menu.getApplicationMenu();
    const setEnabled = (id, value) => {
      const item = menu?.getMenuItemById(id);
      if (item && value !== undefined) item.enabled = Boolean(value);
    };
    setEnabled('edit-undo', payload?.canUndo);
    setEnabled('edit-redo', payload?.canRedo);
    setEnabled('edit-copy-gps', payload?.canCopyGps);
    setEnabled('edit-paste-gps', payload?.canPasteGps);
    setEnabled('edit-cancel-copy-gps', payload?.canCancelCopyGps);
    setEnabled('edit-input-gps', payload?.canInputGps);
    setEnabled('edit-import-track', payload?.canImportTrack);
    setEnabled('edit-clear-gps', payload?.canClearGps);
    return { ok: true };
  });

  ipcMain.handle('track:open-and-parse', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
    const defaultPath = getFolderDialogDefaultPath();
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择 GPX / KML 轨迹文件',
      buttonLabel: '打开轨迹',
      defaultPath,
      properties: ['openFile'],
      filters: [{ name: '轨迹文件 (GPX / KML)', extensions: ['gpx', 'kml'] }],
    });

    if (picked.canceled || !Array.isArray(picked.filePaths) || picked.filePaths.length === 0) {
      return { canceled: true };
    }

    const filePath = picked.filePaths[0];
    const ext = path.extname(filePath).toLowerCase();
    if (ext !== '.gpx' && ext !== '.kml') {
      return { canceled: false, ok: false, error: '仅支持 .gpx 或 .kml 轨迹文件' };
    }

    rememberDialogDir(path.dirname(filePath));

    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) {
        return { canceled: false, ok: false, error: '所选路径不是有效文件' };
      }
      if (stat.size > MAX_TRACK_FILE_BYTES) {
        return { canceled: false, ok: false, error: '轨迹文件超过 50 MB 大小限制，无法解析' };
      }
      const content = await fs.readFile(filePath, 'utf8');
      const parsed = parseTrackContent(content, ext);
      if (!parsed.ok) {
        return { canceled: false, ok: false, error: parsed.error || '轨迹文件解析失败' };
      }
      return {
        canceled: false,
        ok: true,
        fileName: path.basename(filePath),
        format: parsed.format,
        detectedOffsetMin: parsed.detectedOffsetMin,
        pointCount: parsed.pointCount,
        points: parsed.points,
      };
    } catch (error) {
      return {
        canceled: false,
        ok: false,
        error: `读取轨迹文件失败：${getErrorMessage(error)}`,
      };
    }
  });

  ipcMain.handle('gps:confirm-clear', async (_event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { confirmed: false };
    const total = Number(payload?.total) || 0;
    const diskCount = Number(payload?.diskCount) || 0;
    if (total === 0) return { confirmed: false };
    const detailLines = [];
    if (diskCount > 0) {
      detailLines.push(
        `其中 ${diskCount} 张照片包含已写入磁盘的 GPS 信息，将从原文件 EXIF 或伴生 .xmp 文件中永久移除经纬度与海拔。`
      );
      detailLines.push('此操作不可逆，无法通过撤销恢复。');
    } else {
      detailLines.push('选中的照片仅包含尚未写入文件的临时 GPS 坐标，清除后将直接从内存中移除，且不可撤销。');
    }
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '清除 GPS 坐标',
      message: `确定清除 ${total} 张照片的 GPS 坐标与海拔信息吗？`,
      detail: detailLines.join('\n'),
      buttons: ['取消', '确认清除'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: response === 1 };
  });

  ipcMain.handle('gps:clear-files', async (_event, payload) => {
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const results = [];
    const xmpBatchState = { autoReloadAll: false, canceled: false };
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (xmpBatchState.canceled) {
        results.push({ index: item?.index, ok: false, canceled: true, error: '已取消，未清除' });
        continue;
      }
      const filePath = typeof item?.filePath === 'string' ? item.filePath : '';
      const clearDisk = Boolean(item?.clearDisk && filePath);
      if (!clearDisk) {
        results.push({ index: item?.index, ok: true, kind: 'memory' });
        continue;
      }
      if (!isPathInsideCurrentFolder(filePath)) {
        results.push({ index: item?.index, ok: false, error: '文件路径不在当前打开的文件夹内或格式不支持' });
        continue;
      }
      const ext = path.extname(filePath).toLowerCase();
      const isSidecarRaw = SIDECAR_RAW_EXTENSIONS.has(ext);
      let xmpReloaded = false;
      try {
        if (isSidecarRaw) {
          const check = await verifyAndReloadExternalXmp(filePath, '清除 GPS', xmpBatchState);
          if (check.action === 'cancel') {
            results.push({ index: item?.index, ok: false, kind: 'xmp-sidecar', canceled: true, error: '检测到 XMP 被外部修改，已取消清除' });
            continue;
          }
          if (check.action === 'skip') {
            results.push({ index: item?.index, ok: false, kind: 'xmp-sidecar', skipped: true, error: `检测到${check.reason}，已跳过清除` });
            continue;
          }
          xmpReloaded = Boolean(check.reloaded);

          const sidecarPath = findSidecarPath(filePath);
          if (!sidecarPath) {
            if (item?.gpsSource === 'raw') {
              results.push({
                index: item?.index,
                ok: false,
                kind: 'raw-embedded',
                rawEmbedded: true,
                error: 'GPS 位于 RAW 原文件内部，为保护原片程序不会修改 RAW 文件',
              });
              continue;
            }
            results.push({ index: item?.index, ok: true, kind: 'memory', xmpReloaded });
            continue;
          }
          const backupRes = await withFileBackup(sidecarPath, async () => {
            const cleared = await runExifToolArgs(['-overwrite_original', '-gps:all=', sidecarPath]);
            if (cleared.code !== 0) {
              return { ok: false, error: cleared.error };
            }
            return { ok: true };
          });
          if (!backupRes || !backupRes.ok) {
            results.push({ index: item?.index, ok: false, kind: 'xmp-sidecar', error: backupRes?.error || '清除失败' });
            continue;
          }

          // 检测 RAW 原文件本体是否仍带有内嵌 GPS（即使用户此前看到的是 xmp 坐标，清除 xmp 后原片 GPS 仍会暴露）。
          let embeddedGps = null;
          try {
            const rawMetaList = await readExifBatchOnce([filePath]);
            embeddedGps = parseGps(Array.isArray(rawMetaList) ? rawMetaList[0] : null);
          } catch {
            embeddedGps = null;
          }

          // 无论 RAW 本体是否仍含 GPS，只要 .xmp 被改写，均必须同步刷新快照与 XMP 指纹，避免下次误报外部修改。
          if (folderSnapshot) {
            const itemKey = normalizePathKey(filePath);
            const snapEntry = folderSnapshot.images.find((entry) => normalizePathKey(entry.path) === itemKey);
            try {
              const stat = await fs.stat(filePath);
              const nextSize = stat.size;
              const nextModifiedAt = stat.mtime.toISOString();
              if (snapEntry) {
                const nextImage = {
                  ...snapEntry.result,
                  size: nextSize,
                  modifiedAt: nextModifiedAt,
                  gps: embeddedGps,
                  gpsSource: embeddedGps ? 'raw' : null,
                  hasGps: Boolean(embeddedGps),
                };
                snapEntry.result = nextImage;
                snapEntry.signature = buildImageSignature(nextImage);
                snapEntry.xmpSnapshot = await captureXmpSnapshotAsync(filePath);
              }
              updateCacheEntryMetadataAfterSave(filePath, nextSize, nextModifiedAt);
            } catch {
              // 忽略 stat 失败。
            }
          }

          if (embeddedGps || item?.gpsSource === 'raw') {
            results.push({
              index: item?.index,
              ok: false,
              kind: 'raw-embedded',
              rawEmbedded: true,
              xmpCleared: true,
              embeddedGps,
              xmpReloaded,
              error: '已清除伴生 .xmp 中的 GPS，但 RAW 原文件内部仍自带 GPS（程序不会修改 RAW 原文件）',
            });
            continue;
          }
          results.push({ index: item?.index, ok: true, kind: 'xmp-sidecar', xmpReloaded });
          continue;
        } else {
          const backupRes = await withFileBackup(filePath, async () => {
            const cleared = await runExifToolArgs(['-overwrite_original', '-gps:all=', filePath]);
            if (cleared.code !== 0) {
              return { ok: false, error: cleared.error };
            }
            return { ok: true };
          });
          if (!backupRes || !backupRes.ok) {
            results.push({ index: item?.index, ok: false, kind: 'original', error: backupRes?.error || '清除失败' });
            continue;
          }
        }
        // 更新快照与持久化缓存索引中的 size / mtime / XMP 快照，避免下次刷新或写入误判。
        if (folderSnapshot) {
          const itemKey = normalizePathKey(filePath);
          const snapEntry = folderSnapshot.images.find((entry) => normalizePathKey(entry.path) === itemKey);
          try {
            const stat = await fs.stat(filePath);
            const nextSize = stat.size;
            const nextModifiedAt = stat.mtime.toISOString();
            if (snapEntry) {
              const nextImage = {
                ...snapEntry.result,
                size: nextSize,
                modifiedAt: nextModifiedAt,
                gps: null,
                hasGps: false,
              };
              snapEntry.result = nextImage;
              snapEntry.signature = buildImageSignature(nextImage);
              if (isSidecarRaw) {
                snapEntry.xmpSnapshot = await captureXmpSnapshotAsync(filePath);
              }
            }
            updateCacheEntryMetadataAfterSave(filePath, nextSize, nextModifiedAt);
          } catch {
            // 忽略 stat 失败。
          }
        }
        results.push({ index: item?.index, ok: true, kind: isSidecarRaw ? 'xmp-sidecar' : 'original', xmpReloaded });
      } catch (error) {
        results.push({
          index: item?.index,
          ok: false,
          kind: isSidecarRaw ? 'xmp-sidecar' : 'original',
          ...describeExifToolError(error),
        });
      }
    }
    return { ok: true, results };
  });

  ipcMain.on('gps:set-dirty', (_event, dirty) => {
    gpsDirty = Boolean(dirty);
    syncSaveGpsMenu();
  });

  ipcMain.handle('gps:confirm-save', async (_event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { confirmed: false };
    const items = Array.isArray(payload?.items) ? payload.items : [];
    if (items.length === 0) return { confirmed: false };

    let regularCount = 0;
    let rawCount = 0;
    let missingCount = 0;
    for (const item of items) {
      const filePath = typeof item?.filePath === 'string' ? item.filePath : '';
      if (!filePath) {
        missingCount += 1;
        continue;
      }
      if (SIDECAR_RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase())) rawCount += 1;
      else regularCount += 1;
    }

    const detailLines = [];
    if (regularCount > 0) {
      detailLines.push(
        `· 常规格式与 DNG ${regularCount} 张：直接写入原文件，其他 EXIF 数据保持不变；原文件会被修改，无法自动恢复。`
      );
    }
    if (rawCount > 0) {
      detailLines.push(
        `· 专有 RAW ${rawCount} 张：写入或更新同目录同名 .xmp 伴生文件，不修改原文件。`
      );
    }
    if (missingCount > 0) {
      detailLines.push(`· 无磁盘文件 ${missingCount} 张（如演示数据）：没有可写入的文件，将标记为失败。`);
    }
    detailLines.push('', '保存过程中请勿关闭程序，结束后会显示详细结果。');

    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '确认保存 GPS',
      message: `确定将 ${items.length} 张照片的 GPS 坐标写入文件吗？`,
      detail: detailLines.join('\n'),
      buttons: ['取消', '确认写入'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: response === 1 };
  });

  ipcMain.handle('gps:save-files', async (event, payload) => {
    const items = Array.isArray(payload?.items) ? payload.items : [];
    if (items.length === 0) {
      return { ok: false, error: '没有需要保存的坐标赋值', results: [] };
    }
    if (gpsSaving) {
      return { ok: false, error: '正在保存 GPS，请稍候', results: [] };
    }

    gpsSaving = true;
    saveCancelled = false;
    syncSaveGpsMenu();
    const results = [];
    const makeResult = (item, result) => ({
      index: item?.index,
      latitude: Number(item?.latitude),
      longitude: Number(item?.longitude),
      altitude: item?.altitude === null || item?.altitude === undefined ? null : Number(item.altitude),
      ...result,
    });

    try {
      const xmpBatchState = { autoReloadAll: false, canceled: false };
      for (let i = 0; i < items.length; i += 1) {
        // 取消后不再调度新任务：剩余项标记为「已取消」，渲染层保留其临时坐标。
        if (saveCancelled || xmpBatchState.canceled) {
          for (let j = i; j < items.length; j += 1) {
            results.push(makeResult(items[j], { ok: false, error: '已取消，未写入', canceled: true }));
          }
          break;
        }

        const item = items[i];
        if (event.sender && !event.sender.isDestroyed()) {
          event.sender.send('gps:save-progress', {
            current: i + 1,
            total: items.length,
            fileName: String(item?.fileName || ''),
            index: item?.index,
            canceled: saveCancelled,
          });
        }
        const result = await saveItemGps(item, xmpBatchState);
        if (xmpBatchState.canceled) {
          saveCancelled = true;
        }
        if (result.ok && folderSnapshot && item?.filePath) {
          const itemKey = normalizePathKey(item.filePath);
          const snapEntry = folderSnapshot.images.find((entry) => normalizePathKey(entry.path) === itemKey);
          if (snapEntry) {
            try {
              const stat = await fs.stat(item.filePath);
              const nextSize = stat.size;
              const nextModifiedAt = stat.mtime.toISOString();
              const nextImage = {
                ...snapEntry.result,
                size: nextSize,
                modifiedAt: nextModifiedAt,
                gps: {
                  latitude: Number(item.latitude),
                  longitude: Number(item.longitude),
                  altitude: item.altitude === null || item.altitude === undefined ? null : Number(item.altitude),
                },
                hasGps: true,
              };
              snapEntry.result = nextImage;
              snapEntry.signature = buildImageSignature(nextImage);
              if (SIDECAR_RAW_EXTENSIONS.has(path.extname(item.filePath).toLowerCase())) {
                snapEntry.xmpSnapshot = await captureXmpSnapshotAsync(item.filePath);
              }
              updateCacheEntryMetadataAfterSave(item.filePath, nextSize, nextModifiedAt);
            } catch {
              // 忽略 stat 失败，下次刷新会重新读取。
            }
          }
        }
        results.push(makeResult(item, result));
      }
      return {
        ok: true,
        results,
        canceled: saveCancelled,
        timedOut: results.some((item) => item.timedOut === true),
      };
    } catch (error) {
      return {
        ok: false,
        error: `保存 GPS 时发生错误：${error instanceof Error ? error.message : String(error)}`,
        results,
        canceled: saveCancelled,
      };
    } finally {
      gpsSaving = false;
      saveCancelled = false;
      syncSaveGpsMenu();
    }
  });

  ipcMain.handle('gps:cancel-save', () => {
    if (!gpsSaving) return { ok: false, error: '当前没有正在进行的保存' };
    saveCancelled = true;
    killActiveExifTool();
    return { ok: true };
  });

  ipcMain.handle('gps:show-save-result', async (_event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const allowedTypes = new Set(['none', 'info', 'error', 'question', 'warning']);
    const type = allowedTypes.has(payload?.type) ? payload.type : 'info';
    await dialog.showMessageBox(mainWindow, {
      type,
      title: String(payload?.title || '保存 GPS'),
      message: String(payload?.message || ''),
      detail: String(payload?.detail || ''),
      buttons: ['确定'],
      defaultId: 0,
      noLink: true,
    });
    return { ok: true };
  });

  /* ------------------------------------------------------------------------
     资源管理器：磁盘分区 / 已连接网络资源枚举、子目录懒加载与按路径打开
     ------------------------------------------------------------------------ */

  const EXPLORER_NETWORK_TIMEOUT_MS = 3000;
  const SYSTEM_HIDDEN_ROOT_DIRS = new Set([
    '$recycle.bin',
    'system volume information',
    'config.msi',
    'recovery',
    'msocache',
    '$windows.~bt',
    '$windows.~ws',
  ]);
  const knownNetworkDriveLetters = new Set();

  function isNetworkTargetPath(targetPath) {
    if (typeof targetPath !== 'string') return false;
    const trimmed = targetPath.trim();
    if (/^\\\\/.test(trimmed)) return true;
    const m = /^([a-zA-Z]):/.exec(trimmed);
    if (m && knownNetworkDriveLetters.has(m[1].toUpperCase())) return true;
    return false;
  }

  function runPowerShellEncoded(scriptText, timeoutMs = EXPLORER_NETWORK_TIMEOUT_MS) {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') {
        resolve({ ok: false, timedOut: false, stdout: '', stderr: 'not win32' });
        return;
      }
      const wrapped =
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n' +
        '$OutputEncoding = [System.Text.Encoding]::UTF8\n' +
        scriptText;
      const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
      let settled = false;
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { windowsHide: true }
      );
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // 忽略终止异常。
        }
        resolve({ ok: false, timedOut: true, stdout, stderr: '访问超时' });
      }, timeoutMs);

      child.stdout?.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, timedOut: false, stdout, stderr: getErrorMessage(err) });
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: code === 0, timedOut: false, stdout, stderr });
      });
    });
  }

  async function listExplorerRootsWindows() {
    const ps = `
$drives = @()
$smbByLocal = @{}
$smbUncOnly = @()
try {
  $mappings = Get-SmbMapping -ErrorAction SilentlyContinue
  foreach ($m in $mappings) {
    $local = if ($m.LocalPath) { $m.LocalPath.Trim().TrimEnd('\\').ToUpper() } else { '' }
    $remote = if ($m.RemotePath) { $m.RemotePath.Trim() } else { '' }
    if ($local -and $remote) {
      $smbByLocal[$local] = $remote
    } elseif (-not $local -and $remote) {
      $smbUncOnly += [PSCustomObject]@{ name = $remote; path = $remote; kind = 'smb'; isNetwork = $true; remotePath = $remote }
    }
  }
} catch {}

foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
  $root = $d.Name
  $letter = $root.TrimEnd('\\').ToUpper()
  $type = [string]$d.DriveType
  if ($type -eq 'Network') {
    $remote = if ($smbByLocal.ContainsKey($letter)) { $smbByLocal[$letter] } else { '' }
    $label = if ($remote) { "$letter ($remote)" } else { "网络驱动器 ($letter)" }
    $drives += [PSCustomObject]@{ name = $label; path = $root; kind = 'network-drive'; isNetwork = $true; remotePath = $remote }
  } elseif ($type -eq 'Fixed' -or $type -eq 'Removable') {
    $vol = ''
    try {
      if ($d.IsReady) { $vol = [string]$d.VolumeLabel }
    } catch {}
    $prefix = if ($vol) { $vol } elseif ($type -eq 'Removable') { '可移动磁盘' } else { '本地磁盘' }
    $drives += [PSCustomObject]@{ name = "$prefix ($letter)"; path = $root; kind = 'drive'; isNetwork = $false; remotePath = '' }
  }
}

$all = @($drives) + @($smbUncOnly)
if ($all.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $all -Compress -Depth 3 }
`;
    const res = await runPowerShellEncoded(ps, 4000);
    if (res.ok && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout.trim());
        const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        knownNetworkDriveLetters.clear();
        for (const item of list) {
          if (item?.isNetwork && typeof item.path === 'string') {
            const m = /^([a-zA-Z]):/.exec(item.path);
            if (m) knownNetworkDriveLetters.add(m[1].toUpperCase());
          }
        }
        return list;
      } catch {
        // 解析失败时走兜底探测。
      }
    }

    // 兜底：快速探测本地盘符。
    const fallback = [];
    for (let code = 67; code <= 90; code += 1) {
      const letter = `${String.fromCharCode(code)}:`;
      const root = `${letter}\\`;
      try {
        await fs.access(root);
        fallback.push({ name: `磁盘 (${letter})`, path: root, kind: 'drive', isNetwork: false, remotePath: '' });
      } catch {
        // 忽略不存在的盘符。
      }
    }
    return fallback;
  }

  async function listSubdirsWithTimeout(dirPath, isNetwork) {
    const isDriveRoot = /^[a-zA-Z]:\\?$/.test(dirPath.trim());
    if (process.platform === 'win32' && (isNetwork || isNetworkTargetPath(dirPath))) {
      const escaped = dirPath.replace(/'/g, "''");
      const ps = `
$p = '${escaped}'
if (-not (Test-Path -LiteralPath $p -PathType Container)) {
  Write-Error '目录不存在或无法访问'
  exit 2
}
$items = @()
try {
  $dirs = [System.IO.Directory]::EnumerateDirectories($p)
  foreach ($full in $dirs) {
    $name = [System.IO.Path]::GetFileName($full)
    if ($name) { $items += [PSCustomObject]@{ name = $name; path = $full } }
  }
} catch {
  Write-Error $_.Exception.Message
  exit 3
}
if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $items -Compress -Depth 2 }
`;
      const res = await runPowerShellEncoded(ps, EXPLORER_NETWORK_TIMEOUT_MS);
      if (res.timedOut) {
        return {
          ok: false,
          timedOut: true,
          error: `访问网络路径超时（超过 ${Math.round(EXPLORER_NETWORK_TIMEOUT_MS / 1000)} 秒），请检查网络连接或共享状态。`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          timedOut: false,
          error: (res.stderr || '无法访问该网络目录').trim().slice(0, 200),
        };
      }
      try {
        const parsed = res.stdout.trim() ? JSON.parse(res.stdout.trim()) : [];
        const rawList = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        const entries = rawList
          .filter((item) => item && typeof item.name === 'string' && typeof item.path === 'string')
          .filter((item) => !isDriveRoot || !SYSTEM_HIDDEN_ROOT_DIRS.has(item.name.toLowerCase()))
          .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
        return { ok: true, entries };
      } catch (err) {
        return { ok: false, timedOut: false, error: `解析目录列表失败：${getErrorMessage(err)}` };
      }
    }

    try {
      const dirents = await fs.readdir(dirPath, { withFileTypes: true });
      const entries = dirents
        .filter((entry) => entry.isDirectory())
        .filter((entry) => !isDriveRoot || !SYSTEM_HIDDEN_ROOT_DIRS.has(entry.name.toLowerCase()))
        .map((entry) => ({
          name: entry.name,
          path: path.join(dirPath, entry.name),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
      return { ok: true, entries };
    } catch (error) {
      return {
        ok: false,
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async function probeNetworkDirAccess(dirPath) {
    const escaped = dirPath.replace(/'/g, "''");
    const ps = `
$p = '${escaped}'
if (Test-Path -LiteralPath $p -PathType Container) {
  [void][System.IO.Directory]::GetFileSystemEntries($p)
  'OK'
} else {
  exit 2
}
`;
    const res = await runPowerShellEncoded(ps, EXPLORER_NETWORK_TIMEOUT_MS);
    if (res.timedOut) {
      return {
        ok: false,
        timedOut: true,
        error: `访问网络文件夹超时（超过 ${Math.round(EXPLORER_NETWORK_TIMEOUT_MS / 1000)} 秒），请检查网络连接或共享状态。`,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        timedOut: false,
        error: '无法访问该网络文件夹，可能已断开连接或无访问权限。',
      };
    }
    return { ok: true };
  }

  ipcMain.handle('explorer:list-roots', async () => {
    try {
      if (process.platform === 'win32') {
        const roots = await listExplorerRootsWindows();
        return { ok: true, roots };
      }
      const home = os.homedir();
      return {
        ok: true,
        roots: [
          { name: '主目录', path: home, kind: 'drive', isNetwork: false, remotePath: '' },
          { name: '根目录 (/)', path: '/', kind: 'drive', isNetwork: false, remotePath: '' },
        ],
      };
    } catch (error) {
      return { ok: false, roots: [], error: getErrorMessage(error) };
    }
  });

  ipcMain.handle('explorer:list-subdirs', async (_event, payload) => {
    const dirPath = typeof payload?.dirPath === 'string' ? payload.dirPath.trim() : '';
    if (!dirPath) return { ok: false, entries: [], error: '目录路径为空' };
    return listSubdirsWithTimeout(dirPath, Boolean(payload?.isNetwork));
  });

  ipcMain.handle('explorer:show-alert', async (_event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    await dialog.showMessageBox(mainWindow, {
      type: payload?.type === 'error' ? 'error' : 'warning',
      title: String(payload?.title || '无法访问文件夹'),
      message: String(payload?.message || '访问文件夹失败'),
      detail: String(payload?.detail || ''),
      buttons: ['确定'],
      defaultId: 0,
      noLink: true,
    });
    return { ok: true };
  });

  /** 网络路径带超时的单层图片扫描，避免离线/慢速 SMB 共享阻塞主进程 libuv 线程池。 */
  async function scanNetworkImageFolderWithTimeout(folderPath, timeoutMs = 8000) {
    const escaped = folderPath.replace(/'/g, "''");
    const exts = Array.from(IMAGE_EXTENSIONS)
      .map((e) => `'${e}'`)
      .join(',');
    const ps = `
$p = '${escaped}'
$allowed = @(${exts})
if (-not (Test-Path -LiteralPath $p -PathType Container)) {
  Write-Error '目录不存在或无法访问'
  exit 2
}
$items = @()
try {
  $di = [System.IO.DirectoryInfo]::new($p)
  foreach ($f in $di.EnumerateFiles()) {
    $ext = $f.Extension.ToLowerInvariant()
    if ($allowed -contains $ext) {
      $items += [PSCustomObject]@{
        name = $f.Name
        path = $f.FullName
        size = [int64]$f.Length
        modifiedAt = $f.LastWriteTimeUtc.ToString('o')
        modifiedAtMs = [int64]([DateTimeOffset]$f.LastWriteTimeUtc).ToUnixTimeMilliseconds()
        createdAtMs = [int64]([DateTimeOffset]$f.CreationTimeUtc).ToUnixTimeMilliseconds()
      }
    }
  }
} catch {
  Write-Error $_.Exception.Message
  exit 3
}
if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $items -Compress -Depth 2 }
`;
    const res = await runPowerShellEncoded(ps, timeoutMs);
    if (res.timedOut) {
      const err = new Error(`扫描网络文件夹超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络连接或共享状态。`);
      err.timedOut = true;
      throw err;
    }
    if (!res.ok) {
      throw new Error((res.stderr || '无法读取该网络文件夹').trim().slice(0, 200));
    }
    const parsed = res.stdout.trim() ? JSON.parse(res.stdout.trim()) : [];
    const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    return list
      .filter((item) => item && typeof item.name === 'string' && typeof item.path === 'string')
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }))
      .map((item) => ({
        name: item.name,
        path: item.path,
        url: pathToFileURL(item.path).href,
        size: Number(item.size) || 0,
        modifiedAt: String(item.modifiedAt || ''),
        modifiedAtMs: Number(item.modifiedAtMs) || 0,
        createdAtMs: Number(item.createdAtMs) > 0 ? Number(item.createdAtMs) : Number(item.modifiedAtMs) || 0,
      }));
  }

  async function scanImageFolderSafe(folderPath, isNetworkHint = false) {
    if (process.platform === 'win32' && (isNetworkHint || isNetworkTargetPath(folderPath))) {
      return scanNetworkImageFolderWithTimeout(folderPath, 8000);
    }
    return scanImageFolder(folderPath);
  }

  ipcMain.handle('folder:open-path', async (event, payload) => {
    const folderPath = typeof payload?.folderPath === 'string' ? payload.folderPath.trim() : '';
    if (!folderPath) return { canceled: true, error: '文件夹路径无效' };

    const isNet = Boolean(payload?.isNetwork) || isNetworkTargetPath(folderPath);
    if (isNet && process.platform === 'win32') {
      const probe = await probeNetworkDirAccess(folderPath);
      if (!probe.ok) {
        return {
          canceled: true,
          timedOut: Boolean(probe.timedOut),
          error: probe.error,
        };
      }
    } else {
      try {
        const stat = await fs.stat(folderPath);
        if (!stat.isDirectory()) {
          return { canceled: true, error: '目标路径不是有效的文件夹' };
        }
      } catch (error) {
        return { canceled: true, error: `无法访问该文件夹：${getErrorMessage(error)}` };
      }
    }

    rememberDialogDir(folderPath);

    try {
      const scanned = await scanImageFolderSafe(folderPath, isNet);
      currentLoadSessionId += 1;
      folderLoading = false;
      const sessionId = ++currentLoadSessionId;
      folderLoading = scanned.length > 0;
      lastOpenedFolder = folderPath;
      currentFolderPath = scanned.length > 0 ? folderPath : '';
      settings.lastFolder = folderPath;
      persistSettings();
      folderSnapshot = scanned.length > 0 ? { path: normalizePathKey(folderPath), previewDir: '', images: [] } : null;
      syncFolderMenu();
      syncSaveGpsMenu();

      if (scanned.length === 0) {
        return {
          canceled: false,
          sessionId,
          folderPath,
          folderName: path.basename(folderPath) || folderPath,
          images: [],
          progressive: false,
        };
      }

      const placeholders = buildInitialPlaceholders(scanned);
      void populateFolderSession(sessionId, folderPath, scanned, event.sender);

      return {
        canceled: false,
        sessionId,
        folderPath,
        folderName: path.basename(folderPath) || folderPath,
        images: placeholders,
        progressive: true,
      };
    } catch (error) {
      return {
        canceled: true,
        timedOut: Boolean(error?.timedOut),
        error: `无法读取该文件夹：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  });
}

app.whenReady().then(() => {
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.futogeo.desktop');
  }

  loadSettings();
  applyProxySettings();
  registerIpcHandlers();
  buildApplicationMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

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

app.on('login', (event, _webContents, _request, authInfo, callback) => {
  const proxy = settings.general?.proxy;
  if (authInfo?.isProxy && proxy?.enabled && proxy.username) {
    event.preventDefault();
    callback(proxy.username, proxy.password || '');
  }
});

app.on('window-all-closed', () => {
  if (!isMac) {
    app.quit();
  }
});

app.on('will-quit', () => {
  flushSettings();
  enforceCacheLimitSync();
  saveCacheIndexSync();
  exifToolDaemon.stop();
});
