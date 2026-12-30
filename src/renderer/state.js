'use strict';

/* ==========================================================================
   FutoGeo · 渲染进程
   纯原生 JS，无框架依赖。初始使用演示数据，打开文件夹后展示本地图片。
   ========================================================================== */

const DEMO_ALBUM = '云栖湖 · 周末采风';

/** 无法提取预览图时使用的占位图。 */
const FALLBACK_PREVIEW =
  'data:image/svg+xml;charset=UTF-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420"><rect width="640" height="420" fill="#e4e9ee"/><g fill="none" stroke="#9aa8b6" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><rect x="222" y="140" width="196" height="140" rx="16"/><path d="M238 252l52-50 36 34 28-26 46 42"/><circle cx="380" cy="178" r="14"/></g><text x="320" y="330" text-anchor="middle" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="20" fill="#7b8a9a">无法生成预览</text></svg>'
  );

/** 胶片条高度（px）：默认 168，可上下拖动调整。 */
const FILMSTRIP_DEFAULT_HEIGHT = 168;
const FILMSTRIP_MIN_HEIGHT = 132;
const FILMSTRIP_MAX_HEIGHT = 560;
const FILMSTRIP_RESIZE_STEP = 12;

/** 左侧区域宽度占比：默认 30%，最大不超过整个水平宽度的 40%。 */
const LEFT_RATIO_DEFAULT = 0.3;
const LEFT_RATIO_MIN = 0.2;
const LEFT_RATIO_MAX = 0.4;
/** 左侧预览区高度占比：默认上下均分。 */
const PREVIEW_RATIO_DEFAULT = 0.5;
/** EXIF 表格项目名列宽默认比例（33%，可拖动范围 18%–65%）。 */
const EXIF_LABEL_RATIO_DEFAULT = 0.33;
const EXIF_LABEL_RATIO_MIN = 0.18;
const EXIF_LABEL_RATIO_MAX = 0.65;

/** 演示位置（抽象示意坐标，非真实地理数据）。 */
const LOCATIONS = {
  loc01: { name: '西岸杉林', x: 150, y: 360, latitude: 30.25124, longitude: 120.14986, altitude: 42.6 },
  loc02: { name: '松林小径', x: 330, y: 235, latitude: 30.2568, longitude: 120.15342, altitude: 58.4 },
  loc03: { name: '望山台', x: 500, y: 195, latitude: 30.2624, longitude: 120.1586, altitude: 86.2 },
  loc04: { name: '北岸码头', x: 610, y: 255, latitude: 30.2598, longitude: 120.1652, altitude: 31.8 },
  loc05: { name: '风车坡', x: 810, y: 245, latitude: 30.2606, longitude: 120.1748, altitude: 64.5 },
  loc06: { name: '芦苇湿地', x: 748, y: 395, latitude: 30.2509, longitude: 120.1724, altitude: 28.3 },
  loc07: { name: '灯塔岬', x: 880, y: 515, latitude: 30.2462, longitude: 120.1776, altitude: 18.7 },
  loc08: { name: '青石老街', x: 500, y: 608, latitude: 30.2438, longitude: 120.1583, altitude: 35.2 },
  loc09: { name: '湖心亭', x: 430, y: 398, latitude: 30.2508, longitude: 120.1556, altitude: 24.9 },
  loc10: { name: '东岸栈道', x: 700, y: 468, latitude: 30.2495, longitude: 120.1691, altitude: 26.4 },
};

/** 演示照片与 EXIF 假数据。 */
const MOCK_PHOTOS = [
  {
    title: '晨雾杉林',
    fileName: 'DSCF2416.JPG',
    src: 'assets/mock/01-cedar-mist.svg',
    locationId: 'loc01',
    takenAt: '2026-12-06 07:18:42',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/5.6',
    shutter: '1/250 s',
    iso: 'ISO 160',
    focal: '35 mm',
    dimensions: '6240 × 4160',
    fileSize: '24.8 MB',
  },
  {
    title: '松间光斑',
    fileName: 'DSCF2438.JPG',
    src: 'assets/mock/02-forest-path.svg',
    locationId: 'loc02',
    takenAt: '2026-12-06 08:06:15',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/4',
    shutter: '1/160 s',
    iso: 'ISO 200',
    focal: '35 mm',
    dimensions: '6240 × 4160',
    fileSize: '26.1 MB',
  },
  {
    title: '远山如黛',
    fileName: 'DSCF2462.JPG',
    src: 'assets/mock/03-mountain-view.svg',
    locationId: 'loc03',
    takenAt: '2026-12-06 09:12:03',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/8',
    shutter: '1/320 s',
    iso: 'ISO 160',
    focal: '23 mm',
    dimensions: '6240 × 4160',
    fileSize: '22.4 MB',
  },
  {
    title: '湖畔泊舟',
    fileName: 'DSCF2485.JPG',
    src: 'assets/mock/04-north-pier.svg',
    locationId: 'loc04',
    takenAt: '2026-12-06 10:04:37',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/5.6',
    shutter: '1/500 s',
    iso: 'ISO 160',
    focal: '35 mm',
    dimensions: '6240 × 4160',
    fileSize: '25.6 MB',
  },
  {
    title: '风与草坡',
    fileName: 'DSCF2511.JPG',
    src: 'assets/mock/05-windmill-hill.svg',
    locationId: 'loc05',
    takenAt: '2026-12-06 11:20:09',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/4',
    shutter: '1/1000 s',
    iso: 'ISO 125',
    focal: '50 mm',
    dimensions: '6240 × 4160',
    fileSize: '23.9 MB',
  },
  {
    title: '芦苇摇金',
    fileName: 'DSCF2568.JPG',
    src: 'assets/mock/06-reed-wetland.svg',
    locationId: 'loc06',
    takenAt: '2026-12-06 15:40:26',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/4',
    shutter: '1/640 s',
    iso: 'ISO 160',
    focal: '55 mm',
    dimensions: '6240 × 4160',
    fileSize: '27.3 MB',
  },
  {
    title: '岬角灯塔',
    fileName: 'DSCF2604.JPG',
    src: 'assets/mock/07-lighthouse-cape.svg',
    locationId: 'loc07',
    takenAt: '2026-12-06 17:26:51',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/8',
    shutter: '1/250 s',
    iso: 'ISO 160',
    focal: '35 mm',
    dimensions: '6240 × 4160',
    fileSize: '21.7 MB',
  },
  {
    title: '老街暮色',
    fileName: 'DSCF2622.JPG',
    src: 'assets/mock/08-old-street.svg',
    locationId: 'loc08',
    takenAt: '2026-12-06 18:10:18',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/2.8',
    shutter: '1/60 s',
    iso: 'ISO 800',
    focal: '23 mm',
    dimensions: '6240 × 4160',
    fileSize: '28.5 MB',
  },
  {
    title: '湖心晚照',
    fileName: 'DSCF2612.JPG',
    src: 'assets/mock/09-lake-pavilion.svg',
    locationId: 'loc09',
    takenAt: '2026-12-06 17:48:05',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/5.6',
    shutter: '1/200 s',
    iso: 'ISO 200',
    focal: '50 mm',
    dimensions: '6240 × 4160',
    fileSize: '23.1 MB',
  },
  {
    title: '归途栈道',
    fileName: 'DSCF2640.JPG',
    src: 'assets/mock/10-boardwalk-dusk.svg',
    locationId: 'loc10',
    takenAt: '2026-12-06 18:32:44',
    camera: 'FUJIFILM X-T5',
    lens: 'XF 16-55mm F2.8 R LM WR',
    aperture: 'f/4',
    shutter: '1/30 s',
    iso: 'ISO 1000',
    focal: '35 mm',
    dimensions: '6240 × 4160',
    fileSize: '29.2 MB',
  },
];

/** 示例路线经过的位置顺序（按湖岸环线排列）。 */

const EXIF_LABELS = [
  '文件名',
  '拍摄时间',
  '相机型号',
  '镜头',
  '光圈',
  '快门速度',
  'ISO',
  '焦距',
  '尺寸与大小',
  '经纬度',
  '海拔',
];

const TOAST_ICON = {
  success: '#i-check',
  info: '#i-info',
  warning: '#i-alert',
  error: '#i-alert',
};

const api = window.futoGeo;

const state = {
  mode: 'demo',
  albumName: DEMO_ALBUM,
  photos: [],
  selectedIndex: 0,
  /** 当前多选集合（至少包含主选中的 selectedIndex）。 */
  selectedIndices: new Set([0]),
  /** Shift 连选的起点索引。 */
  selectionAnchor: 0,
  filmstripHeight: FILMSTRIP_DEFAULT_HEIGHT,
  leftRatio: LEFT_RATIO_DEFAULT,
  previewRatio: PREVIEW_RATIO_DEFAULT,
  /** 视图菜单「锁定窗口比例」：锁定后禁止拖动调整各区域大小。 */
  layoutLocked: false,
};

const busy = { open: false, save: false };
const els = {};
/** 布局比例持久化：初始化完成后才允许写回主进程，避免启动时覆盖已保存的值。 */
let layoutStateReady = false;
let layoutSaveTimer = 0;
let suppressLayoutPersist = false;

function scheduleSaveLayoutState() {
  if (!layoutStateReady || suppressLayoutPersist || !api?.saveLayoutState) return;
  if (layoutSaveTimer) window.clearTimeout(layoutSaveTimer);
  layoutSaveTimer = window.setTimeout(() => {
    layoutSaveTimer = 0;
    api
      .saveLayoutState({
        leftRatio: state.leftRatio,
        previewRatio: state.previewRatio,
        filmstripHeight: state.filmstripHeight,
        exifLabelRatio: state.exifLabelRatio,
      })
      .catch(() => {});
  }, 260);
}

function flushLayoutState() {
  if (layoutSaveTimer) {
    window.clearTimeout(layoutSaveTimer);
    layoutSaveTimer = 0;
  }
  if (!layoutStateReady || !api?.saveLayoutState) return;
  api
    .saveLayoutState({
      leftRatio: state.leftRatio,
      previewRatio: state.previewRatio,
      filmstripHeight: state.filmstripHeight,
      exifLabelRatio: state.exifLabelRatio,
    })
    .catch(() => {});
}

/* --------------------------------------------------------------------------
   工具函数
   -------------------------------------------------------------------------- */

function getDemoPhotos() {
  return MOCK_PHOTOS.map((photo, index) => {
    const location = LOCATIONS[photo.locationId] || null;
    const gps = location
      ? { latitude: location.latitude, longitude: location.longitude, altitude: location.altitude }
      : null;
    return {
      ...photo,
      id: `demo-${index + 1}`,
      isLocal: false,
      filePath: null,
      location,
      gps,
      /** 通过地图右键临时赋予的 GPS（仅保存在内存中，不写入照片）。 */
      tempGps: null,
      hasGps: Boolean(gps),
    };
  });
}

/** 判断 GPS 对象是否可用。 */
function hasValidGps(gps) {
  return Boolean(gps && Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude));
}

/** 照片自身（EXIF / 演示数据）记录的原始 GPS，不受临时赋值影响。 */
function getBasePhotoGps(photo) {
  if (!photo) return null;
  if (hasValidGps(photo.gps)) return photo.gps;
  if (photo.location) {
    return {
      latitude: photo.location.latitude,
      longitude: photo.location.longitude,
      altitude: photo.location.altitude,
    };
  }
  return null;
}

/**
 * 统一读取照片当前生效的 GPS 数据。
 * 临时赋值优先于原始坐标；isTemp 表示当前显示的是临时坐标，isOverride 表示覆盖了原有坐标。
 */
function getPhotoGpsState(photo) {
  const temp = hasValidGps(photo?.tempGps) ? photo.tempGps : null;
  const base = getBasePhotoGps(photo);
  return {
    gps: temp || base,
    base,
    isTemp: Boolean(temp),
    isOverride: Boolean(temp && base),
  };
}

function getPhotoGps(photo) {
  return getPhotoGpsState(photo).gps;
}

/** 根据 GPS 状态返回地图 Marker 的样式变体。 */
function getMarkerVariant(gpsState) {
  if (!gpsState?.isTemp) return 'normal';
  return gpsState.isOverride ? 'override' : 'temp';
}

function cloneSettings(value) {
  return JSON.parse(JSON.stringify(value));
}

function formatIndex(index) {
  return String(index + 1).padStart(2, '0');
}

function formatCoord(value, positive, negative) {
  return `${Math.abs(value).toFixed(5)}° ${value >= 0 ? positive : negative}`;
}

function stripExtension(name) {
  return String(name).replace(/\.[^.\\/]+$/, '') || String(name);
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const size = value / 1024 ** exponent;
  return `${size.toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}:${pad(date.getSeconds())}`;
}

function getErrorMessage(error) {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
}

function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/* --------------------------------------------------------------------------
   Toast 提示
   -------------------------------------------------------------------------- */

function showToast(message, type = 'info', duration = 2800) {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const icon = document.createElement('span');
  icon.className = 'toast-icon';
  icon.innerHTML = `<svg class="icon"><use href="${TOAST_ICON[type] || TOAST_ICON.info}"/></svg>`;

  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = message;

  toast.append(icon, text);
  els.toastRegion.append(toast);

  while (els.toastRegion.children.length > 3) {
    els.toastRegion.firstElementChild?.remove();
  }

  const remove = () => {
    if (!toast.isConnected) return;
    toast.classList.add('is-leaving');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
    window.setTimeout(() => toast.remove(), 400);
  };

  window.setTimeout(remove, duration);
}

/* --------------------------------------------------------------------------
   元素引用
   -------------------------------------------------------------------------- */

function cacheElements() {
  const ids = [
    'albumName',
    'mapChip',
    'openFolderBtn',
    'saveGpsBtn',
    'workspace',
    'leftColumn',
    'previewPanel',
    'previewPanelPlaceholder',
    'previewBackdrop',
    'previewExpandBtn',
    'previewExpandIcon',
    'previewExpandText',
    'exifPanel',
    'leftWidthResizer',
    'leftHeightResizer',
    'previewCounter',
    'previewStage',
    'previewImage',
    'previewEmpty',
    'exifEmpty',
    'filmstripEmpty',
    'previewPrevBtn',
    'previewNextBtn',
    'previewIndex',
    'previewTitle',
    'previewCaption',
    'previewLocation',
    'exifTabExif',
    'exifTabExplorer',
    'explorerRefreshRootsBtn',
    'exifBody',
    'exifColResizer',
    'exifColLabel',
    'exifColValue',
    'exifTableBody',
    'explorerBody',
    'explorerTree',
    'explorerContextMenu',
    'explorerCtxOpen',
    'explorerCtxRefresh',
    'stripSortControls',
    'stripSortBy',
    'stripSortOrderBtn',
    'stripSortArrow',
    'stripSortOrderText',
    'mapCoordChip',
    'mapHeaderCoords',
    'searchCoordChip',
    'searchCoordFocus',
    'searchCoordClose',
    'searchHeaderCoords',
    'trackPreviewBar',
    'trackPreviewStatus',
    'trackPreviewBackBtn',
    'trackPreviewApplyBtn',
    'mapSearchBox',
    'mapSearchEngine',
    'mapSearchInput',
    'mapSearchBtn',
    'mapSearchDropdown',
    'mapViewport',
    'leafletMap',
    'mapProviderSelect',
    'mapLockZoomCheck',
    'mapLockProviderCheck',
    'layerStreetBtn',
    'layerSatelliteBtn',
    'mapSpotKicker',
    'mapSpotTitle',
    'mapSpotCoords',
    'mapSpotlight',
    'mapContextMenu',
    'mapContextAssign',
    'mapContextMeta',
    'copiedGpsBanner',
    'copiedGpsText',
    'copiedGpsClose',
    'filmstripContextMenu',
    'filmCtxCopyGps',
    'filmCtxPasteGps',
    'filmCtxPasteMeta',
    'filmCtxCancelCopyGps',
    'filmCtxSep',
    'filmCtxInputGps',
    'filmCtxImportTrack',
    'filmCtxConvertGcjToWgs',
    'filmCtxReloadGps',
    'filmCtxClearGps',
    'trackMatchOverlay',
    'trackMatchSubtitle',
    'trackMatchClose',
    'trackPhotoTzSelect',
    'trackClockShiftMin',
    'trackClockShiftSec',
    'trackClockShiftReset',
    'trackFileTzSelect',
    'trackMatchSummary',
    'trackTimelineWrap',
    'trackTimelineBody',
    'trackMatchCancel',
    'trackMatchMapPreviewBtn',
    'trackMatchApply',
    'trackThumbTooltip',
    'trackThumbTooltipImg',
    'trackThumbTooltipName',
    'filmstripHoverTip',
    'gpsInputOverlay',
    'gpsInputSubtitle',
    'gpsInputClose',
    'gpsInputLat',
    'gpsInputLng',
    'gpsInputAlt',
    'gpsInputError',
    'gpsInputCancel',
    'gpsInputConfirm',
    'mapChipText',
    'mapAttribution',
    'zoomReadout',
    'zoomInBtn',
    'zoomOutBtn',
    'zoomResetBtn',
    'filmCount',
    'filmstrip',
    'filmstripResizer',
    'stripPrevBtn',
    'stripNextBtn',
    'stripLoadStatus',
    'stripCancelLoadBtn',
    'stripFailWrap',
    'stripFailBadge',
    'stripFailText',
    'stripFailPopover',
    'stripFailPopoverTitle',
    'stripFailClose',
    'stripFailList',
    'stripHintText',
    'stripExpandBtn',
    'stripExpandIcon',
    'filmstripBackdrop',
    'filmstripTrack',
    'saveProgress',
    'saveProgressText',
    'saveProgressBar',
    'saveProgressCancel',
    'loadingOverlay',
    'loadingTitle',
    'loadingSub',
    'settingsOverlay',
    'settingsClose',
    'settingsTabGeneral',
    'settingsTabMap',
    'settingsPaneGeneral',
    'settingsPaneMap',
    'settingsCancel',
    'settingsSave',
    'settingsResetTab',
    'settingsHint',
    'settingsCrsBadge',
    'configPathNote',
    'exifToolStatus',
    'exifToolDownloadLink',
    'setCustomFolderPath',
    'chooseFolderBtn',
    'setCacheDir',
    'setCacheLimitMb',
    'setProxyEnabled',
    'setProxyUrl',
    'setProxyUser',
    'setProxyPass',
    'chooseCacheDirBtn',
    'clearCacheBtn',
    'cacheStatus',
    'setDefaultProvider',
    'setDefaultLayer',
    'setDefaultSearchEngine',
    'setPreferLocalGazetteer',
    'setReverseGeoEnabled',
    'setReverseGeoUseLocal',
    'setReverseGeoLang',
    'setReverseGeoUseTiandituNonZh',
    'reverseGeoSubFields',
    'reverseGeoTiandituNonZhRow',
    'setStartupScale',
    'setAutoSwitchRegion',
    'setDomesticProvider',
    'setOverseasProvider',
    'setAutoGcj',
    'setEnableEsri',
    'setEnableOsm',
    'setEnableAmap',
    'setEnableTencent',
    'tiandituCard',
    'setTiandituEnabled',
    'setTiandituToken',
    'testTiandituBtn',
    'tiandituTestStatus',
    'mapboxCard',
    'setMapboxEnabled',
    'setMapboxToken',
    'setMapboxStyle',
    'customXyzCard',
    'setCustomEnabled',
    'setCustomName',
    'setCustomUrl',
    'setCustomCrs',
    'setElevationAuto',
    'setElevationSource',
    'setElevationTimeout',
    'toastRegion',
  ];

  ids.forEach((id) => {
    els[id] = document.getElementById(id);
  });
}
