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
    'dataBadge',
    'dataBadgeText',
    'openFolderBtn',
    'saveGpsBtn',
    'workspace',
    'leftColumn',
    'previewPanel',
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
    'mapSearchBox',
    'mapSearchEngine',
    'mapSearchInput',
    'mapSearchBtn',
    'mapSearchDropdown',
    'mapViewport',
    'leafletMap',
    'mapProviderSelect',
    'mapLockZoomCheck',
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
    'filmstripContextMenu',
    'filmCtxCopyGps',
    'filmCtxPasteGps',
    'filmCtxPasteMeta',
    'filmCtxCancelCopyGps',
    'filmCtxSep',
    'filmCtxInputGps',
    'filmCtxImportTrack',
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
    'trackMatchApply',
    'trackThumbTooltip',
    'trackThumbTooltipImg',
    'trackThumbTooltipName',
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
    'stripFailWrap',
    'stripFailBadge',
    'stripFailText',
    'stripFailPopover',
    'stripFailPopoverTitle',
    'stripFailClose',
    'stripFailList',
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

/* --------------------------------------------------------------------------
   胶片条
   -------------------------------------------------------------------------- */

function buildFilmstrip() {
  els.filmstripTrack.replaceChildren();

  state.photos.forEach((photo, index) => {
    const loc = photo.location;
    const gps = getPhotoGps(photo);
    const thumbSrc = photo.thumbnailSrc || photo.src || (photo.loadStatus === 'loading' ? '' : FALLBACK_PREVIEW);
    const button = document.createElement('button');
    button.type = 'button';
    const loadingCls = photo.loadStatus === 'loading' ? ` is-loading${photo.thumbnailSrc ? ' has-cached-thumb' : ''}` : '';
    button.className = `thumb${photo.isLocal ? ' is-local' : ''}${loadingCls}`;
    button.dataset.index = String(index);
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');
    const placeLabel = loc ? `，${loc.name}` : gps ? '，含 GPS 信息' : '';
    button.setAttribute('aria-label', `第 ${index + 1} 张：${photo.title}${placeLabel}`);

    const image = document.createElement('img');
    if (thumbSrc) image.src = thumbSrc;
    image.alt = '';
    // 大文件夹下启用懒加载，避免一次性解码全部缩略图造成内存与主线程压力。
    image.loading = 'lazy';
    image.decoding = 'async';
    image.draggable = false;

    const indexBadge = document.createElement('span');
    indexBadge.className = 'thumb-index';
    indexBadge.textContent = formatIndex(index);

    const check = document.createElement('span');
    check.className = 'thumb-check';
    check.innerHTML = '<svg class="icon"><use href="#i-check"/></svg>';

    const caption = document.createElement('span');
    caption.className = 'thumb-caption';

    const name = document.createElement('span');
    name.className = 'thumb-name';
    name.textContent = photo.title;

    caption.append(name);

    button.append(image, indexBadge, check, caption);

    // 根据 GPS 状态在占位空间右下角显示地理信息小图标（普通 / 临时 / 覆盖原坐标）。
    syncThumbPin(button, photo);
    button.addEventListener('click', (event) => {
      const currentIdx = Number(button.dataset.index);
      if (Number.isInteger(currentIdx)) handleThumbClick(currentIdx, event);
    });

    els.filmstripTrack.append(button);
  });

  updateFilmCount();
  updateStripButtons();
}

/** 同步单张缩略图右下角的地理信息小图标与悬浮提示。 */
function syncThumbPin(button, photo) {
  if (!button || !photo) return;
  const gpsState = getPhotoGpsState(photo);
  const existing = button.querySelector('.thumb-pin');

  if (!gpsState.gps) {
    existing?.remove();
  } else {
    let pin = existing;
    if (!pin) {
      pin = document.createElement('span');
      pin.innerHTML = '<span class="thumb-pin-body"><span class="thumb-pin-dot"></span></span>';
      button.append(pin);
    }
    if (!gpsState.isTemp) {
      const isRawEmbedded = photo.gpsSource === 'raw';
      pin.className = 'thumb-pin';
      pin.title = isRawEmbedded
        ? '含 RAW 原文件自带 GPS（仅读取，不修改原文件）'
        : photo.gpsSource === 'xmp'
          ? '含伴生 .xmp GPS 信息'
          : '含 GPS 地理信息';
      const rawBadge = pin.querySelector('.thumb-pin-raw');
      if (isRawEmbedded && !rawBadge) {
        const badge = document.createElement('span');
        badge.className = 'thumb-pin-raw';
        badge.textContent = 'RAW';
        pin.prepend(badge);
      } else if (!isRawEmbedded && rawBadge) {
        rawBadge.remove();
      }
    } else if (gpsState.isOverride) {
      pin.querySelector('.thumb-pin-raw')?.remove();
      pin.className = 'thumb-pin is-temp is-override';
      pin.title = '临时 GPS：覆盖原有坐标（未写入照片）';
    } else {
      pin.querySelector('.thumb-pin-raw')?.remove();
      pin.className = 'thumb-pin is-temp';
      pin.title = '临时 GPS：尚未写入照片';
    }
  }

  button.classList.toggle('has-temp-gps', gpsState.isTemp);
  button.classList.toggle('has-temp-override', gpsState.isTemp && gpsState.isOverride);

  const baseTitle = photo.fileName || photo.title;
  if (!gpsState.gps) {
    button.title = baseTitle;
  } else if (!gpsState.isTemp) {
    button.title = `${baseTitle} · 含 GPS`;
  } else if (gpsState.isOverride) {
    button.title = `${baseTitle} · 临时 GPS（覆盖原坐标）`;
  } else {
    button.title = `${baseTitle} · 临时 GPS（待保存）`;
  }
}

/** 刷新胶片条中所有缩略图的地理信息图标（临时赋值、撤销 / 重做后调用）。 */
function refreshAllThumbPins() {
  Array.from(els.filmstripTrack.children).forEach((button, index) => {
    const photo = state.photos[index];
    if (photo) syncThumbPin(button, photo);
  });
}

function updateFilmCount() {
  const total = state.photos.length;
  const selectedCount = state.selectedIndices.size;
  els.filmCount.textContent = selectedCount > 1 ? `${total} 张 · 已选 ${selectedCount}` : `${total} 张`;
}

/* --------------------------------------------------------------------------
   胶片条排序（偏好持久化；渐进加载期间保持文件名序，载入完成后按规则排序）
   -------------------------------------------------------------------------- */

const filmstripSort = {
  sortBy: 'takenAt', // 'takenAt' | 'name' | 'hasGps'
  sortOrder: 'asc',  // 'asc' | 'desc'
};

function compareFileNameNatural(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'zh-Hans-CN', {
    numeric: true,
    sensitivity: 'base',
  });
}

function getPhotoTakenTimeMs(photo) {
  if (Number.isFinite(photo?.takenAtMs)) return photo.takenAtMs;
  if (Number.isFinite(photo?.fileTimeMs)) return photo.fileTimeMs;
  return 0;
}

function comparePhotosBySort(a, b, sortBy = filmstripSort.sortBy, sortOrder = filmstripSort.sortOrder) {
  const dir = sortOrder === 'desc' ? -1 : 1;
  let diff = 0;
  if (sortBy === 'name') {
    diff = compareFileNameNatural(a?.fileName || a?.title, b?.fileName || b?.title);
  } else if (sortBy === 'hasGps') {
    const aHas = getPhotoGps(a) ? 1 : 0;
    const bHas = getPhotoGps(b) ? 1 : 0;
    diff = aHas - bHas;
    if (diff === 0) {
      // 同为有/无 GPS 时，次级按生成时间升序 → 文件名自然升序，保证顺序稳定。
      const timeDiff = getPhotoTakenTimeMs(a) - getPhotoTakenTimeMs(b);
      if (timeDiff !== 0) return timeDiff;
      return compareFileNameNatural(a?.fileName || a?.title, b?.fileName || b?.title);
    }
  } else {
    diff = getPhotoTakenTimeMs(a) - getPhotoTakenTimeMs(b);
    if (diff === 0) {
      return compareFileNameNatural(a?.fileName || a?.title, b?.fileName || b?.title);
    }
  }
  if (diff !== 0) return diff * dir;
  return compareFileNameNatural(a?.fileName || a?.title, b?.fileName || b?.title);
}

function syncFilmstripSortUI() {
  if (els.stripSortBy) {
    els.stripSortBy.value = filmstripSort.sortBy;
    els.stripSortBy.disabled = busy.save;
  }
  if (els.stripSortOrderBtn) {
    const isDesc = filmstripSort.sortOrder === 'desc';
    els.stripSortOrderBtn.dataset.order = filmstripSort.sortOrder;
    els.stripSortOrderBtn.disabled = busy.save;
    els.stripSortOrderBtn.title = isDesc ? '当前降序，点击切换为升序' : '当前升序，点击切换为降序';
    if (els.stripSortArrow) els.stripSortArrow.textContent = isDesc ? '↓' : '↑';
    if (els.stripSortOrderText) els.stripSortOrderText.textContent = isDesc ? '降序' : '升序';
  }
}

function sortPhotosInPlace({ scrollSelected = true } = {}) {
  if (state.photos.length <= 1) return;

  const keyOf = (photo, idx) =>
    photo?.filePath ? normalizeClientPathKey(photo.filePath) : `__id__:${photo?.id || idx}`;

  const oldPathByIndex = state.photos.map((photo, idx) => keyOf(photo, idx));
  const oldPrimaryKey = oldPathByIndex[state.selectedIndex] || '';
  const oldAnchorKey = oldPathByIndex[state.selectionAnchor] || '';
  const oldSelectedKeys = new Set(
    Array.from(state.selectedIndices)
      .map((i) => oldPathByIndex[i])
      .filter(Boolean)
  );

  const existingChildren = Array.from(els.filmstripTrack?.children || []);
  const domByKey = new Map();
  if (existingChildren.length === state.photos.length) {
    existingChildren.forEach((btn, idx) => {
      domByKey.set(oldPathByIndex[idx], btn);
    });
  }

  state.photos.sort((a, b) => comparePhotosBySort(a, b, filmstripSort.sortBy, filmstripSort.sortOrder));

  const newIndexByKey = new Map(state.photos.map((photo, idx) => [keyOf(photo, idx), idx]));
  const remapHistory = (stack) =>
    stack
      .map((entry) => ({
        ...entry,
        items: entry.items
          .map((item) => {
            const key = oldPathByIndex[item.index];
            const nextIdx = key ? newIndexByKey.get(key) : undefined;
            return nextIdx === undefined ? null : { ...item, index: nextIdx };
          })
          .filter(Boolean),
      }))
      .filter((entry) => entry.items.length > 0);
  history.undoStack = remapHistory(history.undoStack);
  history.redoStack = remapHistory(history.redoStack);

  const nextSelected = new Set();
  oldSelectedKeys.forEach((key) => {
    const ni = newIndexByKey.get(key);
    if (ni !== undefined) nextSelected.add(ni);
  });
  let nextPrimary = newIndexByKey.get(oldPrimaryKey);
  if (nextPrimary === undefined) nextPrimary = 0;
  if (nextSelected.size === 0) nextSelected.add(nextPrimary);

  state.selectedIndices = nextSelected;
  state.selectedIndex = nextPrimary;
  state.selectionAnchor = newIndexByKey.get(oldAnchorKey) ?? nextPrimary;

  if (domByKey.size === state.photos.length && els.filmstripTrack) {
    const fragment = document.createDocumentFragment();
    state.photos.forEach((photo, idx) => {
      const btn = domByKey.get(keyOf(photo, idx));
      if (!btn) return;
      btn.dataset.index = String(idx);
      const badge = btn.querySelector('.thumb-index');
      if (badge) badge.textContent = formatIndex(idx);
      const loc = photo.location;
      const gps = getPhotoGps(photo);
      const placeLabel = loc ? `，${loc.name}` : gps ? '，含 GPS 信息' : '';
      btn.setAttribute('aria-label', `第 ${idx + 1} 张：${photo.title}${placeLabel}`);
      fragment.append(btn);
    });
    els.filmstripTrack.replaceChildren(fragment);
  } else {
    buildFilmstrip();
  }

  updateSelection({ animatePreview: false, scrollThumb: scrollSelected, focusMap: false });
  updateStripButtons();
}

function applyFilmstripSortChange(nextSortBy, nextSortOrder) {
  if (busy.save) return;
  const sortBy = ['takenAt', 'name', 'hasGps'].includes(nextSortBy) ? nextSortBy : filmstripSort.sortBy;
  const sortOrder = nextSortOrder === 'desc' ? 'desc' : 'asc';
  filmstripSort.sortBy = sortBy;
  filmstripSort.sortOrder = sortOrder;
  syncFilmstripSortUI();
  api?.saveFilmstripSort?.({ sortBy, sortOrder }).catch(() => {});

  if (folderProgressiveLoading) {
    showToast('已更新排序规则，照片载入完成后将自动排序', 'info', 2400);
    return;
  }
  if (state.photos.length > 1) {
    sortPhotosInPlace({ scrollSelected: true });
  }
}

/* --------------------------------------------------------------------------
   胶片条高度拖动调整
   占位空间使用 CSS aspect-ratio: 5 / 4 且高度 100%，随胶片条高度自动缩放。
   -------------------------------------------------------------------------- */

function getFilmstripMaxHeight() {
  return Math.max(FILMSTRIP_MIN_HEIGHT, Math.min(FILMSTRIP_MAX_HEIGHT, window.innerHeight - 280));
}

function applyFilmstripHeight(height) {
  const max = getFilmstripMaxHeight();
  const clamped = Math.round(Math.min(max, Math.max(FILMSTRIP_MIN_HEIGHT, height)));
  state.filmstripHeight = clamped;
  document.documentElement.style.setProperty('--filmstrip-height', `${clamped}px`);
  els.filmstripResizer.setAttribute('aria-valuenow', String(clamped));
  els.filmstripResizer.setAttribute('aria-valuemax', String(max));
  window.requestAnimationFrame(updateStripButtons);
  scheduleSaveLayoutState();
}

function startFilmstripResize(event) {
  if (state.layoutLocked) return;
  if (event.button !== 0 && event.pointerType !== 'touch') return;
  event.preventDefault();

  const startY = event.clientY;
  const startHeight = els.filmstrip.getBoundingClientRect().height;
  const resizer = els.filmstripResizer;

  document.body.classList.add('is-resizing-filmstrip');
  resizer.classList.add('is-dragging');

  try {
    resizer.setPointerCapture(event.pointerId);
  } catch {
    // 忽略不支持指针捕获的环境。
  }

  const handleMove = (moveEvent) => {
    if (state.layoutLocked) return;
    // 向上拖动（clientY 变小）增加高度，向下拖动减小高度。
    applyFilmstripHeight(startHeight + (startY - moveEvent.clientY));
  };

  const handleEnd = (endEvent) => {
    document.body.classList.remove('is-resizing-filmstrip');
    resizer.classList.remove('is-dragging');
    window.removeEventListener('pointermove', handleMove);
    window.removeEventListener('pointerup', handleEnd);
    window.removeEventListener('pointercancel', handleEnd);
    flushLayoutState();
    try {
      if (endEvent && resizer.hasPointerCapture(endEvent.pointerId)) {
        resizer.releasePointerCapture(endEvent.pointerId);
      }
    } catch {
      // 忽略释放捕获失败。
    }
  };

  window.addEventListener('pointermove', handleMove);
  window.addEventListener('pointerup', handleEnd);
  window.addEventListener('pointercancel', handleEnd);
}

/* --------------------------------------------------------------------------
   主体分隔条：左侧区域宽度 / 图片预览与 EXIF 区域高度
   -------------------------------------------------------------------------- */

function getWorkspaceMetrics() {
  const rect = els.workspace.getBoundingClientRect();
  const style = getComputedStyle(els.workspace);
  const paddingX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const contentWidth = Math.max(0, rect.width - paddingX);
  const splitter = els.leftWidthResizer.getBoundingClientRect().width || 12;
  const available = Math.max(0, contentWidth - splitter);
  return { contentWidth, available };
}

function getLeftColumnMetrics() {
  const rect = els.leftColumn.getBoundingClientRect();
  const splitter = els.leftHeightResizer.getBoundingClientRect().height || 12;
  return { available: Math.max(0, rect.height - splitter) };
}

function getLeftWidthBounds(contentWidth) {
  const maxPx = contentWidth * LEFT_RATIO_MAX;
  const minPx = Math.min(Math.max(260, contentWidth * LEFT_RATIO_MIN), maxPx);
  return { minPx, maxPx };
}

function applyLeftRatio(ratio) {
  const { contentWidth, available } = getWorkspaceMetrics();
  if (contentWidth <= 0 || available <= 0) return;

  const { minPx, maxPx } = getLeftWidthBounds(contentWidth);
  const clampedPx = Math.min(maxPx, Math.max(minPx, available * ratio));
  const clampedRatio = clampedPx / available;

  state.leftRatio = clampedRatio;
  els.workspace.style.setProperty('--left-fr', `${clampedRatio * 100}fr`);
  els.workspace.style.setProperty('--right-fr', `${(1 - clampedRatio) * 100}fr`);
  els.leftWidthResizer.setAttribute('aria-valuenow', String(Math.round((clampedPx / contentWidth) * 100)));
  scheduleSaveLayoutState();
}

function getPreviewMinPx(available) {
  const minPx = Math.min(160, Math.max(90, available * 0.22));
  return Math.min(minPx, available / 2);
}

function applyPreviewRatio(ratio) {
  const { available } = getLeftColumnMetrics();
  if (available <= 0) return;

  const limit = getPreviewMinPx(available);
  const clampedPx = Math.min(available - limit, Math.max(limit, available * ratio));
  const clampedRatio = clampedPx / available;

  state.previewRatio = clampedRatio;
  els.leftColumn.style.setProperty('--preview-fr', `${clampedRatio * 100}fr`);
  els.leftColumn.style.setProperty('--exif-fr', `${(1 - clampedRatio) * 100}fr`);
  els.leftHeightResizer.setAttribute('aria-valuenow', String(Math.round(clampedRatio * 100)));
  scheduleSaveLayoutState();
}

function startSplitterDrag(event, { cursorClass, onMove }) {
  if (state.layoutLocked) return;
  if (event.button !== 0 && event.pointerType !== 'touch') return;
  event.preventDefault();

  const target = event.currentTarget;
  document.body.classList.add(cursorClass);
  target.classList.add('is-dragging');

  try {
    target.setPointerCapture(event.pointerId);
  } catch {
    // 忽略不支持指针捕获的环境。
  }

  const handleMove = (moveEvent) => {
    if (state.layoutLocked) return;
    onMove(moveEvent);
  };
  const handleEnd = (endEvent) => {
    document.body.classList.remove(cursorClass);
    target.classList.remove('is-dragging');
    window.removeEventListener('pointermove', handleMove);
    window.removeEventListener('pointerup', handleEnd);
    window.removeEventListener('pointercancel', handleEnd);
    flushLayoutState();
    try {
      if (endEvent && target.hasPointerCapture(endEvent.pointerId)) {
        target.releasePointerCapture(endEvent.pointerId);
      }
    } catch {
      // 忽略释放捕获失败。
    }
  };

  window.addEventListener('pointermove', handleMove);
  window.addEventListener('pointerup', handleEnd);
  window.addEventListener('pointercancel', handleEnd);
}

/** 左右拖动：调整左侧区域宽度（最大 40%）。 */
function startLeftWidthResize(event) {
  const startX = event.clientX;
  const startLeftPx = els.leftColumn.getBoundingClientRect().width;

  startSplitterDrag(event, {
    cursorClass: 'is-resizing-columns',
    onMove: (moveEvent) => {
      const { contentWidth, available } = getWorkspaceMetrics();
      if (available <= 0) return;
      const { minPx, maxPx } = getLeftWidthBounds(contentWidth);
      const nextPx = startLeftPx + (moveEvent.clientX - startX);
      const clampedPx = Math.min(maxPx, Math.max(minPx, nextPx));
      applyLeftRatio(clampedPx / available);
    },
  });
}

/** 上下拖动：调整图片预览区与 EXIF 区的高度比例。 */
function startLeftHeightResize(event) {
  const startY = event.clientY;
  const startPreviewPx = els.previewPanel.getBoundingClientRect().height;

  startSplitterDrag(event, {
    cursorClass: 'is-resizing-rows',
    onMove: (moveEvent) => {
      const { available } = getLeftColumnMetrics();
      if (available <= 0) return;
      const limit = getPreviewMinPx(available);
      const nextPx = startPreviewPx + (moveEvent.clientY - startY);
      const clampedPx = Math.min(available - limit, Math.max(limit, nextPx));
      applyPreviewRatio(clampedPx / available);
    },
  });
}

/* --------------------------------------------------------------------------
   视图菜单：锁定窗口比例
   -------------------------------------------------------------------------- */

function applyLayoutLock(locked) {
  state.layoutLocked = Boolean(locked);
  const isLocked = state.layoutLocked;
  document.body.classList.toggle('is-layout-locked', isLocked);

  [els.filmstripResizer, els.leftWidthResizer, els.leftHeightResizer].forEach((handle) => {
    if (!handle) return;
    handle.setAttribute('aria-disabled', isLocked ? 'true' : 'false');
    handle.tabIndex = isLocked ? -1 : 0;
    if (isLocked) {
      handle.classList.remove('is-dragging');
      if (document.activeElement === handle) handle.blur();
    }
  });

  if (isLocked) {
    document.body.classList.remove('is-resizing-filmstrip', 'is-resizing-columns', 'is-resizing-rows');
  }
}

function setLayoutLocked(locked, { announce = false } = {}) {
  const next = Boolean(locked);
  if (state.layoutLocked === next) return;
  applyLayoutLock(next);
  if (announce) {
    showToast(
      next ? '已锁定窗口比例，无法拖动调整各区域大小' : '已解除窗口比例锁定，可拖动调整各区域大小',
      next ? 'info' : 'success',
      2200
    );
  }
}

function updateStripButtons() {
  if (filmstripExpanded) {
    els.stripPrevBtn.disabled = true;
    els.stripNextBtn.disabled = true;
    if (els.stripExpandBtn) els.stripExpandBtn.hidden = state.photos.length === 0;
    return;
  }
  const overflows = els.filmstripTrack.scrollWidth > els.filmstripTrack.clientWidth + 2;
  const maxScroll = Math.max(0, els.filmstripTrack.scrollWidth - els.filmstripTrack.clientWidth);
  els.stripPrevBtn.disabled = els.filmstripTrack.scrollLeft <= 1;
  els.stripNextBtn.disabled = els.filmstripTrack.scrollLeft >= maxScroll - 1;
  if (els.stripExpandBtn) {
    els.stripExpandBtn.hidden = state.photos.length === 0 || !overflows;
  }
}

let filmstripExpanded = false;

function setFilmstripExpanded(expanded) {
  const next = Boolean(expanded) && state.photos.length > 0;
  if (filmstripExpanded === next) return;
  if (next && els.filmstrip) {
    // 展开前测量当前胶片条缩略图的实际尺寸，确保网格视图与收起时占位大小一致。
    const sampleThumb = els.filmstripTrack?.querySelector('.thumb');
    const rect = sampleThumb?.getBoundingClientRect();
    const h = rect && rect.height > 20 ? Math.round(rect.height) : Math.max(80, Math.round(els.filmstripTrack.clientHeight - 4));
    const w = rect && rect.width > 20 ? Math.round(rect.width) : Math.round((h * 5) / 4);
    els.filmstrip.style.setProperty('--thumb-grid-w', `${w}px`);
    els.filmstrip.style.setProperty('--thumb-grid-h', `${h}px`);
  }
  filmstripExpanded = next;
  els.filmstrip?.classList.toggle('is-expanded', next);
  if (els.filmstripBackdrop) els.filmstripBackdrop.hidden = !next;
  if (els.stripExpandBtn) {
    els.stripExpandBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    els.stripExpandBtn.setAttribute('aria-label', next ? '收回胶片条网格' : '展开胶片条网格');
    els.stripExpandBtn.title = next ? '收回胶片条' : '展开网格视图';
  }
  if (els.stripExpandIcon) {
    els.stripExpandIcon.setAttribute('href', next ? '#i-tri-down' : '#i-tri-up');
  }
  updateStripButtons();
  if (next) {
    const active = els.filmstripTrack.children[state.selectedIndex];
    active?.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  } else {
    const selected = Array.from(state.selectedIndices).filter((i) => i >= 0 && i < state.photos.length);
    if (selected.length > 0) {
      const firstIndex = Math.min(...selected);
      window.requestAnimationFrame(() => {
        const target = els.filmstripTrack.children[firstIndex];
        target?.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          inline: 'center',
          block: 'nearest',
        });
        updateStripButtons();
      });
    }
  }
}

function scrollFilmstrip(direction) {
  const distance = Math.max(260, Math.round(els.filmstripTrack.clientWidth * 0.6));
  els.filmstripTrack.scrollBy({
    left: direction * distance,
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
}

function scrollActiveThumb() {
  const active = els.filmstripTrack.children[state.selectedIndex];
  active?.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    inline: 'center',
    block: 'nearest',
  });
}

/* --------------------------------------------------------------------------
   地图：Leaflet 底图、图层切换、Marker 与视图持久化
   -------------------------------------------------------------------------- */

const MAP_DEFAULT_PROVIDER = 'esri';
const MAP_DEFAULT_LAYER = 'satellite';
const MAP_DEFAULT_ZOOM = 11;
const MAP_PHOTO_ZOOM = 14;
const MAP_STATE_SAVE_DELAY = 260;

/** 可切换的内置地图接口（由 map-providers.config.js 提供，便于 main / private 分支复用业务代码）。 */
const MAP_PROVIDERS = Array.isArray(window.FUTOGEO_BUILTIN_PROVIDERS) ? window.FUTOGEO_BUILTIN_PROVIDERS : [];

/** 计算机时区内的大城市（初次运行且无法获取当前位置时的兜底）。 */
const TIMEZONE_CITIES = {
  'Asia/Shanghai': ['上海', 31.2304, 121.4737],
  'Asia/Chongqing': ['重庆', 29.563, 106.5516],
  'Asia/Urumqi': ['乌鲁木齐', 43.8256, 87.6168],
  'Asia/Harbin': ['哈尔滨', 45.8038, 126.535],
  'Asia/Hong_Kong': ['香港', 22.3193, 114.1694],
  'Asia/Macau': ['澳门', 22.1987, 113.5439],
  'Asia/Taipei': ['台北', 25.033, 121.5654],
  'Asia/Tokyo': ['东京', 35.6762, 139.6503],
  'Asia/Seoul': ['首尔', 37.5665, 126.978],
  'Asia/Singapore': ['新加坡', 1.3521, 103.8198],
  'Asia/Bangkok': ['曼谷', 13.7563, 100.5018],
  'Asia/Kolkata': ['新德里', 28.6139, 77.209],
  'Asia/Dubai': ['迪拜', 25.2048, 55.2708],
  'Asia/Jakarta': ['雅加达', -6.2088, 106.8456],
  'Asia/Manila': ['马尼拉', 14.5995, 120.9842],
  'Asia/Ho_Chi_Minh': ['胡志明市', 10.8231, 106.6297],
  'Asia/Kuala_Lumpur': ['吉隆坡', 3.139, 101.6869],
  'Europe/London': ['伦敦', 51.5074, -0.1278],
  'Europe/Paris': ['巴黎', 48.8566, 2.3522],
  'Europe/Berlin': ['柏林', 52.52, 13.405],
  'Europe/Madrid': ['马德里', 40.4168, -3.7038],
  'Europe/Rome': ['罗马', 41.9028, 12.4964],
  'Europe/Moscow': ['莫斯科', 55.7558, 37.6173],
  'Europe/Amsterdam': ['阿姆斯特丹', 52.3676, 4.9041],
  'Europe/Stockholm': ['斯德哥尔摩', 59.3293, 18.0686],
  'Europe/Istanbul': ['伊斯坦布尔', 41.0082, 28.9784],
  'America/New_York': ['纽约', 40.7128, -74.006],
  'America/Chicago': ['芝加哥', 41.8781, -87.6298],
  'America/Denver': ['丹佛', 39.7392, -104.9903],
  'America/Los_Angeles': ['洛杉矶', 34.0522, -118.2437],
  'America/Toronto': ['多伦多', 43.6532, -79.3832],
  'America/Vancouver': ['温哥华', 49.2827, -123.1207],
  'America/Mexico_City': ['墨西哥城', 19.4326, -99.1332],
  'America/Sao_Paulo': ['圣保罗', -23.5505, -46.6333],
  'America/Argentina/Buenos_Aires': ['布宜诺斯艾利斯', -34.6037, -58.3816],
  'Pacific/Honolulu': ['檀香山', 21.3069, -157.8583],
  'Pacific/Auckland': ['奥克兰', -36.8485, 174.7633],
  'Australia/Sydney': ['悉尼', -33.8688, 151.2093],
  'Australia/Melbourne': ['墨尔本', -37.8136, 144.9631],
  'Australia/Perth': ['珀斯', -31.9505, 115.8605],
  'Australia/Brisbane': ['布里斯班', -27.4698, 153.0251],
  'Africa/Cairo': ['开罗', 30.0444, 31.2357],
  'Africa/Johannesburg': ['约翰内斯堡', -26.2041, 28.0473],
  'Africa/Lagos': ['拉各斯', 6.5244, 3.3792],
  'Africa/Nairobi': ['内罗毕', -1.2921, 36.8219],
};

/** 未匹配到具体时区名称时，按 UTC 偏移量选择同时间带的代表城市。 */
const OFFSET_CITIES = {
  '-10': ['檀香山', 21.3069, -157.8583],
  '-9': ['安克雷奇', 61.2181, -149.9003],
  '-8': ['洛杉矶', 34.0522, -118.2437],
  '-7': ['丹佛', 39.7392, -104.9903],
  '-6': ['芝加哥', 41.8781, -87.6298],
  '-5': ['纽约', 40.7128, -74.006],
  '-4': ['圣地亚哥', -33.4489, -70.6693],
  '-3': ['圣保罗', -23.5505, -46.6333],
  '-2': ['里约热内卢', -22.9068, -43.1729],
  '-1': ['蓬塔德尔加达', 37.7412, -25.6756],
  '0': ['伦敦', 51.5074, -0.1278],
  '1': ['巴黎', 48.8566, 2.3522],
  '2': ['开罗', 30.0444, 31.2357],
  '3': ['莫斯科', 55.7558, 37.6173],
  '4': ['迪拜', 25.2048, 55.2708],
  '5': ['塔什干', 41.2995, 69.2401],
  '6': ['阿拉木图', 43.222, 76.8512],
  '7': ['曼谷', 13.7563, 100.5018],
  '8': ['上海', 31.2304, 121.4737],
  '9': ['东京', 35.6762, 139.6503],
  '10': ['悉尼', -33.8688, 151.2093],
  '11': ['悉尼', -33.8688, 151.2093],
  '12': ['奥克兰', -36.8485, 174.7633],
};

const GCJ_A = 6378245.0;
const GCJ_EE = 0.00669342162296594323;

/** 中国大陆轮廓（经度, 纬度），用于判断是否应用 GCJ-02 偏移及国内外底图切换，覆盖新疆阿勒泰/喀纳斯、帕米尔、东北及西藏等边境地区。 */
const CHINA_OUTLINE = [
  // 西部与西北（喀什 / 帕米尔 → 伊犁 / 塔城 → 阿勒泰 / 喀纳斯 / 禾木）
  [73.4, 39.5], [74.5, 40.3], [76.5, 41.0], [78.8, 41.8], [80.0, 42.8], [80.0, 44.5],
  [82.0, 45.2], [83.0, 46.8], [85.0, 47.0], [85.8, 48.1], [86.7, 49.0], [87.6, 49.3],
  [88.6, 48.9], [90.2, 47.8], [91.1, 46.6], [91.6, 45.1], [93.5, 44.0], [96.0, 42.6],
  [99.5, 42.8], [102.0, 42.3], [105.0, 41.9], [108.5, 42.4], [111.5, 44.5], [114.5, 45.5],
  [115.6, 47.5], [116.8, 49.9], [119.5, 50.6], [120.8, 52.5], [122.4, 53.6], [125.0, 53.4],
  // 东北（漠河 → 黑河 → 抚远 → 延边 → 丹东）
  [127.8, 50.0], [130.5, 48.6], [134.8, 48.4], [134.8, 46.8], [133.2, 45.0], [131.2, 43.0],
  [130.5, 42.4], [128.1, 41.4], [124.5, 40.0],
  // 东部沿海
  [122.0, 39.5], [121.5, 38.5], [122.7, 37.3], [120.5, 35.8], [119.2, 34.4], [121.8, 31.6],
  [122.4, 30.2], [121.5, 28.0], [119.8, 25.5], [117.2, 23.5], [113.8, 22.1], [110.2, 21.2],
  [108.0, 21.4],
  // 西南（广西 / 云南 / 西藏 / 阿里 / 帕米尔南端）
  [106.5, 22.3], [104.2, 22.6], [101.6, 21.1], [99.6, 22.1], [97.5, 24.0], [98.5, 26.2],
  [97.6, 28.2], [95.0, 28.0], [92.0, 27.5], [89.0, 27.3], [86.9, 27.9], [85.0, 28.3],
  [82.5, 29.5], [80.8, 30.3], [79.0, 31.8], [78.4, 32.8], [77.0, 35.2], [75.8, 36.2],
  [74.7, 37.0], [73.8, 38.2], [73.4, 39.5],
];

let map = null;
let activeTileLayer = null;
let activeMarker = null;
/** 当前 Marker 的样式变体：normal | temp | override。 */
let activeMarkerVariant = 'normal';
/** 临时坐标分组 Marker：坐标 key → L.Marker；groupColorByKey 记录每个坐标固定的颜色。 */
const groupMarkers = new Map();
const groupColorByKey = new Map();
/** 多选照片 GPS Marker（含像素距离聚合）：cluster key → L.Marker。 */
const selectionMarkers = new Map();
const CLUSTER_PIXEL_SIZE = 44;
let mapLockZoom = false;
let pulseTimer = 0;
/** 地图标题栏中央可点击的当前统一坐标（无选中或坐标不一致时为 null）。 */
let headerTargetGps = null;
/** 当前搜索结果的坐标与独立菱形 Marker。 */
let searchResultGps = null;
let searchMarker = null;
const SEARCH_HISTORY_KEY = 'futogeo-map-search-history';
const SEARCH_HISTORY_LIMIT = 15;
let searchHistory = [];
let mapSearchBusy = false;
let mapProvider = MAP_PROVIDERS[0];
let mapLayerType = MAP_DEFAULT_LAYER;
let homeView = null;
let mapStateSaveTimer = 0;
let userFocusedMap = false;
let TencentSatelliteLayer = null;
/** 「地图服务」设置：控制默认接口、可用源、坐标系纠偏与海拔查询。 */
let mapServices = null;

const DEFAULT_MAP_SERVICES = {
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
};
const DEFAULT_GENERAL_SETTINGS = {
  configPathMode: 'userData',
  exifToolPath: '',
  folderBehavior: { mode: 'last', customPath: '' },
  cacheDir: '',
  cacheLimitMb: 1024,
  proxy: { enabled: false, url: '', username: '', password: '' },
};

/** 「通用」设置的当前值与配置路径信息。 */
let generalSettings = cloneSettings(DEFAULT_GENERAL_SETTINGS);
let configPaths = { defaultUserData: '', userData: '', portable: '', current: '' };

/** 设置面板按标签页保存的草稿与基线；切换标签页不会丢失未保存的修改。 */
let settingsDrafts = null;
let settingsBaseline = null;
let activeSettingsTab = 'map';

/** 是否对指定接口应用 WGS-84 ↔ GCJ-02 纠偏（受设置开关控制）。 */
function useGcjCorrection(provider) {
  return provider?.crs === 'gcj02' && mapServices?.autoGcjCorrection !== false;
}

function buildTiandituProvider(token) {
  const base = `https://t{s}.tianditu.gov.cn/DataServer?tk=${encodeURIComponent(token)}`;
  const options = { subdomains: '01234567', maxZoom: 18 };
  return {
    id: 'tianditu',
    name: '天地图（WGS-84）',
    crs: 'wgs84',
    minZoom: 3,
    maxZoom: 18,
    layers: {
      street: {
        url: `${base}&T=vec_w&x={x}&y={y}&l={z}`,
        overlayUrl: `${base}&T=cva_w&x={x}&y={y}&l={z}`,
        options,
        attribution: '© 天地图 · CGCS2000（含矢量注记）',
      },
      satellite: {
        url: `${base}&T=img_w&x={x}&y={y}&l={z}`,
        overlayUrl: `${base}&T=cia_w&x={x}&y={y}&l={z}`,
        options,
        attribution: '© 天地图 · 影像（含影像注记）',
      },
    },
  };
}

function buildMapboxProvider(token, style) {
  const access = encodeURIComponent(token);
  const selected = style || 'streets-v11';
  const make = (id) => ({
    url: `https://api.mapbox.com/styles/v1/mapbox/${id}/tiles/{z}/{x}/{y}?access_token=${access}`,
    options: { maxZoom: 19, tileSize: 512, zoomOffset: -1 },
    attribution: '© Mapbox',
  });
  return {
    id: 'mapbox',
    name: `Mapbox（${selected}）`,
    crs: 'wgs84',
    minZoom: 3,
    maxZoom: 19,
    layers: { street: make(selected), satellite: make('satellite-v9') },
  };
}

function buildCustomProvider(custom) {
  const name = custom.name || '自定义 XYZ';
  const layer = {
    url: custom.url,
    options: { maxZoom: 19 },
    attribution: `© ${name}`,
  };
  return {
    id: 'custom',
    name,
    crs: custom.crs === 'gcj02' ? 'gcj02' : 'wgs84',
    minZoom: 3,
    maxZoom: 19,
    layers: { street: layer, satellite: layer },
  };
}

/** 当前可用的接口列表：内置源按开关过滤，扩展源按配置动态追加。 */
function getAvailableProviders() {
  const enabled = new Set(mapServices?.enabledProviders || ['esri', 'osm', 'amap', 'tencent']);
  const list = MAP_PROVIDERS.filter((provider) => enabled.has(provider.id));

  if (mapServices?.tianditu?.enabled && mapServices.tianditu.token) {
    list.push(buildTiandituProvider(mapServices.tianditu.token));
  }
  if (mapServices?.mapbox?.enabled && mapServices.mapbox.token) {
    list.push(buildMapboxProvider(mapServices.mapbox.token, mapServices.mapbox.style));
  }
  if (mapServices?.customXyz?.enabled && mapServices.customXyz.name && mapServices.customXyz.url) {
    list.push(buildCustomProvider(mapServices.customXyz));
  }
  return list.length > 0 ? list : [MAP_PROVIDERS[0]];
}

function getProvider(providerId) {
  const list = getAvailableProviders();
  return list.find((provider) => provider.id === providerId) || list[0];
}

function isPointInPolygon(lat, lng, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];
    const intersects = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function isOutOfChina(lat, lng) {
  if (lng < 73 || lng > 135.5 || lat < 18 || lat > 54) return true;
  // 海南岛
  if (lat >= 18 && lat <= 20.2 && lng >= 108.5 && lng <= 111.5) return false;
  // 台湾岛
  if (lat >= 21.5 && lat <= 25.5 && lng >= 119.5 && lng <= 122.5) return false;
  return !isPointInPolygon(lat, lng, CHINA_OUTLINE);
}

function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLng(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}

/** WGS-84 → GCJ-02（高德 / 腾讯等国内底图使用）。 */
function wgs84ToGcj02(lat, lng) {
  if (isOutOfChina(lat, lng)) return [lat, lng];
  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - GCJ_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((GCJ_A * (1 - GCJ_EE)) / (magic * sqrtMagic)) * Math.PI);
  dLng = (dLng * 180.0) / ((GCJ_A / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return [lat + dLat, lng + dLng];
}

/** GCJ-02 → WGS-84（迭代逼近，用于把国内底图上的视图中心还原为照片坐标系）。 */
function gcj02ToWgs84(lat, lng) {
  if (isOutOfChina(lat, lng)) return [lat, lng];
  let wgsLat = lat;
  let wgsLng = lng;
  for (let i = 0; i < 4; i += 1) {
    const [gLat, gLng] = wgs84ToGcj02(wgsLat, wgsLng);
    wgsLat += lat - gLat;
    wgsLng += lng - gLng;
  }
  return [wgsLat, wgsLng];
}

function toProviderLatLng(provider, latitude, longitude) {
  if (useGcjCorrection(provider)) {
    const [lat, lng] = wgs84ToGcj02(latitude, longitude);
    return L.latLng(lat, lng);
  }
  return L.latLng(latitude, longitude);
}

function fromProviderLatLng(provider, latlng) {
  if (useGcjCorrection(provider)) {
    const [lat, lng] = gcj02ToWgs84(latlng.lat, latlng.lng);
    return { latitude: lat, longitude: lng };
  }
  return { latitude: latlng.lat, longitude: latlng.lng };
}

function getTimezoneCity() {
  let timezone = '';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    timezone = '';
  }
  if (TIMEZONE_CITIES[timezone]) {
    const [name, latitude, longitude] = TIMEZONE_CITIES[timezone];
    return { name, latitude, longitude, timezone };
  }
  const offset = Math.round(-new Date().getTimezoneOffset() / 60);
  const entry = OFFSET_CITIES[String(offset)] || OFFSET_CITIES['8'];
  return {
    name: entry[0],
    latitude: entry[1],
    longitude: entry[2],
    timezone: timezone || `UTC${offset >= 0 ? '+' : ''}${offset}`,
  };
}

function populateProviderSelect() {
  if (!els.mapProviderSelect) return;
  els.mapProviderSelect.replaceChildren();
  getAvailableProviders().forEach((provider) => {
    const option = document.createElement('option');
    option.value = provider.id;
    option.textContent = provider.name;
    els.mapProviderSelect.append(option);
  });
  els.mapProviderSelect.value = mapProvider.id;
}

function createTileLayer(provider, layerType) {
  const def = provider.layers[layerType] || provider.layers.street;
  const options = {
    ...def.options,
    minZoom: provider.minZoom,
    maxZoom: provider.maxZoom,
  };
  if (def.kind === 'tencentSatellite') {
    if (!TencentSatelliteLayer) {
      // 腾讯卫星瓦片使用翻转的 y 坐标与 16×16 分组目录：{z}/{x16}/{y16}/{x}_{y}.jpg
      TencentSatelliteLayer = L.TileLayer.extend({
        getTileUrl(coords) {
          const y = Math.pow(2, coords.z) - 1 - coords.y;
          return L.Util.template(this._url, {
            s: this._getSubdomain(coords),
            z: coords.z,
            x: coords.x,
            y,
            x16: Math.floor(coords.x / 16),
            y16: Math.floor(y / 16),
          });
        },
      });
    }
    return new TencentSatelliteLayer(def.url, options);
  }
  const baseLayer = L.tileLayer(def.url, options);
  if (def.overlayUrl) {
    const overlayLayer = L.tileLayer(def.overlayUrl, { ...options, zIndex: 2 });
    return L.layerGroup([baseLayer, overlayLayer]);
  }
  return baseLayer;
}

function setTileLayer(provider, layerType) {
  if (!map) return;
  if (activeTileLayer) {
    activeTileLayer.remove();
    activeTileLayer = null;
  }
  const def = provider.layers[layerType] || provider.layers.street;
  activeTileLayer = createTileLayer(provider, layerType).addTo(map);

  els.mapAttribution.textContent = def.attribution;
  const isStreet = layerType === 'street';
  els.layerStreetBtn.classList.toggle('is-active', isStreet);
  els.layerSatelliteBtn.classList.toggle('is-active', !isStreet);
  els.layerStreetBtn.setAttribute('aria-pressed', isStreet ? 'true' : 'false');
  els.layerSatelliteBtn.setAttribute('aria-pressed', isStreet ? 'false' : 'true');
  if (els.mapProviderSelect) els.mapProviderSelect.value = provider.id;
}

function createMarkerIcon(variant = 'normal') {
  const isTemp = variant === 'temp' || variant === 'override';
  const isOverride = variant === 'override';
  const pinClass = `futo-pin${isTemp ? ' is-temp' : ''}${isOverride ? ' is-override' : ''}`;
  return L.divIcon({
    className: 'futo-marker',
    html:
      `<div class="${pinClass}"><span class="futo-pin-pulse"></span><span class="futo-pin-body">` +
      '<span class="futo-pin-dot"></span></span></div>',
    iconSize: [36, 36],
    iconAnchor: [18, 34],
  });
}

function clearActiveMarker() {
  if (activeMarker) {
    activeMarker.remove();
    activeMarker = null;
  }
  activeMarkerVariant = 'normal';
}

let lastMarkerDragEndAt = 0;
let lastClusterDragToastAt = 0;

function updateLiveDragCoordReadout(latlng) {
  if (!latlng || !els.mapHeaderCoords) return;
  const wgs = fromProviderLatLng(mapProvider, latlng);
  if (!wgs) return;
  els.mapHeaderCoords.textContent = `${formatCoord(wgs.latitude, 'N', 'S')} · ${formatCoord(wgs.longitude, 'E', 'W')}`;
  if (els.mapCoordChip) els.mapCoordChip.hidden = false;
}

/**
 * 将地图 Marker 拖动落点写入目标照片的内存态 tempGps（转为虚线 Marker、支持撤销/重做，并异步查询地面海拔）。
 */
function applyMarkerDragResult(targetIndices, newLatLng, { marker, origLatLng } = {}) {
  lastMarkerDragEndAt = Date.now();
  const validIndices = Array.from(new Set(targetIndices)).filter(
    (i) => Number.isInteger(i) && i >= 0 && i < state.photos.length
  );
  if (validIndices.length === 0 || !newLatLng) {
    if (marker && origLatLng) marker.setLatLng(origLatLng);
    return;
  }

  if (busy.save) {
    if (marker && origLatLng) marker.setLatLng(origLatLng);
    showToast('正在保存 GPS，暂不可拖动标记', 'info', 2000);
    return;
  }
  if (validIndices.some((i) => state.photos[i]?.loadStatus === 'loading')) {
    if (marker && origLatLng) marker.setLatLng(origLatLng);
    showToast('照片仍在读取元数据中，请稍候再拖动标记', 'warning', 2400);
    return;
  }

  const wgs = fromProviderLatLng(mapProvider, newLatLng);
  if (!wgs || !Number.isFinite(wgs.latitude) || !Number.isFinite(wgs.longitude)) {
    if (marker && origLatLng) marker.setLatLng(origLatLng);
    return;
  }

  const latitude = Math.max(-90, Math.min(90, Number(wgs.latitude.toFixed(6))));
  const longitude = Math.max(-180, Math.min(180, Number(wgs.longitude.toFixed(6))));

  const historyItems = [];
  for (const index of validIndices) {
    const photo = state.photos[index];
    const currentGps = getPhotoGps(photo);
    const beforeTemp = hasValidGps(photo.tempGps) ? { ...photo.tempGps } : null;
    if (
      currentGps &&
      Math.abs(Number(currentGps.latitude) - latitude) < 1e-6 &&
      Math.abs(Number(currentGps.longitude) - longitude) < 1e-6 &&
      beforeTemp
    ) {
      continue;
    }
    historyItems.push({
      index,
      before: { tempGps: beforeTemp },
      after: { tempGps: { latitude, longitude, altitude: null } },
    });
  }

  if (historyItems.length === 0) {
    if (marker && origLatLng) marker.setLatLng(origLatLng);
    updateMapHeaderCoordChip();
    return;
  }

  historyItems.forEach((item) => {
    const photo = state.photos[item.index];
    if (photo) photo.tempGps = { ...item.after.tempGps };
  });

  const historyEntry = { label: '拖动地图标记修改 GPS', items: historyItems };
  pushHistoryEntry(historyEntry);
  refreshAfterGpsChange();

  showToast(
    `已拖动更新 ${historyItems.length} 张照片至 ${formatContextCoords(latitude, longitude)}（未写入照片）`,
    'success',
    3000
  );

  // 后台异步查询地面海拔，返回后若坐标未被后续拖动或撤销覆盖则静默回填。
  if (api?.getElevation && mapServices?.elevation?.auto !== false) {
    const folderAtDrag = currentFolderPathClient;
    api
      .getElevation(latitude, longitude)
      .then((res) => {
        if (!res?.ok || !Number.isFinite(res.elevation)) return;
        if (currentFolderPathClient !== folderAtDrag) return;
        const altitude = Number(res.elevation);
        let updated = false;
        for (const item of historyItems) {
          const photo = state.photos[item.index];
          if (
            photo?.tempGps &&
            photo.tempGps.latitude === latitude &&
            photo.tempGps.longitude === longitude
          ) {
            photo.tempGps.altitude = altitude;
            item.after.tempGps.altitude = altitude;
            updated = true;
          }
        }
        if (updated) {
          refreshAfterGpsChange();
        }
      })
      .catch(() => {
        // 海拔查询失败时静默保留经纬度，不打断用户。
      });
  }
}

/** 为多选聚合 Marker 绑定非阻塞提示：试图长按或拖动时提示放大拆分，不阻塞界面。 */
function bindClusterNoDragHint(marker, count) {
  const el = marker?.getElement?.();
  if (!el) return;
  let downX = 0;
  let downY = 0;
  let pressed = false;
  let warned = false;
  let holdTimer = 0;

  const triggerHint = () => {
    if (warned) return;
    warned = true;
    const now = Date.now();
    if (now - lastClusterDragToastAt > 1800) {
      lastClusterDragToastAt = now;
      showToast(`该聚合标记包含 ${count} 张相近坐标的照片，不支持直接拖动，请放大地图拆分后再拖动`, 'info', 3000);
    }
  };

  const cleanup = () => {
    pressed = false;
    if (holdTimer) {
      window.clearTimeout(holdTimer);
      holdTimer = 0;
    }
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', cleanup, true);
    window.removeEventListener('pointercancel', cleanup, true);
  };

  const onMove = (e) => {
    if (!pressed) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) >= 6) {
      triggerHint();
    }
  };

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    pressed = true;
    warned = false;
    downX = e.clientX;
    downY = e.clientY;
    holdTimer = window.setTimeout(triggerHint, 380);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', cleanup, true);
    window.addEventListener('pointercancel', cleanup, true);
  });
}

function showActiveMarker(gps, variant = 'normal') {
  if (!map) return;
  const nextVariant = variant === 'override' ? 'override' : variant === 'temp' ? 'temp' : 'normal';
  const latlng = toProviderLatLng(mapProvider, gps.latitude, gps.longitude);
  if (activeMarker) {
    activeMarker.setLatLng(latlng);
    if (activeMarkerVariant !== nextVariant) {
      activeMarker.setIcon(createMarkerIcon(nextVariant));
      activeMarkerVariant = nextVariant;
    }
    return;
  }
  activeMarkerVariant = nextVariant;
  activeMarker = L.marker(latlng, {
    icon: createMarkerIcon(nextVariant),
    interactive: true,
    draggable: true,
    keyboard: false,
    zIndexOffset: 1000,
  }).addTo(map);

  let origLatLng = null;
  let hiddenGroupMarker = null;
  activeMarker.on('dragstart', () => {
    origLatLng = activeMarker.getLatLng();
    const curKey = getCurrentTempGroupKey();
    if (curKey) {
      const gm = groupMarkers.get(curKey);
      const groups = getTempGpsGroups();
      if (gm && groups.get(curKey)?.indices?.length === 1) {
        hiddenGroupMarker = gm;
        gm.setOpacity(0);
      }
    }
  });
  activeMarker.on('drag', () => {
    updateLiveDragCoordReadout(activeMarker.getLatLng());
  });
  activeMarker.on('dragend', () => {
    if (hiddenGroupMarker) {
      hiddenGroupMarker.setOpacity(1);
      hiddenGroupMarker = null;
    }
    applyMarkerDragResult([state.selectedIndex], activeMarker.getLatLng(), {
      marker: activeMarker,
      origLatLng,
    });
  });
}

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

function pulseThumbs(indices) {
  if (!Array.isArray(indices) || indices.length === 0) return;
  if (pulseTimer) {
    window.clearTimeout(pulseTimer);
    pulseTimer = 0;
  }
  const reduced = prefersReducedMotion();
  const className = reduced ? 'is-pulse-static' : 'is-pulse';

  Array.from(els.filmstripTrack.children).forEach((el) => {
    el.classList.remove('is-pulse', 'is-pulse-static');
  });

  const sorted = [...indices].sort((a, b) => a - b);
  const firstEl = els.filmstripTrack.children[sorted[0]];
  firstEl?.scrollIntoView({
    behavior: reduced ? 'auto' : 'smooth',
    inline: 'center',
    block: 'nearest',
  });

  // 强制重排以保证连续点击同一 Marker 也能重新触发闪烁动画。
  void els.filmstripTrack.offsetWidth;

  sorted.forEach((index) => {
    const thumb = els.filmstripTrack.children[index];
    thumb?.classList.add(className);
  });

  pulseTimer = window.setTimeout(() => {
    pulseTimer = 0;
    sorted.forEach((index) => {
      const thumb = els.filmstripTrack.children[index];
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

function describeSelectionTooltip(cluster) {
  const count = cluster.items.length;
  const first = cluster.items[0];
  const coords = `${formatCoord(cluster.latitude, 'N', 'S')}, ${formatCoord(cluster.longitude, 'E', 'W')}`;
  if (count > 1) {
    return (
      `<strong>${escapeHtml(`已选 ${count} 张照片（第 ${first.index + 1} 张起）`)}</strong>` +
      `<br>${escapeHtml(coords)}<br>点击在胶片条中闪烁提示`
    );
  }
  return (
    `<strong>${escapeHtml(`#${formatIndex(first.index)} ${first.photo.title}`)}</strong>` +
    `<br>${escapeHtml(coords)}<br>点击在胶片条中闪烁提示`
  );
}

/**
 * 同步多选照片的 GPS Marker：
 * - 仅当选中照片中含 GPS 的数量 >= 2 时显示；
 * - 已由临时分组 Marker 覆盖的坐标不重复绘制；
 * - 使用 O(n) 屏幕像素网格分桶聚合位置很近的照片。
 */
function syncSelectionMarkers() {
  if (!map) return;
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
    const marker = L.marker(latlng, {
      icon: createSelectionMarkerIcon(color, count, anyTemp),
      interactive: true,
      draggable: !isCluster,
      keyboard: false,
      zIndexOffset: 800 + Math.min(count, 50),
    }).addTo(map);
    marker.bindTooltip(describeSelectionTooltip(cluster), {
      direction: 'top',
      offset: [0, -32],
      opacity: 0.96,
      className: 'futo-marker-tip',
    });
    const indices = cluster.items.map((item) => item.index);
    if (isCluster) {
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
  const targetMaxZoom = Math.min(mapProvider.maxZoom, MAP_PHOTO_ZOOM);
  const fitZoom = extremeSpan
    ? mapProvider.minZoom
    : Math.min(targetMaxZoom, Math.max(mapProvider.minZoom, map.getBoundsZoom(bounds, false, L.point(64, 64))));

  if (mapLockZoom && fitZoom < map.getZoom() - 0.01) {
    setMapLockZoom(false, { toast: '所选照片范围超出当前比例，已自动解除比例锁定' });
  }

  const reduced = prefersReducedMotion();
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
    layerType: mapLayerType,
    center,
    zoom: map.getZoom(),
  };
}

function scheduleSaveMapState(delay = MAP_STATE_SAVE_DELAY) {
  if (!map) return;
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
  const snapshot = getMapStateSnapshot();
  if (snapshot && api?.saveMapState) {
    api.saveMapState(snapshot).catch(() => {});
  }
}

/** 选中含 GPS 的照片：在坐标处显示 Marker，并平滑移动到该点、缩放至 14。 */
/** 按照片所在区域自动切换国内外底图（仅在当前接口与区域不匹配时切换）。 */
function autoSwitchProviderForGps(gps) {
  if (!mapServices?.autoSwitchRegion || !gps) return;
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
  const targetZoom = mapLockZoom
    ? Math.min(mapProvider.maxZoom, Math.max(mapProvider.minZoom, map.getZoom()))
    : Math.min(mapProvider.maxZoom, MAP_PHOTO_ZOOM);
  const sameSpot = map.getCenter().distanceTo(latlng) < 2 && Math.abs(map.getZoom() - targetZoom) < 0.01;
  if (sameSpot) return;
  if (prefersReducedMotion()) {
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
  syncGroupMarkers();
  syncSelectionMarkers();
  if (searchMarker && searchResultGps) {
    searchMarker.setLatLng(toProviderLatLng(mapProvider, searchResultGps.latitude, searchResultGps.longitude));
  }
  updateZoomUI();
  if (save) scheduleSaveMapState(0);
}

function resetMapView() {
  if (!map) return;
  userFocusedMap = true;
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
    const zoom = Math.min(mapProvider.maxZoom, MAP_PHOTO_ZOOM);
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
    syncSelectionMarkers();
    scheduleSaveMapState();
  });
  map.on('moveend', () => scheduleSaveMapState());
  map.on('dragstart', () => {
    userFocusedMap = true;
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

/** 初次运行：尝试通过 IP 粗略定位显示当前位置；失败则显示计算机时区的大城市。不添加 Marker。 */
async function resolveInitialLocation(fallback) {
  let current = null;
  try {
    current = await api?.getCurrentLocation?.();
  } catch {
    current = null;
  }
  if (userFocusedMap || !map) return;

  if (current && Number.isFinite(current.latitude) && Number.isFinite(current.longitude)) {
    const { latitude, longitude } = current;
    homeView = { latitude, longitude, zoom: MAP_DEFAULT_ZOOM };
    map.setView(toProviderLatLng(mapProvider, latitude, longitude), MAP_DEFAULT_ZOOM, { animate: false });
    updateZoomUI();
    scheduleSaveMapState(0);
    const place = [current.city, current.country].filter(Boolean).join('，') || '当前位置';
    showToast(`已根据网络定位显示当前位置附近：${place}`, 'info', 3400);
    return;
  }

  map.setView(
    toProviderLatLng(mapProvider, fallback.latitude, fallback.longitude),
    MAP_DEFAULT_ZOOM,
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
  if (saved) {
    mapProvider = getProvider(saved.providerId);
    mapLayerType = saved.layerType === 'street' ? 'street' : 'satellite';
    initialCenter = saved.center;
    initialZoom = Math.min(mapProvider.maxZoom, Math.max(mapProvider.minZoom, Number(saved.zoom) || MAP_DEFAULT_ZOOM));
    homeView = { latitude: initialCenter.latitude, longitude: initialCenter.longitude, zoom: initialZoom };
  } else {
    mapProvider = getProvider(mapServices?.defaultProvider || MAP_DEFAULT_PROVIDER);
    mapLayerType = mapServices?.defaultLayer === 'street' ? 'street' : 'satellite';
    initialCenter = { latitude: fallback.latitude, longitude: fallback.longitude };
    initialZoom = MAP_DEFAULT_ZOOM;
    homeView = { latitude: fallback.latitude, longitude: fallback.longitude, zoom: MAP_DEFAULT_ZOOM };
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
    resolveInitialLocation(fallback);
  } else if (startupLocation === 'timezone') {
    if (saved) {
      homeView = { latitude: fallback.latitude, longitude: fallback.longitude, zoom: MAP_DEFAULT_ZOOM };
      map.setView(toProviderLatLng(mapProvider, fallback.latitude, fallback.longitude), MAP_DEFAULT_ZOOM, {
        animate: false,
      });
      updateZoomUI();
    }
    showToast(`已显示时区城市：${fallback.name}`, 'info', 3000);
  } else if (!saved) {
    // 「恢复上次位置」在没有历史记录时先尝试 IP，失败回退时区城市。
    resolveInitialLocation(fallback);
  }
}

/* --------------------------------------------------------------------------
   地图右键临时 GPS 赋值、撤销 / 重做
   -------------------------------------------------------------------------- */

const HISTORY_LIMIT = 60;
const history = { undoStack: [], redoStack: [] };
/** 已复制的 GPS 信息：{ latitude, longitude, altitude } | null。 */
let copiedGps = null;
/** 当前打开的右键菜单上下文：{ latitude, longitude, elevation, elevationFailed }。 */
let mapContext = null;
let mapContextToken = 0;

function formatContextCoords(latitude, longitude) {
  return `${formatCoord(latitude, 'N', 'S')}, ${formatCoord(longitude, 'E', 'W')}`;
}

function renderMapContextMeta() {
  if (!els.mapContextMeta) return;
  if (!mapContext) {
    els.mapContextMeta.textContent = '—';
    return;
  }
  const parts = [formatContextCoords(mapContext.latitude, mapContext.longitude)];
  if (Number.isFinite(mapContext.elevation)) {
    parts.push(`地面海拔 ${Number(mapContext.elevation).toFixed(1)} m`);
  } else if (mapContext.elevationFailed) {
    parts.push('海拔未知');
  } else {
    parts.push('海拔查询中…');
  }
  const count = state.selectedIndices.size;
  els.mapContextMeta.textContent = `${parts.join(' · ')}${count > 1 ? ` · 将写入 ${count} 张` : ''}`;
}

function hideMapContextMenu() {
  mapContextToken += 1;
  mapContext = null;
  if (els.mapContextMenu && !els.mapContextMenu.hidden) {
    els.mapContextMenu.hidden = true;
  }
}

function positionMapContextMenu(clientX, clientY) {
  const menu = els.mapContextMenu;
  menu.hidden = false;
  const margin = 8;
  const width = menu.offsetWidth || 248;
  const height = menu.offsetHeight || 64;
  const left = Math.min(Math.max(margin, clientX), Math.max(margin, window.innerWidth - width - margin));
  const top = Math.min(Math.max(margin, clientY), Math.max(margin, window.innerHeight - height - margin));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function handleMapContextMenu(event) {
  if (!map || !els.mapContextMenu) return;
  const original = event.originalEvent;
  original?.preventDefault?.();
  if (state.photos.length === 0) return;

  const providerPoint = event.latlng || (original ? map.mouseEventToLatLng(original) : null);
  if (!providerPoint) return;
  // 统一换算为 WGS-84 坐标（高德 / 腾讯等 GCJ-02 接口会自动反算）。
  const canonical = fromProviderLatLng(mapProvider, providerPoint);
  const latitude = Math.round(canonical.latitude * 1e6) / 1e6;
  const longitude = Math.round(canonical.longitude * 1e6) / 1e6;

  let clientX;
  let clientY;
  if (original && Number.isFinite(original.clientX) && Number.isFinite(original.clientY)) {
    clientX = original.clientX;
    clientY = original.clientY;
  } else {
    const rect = els.mapViewport.getBoundingClientRect();
    clientX = rect.left + (event.containerPoint?.x ?? 0);
    clientY = rect.top + (event.containerPoint?.y ?? 0);
  }

  const token = ++mapContextToken;
  mapContext = { latitude, longitude, elevation: null, elevationFailed: false };
  renderMapContextMeta();
  positionMapContextMenu(clientX, clientY);
  els.mapContextAssign.focus({ preventScroll: true });

  if (api?.getElevation && mapServices?.elevation?.auto !== false) {
    api
      .getElevation(latitude, longitude)
      .then((result) => {
        if (token !== mapContextToken || !mapContext) return;
        if (result?.ok && Number.isFinite(result.elevation)) {
          mapContext.elevation = result.elevation;
        } else {
          mapContext.elevationFailed = true;
        }
        renderMapContextMeta();
      })
      .catch(() => {
        if (token !== mapContextToken || !mapContext) return;
        mapContext.elevationFailed = true;
        renderMapContextMeta();
      });
  } else {
    mapContext.elevationFailed = true;
    renderMapContextMeta();
  }
}

/** 将右键菜单对应的坐标（及地面海拔）临时赋值给胶片条中所有已选中的照片。 */
function assignGpsToSelected() {
  if (busy.save) {
    showToast('正在保存 GPS，请稍候', 'info', 1800);
    return;
  }
  if (!isSelectionAllReady()) {
    showToast('选中的照片仍在读取中，请稍候再赋值 GPS', 'warning', 2600);
    hideMapContextMenu();
    return;
  }
  if (!mapContext || state.photos.length === 0) return;
  const target = {
    latitude: mapContext.latitude,
    longitude: mapContext.longitude,
    altitude: Number.isFinite(mapContext.elevation) ? Number(mapContext.elevation) : null,
  };
  hideMapContextMenu();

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

  if (items.length === 0) {
    showToast('选中的照片已使用该坐标', 'info', 2400);
    return;
  }

  items.forEach((item) => {
    const photo = state.photos[item.index];
    if (photo) photo.tempGps = { ...item.after.tempGps };
  });
  pushHistoryEntry({ label: '将选中照片添加到该坐标', items });
  refreshAfterGpsChange();

  const altitudeText = Number.isFinite(target.altitude) ? `，地面海拔 ${target.altitude.toFixed(1)} m` : '';
  showToast(
    `已将 ${items.length} 张照片临时设为 ${formatContextCoords(target.latitude, target.longitude)}${altitudeText}（未写入照片）`,
    'success',
    3400
  );
}

function pushHistoryEntry(entry) {
  history.undoStack.push(entry);
  if (history.undoStack.length > HISTORY_LIMIT) history.undoStack.shift();
  history.redoStack = [];
  syncHistoryState();
}

function applyHistorySnapshot(entry, key) {
  entry.items.forEach((item) => {
    const photo = state.photos[item.index];
    if (!photo) return;
    const snapshot = item[key];
    photo.tempGps = snapshot?.tempGps ? { ...snapshot.tempGps } : null;
  });
}

function undoGps() {
  if (busy.save) return;
  const entry = history.undoStack.pop();
  if (!entry) {
    showToast('没有可撤销的操作', 'info', 1800);
    return;
  }
  applyHistorySnapshot(entry, 'before');
  history.redoStack.push(entry);
  refreshAfterGpsChange();
  showToast(`已撤销：${entry.label}`, 'info', 2200);
}

function redoGps() {
  if (busy.save) return;
  const entry = history.redoStack.pop();
  if (!entry) {
    showToast('没有可重做的操作', 'info', 1800);
    return;
  }
  applyHistorySnapshot(entry, 'after');
  history.undoStack.push(entry);
  refreshAfterGpsChange();
  showToast(`已重做：${entry.label}`, 'info', 2200);
}

let gpsDraftSaveTimer = 0;
let suppressDraftSave = false;
let draftCheckPending = false;
let currentFolderPathClient = '';
let draftCheckToken = 0;
/** 用户选择「取消 / Esc 保留草稿」后记录对应目录，防止未主动修改临时坐标时被 scheduleSaveGpsDraft 误删。 */
let draftPreservedForFolder = '';

function scheduleSaveGpsDraft() {
  if (suppressDraftSave || draftCheckPending || folderProgressiveLoading || !api?.saveGpsDraft || !api?.clearGpsDraft) {
    return;
  }
  if (!currentFolderPathClient) return;
  if (gpsDraftSaveTimer) window.clearTimeout(gpsDraftSaveTimer);
  const folderForTimer = currentFolderPathClient;
  gpsDraftSaveTimer = window.setTimeout(() => {
    gpsDraftSaveTimer = 0;
    if (draftCheckPending || folderProgressiveLoading || folderForTimer !== currentFolderPathClient) return;
    const items = [];
    state.photos.forEach((photo) => {
      if (!photo?.filePath || !hasValidGps(photo?.tempGps)) return;
      items.push({
        filePath: photo.filePath,
        latitude: Number(photo.tempGps.latitude),
        longitude: Number(photo.tempGps.longitude),
        altitude: Number.isFinite(photo.tempGps.altitude) ? Number(photo.tempGps.altitude) : null,
      });
    });
    if (items.length === 0) {
      if (draftPreservedForFolder && normalizeClientPathKey(draftPreservedForFolder) === normalizeClientPathKey(folderForTimer)) {
        return;
      }
      api.clearGpsDraft(folderForTimer).catch(() => {});
      return;
    }
    // 用户在当前目录产生了新的临时 GPS，解除保留守卫并写入最新草稿。
    if (draftPreservedForFolder && normalizeClientPathKey(draftPreservedForFolder) === normalizeClientPathKey(folderForTimer)) {
      draftPreservedForFolder = '';
    }
    api.saveGpsDraft({ items }).catch(() => {});
  }, 260);
}

function clearGpsDraftNow(folderPath = currentFolderPathClient) {
  if (gpsDraftSaveTimer) {
    window.clearTimeout(gpsDraftSaveTimer);
    gpsDraftSaveTimer = 0;
  }
  if (folderPath && normalizeClientPathKey(draftPreservedForFolder) === normalizeClientPathKey(folderPath)) {
    draftPreservedForFolder = '';
  }
  if (folderPath) api?.clearGpsDraft?.(folderPath).catch(() => {});
}

async function checkAndRestoreGpsDraft(folderPath) {
  if (!folderPath || !api?.loadGpsDraft || state.photos.length === 0) {
    draftCheckPending = false;
    return;
  }
  draftCheckPending = true;
  const token = ++draftCheckToken;
  try {
    let draft = null;
    try {
      const res = await api.loadGpsDraft({ folderPath });
      draft = res?.draft || null;
    } catch {
      return;
    }
    if (token !== draftCheckToken) return;
    if (!draft || !Array.isArray(draft.items) || draft.items.length === 0) return;

    const normalize = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();
    const byPath = new Map(state.photos.map((photo, index) => [normalize(photo.filePath), { photo, index }]));
    const matched = [];
    for (const item of draft.items) {
      const hit = byPath.get(normalize(item?.filePath));
      const lat = Number(item?.latitude);
      const lng = Number(item?.longitude);
      if (!hit || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      matched.push({
        index: hit.index,
        photo: hit.photo,
        tempGps: {
          latitude: lat,
          longitude: lng,
          altitude: item?.altitude === null || item?.altitude === undefined ? null : Number(item.altitude),
        },
      });
    }
    if (matched.length === 0) return;

    let action = 'cancel';
    try {
      const confirmRes = await api.confirmRestoreGpsDraft?.({ count: matched.length });
      action = confirmRes?.action || (confirmRes?.restore ? 'restore' : 'cancel');
    } catch {
      action = 'cancel';
    }
    if (token !== draftCheckToken) return;
    if (action === 'discard') {
      clearGpsDraftNow(folderPath);
      return;
    }
    if (action !== 'restore') {
      // 取消 / Esc：保留草稿文件，禁止后续无 tempGps 时的自动清理误删草稿。
      draftPreservedForFolder = folderPath;
      return;
    }
    draftPreservedForFolder = '';

    const historyItems = matched.map((m) => ({
      index: m.index,
      before: { tempGps: null },
      after: { tempGps: { ...m.tempGps } },
    }));
    matched.forEach((m) => {
      m.photo.tempGps = { ...m.tempGps };
    });
    pushHistoryEntry({ label: '恢复未保存的 GPS 草稿', items: historyItems });
    refreshAfterGpsChange();
    showToast(`已载入 ${matched.length} 张照片的未保存 GPS 数据`, 'success', 3200);
  } finally {
    if (token === draftCheckToken) draftCheckPending = false;
  }
}

/** 把临时赋值是否存在、撤销 / 重做及 GPS 复制/粘贴/清除是否可用同步给主进程。 */
function syncHistoryState() {
  const dirty = state.photos.some((photo) => hasValidGps(photo?.tempGps));
  const canUndo = history.undoStack.length > 0;
  const canRedo = history.redoStack.length > 0;
  const gpsCaps = getSelectionGpsCapabilities();
  const editResult = api?.setEditState?.({
    canUndo,
    canRedo,
    canCopyGps: gpsCaps.canCopy,
    canPasteGps: gpsCaps.canPaste,
    canCancelCopyGps: gpsCaps.canCancelCopy,
    canInputGps: gpsCaps.canInput,
    canImportTrack: gpsCaps.canImportTrack,
    canClearGps: gpsCaps.canClear,
  });
  if (editResult && typeof editResult.catch === 'function') editResult.catch(() => {});
  api?.setGpsDirty?.(dirty);
  if (state.mode === 'local') {
    scheduleSaveGpsDraft();
  }
}

/** 当前选区中所有照片的 GPS 与缩略图是否均已完成加载。 */
function isSelectionAllReady(indices) {
  const list = Array.isArray(indices)
    ? indices
    : Array.from(state.selectedIndices).filter((i) => i >= 0 && i < state.photos.length);
  return list.length > 0 && list.every((i) => state.photos[i]?.loadStatus !== 'loading');
}

/** 计算当前选区下 复制 / 粘贴 / 取消复制 / 清除 GPS 的可用性。 */
function getSelectionGpsCapabilities() {
  const indices = Array.from(state.selectedIndices).filter((i) => i >= 0 && i < state.photos.length);
  const allReady = isSelectionAllReady(indices);
  const readyWithTimeCount = indices.filter((i) => {
    const p = state.photos[i];
    return p && p.loadStatus !== 'loading' && Number.isFinite(p.takenWallMs);
  }).length;
  const canImportTrack = !busy.save && readyWithTimeCount > 0;
  if (!allReady) {
    return {
      canCopy: false,
      canPaste: false,
      canCancelCopy: Boolean(copiedGps),
      canInput: false,
      canImportTrack,
      canClear: false,
      indices,
    };
  }
  const gpsList = indices.map((i) => getPhotoGps(state.photos[i]));
  const canClear = !busy.save && gpsList.some((gps) => hasValidGps(gps));
  let canCopy = false;
  if (!busy.save && indices.length >= 1 && gpsList.every((gps) => hasValidGps(gps))) {
    const ref = gpsList[0];
    const refLat = Number(ref.latitude).toFixed(6);
    const refLng = Number(ref.longitude).toFixed(6);
    const refAlt = Number.isFinite(ref.altitude) ? Number(ref.altitude).toFixed(1) : null;
    canCopy = gpsList.every((gps) => {
      const alt = Number.isFinite(gps.altitude) ? Number(gps.altitude).toFixed(1) : null;
      return (
        Number(gps.latitude).toFixed(6) === refLat &&
        Number(gps.longitude).toFixed(6) === refLng &&
        alt === refAlt
      );
    });
  }
  const canPaste = !busy.save && Boolean(copiedGps) && indices.length >= 1;
  const canCancelCopy = Boolean(copiedGps);
  const canInput = !busy.save && indices.length >= 1;
  return { canCopy, canPaste, canCancelCopy, canInput, canImportTrack, canClear, indices };
}

function getSharedSelectionGps(indices) {
  if (!Array.isArray(indices) || indices.length === 0) return null;
  const gpsList = indices.map((i) => getPhotoGps(state.photos[i]));
  if (!gpsList.every((gps) => hasValidGps(gps))) return null;
  const ref = gpsList[0];
  const refLat = Number(ref.latitude).toFixed(6);
  const refLng = Number(ref.longitude).toFixed(6);
  const refAlt = Number.isFinite(ref.altitude) ? Number(ref.altitude).toFixed(1) : null;
  const allSame = gpsList.every((gps) => {
    const alt = Number.isFinite(gps.altitude) ? Number(gps.altitude).toFixed(1) : null;
    return (
      Number(gps.latitude).toFixed(6) === refLat &&
      Number(gps.longitude).toFixed(6) === refLng &&
      alt === refAlt
    );
  });
  return allSame
    ? {
        latitude: Number(ref.latitude),
        longitude: Number(ref.longitude),
        altitude: Number.isFinite(ref.altitude) ? Number(ref.altitude) : null,
      }
    : null;
}

function showGpsInputError(msg) {
  if (!els.gpsInputError) return;
  els.gpsInputError.textContent = msg;
  els.gpsInputError.hidden = !msg;
}

function openGpsInputDialog() {
  hideFilmstripContextMenu();
  if (!els.gpsInputOverlay || busy.save) return;
  const caps = getSelectionGpsCapabilities();
  if (!caps.canInput) return;

  const shared = getSharedSelectionGps(caps.indices);
  if (els.gpsInputSubtitle) {
    els.gpsInputSubtitle.textContent =
      caps.indices.length > 1
        ? `将为选中的 ${caps.indices.length} 张照片设置未落盘的临时 GPS 坐标（支持撤销 / 重做）`
        : '为选中照片设置未落盘的临时 GPS 坐标（支持撤销 / 重做）';
  }
  if (els.gpsInputLat) els.gpsInputLat.value = shared ? String(Number(shared.latitude.toFixed(6))) : '';
  if (els.gpsInputLng) els.gpsInputLng.value = shared ? String(Number(shared.longitude.toFixed(6))) : '';
  if (els.gpsInputAlt) {
    els.gpsInputAlt.value = shared && Number.isFinite(shared.altitude) ? String(Number(shared.altitude.toFixed(1))) : '';
  }
  showGpsInputError('');
  els.gpsInputOverlay.hidden = false;
  els.gpsInputLat?.focus();
}

function closeGpsInputDialog() {
  if (els.gpsInputOverlay) els.gpsInputOverlay.hidden = true;
  showGpsInputError('');
}

function confirmGpsInputDialog() {
  if (busy.save) return;
  const latStr = (els.gpsInputLat?.value || '').trim();
  const lngStr = (els.gpsInputLng?.value || '').trim();
  const altStr = (els.gpsInputAlt?.value || '').trim();

  if (!latStr && !lngStr) {
    showGpsInputError('请输入纬度和经度');
    return;
  }
  if (!latStr || !lngStr) {
    showGpsInputError('经度和纬度必须同时填写');
    return;
  }
  const latitude = Number(latStr);
  const longitude = Number(lngStr);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    showGpsInputError('纬度无效（须为 -90 到 90 之间的数值）');
    return;
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    showGpsInputError('经度无效（须为 -180 到 180 之间的数值）');
    return;
  }
  let altitude = null;
  if (altStr !== '') {
    const parsedAlt = Number(altStr);
    if (!Number.isFinite(parsedAlt)) {
      showGpsInputError('海拔必须是有效数值（或留空）');
      return;
    }
    altitude = Math.round(parsedAlt * 10) / 10;
  }

  const target = {
    latitude: Math.round(latitude * 1e6) / 1e6,
    longitude: Math.round(longitude * 1e6) / 1e6,
    altitude,
  };

  const indices = Array.from(state.selectedIndices)
    .filter((index) => index >= 0 && index < state.photos.length)
    .sort((a, b) => a - b);
  if (indices.length === 0) {
    closeGpsInputDialog();
    return;
  }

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

  closeGpsInputDialog();
  if (items.length === 0) {
    showToast('选中的照片已使用该坐标', 'info', 2200);
    return;
  }

  items.forEach((item) => {
    const photo = state.photos[item.index];
    if (photo) photo.tempGps = { ...item.after.tempGps };
  });
  pushHistoryEntry({ label: '手动输入 GPS 坐标', items });
  refreshAfterGpsChange();

  const altText = Number.isFinite(target.altitude) ? `，海拔 ${target.altitude.toFixed(1)} m` : '';
  showToast(
    `已将 ${items.length} 张照片临时设为 ${formatContextCoords(target.latitude, target.longitude)}${altText}（未写入文件）`,
    'success',
    3200
  );
}

function updateCopiedGpsUI() {
  if (!els.copiedGpsBanner || !els.copiedGpsText) return;
  if (!copiedGps) {
    els.copiedGpsBanner.hidden = true;
    return;
  }
  const alt = Number.isFinite(copiedGps.altitude) ? ` · 海拔 ${Number(copiedGps.altitude).toFixed(1)} m` : '';
  els.copiedGpsText.textContent = `已复制 GPS：${formatContextCoords(copiedGps.latitude, copiedGps.longitude)}${alt}`;
  els.copiedGpsBanner.hidden = false;
}

function hideFilmstripContextMenu() {
  if (els.filmstripContextMenu && !els.filmstripContextMenu.hidden) {
    els.filmstripContextMenu.hidden = true;
  }
}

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
  const hasAny = caps.canCopy || caps.canPaste || caps.canCancelCopy || caps.canInput || caps.canImportTrack || caps.canClear;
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
  if (els.filmCtxClearGps) els.filmCtxClearGps.hidden = !caps.canClear;
  if (els.filmCtxSep) {
    els.filmCtxSep.hidden =
      !(caps.canInput || caps.canImportTrack || caps.canClear) ||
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

/* --------------------------------------------------------------------------
   选中状态与各区域渲染
   -------------------------------------------------------------------------- */

function updateActionState() {
  const tempCount = state.photos.filter((photo) => hasValidGps(photo?.tempGps)).length;

  els.openFolderBtn.disabled = busy.open || busy.save;
  els.saveGpsBtn.disabled = busy.open || busy.save || folderProgressiveLoading || tempCount === 0;
  syncFilmstripSortUI();
  if (busy.save) {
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

function applyModeUI() {
  const isLocal = state.mode === 'local';
  const isEmpty = state.mode === 'empty';
  document.body.classList.toggle('is-local', isLocal);
  document.body.classList.toggle('is-empty', isEmpty);
  els.albumName.textContent = state.albumName;

  els.dataBadge.classList.toggle('badge-demo', !isLocal && !isEmpty);
  els.dataBadge.classList.toggle('badge-local', isLocal);
  els.dataBadgeText.textContent = isEmpty ? '未打开文件夹' : isLocal ? '本地图片' : '演示数据';

  if (els.previewEmpty) els.previewEmpty.hidden = !isEmpty;
  if (els.exifEmpty) els.exifEmpty.hidden = !isEmpty;
  if (els.filmstripEmpty) els.filmstripEmpty.hidden = !isEmpty;
  if (els.previewImage) els.previewImage.style.visibility = isEmpty ? 'hidden' : '';
  if (els.previewPrevBtn) els.previewPrevBtn.hidden = isEmpty;
  if (els.previewNextBtn) els.previewNextBtn.hidden = isEmpty;
  if (els.previewCaption) els.previewCaption.hidden = isEmpty;
}

function buildExifRows(photo) {
  const gpsState = getPhotoGpsState(photo);
  const gps = gpsState.gps;
  const gpsText = gps
    ? `${formatCoord(gps.latitude, 'N', 'S')}, ${formatCoord(gps.longitude, 'E', 'W')}${gpsState.isTemp ? '（临时）' : ''}`
    : photo.isLocal
      ? '无 GPS 信息'
      : '—';
  const altitudeText =
    gps && Number.isFinite(gps.altitude) ? `${Number(gps.altitude).toFixed(1)} m${gpsState.isTemp ? '（临时）' : ''}` : '—';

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
    ['经纬度', gpsText, 'is-mono'],
    ['海拔', altitudeText, 'is-mono'],
  ];
}

function renderExif(photo) {
  const rows = buildExifRows(photo);
  const gpsState = getPhotoGpsState(photo);
  const hasGps = Boolean(gpsState.gps);
  const fragment = document.createDocumentFragment();

  rows.forEach(([label, value, valueClass], index) => {
    const tr = document.createElement('tr');
    if (hasGps && index === 9) {
      tr.className = gpsState.isTemp ? 'is-gps is-gps-temp' : 'is-gps';
    } else if (gpsState.isTemp && index === 10) {
      tr.className = 'is-gps-temp';
    }

    const labelCell = document.createElement('td');
    labelCell.textContent = EXIF_LABELS[index] || label;

    const valueCell = document.createElement('td');
    if (valueClass) valueCell.className = valueClass;
    valueCell.textContent = value;
    valueCell.title = value;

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
  els.mapHeaderCoords.textContent = `${formatCoord(ref.latitude, 'N', 'S')} · ${formatCoord(ref.longitude, 'E', 'W')}`;
  els.mapCoordChip.hidden = false;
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
    const placeName = searchResultGps.name ? `${searchResultGps.name} · ` : '';
    const text = `搜索：${placeName}${formatCoord(searchResultGps.latitude, 'N', 'S')} · ${formatCoord(searchResultGps.longitude, 'E', 'W')}`;
    els.searchHeaderCoords.textContent = text;
    els.searchCoordChip.title = text;
    els.searchCoordChip.hidden = false;
  }

  const zoom = Math.max(map.getZoom(), Math.min(mapProvider.maxZoom, 13));
  if (prefersReducedMotion()) map.setView(latlng, zoom, { animate: false });
  else map.flyTo(latlng, zoom, { duration: 0.75 });
  showToast(`已定位到：${searchResultGps.name || '搜索位置'}`, 'info', 2400);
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
    focusMapOnSelection(selectedGps, gps);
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
    els.mapSpotCoords.textContent = `${lat}, ${lng}`;
    if (gpsState.isTemp) {
      // 临时赋值坐标由常驻的分组 Marker 表示，避免与当前照片 Marker 重叠。
      clearActiveMarker();
      if (focusMap) focusMapOnGps(gps, 'normal', { showMarker: false });
    } else if (focusMap) {
      focusMapOnGps(gps, getMarkerVariant(gpsState));
    }
    return;
  }

  els.mapSpotKicker.textContent = '未记录位置';
  els.mapSpotTitle.textContent = photo.isLocal ? '该照片不含 GPS 数据' : '等待读取 EXIF';
  els.mapSpotCoords.textContent = photo.isLocal ? 'EXIF 中未找到经纬度信息' : '当前照片尚未解析 GPS 信息';
  if (focusMap) {
    clearActiveMarker();
  }
}

function updateSelection({ animatePreview = false, scrollThumb = false, focusMap = true } = {}) {
  const photo = state.photos[state.selectedIndex];
  if (!photo) return;

  const loc = photo.location;
  const gpsState = getPhotoGpsState(photo);
  const gps = gpsState.gps;
  const total = state.photos.length;
  const placeLabel = gps
    ? loc && !gpsState.isTemp
      ? loc.name
      : `${formatCoord(gps.latitude, 'N', 'S')}, ${formatCoord(gps.longitude, 'E', 'W')}${gpsState.isTemp ? '（临时）' : ''}`
    : '无 GPS 信息';

  delete els.previewImage.dataset.fallback;
  els.previewImage.src = photo.src || FALLBACK_PREVIEW;
  els.previewImage.alt = `${photo.title}${placeLabel ? ` — ${placeLabel}` : ''}`;

  if (animatePreview && !prefersReducedMotion()) {
    els.previewImage.animate(
      [
        { opacity: 0.35, transform: 'scale(0.985)' },
        { opacity: 1, transform: 'scale(1)' },
      ],
      { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    );
  }

  els.previewCounter.textContent = `${formatIndex(state.selectedIndex)} / ${String(total).padStart(2, '0')}`;
  els.previewIndex.textContent = formatIndex(state.selectedIndex);
  els.previewTitle.textContent = photo.title;
  els.previewLocation.textContent = placeLabel;

  Array.from(els.filmstripTrack.children).forEach((thumb, index) => {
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
  Array.from(els.filmstripTrack.children).forEach((thumb) => {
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
  selectPhoto(state.selectedIndex + delta);
}

/* --------------------------------------------------------------------------
   业务动作：打开文件夹 / 保存 GPS
   -------------------------------------------------------------------------- */

let folderLoadSessionId = 0;
let folderProgressiveLoading = false;
let failedLoadItems = [];

function updateStripLoadStatusUI(text) {
  if (!els.stripLoadStatus) return;
  if (!text) {
    els.stripLoadStatus.hidden = true;
    els.stripLoadStatus.textContent = '';
    return;
  }
  els.stripLoadStatus.textContent = text;
  els.stripLoadStatus.hidden = false;
}

function updateStripFailUI() {
  if (!els.stripFailWrap || !els.stripFailText || !els.stripFailList) return;
  const count = failedLoadItems.length;
  if (count === 0) {
    els.stripFailWrap.hidden = true;
    if (els.stripFailPopover) els.stripFailPopover.hidden = true;
    return;
  }
  els.stripFailText.textContent = `${count} 张未能载入`;
  if (els.stripFailPopoverTitle) els.stripFailPopoverTitle.textContent = `未能载入的文件（${count}）`;
  els.stripFailList.replaceChildren();
  for (const item of failedLoadItems) {
    const li = document.createElement('li');
    li.className = 'strip-fail-item';
    const nameEl = document.createElement('strong');
    nameEl.textContent = item.name || item.path || '未知文件';
    nameEl.title = item.path || item.name || '';
    const reasonEl = document.createElement('span');
    reasonEl.textContent = item.reason || '未能读取或不是有效图片';
    li.append(nameEl, reasonEl);
    els.stripFailList.append(li);
  }
  els.stripFailWrap.hidden = false;
}

function clearStripFailUI() {
  failedLoadItems = [];
  updateStripFailUI();
}

function normalizeClientPathKey(filePath) {
  return String(filePath || '').replace(/\\/g, '/').toLowerCase();
}

function mapServerImageToPhoto(image, index) {
  const fileName = String(image.name || `照片 ${index + 1}`);
  const exif = image.exif || {};
  const isLoading = image.loadStatus === 'loading';
  const gps =
    image.gps && Number.isFinite(image.gps.latitude) && Number.isFinite(image.gps.longitude)
      ? {
          latitude: image.gps.latitude,
          longitude: image.gps.longitude,
          altitude: Number.isFinite(image.gps.altitude) ? image.gps.altitude : null,
        }
      : null;
  const src = image.previewUrl || (isLoading ? '' : image.url || FALLBACK_PREVIEW);
  const thumbnailSrc = image.thumbnailUrl || (isLoading ? '' : src);

  return {
    id: `local-${index + 1}`,
    title: stripExtension(fileName),
    fileName,
    filePath: image.path || null,
    src,
    thumbnailSrc,
    previewKind: image.previewKind || 'original',
    location: null,
    gps,
    gpsSource: image.gpsSource || null,
    tempGps: null,
    hasGps: Boolean(gps),
    isLocal: true,
    loadStatus: isLoading ? 'loading' : 'ready',
    modifiedAt: formatDateTime(image.modifiedAt),
    takenAt: exif.takenAt || '—',
    takenAtMs: Number.isFinite(exif.takenAtMs) ? exif.takenAtMs : null,
    takenWallMs: Number.isFinite(exif.takenWallMs)
      ? exif.takenWallMs
      : window.FutoTrackMatcher?.parseWallClockMs?.(exif.takenAt) ?? null,
    takenOffsetMin: Number.isFinite(exif.takenOffsetMin) ? exif.takenOffsetMin : null,
    fileTimeMs:
      (Number.isFinite(image.createdAtMs) && image.createdAtMs > 0 ? image.createdAtMs : null) ??
      (Number.isFinite(image.modifiedAtMs) && image.modifiedAtMs > 0 ? image.modifiedAtMs : null) ??
      (Number.isFinite(Date.parse(image.modifiedAt)) ? Date.parse(image.modifiedAt) : 0),
    camera: exif.camera || '—',
    lens: exif.lens || '—',
    aperture: exif.aperture || '—',
    shutter: exif.shutter || '—',
    iso: exif.iso || '—',
    focal: exif.focal || '—',
    dimensions: exif.dimensions || '—',
    fileType: exif.fileType || '',
    fileSize: formatBytes(exif.fileSizeBytes ?? image.size),
  };
}

let syncHistoryThrottleTimer = 0;

function scheduleSyncHistoryThrottled() {
  if (syncHistoryThrottleTimer) return;
  syncHistoryThrottleTimer = window.setTimeout(() => {
    syncHistoryThrottleTimer = 0;
    syncHistoryState();
  }, 250);
}

function applyProgressiveItemBatch(payload) {
  if (!payload || payload.sessionId !== folderLoadSessionId) return;
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) return;

  const byKey = new Map();
  state.photos.forEach((photo, index) => byKey.set(normalizeClientPathKey(photo.filePath), index));

  let selectedTouched = false;
  let appendedAny = false;
  for (const incoming of items) {
    const key = normalizeClientPathKey(incoming?.path);
    const idx = byKey.get(key);
    if (idx === undefined) {
      // 兜底：若此前占位列表因异常/首批全失败而被清空，后续正常批次仍可安全追加显示。
      const nextIdx = state.photos.length;
      const mapped = mapServerImageToPhoto(incoming, nextIdx);
      mapped.loadStatus = 'ready';
      state.photos.push(mapped);
      byKey.set(key, nextIdx);
      appendedAny = true;
      continue;
    }
    const old = state.photos[idx];
    const mapped = mapServerImageToPhoto(incoming, idx);
    mapped.tempGps = old?.tempGps || null;
    mapped.loadStatus = 'ready';
    state.photos[idx] = mapped;

    const btn = els.filmstripTrack.children[idx];
    if (btn) {
      btn.classList.remove('is-loading', 'has-cached-thumb');
      const img = btn.querySelector('img');
      if (img && mapped.thumbnailSrc) img.src = mapped.thumbnailSrc;
      syncThumbPin(btn, mapped);
    }
    if (state.selectedIndices.has(idx) || idx === state.selectedIndex) selectedTouched = true;
  }

  if (appendedAny) {
    if (state.selectedIndices.size === 0 && state.photos.length > 0) {
      state.selectedIndex = 0;
      state.selectedIndices = new Set([0]);
      state.selectionAnchor = 0;
    }
    buildFilmstrip();
    selectedTouched = true;
  }

  if (payload.total > 0) {
    updateStripLoadStatusUI(`正在载入 ${Math.min(payload.current || 0, payload.total)} / ${payload.total}…`);
  }
  if (selectedTouched) {
    updateSelection({ animatePreview: false, scrollThumb: false, focusMap: true });
  } else {
    scheduleSyncHistoryThrottled();
  }
}

function applyProgressiveItemFailed(payload) {
  if (!payload || payload.sessionId !== folderLoadSessionId) return;
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) return;

  const failedKeys = new Set(items.map((item) => normalizeClientPathKey(item.path)));
  failedLoadItems.push(...items);

  // 保存按路径映射的选中与主选中引用，移除失败项后安全重建索引。
  const oldPrimaryPath = normalizeClientPathKey(state.photos[state.selectedIndex]?.filePath);
  const oldSelectedPaths = new Set(
    Array.from(state.selectedIndices)
      .map((i) => normalizeClientPathKey(state.photos[i]?.filePath))
      .filter(Boolean)
  );
  const oldAnchorPath = normalizeClientPathKey(state.photos[state.selectionAnchor]?.filePath);
  const oldPathByIndex = state.photos.map((photo) => normalizeClientPathKey(photo?.filePath));

  state.photos = state.photos.filter((photo) => !failedKeys.has(normalizeClientPathKey(photo?.filePath)));

  if (state.photos.length === 0) {
    // 渐进加载途中首批全失败时不立即 setEmptyState，避免丢弃后续批次；等 load-complete 统一收口。
    els.filmstripTrack.replaceChildren();
    clearActiveMarker();
    clearSelectionMarkers();
    updateFilmCount();
    updateStripFailUI();
    return;
  }

  const newIndexByPath = new Map(state.photos.map((photo, idx) => [normalizeClientPathKey(photo?.filePath), idx]));
  const remapHistory = (stack) =>
    stack
      .map((entry) => ({
        ...entry,
        items: entry.items
          .map((item) => {
            const p = oldPathByIndex[item.index];
            const nextIdx = p ? newIndexByPath.get(p) : undefined;
            return nextIdx === undefined ? null : { ...item, index: nextIdx };
          })
          .filter(Boolean),
      }))
      .filter((entry) => entry.items.length > 0);
  history.undoStack = remapHistory(history.undoStack);
  history.redoStack = remapHistory(history.redoStack);

  const nextSelected = new Set();
  oldSelectedPaths.forEach((p) => {
    const ni = newIndexByPath.get(p);
    if (ni !== undefined) nextSelected.add(ni);
  });
  let nextPrimary = newIndexByPath.get(oldPrimaryPath);
  if (nextPrimary === undefined) nextPrimary = 0;
  if (nextSelected.size === 0) nextSelected.add(nextPrimary);

  state.selectedIndices = nextSelected;
  state.selectedIndex = nextPrimary;
  state.selectionAnchor = newIndexByPath.get(oldAnchorPath) ?? nextPrimary;

  // 增量移除失败项 DOM 节点，避免整条 buildFilmstrip() 重绘卡顿。
  const removedIndices = [];
  for (let i = 0; i < oldPathByIndex.length; i += 1) {
    if (failedKeys.has(oldPathByIndex[i])) removedIndices.push(i);
  }
  for (let i = removedIndices.length - 1; i >= 0; i -= 1) {
    els.filmstripTrack.children[removedIndices[i]]?.remove();
  }
  Array.from(els.filmstripTrack.children).forEach((btn, idx) => {
    btn.dataset.index = String(idx);
    const badge = btn.querySelector('.thumb-index');
    if (badge) badge.textContent = formatIndex(idx);
    const photo = state.photos[idx];
    if (photo) {
      const loc = photo.location;
      const gps = getPhotoGps(photo);
      const placeLabel = loc ? `，${loc.name}` : gps ? '，含 GPS 信息' : '';
      btn.setAttribute('aria-label', `第 ${idx + 1} 张：${photo.title}${placeLabel}`);
    }
  });
  updateSelection({ animatePreview: false, scrollThumb: false, focusMap: false });
  updateStripFailUI();
  if (payload.total > 0) {
    updateStripLoadStatusUI(`正在载入 ${Math.min(payload.current || 0, payload.total)} / ${payload.total}…`);
  }
}

async function handleProgressiveLoadComplete(payload) {
  if (!payload || payload.sessionId !== folderLoadSessionId) return;
  if (syncHistoryThrottleTimer) {
    window.clearTimeout(syncHistoryThrottleTimer);
    syncHistoryThrottleTimer = 0;
  }
  folderProgressiveLoading = false;
  updateStripLoadStatusUI('');
  if (payload.error) {
    showToast(`载入文件夹出错：${payload.error}`, 'error', 4200);
  }
  if (Array.isArray(payload.failedItems) && payload.failedItems.length > 0 && failedLoadItems.length === 0) {
    failedLoadItems = payload.failedItems;
    updateStripFailUI();
  }
  // 清理因异常中断仍停留在 loading 状态的残留占位项，防止选区与操作按钮被永久锁死。
  const stuckLoading = state.photos.filter((photo) => photo?.loadStatus === 'loading');
  if (stuckLoading.length > 0) {
    const reason = payload.error || '加载中断，未能完成读取';
    for (const p of stuckLoading) {
      failedLoadItems.push({ path: p.filePath, name: p.fileName || p.title, reason });
    }
    state.photos = state.photos.filter((photo) => photo?.loadStatus !== 'loading');
    if (state.photos.length > 0) {
      state.selectedIndex = Math.min(state.selectedIndex, state.photos.length - 1);
      state.selectedIndices = new Set([state.selectedIndex]);
      state.selectionAnchor = state.selectedIndex;
      buildFilmstrip();
      updateSelection({ animatePreview: false, scrollThumb: false, focusMap: false });
    }
    updateStripFailUI();
  }
  if (state.photos.length === 0) {
    setEmptyState();
    updateStripFailUI();
    return;
  }
  // 渐进加载期间始终按文件名自然序，全部载入完成后按当前设置（默认生成时间升序）自动排序。
  if (state.photos.length > 1) {
    sortPhotosInPlace({ scrollSelected: true });
  }
  updateActionState();
  if (payload.folderPath) {
    await checkAndRestoreGpsDraft(payload.folderPath);
  } else {
    draftCheckPending = false;
  }
  syncHistoryState();
}

function loadLocalFolder(result) {
  draftCheckToken += 1;
  if (gpsDraftSaveTimer) {
    window.clearTimeout(gpsDraftSaveTimer);
    gpsDraftSaveTimer = 0;
  }
  if (syncHistoryThrottleTimer) {
    window.clearTimeout(syncHistoryThrottleTimer);
    syncHistoryThrottleTimer = 0;
  }
  clearStripFailUI();
  const isProgressive = Boolean(result.progressive);
  folderLoadSessionId = Number(result.sessionId) || 0;
  folderProgressiveLoading = isProgressive;
  currentFolderPathClient = result.folderPath || '';
  draftPreservedForFolder = '';
  draftCheckPending = Boolean(result.folderPath && !result.stats);

  const images = Array.isArray(result.images) ? result.images : [];

  state.mode = 'local';
  state.albumName = result.folderName || '本地文件夹';
  state.photos = images.map((image, index) => mapServerImageToPhoto(image, index));
  state.selectedIndex = 0;
  state.selectedIndices = new Set([0]);
  state.selectionAnchor = 0;

  if (isProgressive && images.length > 0) {
    updateStripLoadStatusUI(`正在载入 0 / ${images.length}…`);
  } else {
    updateStripLoadStatusUI('');
  }

  // 打开新文件夹会替换照片列表：清空之前的临时 GPS 赋值与撤销 / 重做历史。
  // 暂缓草稿写入，防止在检查并提示恢复未保存草稿前误删草稿文件。
  suppressDraftSave = true;
  try {
    resetGpsSession();
    applyModeUI();
    buildFilmstrip();
    if (!isProgressive && state.photos.length > 1) {
      sortPhotosInPlace({ scrollSelected: false });
    }
    els.filmstripTrack.scrollLeft = 0;
    updateSelection({ animatePreview: false, scrollThumb: false, focusMap: true });
  } finally {
    suppressDraftSave = false;
  }
  // 同步定位资源管理器目录树并展开子目录（不自动切换左下角标签页，完全由用户手动控制）。
  if (result.folderPath) {
    void revealFolderInExplorer(result.folderPath);
  }
  window.requestAnimationFrame(updateStripButtons);
  if (result.folderPath && !result.stats && !isProgressive) {
    void checkAndRestoreGpsDraft(result.folderPath);
  }
}

/** 当前内存是否存在未写入文件的临时 GPS 赋值。 */
function hasUnsavedGps() {
  return state.photos.some((photo) => hasValidGps(photo?.tempGps));
}

/** 把界面切换到「没有打开文件夹」的空状态，并清空预览 / EXIF / 胶片条 / 地图 Marker。 */
function setEmptyState() {
  if (syncHistoryThrottleTimer) {
    window.clearTimeout(syncHistoryThrottleTimer);
    syncHistoryThrottleTimer = 0;
  }
  if (gpsDraftSaveTimer) {
    window.clearTimeout(gpsDraftSaveTimer);
    gpsDraftSaveTimer = 0;
  }
  folderProgressiveLoading = false;
  folderLoadSessionId = 0;
  draftCheckPending = false;
  draftPreservedForFolder = '';
  currentFolderPathClient = '';
  updateStripLoadStatusUI('');
  setFilmstripExpanded(false);
  state.mode = 'empty';
  state.albumName = '未打开文件夹';
  state.photos = [];
  state.selectedIndex = 0;
  state.selectedIndices = new Set();
  state.selectionAnchor = 0;

  resetGpsSession();
  clearActiveMarker();
  if (els.previewImage) {
    els.previewImage.removeAttribute('src');
    els.previewImage.alt = '';
  }
  if (els.previewCounter) els.previewCounter.textContent = '— / —';
  if (els.previewIndex) els.previewIndex.textContent = '—';
  if (els.previewTitle) els.previewTitle.textContent = '尚未打开文件夹';
  if (els.previewLocation) els.previewLocation.textContent = '—';
  if (els.exifTableBody) els.exifTableBody.replaceChildren();
  if (els.mapChipText) els.mapChipText.textContent = '尚未打开文件夹';
  if (els.mapCoordChip) els.mapCoordChip.hidden = true;
  headerTargetGps = null;
  if (els.mapHeaderCoords) els.mapHeaderCoords.textContent = '—';
  if (els.mapSpotKicker) els.mapSpotKicker.textContent = '当前状态';
  if (els.mapSpotTitle) els.mapSpotTitle.textContent = '尚未打开文件夹';
  if (els.mapSpotCoords) els.mapSpotCoords.textContent = '打开文件夹后显示照片坐标';
  if (els.filmstripTrack) els.filmstripTrack.replaceChildren();
  updateFilmCount();
  applyModeUI();
  updateActionState();
  renderExplorerTree();
  document.title = 'FutoGeo';
  window.requestAnimationFrame(updateStripButtons);
}

/* --------------------------------------------------------------------------
   左下角标签切换 & 资源管理器文件夹树
   -------------------------------------------------------------------------- */

let leftBottomTab = 'exif'; // 'exif' | 'explorer'
const explorerState = {
  rootsLoaded: false,
  rootsLoading: false,
  rootsPromise: null,
  myComputerExpanded: true,
  roots: [], // root node objects
  nodesByKey: new Map(), // normalizedPath -> node
  selectedKey: '',
  contextNode: null,
  revealToken: 0,
};

function setLeftBottomTab(tab, { persist = false } = {}) {
  const next = tab === 'explorer' ? 'explorer' : 'exif';
  leftBottomTab = next;
  const isExif = next === 'exif';

  els.exifTabExif?.classList.toggle('is-active', isExif);
  els.exifTabExif?.setAttribute('aria-selected', String(isExif));
  els.exifTabExplorer?.classList.toggle('is-active', !isExif);
  els.exifTabExplorer?.setAttribute('aria-selected', String(!isExif));

  if (els.exifBody) els.exifBody.hidden = !isExif;
  if (els.explorerBody) els.explorerBody.hidden = isExif;
  if (els.explorerRefreshRootsBtn) els.explorerRefreshRootsBtn.hidden = isExif;

  if (persist) {
    api?.saveLayoutState?.({ leftBottomTab: next }).catch(() => {});
  }

  if (!isExif) {
    void ensureExplorerRootsLoaded().then(() => {
      if (currentFolderPathClient) {
        const key = normalizeExplorerPathKey(currentFolderPathClient);
        if (!explorerState.nodesByKey.has(key)) {
          void revealFolderInExplorer(currentFolderPathClient);
        } else {
          scrollExplorerNodeIntoView(key);
        }
      }
    });
  }
}

function normalizeExplorerPathKey(dirPath) {
  const raw = String(dirPath || '').trim().replace(/\//g, '\\');
  if (!raw) return '';
  if (/^[a-zA-Z]:\\?$/.test(raw)) return `${raw[0].toLowerCase()}:\\`;
  const trimmed = raw.replace(/\\+$/, '');
  return trimmed.toLowerCase();
}

function createExplorerNode({ name, path: nodePath, kind = 'folder', isNetwork = false, remotePath = '' }) {
  const key = normalizeExplorerPathKey(nodePath);
  const existing = explorerState.nodesByKey.get(key);
  if (existing) {
    existing.name = name || existing.name;
    existing.path = nodePath || existing.path;
    existing.kind = kind || existing.kind;
    existing.isNetwork = Boolean(isNetwork || existing.isNetwork);
    if (remotePath) existing.remotePath = remotePath;
    return existing;
  }
  const node = {
    key,
    name,
    path: nodePath,
    kind,
    isNetwork: Boolean(isNetwork),
    remotePath,
    expanded: false,
    loaded: false,
    loading: false,
    children: [],
  };
  explorerState.nodesByKey.set(key, node);
  return node;
}

async function ensureExplorerRootsLoaded({ force = false } = {}) {
  if (!api?.listExplorerRoots) return;
  if (explorerState.rootsPromise && !force) return explorerState.rootsPromise;
  if (explorerState.rootsLoaded && !force) return;

  explorerState.rootsLoading = true;
  if (els.explorerRefreshRootsBtn) els.explorerRefreshRootsBtn.disabled = true;
  renderExplorerTree();

  const task = (async () => {
    try {
      const res = await api.listExplorerRoots();
      const list = Array.isArray(res?.roots) ? res.roots : [];
      const nextRoots = list.map((item) =>
        createExplorerNode({
          name: item.name || item.path,
          path: item.path,
          kind: item.kind || 'drive',
          isNetwork: Boolean(item.isNetwork),
          remotePath: item.remotePath || '',
        })
      );
      explorerState.roots = nextRoots;
      explorerState.rootsLoaded = true;
    } catch {
      explorerState.rootsLoaded = true;
    } finally {
      explorerState.rootsLoading = false;
      explorerState.rootsPromise = null;
      if (els.explorerRefreshRootsBtn) els.explorerRefreshRootsBtn.disabled = false;
      renderExplorerTree();
    }
  })();

  explorerState.rootsPromise = task;
  return task;
}

async function loadExplorerSubdirs(node, { force = false, silentAlert = false } = {}) {
  if (!node || !api?.listExplorerSubdirs) return false;
  if (node.loading) return false;
  if (node.loaded && !force) return true;

  node.loading = true;
  renderExplorerTree();
  try {
    const res = await api.listExplorerSubdirs(node.path, { isNetwork: node.isNetwork });
    if (!res?.ok) {
      node.loading = false;
      renderExplorerTree();
      if (!silentAlert && (res?.timedOut || node.isNetwork)) {
        await api.showExplorerAlert?.({
          type: 'warning',
          title: res?.timedOut ? '访问网络资源超时' : '无法访问目录',
          message: `无法展开「${node.name || node.path}」`,
          detail: res?.error || '请检查网络连接或访问权限。',
        });
      } else if (!silentAlert && res?.error) {
        showToast(`无法展开目录：${res.error}`, 'warning', 3000);
      }
      return false;
    }
    const entries = Array.isArray(res.entries) ? res.entries : [];
    node.children = entries.map((entry) =>
      createExplorerNode({
        name: entry.name,
        path: entry.path,
        kind: 'folder',
        isNetwork: node.isNetwork,
      })
    );
    node.loaded = true;
    node.loading = false;
    renderExplorerTree();
    return true;
  } catch (error) {
    node.loading = false;
    renderExplorerTree();
    if (!silentAlert) {
      showToast(`读取目录失败：${getErrorMessage(error)}`, 'warning', 3000);
    }
    return false;
  }
}

async function toggleExplorerNode(node) {
  if (!node || node.loading) return;
  if (node.expanded) {
    node.expanded = false;
    renderExplorerTree();
    return;
  }
  const ok = await loadExplorerSubdirs(node);
  if (ok) {
    node.expanded = true;
    renderExplorerTree();
  }
}

function splitPathAncestors(folderPath) {
  const raw = String(folderPath || '').trim().replace(/\//g, '\\');
  if (!raw) return [];

  // Windows UNC: \\server\share\sub1\sub2
  if (raw.startsWith('\\\\')) {
    const parts = raw.slice(2).split('\\').filter(Boolean);
    if (parts.length < 2) return [raw];
    const root = `\\\\${parts[0]}\\${parts[1]}`;
    const chain = [root];
    let curr = root;
    for (let i = 2; i < parts.length; i += 1) {
      curr = `${curr}\\${parts[i]}`;
      chain.push(curr);
    }
    return chain;
  }

  // Windows 盘符: E:\dir1\dir2
  const driveMatch = /^([a-zA-Z]:)(?:\\(.*))?$/.exec(raw);
  if (driveMatch) {
    const driveRoot = `${driveMatch[1].toUpperCase()}\\`;
    const rest = (driveMatch[2] || '').split('\\').filter(Boolean);
    const chain = [driveRoot];
    let curr = driveRoot;
    for (const seg of rest) {
      curr = curr.endsWith('\\') ? `${curr}${seg}` : `${curr}\\${seg}`;
      chain.push(curr);
    }
    return chain;
  }

  // POSIX 路径兜底
  const segs = raw.split('/').filter(Boolean);
  const chain = ['/'];
  let curr = '';
  for (const seg of segs) {
    curr = `${curr}/${seg}`;
    chain.push(curr);
  }
  return chain;
}

async function revealFolderInExplorer(folderPath) {
  if (!folderPath) return;
  const token = ++explorerState.revealToken;
  await ensureExplorerRootsLoaded();
  if (token !== explorerState.revealToken) return;

  const chain = splitPathAncestors(folderPath);
  if (chain.length === 0) return;

  explorerState.myComputerExpanded = true;
  const rootPath = chain[0];
  const rootKey = normalizeExplorerPathKey(rootPath);
  let currentNode = explorerState.roots.find((n) => n.key === rootKey) || null;

  // 若打开的是未在列表中的 UNC 共享路径，动态挂载到此电脑下。
  if (!currentNode && rootPath.startsWith('\\\\')) {
    currentNode = createExplorerNode({
      name: rootPath,
      path: rootPath,
      kind: 'smb',
      isNetwork: true,
      remotePath: rootPath,
    });
    explorerState.roots.push(currentNode);
  }
  if (!currentNode) {
    renderExplorerTree();
    return;
  }

  for (let i = 0; i < chain.length; i += 1) {
    if (token !== explorerState.revealToken) return;
    const ok = await loadExplorerSubdirs(currentNode, { silentAlert: true });
    if (token !== explorerState.revealToken) return;
    if (!ok) break;
    currentNode.expanded = true;

    if (i + 1 < chain.length) {
      const nextKey = normalizeExplorerPathKey(chain[i + 1]);
      const child = currentNode.children.find((c) => c.key === nextKey);
      if (!child) break;
      currentNode = child;
    }
  }

  if (token !== explorerState.revealToken) return;
  explorerState.selectedKey = currentNode.key;
  renderExplorerTree();
  scrollExplorerNodeIntoView(currentNode.key);
}

function scrollExplorerNodeIntoView(nodeKey) {
  if (!nodeKey || !els.explorerTree || leftBottomTab !== 'explorer') return;
  window.requestAnimationFrame(() => {
    const row = els.explorerTree.querySelector(`.explorer-row[data-key="${CSS.escape(nodeKey)}"]`);
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}

function hideExplorerContextMenu() {
  if (els.explorerContextMenu) els.explorerContextMenu.hidden = true;
  explorerState.contextNode = null;
}

function showExplorerContextMenu(node, clientX, clientY) {
  if (!els.explorerContextMenu || !node) return;
  explorerState.contextNode = node;
  const isCurrent = Boolean(
    currentFolderPathClient && normalizeExplorerPathKey(currentFolderPathClient) === node.key
  );

  if (els.explorerCtxOpen) {
    els.explorerCtxOpen.hidden = isCurrent;
    els.explorerCtxOpen.disabled = busy.open || busy.save;
  }
  if (els.explorerCtxRefresh) {
    els.explorerCtxRefresh.hidden = !isCurrent;
    els.explorerCtxRefresh.disabled = busy.open || busy.save || folderProgressiveLoading;
  }

  els.explorerContextMenu.hidden = false;
  const menuRect = els.explorerContextMenu.getBoundingClientRect();
  const maxX = Math.max(8, window.innerWidth - menuRect.width - 8);
  const maxY = Math.max(8, window.innerHeight - menuRect.height - 8);
  els.explorerContextMenu.style.left = `${Math.min(Math.max(8, clientX), maxX)}px`;
  els.explorerContextMenu.style.top = `${Math.min(Math.max(8, clientY), maxY)}px`;
}

async function openFolderFromExplorer(node) {
  if (!node || !node.path) return;
  if (busy.open || busy.save) return;
  if (!api?.openFolderByPath) return;

  const isCurrent = Boolean(
    currentFolderPathClient && normalizeExplorerPathKey(currentFolderPathClient) === node.key
  );
  if (isCurrent) {
    showToast('当前已打开该文件夹；右键可选择「重新读取文件夹」增量刷新', 'info', 2600);
    return;
  }

  if (!(await ensureExifToolReady())) return;
  if (!(await confirmBeforeFolderAction('切换文件夹'))) return;

  setBusy('open', true);
  try {
    const result = await api.openFolderByPath(node.path, { isNetwork: node.isNetwork });
    if (!result) return;

    if (result.canceled && result.error) {
      await api.showExplorerAlert?.({
        type: 'warning',
        title: result.timedOut ? '访问网络文件夹超时' : '无法打开文件夹',
        message: `无法访问「${node.name || node.path}」`,
        detail: result.error,
      });
      return;
    }
    if (result.canceled) return;

    if (result.error) {
      showToast(result.error, 'error', 3600);
      return;
    }

    const images = Array.isArray(result.images) ? result.images : [];
    if (images.length === 0) {
      await api?.closeFolder?.().catch(() => {});
      setEmptyState();
      void revealFolderInExplorer(node.path);
      showToast(
        `「${result.folderName}」中没有可显示的照片（支持 JPG / JPEG / BMP / PNG / TIF / TIFF / DNG / CR2 / CR3 / NEF / ARW / RAF / ORF / RW2）`,
        'info',
        4600
      );
      return;
    }

    loadLocalFolder(result);
    if (result.progressive) {
      showToast(`已打开「${result.folderName}」，共 ${images.length} 张照片，正在后台读取信息…`, 'info', 2800);
    } else {
      const gpsCount = images.filter((image) => image.hasGps).length;
      showToast(
        `已载入「${result.folderName}」中的 ${images.length} 张照片 · ${gpsCount} 张含 GPS 信息`,
        'success',
        3600
      );
    }
  } catch (error) {
    showToast(`打开文件夹失败：${getErrorMessage(error)}`, 'error');
  } finally {
    hideFolderLoading();
    setBusy('open', false);
  }
}

function renderExplorerTree() {
  if (!els.explorerTree) return;
  const fragment = document.createDocumentFragment();
  const currentKey = currentFolderPathClient ? normalizeExplorerPathKey(currentFolderPathClient) : '';

  // 虚拟根节点：此电脑
  const pcRow = document.createElement('div');
  pcRow.className = 'explorer-row explorer-row-root';
  pcRow.style.setProperty('--depth', '0');
  pcRow.setAttribute('role', 'treeitem');
  pcRow.setAttribute('aria-expanded', String(explorerState.myComputerExpanded));

  const pcToggle = document.createElement('button');
  pcToggle.type = 'button';
  pcToggle.className = 'explorer-toggle';
  pcToggle.textContent = explorerState.myComputerExpanded ? '▾' : '▸';
  pcToggle.setAttribute('aria-label', explorerState.myComputerExpanded ? '收起此电脑' : '展开此电脑');
  pcToggle.addEventListener('click', (event) => {
    event.stopPropagation();
    explorerState.myComputerExpanded = !explorerState.myComputerExpanded;
    renderExplorerTree();
  });

  const pcIcon = document.createElement('span');
  pcIcon.className = 'explorer-icon';
  pcIcon.innerHTML = '<svg class="icon"><use href="#i-layers"/></svg>';

  const pcLabel = document.createElement('span');
  pcLabel.className = 'explorer-label';
  pcLabel.textContent = '此电脑';

  pcRow.append(pcToggle, pcIcon, pcLabel);
  pcRow.addEventListener('click', () => {
    explorerState.myComputerExpanded = !explorerState.myComputerExpanded;
    renderExplorerTree();
  });
  fragment.append(pcRow);

  if (explorerState.myComputerExpanded) {
    if (explorerState.rootsLoading && explorerState.roots.length === 0) {
      const loadingEl = document.createElement('div');
      loadingEl.className = 'explorer-status';
      loadingEl.style.setProperty('--depth', '1');
      loadingEl.textContent = '正在枚举磁盘与已连接网络资源…';
      fragment.append(loadingEl);
    } else if (explorerState.roots.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'explorer-status';
      emptyEl.style.setProperty('--depth', '1');
      emptyEl.textContent = '未检测到可用磁盘分区';
      fragment.append(emptyEl);
    } else {
      const appendNode = (node, depth) => {
        const isCurrent = Boolean(currentKey && node.key === currentKey);
        const isSelected = explorerState.selectedKey === node.key;
        const row = document.createElement('div');
        row.className =
          'explorer-row' +
          (isSelected ? ' is-selected' : '') +
          (isCurrent ? ' is-current-folder' : '') +
          (node.isNetwork ? ' is-network' : '');
        row.dataset.key = node.key;
        row.style.setProperty('--depth', String(depth));
        row.title = node.path;
        row.setAttribute('role', 'treeitem');
        row.setAttribute('aria-expanded', String(node.expanded));
        row.setAttribute('aria-selected', String(isSelected));

        const toggle = document.createElement('button');
        toggle.type = 'button';
        const knownEmpty = node.loaded && node.children.length === 0;
        toggle.className = `explorer-toggle${knownEmpty ? ' is-empty' : ''}`;
        toggle.textContent = node.loading ? '…' : knownEmpty ? '·' : node.expanded ? '▾' : '▸';
        toggle.setAttribute('aria-label', node.expanded ? '收起子目录' : '展开子目录');
        toggle.addEventListener('click', (event) => {
          event.stopPropagation();
          if (knownEmpty) return;
          void toggleExplorerNode(node);
        });

        const icon = document.createElement('span');
        icon.className = 'explorer-icon';
        icon.innerHTML = '<svg class="icon"><use href="#i-folder"/></svg>';

        const label = document.createElement('span');
        label.className = 'explorer-label';
        label.textContent = node.name;

        row.append(toggle, icon, label);
        if (node.isNetwork && depth === 1) {
          const netBadge = document.createElement('span');
          netBadge.className = 'explorer-badge';
          netBadge.textContent = '网络';
          row.append(netBadge);
        }
        if (isCurrent) {
          const openBadge = document.createElement('span');
          openBadge.className = 'explorer-badge explorer-badge-open';
          openBadge.textContent = '当前';
          row.append(openBadge);
        }

        // 单击仅高亮选中，绝不载入文件夹，防止误操作开销。
        row.addEventListener('click', () => {
          explorerState.selectedKey = node.key;
          renderExplorerTree();
        });
        // 双击打开该文件夹。
        row.addEventListener('dblclick', (event) => {
          event.preventDefault();
          event.stopPropagation();
          explorerState.selectedKey = node.key;
          void openFolderFromExplorer(node);
        });
        // 右键弹出打开 / 重新读取菜单。
        row.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          event.stopPropagation();
          explorerState.selectedKey = node.key;
          renderExplorerTree();
          showExplorerContextMenu(node, event.clientX, event.clientY);
        });

        fragment.append(row);

        if (node.expanded) {
          if (node.loading && node.children.length === 0) {
            const st = document.createElement('div');
            st.className = 'explorer-status';
            st.style.setProperty('--depth', String(depth + 1));
            st.textContent = '正在读取子目录…';
            fragment.append(st);
          } else {
            for (const child of node.children) {
              appendNode(child, depth + 1);
            }
          }
        }
      };

      for (const root of explorerState.roots) {
        appendNode(root, 1);
      }
    }
  }

  els.explorerTree.replaceChildren(fragment);
}

/**
 * 关闭文件夹 / 刷新前的未保存数据确认：返回是否应继续执行后续动作。
 * 三选一：保存 GPS（先保存，成功才继续）/ 不保存并继续 / 取消。
 */
async function confirmBeforeFolderAction(verb) {
  if (!hasUnsavedGps()) return true;
  let action = 'cancel';
  try {
    const result = await api?.confirmFolderAction?.({ verb });
    action = result?.action || 'cancel';
  } catch {
    action = 'cancel';
  }
  if (action === 'cancel') return false;
  if (action === 'discard') return true;

  // 先保存：保存流程结束后仍有未写入的临时坐标，则说明未全部成功，中止后续动作。
  await handleSaveGps();
  if (hasUnsavedGps()) {
    showToast('仍有坐标未能写入，已取消本次操作', 'warning', 3600);
    return false;
  }
  return true;
}

/** 关闭当前文件夹：退出对其访问，清空预览 / EXIF / 胶片条，回到空状态。 */
async function handleCloseFolder() {
  if (busy.open || busy.save) return;
  if (state.mode === 'empty') {
    showToast('当前没有打开的文件夹', 'info', 2200);
    return;
  }
  if (!(await confirmBeforeFolderAction('关闭文件夹'))) return;

  setBusy('open', true);
  const closingFolder = currentFolderPathClient;
  try {
    clearGpsDraftNow(closingFolder);
    const result = await api?.closeFolder?.();
    if (result && result.ok === false) {
      showToast(result.error || '关闭文件夹失败', 'error', 3200);
      return;
    }
    setEmptyState();
    clearStripFailUI();
    showToast('已关闭文件夹', 'success', 2400);
  } catch (error) {
    showToast(`关闭文件夹失败：${getErrorMessage(error)}`, 'error');
  } finally {
    setBusy('open', false);
  }
}

/** 增量刷新当前文件夹：复用未变化图片的预览图，移除已删除的照片。 */
async function handleRefreshFolder() {
  if (busy.open || busy.save) return;
  if (state.mode === 'empty') {
    showToast('当前没有打开的文件夹', 'info', 2200);
    return;
  }
  if (!(await confirmBeforeFolderAction('刷新文件夹'))) return;

  setBusy('open', true);
  try {
    if (!(await ensureExifToolReady())) return;
    const result = await api?.refreshFolder?.();
    if (!result || result.canceled) {
      if (result?.error) showToast(result.error, 'warning', 3200);
      return;
    }
    if (result.error) {
      showToast(result.error, 'error', 4000);
      return;
    }

    const images = Array.isArray(result.images) ? result.images : [];
    if (images.length === 0) {
      setEmptyState();
      showToast('文件夹中没有可显示的照片，已清空胶片条', 'info', 3600);
      return;
    }

    const previousPath = state.photos[state.selectedIndex]?.filePath;
    loadLocalFolder(result);
    // 尽量保留刷新前选中的照片（按文件路径匹配）。
    if (previousPath) {
      const keptIndex = state.photos.findIndex((photo) => photo.filePath === previousPath);
      if (keptIndex >= 0) selectPhoto(keptIndex, { scrollThumb: true, animatePreview: false });
    }

    const stats = result.stats || {};
    const detail = [
      `重新读取 ${stats.refreshed || 0} 张`,
      `移除 ${stats.removed || 0} 张`,
      `复用 ${stats.reused || 0} 张预览`,
    ].join(' · ');
    showToast(`已刷新「${result.folderName}」：${detail}`, 'success', 3800);
  } catch (error) {
    showToast(`刷新文件夹失败：${getErrorMessage(error)}`, 'error');
  } finally {
    hideFolderLoading();
    setBusy('open', false);
  }
}

async function handleOpenFolder() {
  if (busy.open || busy.save) return;

  if (!api) {
    showToast('请在 Electron 中运行，以打开本地文件夹', 'info');
    return;
  }

  if (!(await ensureExifToolReady())) return;

  setBusy('open', true);
  try {
    const result = await api.openFolder();
    if (!result || result.canceled) return;

    if (result.error) {
      showToast(result.error, 'error', 3600);
      return;
    }

    const images = Array.isArray(result.images) ? result.images : [];
    if (images.length === 0) {
      await api?.closeFolder?.().catch(() => {});
      setEmptyState();
      if (result.folderPath) void revealFolderInExplorer(result.folderPath);
      showToast(
        `「${result.folderName}」中没有可显示的照片（支持 JPG / JPEG / BMP / PNG / TIF / TIFF / DNG / CR2 / CR3 / NEF / ARW / RAF / ORF / RW2）`,
        'info',
        4600
      );
      return;
    }

    loadLocalFolder(result);
    if (result.progressive) {
      showToast(`已打开「${result.folderName}」，共 ${images.length} 张照片，正在后台读取信息…`, 'info', 2800);
    } else {
      const gpsCount = images.filter((image) => image.hasGps).length;
      showToast(
        `已载入「${result.folderName}」中的 ${images.length} 张照片 · ${gpsCount} 张含 GPS 信息`,
        'success',
        3600
      );
    }
  } catch (error) {
    showToast(`打开文件夹失败：${getErrorMessage(error)}`, 'error');
  } finally {
    hideFolderLoading();
    setBusy('open', false);
  }
}

/** 显示文件夹扫描的 Loading 遮罩（由主进程在开始解析前推送）。 */
function showFolderLoading({ folderName = '' } = {}) {
  if (!els.loadingOverlay) return;
  if (els.loadingTitle) {
    els.loadingTitle.textContent = folderName ? `正在载入「${folderName}」…` : '正在读取照片…';
  }
  if (els.loadingSub) els.loadingSub.textContent = '正在解析 EXIF 与预览图，文件较多时可能需要几秒';
  els.loadingOverlay.hidden = false;
}

/** 更新 Loading 遮罩中的分阶段进度文案。 */
function updateFolderLoadingProgress({ stage = '', current = 0, total = 0, detail = '' } = {}) {
  if (!els.loadingSub) return;
  const done = Math.max(0, Number(current) || 0);
  const all = Math.max(0, Number(total) || 0);
  const labels = {
    metadata: '正在读取元数据',
    sidecar: '正在读取 RAW 伴生文件',
    preview: '正在提取预览图',
  };
  const label = labels[stage] || '正在处理照片';
  const suffix = all > 0 ? `（${done} / ${all}）` : '';
  els.loadingSub.textContent = `${label}${suffix}${detail ? ` · ${detail}` : ''}…`;
}

/** 隐藏文件夹扫描的 Loading 遮罩。 */
function hideFolderLoading() {
  if (!els.loadingOverlay) return;
  els.loadingOverlay.hidden = true;
}

/** 显示批量保存 GPS 的进度提示。 */
function showSaveProgress({ current = 0, total = 0, fileName = '' } = {}) {
  if (!els.saveProgress) return;
  const totalCount = Math.max(0, Number(total) || 0);
  const done = Math.min(Math.max(0, Number(current) || 0), totalCount);
  const percent = totalCount > 0 ? Math.round((done / totalCount) * 100) : 0;
  els.saveProgress.hidden = false;
  els.saveProgressText.textContent =
    totalCount > 0
      ? `正在保存 GPS（${done} / ${totalCount}）${fileName ? ` · ${fileName}` : ''}`
      : '正在保存 GPS…';
  els.saveProgressBar.style.width = `${percent}%`;
  if (done === 0 && els.saveProgressCancel) {
    els.saveProgressCancel.disabled = false;
    els.saveProgressCancel.textContent = '取消保存';
  }
}

/** 隐藏批量保存 GPS 的进度提示。 */
function hideSaveProgress() {
  if (!els.saveProgress) return;
  els.saveProgress.hidden = true;
  els.saveProgressBar.style.width = '0%';
  if (els.saveProgressCancel) {
    els.saveProgressCancel.disabled = true;
    els.saveProgressCancel.textContent = '取消保存';
  }
}

/** 已写入磁盘的坐标不再是临时赋值：从撤销 / 重做历史中移除对应照片的条目。 */
function stripSavedFromHistory(savedIndices) {
  if (savedIndices.size === 0) return;
  const prune = (stack) =>
    stack
      .map((entry) => ({
        ...entry,
        items: entry.items.filter((item) => !savedIndices.has(item.index)),
      }))
      .filter((entry) => entry.items.length > 0);
  history.undoStack = prune(history.undoStack);
  history.redoStack = prune(history.redoStack);
}

/**
 * 把主进程返回的批量保存结果写回内存数据：
 * 成功项把临时坐标转为照片自身 GPS 并清除临时赋值；失败项保留临时赋值与地图 Marker。
 */
function applyGpsSaveResults(results) {
  const succeeded = [];
  const failed = [];
  const savedIndices = new Set();

  (Array.isArray(results) ? results : []).forEach((item) => {
    const index = Number(item?.index);
    const photo = Number.isInteger(index) ? state.photos[index] : null;
    const fileName = photo?.fileName || photo?.title || '未知文件';

    if (item?.ok && photo) {
      const latitude = Number(item.latitude);
      const longitude = Number(item.longitude);
      const altitude = item.altitude === null || item.altitude === undefined ? null : Number(item.altitude);
      if (hasValidGps({ latitude, longitude })) {
        photo.gps = { latitude, longitude, altitude: Number.isFinite(altitude) ? altitude : null };
        photo.gpsSource = item.kind === 'xmp-sidecar' ? 'xmp' : 'exif';
        photo.hasGps = true;
        photo.tempGps = null;
        savedIndices.add(index);
        succeeded.push({ ...item, index, fileName });
        return;
      }
    }

    failed.push({
      ...item,
      index: Number.isInteger(index) ? index : -1,
      fileName,
      error: item?.error || '写入失败',
    });
  });

  if (savedIndices.size > 0) {
    stripSavedFromHistory(savedIndices);
    refreshAllThumbPins();
    syncHistoryState();
    if (state.photos.length > 0) {
      updateSelection({ animatePreview: false, scrollThumb: false, focusMap: false });
    } else {
      syncGroupMarkers();
      updateActionState();
    }
  }

  return { succeeded, failed };
}

/** 根据成功 / 失败项构造保存结果对话框内容。 */
function buildSaveResultDialog({ succeeded, failed, canceled = false, timedOut = false }) {
  const total = succeeded.length + failed.length;
  const xmpCount = succeeded.filter((item) => item.kind === 'xmp-sidecar').length;
  const xmpReloadedCount = succeeded.filter((item) => item.xmpReloaded === true).length;
  const canceledCount = failed.filter((item) => item.canceled === true).length;
  const timeoutCount = failed.filter((item) => item.timedOut === true).length;
  const detailLines = [];

  if (failed.length > 0) {
    detailLines.push('以下照片未写入（仍保留临时坐标，可稍后重试）：');
    const shown = failed.slice(0, 20);
    shown.forEach((item) => {
      detailLines.push(`· ${item.fileName}：${item.error}`);
    });
    if (failed.length > shown.length) {
      detailLines.push(`· …… 另有 ${failed.length - shown.length} 张未列出`);
    }
  }
  if (canceledCount > 0 || timeoutCount > 0) {
    const notes = [];
    if (canceledCount > 0) notes.push(`${canceledCount} 张因取消保存而未写入`);
    if (timeoutCount > 0) notes.push(`${timeoutCount} 张因 ExifTool 超时而失败`);
    detailLines.push('', notes.join('；') + '（临时坐标均已保留）。');
  }
  if (xmpCount > 0) {
    if (detailLines.length > 0) detailLines.push('');
    detailLines.push(`${xmpCount} 张专有 RAW 照片已写入同目录同名 .xmp 伴生文件，原文件未作修改。`);
  }
  if (xmpReloadedCount > 0) {
    detailLines.push(`其中 ${xmpReloadedCount} 张因检测到 XMP 被外部程序改动，已重新载入最新文件后再写入 GPS。`);
  }

  if (canceled && failed.length > 0) {
    return {
      type: 'warning',
      title: '保存 GPS 已取消',
      message: `已取消保存：成功写入 ${succeeded.length} 张，${failed.length} 张未写入（临时坐标已保留）。`,
      detail: detailLines.join('\n'),
    };
  }
  if (failed.length === 0) {
    return {
      type: 'info',
      title: '保存 GPS 完成',
      message: `已成功将 ${succeeded.length} 张照片的坐标写入文件。`,
      detail: detailLines.join('\n'),
    };
  }
  if (succeeded.length === 0) {
    return {
      type: 'error',
      title: '保存 GPS 失败',
      message: `${total} 张照片均未能写入 GPS 坐标，临时坐标已保留。`,
      detail: detailLines.join('\n'),
    };
  }
  return {
    type: 'warning',
    title: '保存 GPS 部分完成',
    message: `成功写入 ${succeeded.length} 张，失败 ${failed.length} 张。失败的照片保留临时坐标，可修正后重试。`,
    detail: detailLines.join('\n'),
  };
}

async function showSaveResultDialog(payload) {
  if (!api?.showGpsSaveResult) return;
  try {
    await api.showGpsSaveResult(payload);
  } catch {
    // 对话框展示失败时忽略，界面已有 Toast 提示。
  }
}

async function handleSaveGps() {
  if (folderProgressiveLoading) {
    showToast('正在载入照片信息，请等待完成后再保存 GPS', 'warning', 2600);
    return;
  }
  if (busy.open || busy.save) return;

  const items = [];
  state.photos.forEach((photo, index) => {
    if (!hasValidGps(photo?.tempGps)) return;
    const temp = photo.tempGps;
    items.push({
      index,
      filePath: photo.filePath || '',
      fileName: photo.fileName || photo.title || '',
      latitude: Number(temp.latitude),
      longitude: Number(temp.longitude),
      altitude: Number.isFinite(temp.altitude) ? Number(temp.altitude) : null,
    });
  });

  if (items.length === 0) {
    showToast('没有需要保存的坐标赋值', 'info', 2200);
    return;
  }
  if (!api?.saveGpsToFiles) {
    showToast('请在 Electron 中运行，以保存 GPS 信息', 'info', 2400);
    return;
  }
  if (items.some((item) => item.filePath) && !(await ensureExifToolReady())) return;

  setBusy('save', true);

  // 保存前先弹出原生确认对话框，防止误触直接修改文件；取消后保持临时赋值不变。
  let confirmed = false;
  try {
    const confirmResult = api.confirmSaveGps ? await api.confirmSaveGps({ items }) : { confirmed: true };
    confirmed = Boolean(confirmResult?.confirmed);
  } catch {
    confirmed = false;
  }
  if (!confirmed) {
    setBusy('save', false);
    return;
  }

  hideMapContextMenu();
  showSaveProgress({ current: 0, total: items.length, fileName: items[0].fileName });

  let response = null;
  let requestError = '';
  try {
    response = await api.saveGpsToFiles({ items });
  } catch (error) {
    requestError = getErrorMessage(error);
  } finally {
    hideSaveProgress();
    setBusy('save', false);
  }

  if (requestError) {
    showToast(`保存 GPS 失败：${requestError}`, 'error', 3600);
    await showSaveResultDialog({
      type: 'error',
      title: '保存 GPS 失败',
      message: '保存 GPS 时发生错误，照片未写入坐标。',
      detail: requestError,
    });
    return;
  }

  const results = Array.isArray(response?.results) ? response.results : [];
  if (!response?.ok && results.length === 0) {
    const message = response?.error || '保存 GPS 失败';
    showToast(message, 'error', 3600);
    await showSaveResultDialog({
      type: 'error',
      title: '保存 GPS 失败',
      message: '保存 GPS 时发生错误，照片未写入坐标。',
      detail: message,
    });
    return;
  }

  const { succeeded, failed } = applyGpsSaveResults(results);
  const dialog = buildSaveResultDialog({
    succeeded,
    failed,
    canceled: Boolean(response?.canceled),
    timedOut: Boolean(response?.timedOut),
  });

  if (response?.canceled) {
    showToast(`保存已取消：已写入 ${succeeded.length} 张，其余保留临时坐标`, 'warning', 3600);
  } else if (failed.length === 0) {
    showToast(`已保存 ${succeeded.length} 张照片的 GPS 坐标`, 'success', 3200);
  } else if (succeeded.length === 0) {
    showToast(`${failed.length} 张照片写入失败，临时坐标已保留`, 'error', 3600);
  } else {
    showToast(`已保存 ${succeeded.length} 张，${failed.length} 张失败（保留临时坐标）`, 'warning', 3800);
  }

  await showSaveResultDialog(dialog);
}

/* --------------------------------------------------------------------------
   设置面板
   -------------------------------------------------------------------------- */

function cloneSettings(value) {
  return JSON.parse(JSON.stringify(value));
}

function getCheckedRadioValue(name, fallback) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value || fallback;
}

function updateConfigPathNote() {
  if (!els.configPathNote) return;
  const mode = getCheckedRadioValue('configPathMode', 'userData');
  const target = mode === 'portable'
    ? configPaths.portable
    : configPaths.defaultUserData || configPaths.userData;
  els.configPathNote.textContent = target
    ? `切换后立即迁移配置，下次启动自动沿用：${target}`
    : '切换后会立即迁移配置，下次启动自动沿用；路径信息尚未加载';
}

function updateFolderBehaviorFields() {
  const custom = getCheckedRadioValue('folderBehaviorMode', 'last') === 'custom';
  if (els.setCustomFolderPath) els.setCustomFolderPath.disabled = !custom;
  if (els.chooseFolderBtn) els.chooseFolderBtn.disabled = !custom;
}

function fillGeneralSettingsForm(source = generalSettings) {
  const s = source || DEFAULT_GENERAL_SETTINGS;
  const mode = s.configPathMode === 'portable' ? 'portable' : 'userData';
  const configRadio = document.querySelector(`input[name="configPathMode"][value="${mode}"]`);
  if (configRadio) configRadio.checked = true;

  if (els.exifToolStatus) {
    if (api?.getExifToolStatus) {
      api.getExifToolStatus()
        .then((status) => {
          if (!els.exifToolStatus) return;
          els.exifToolStatus.textContent = status?.ok
            ? `已就绪 · ${status.path}`
            : `缺失：${status?.missing || 'exiftool.exe / exiftool_files'}`;
        })
        .catch(() => {});
    } else {
      els.exifToolStatus.textContent = '固定从 bin 目录加载';
    }
  }

  const behavior = s.folderBehavior || {};
  const behaviorRadio = document.querySelector(`input[name="folderBehaviorMode"][value="${['last', 'pictures', 'custom'].includes(behavior.mode) ? behavior.mode : 'last'}"]`);
  if (behaviorRadio) behaviorRadio.checked = true;
  if (els.setCustomFolderPath) els.setCustomFolderPath.value = behavior.customPath || '';

  if (els.setCacheDir) els.setCacheDir.value = s.cacheDir || '';
  if (els.setCacheLimitMb) {
    const val = s.cacheLimitMb !== undefined && s.cacheLimitMb !== null ? String(s.cacheLimitMb) : '1024';
    els.setCacheLimitMb.value = ['512', '1024', '2048', '5120', '0'].includes(val) ? val : '1024';
  }
  const proxy = s.proxy || {};
  if (els.setProxyEnabled) els.setProxyEnabled.checked = Boolean(proxy.enabled);
  if (els.setProxyUrl) els.setProxyUrl.value = proxy.url || '';
  if (els.setProxyUser) els.setProxyUser.value = proxy.username || '';
  if (els.setProxyPass) els.setProxyPass.value = proxy.password || '';
  if (els.cacheStatus) els.cacheStatus.textContent = '';
  updateConfigPathNote();
  updateFolderBehaviorFields();
}

function collectGeneralSettingsForm() {
  return {
    configPathMode: getCheckedRadioValue('configPathMode', 'userData') === 'portable' ? 'portable' : 'userData',
    folderBehavior: {
      mode: getCheckedRadioValue('folderBehaviorMode', 'last') || 'last',
      customPath: els.setCustomFolderPath?.value || '',
    },
    cacheDir: els.setCacheDir?.value || '',
    cacheLimitMb: Number(els.setCacheLimitMb?.value ?? 1024),
    proxy: {
      enabled: Boolean(els.setProxyEnabled?.checked),
      url: (els.setProxyUrl?.value || '').trim(),
      username: (els.setProxyUser?.value || '').trim(),
      password: els.setProxyPass?.value || '',
    },
  };
}

async function chooseDefaultFolder() {
  if (!api?.chooseFolder) return;
  const result = await api.chooseFolder();
  if (!result || result.canceled) return;
  if (els.setCustomFolderPath) els.setCustomFolderPath.value = result.path || '';
  captureSettingsTab('general');
}

async function chooseCacheDirectory() {
  if (!api?.chooseCacheDir) return;
  const result = await api.chooseCacheDir();
  if (!result || result.canceled) return;
  if (els.setCacheDir) els.setCacheDir.value = result.path || '';
  if (els.cacheStatus) els.cacheStatus.textContent = '修改后请点击保存';
  captureSettingsTab('general');
}

async function clearPreviewCache() {
  if (!api?.clearPreviewCache) return;
  if (els.clearCacheBtn) els.clearCacheBtn.disabled = true;
  try {
    const result = await api.clearPreviewCache();
    if (els.cacheStatus) {
      els.cacheStatus.textContent = result?.ok
        ? `已清理 ${result.removed || 0} 项缓存`
        : '清理失败';
    }
    if (result?.ok) showToast(`已清理 ${result.removed || 0} 项预览缓存`, 'success', 2600);
  } catch (error) {
    if (els.cacheStatus) els.cacheStatus.textContent = `清理失败：${getErrorMessage(error)}`;
  } finally {
    if (els.clearCacheBtn) els.clearCacheBtn.disabled = false;
  }
}

async function openExifToolDownload(event) {
  event?.preventDefault();
  const url = 'https://exiftool.org/';
  if (api?.openExternal) {
    await api.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/** 读取 EXIF / 写入 GPS 前检查 bin 目录 ExifTool；缺失时弹窗指引放入 bin 目录并给出下载链接。 */
async function ensureExifToolReady() {
  if (!api?.getExifToolStatus) return true;
  let status = null;
  try {
    status = await api.getExifToolStatus();
  } catch {
    return true;
  }
  if (status?.ok !== false) return true;

  try {
    await api.confirmExifToolSetup?.();
  } catch {
    // 忽略。
  }
  showToast('bin 目录缺少可用的 ExifTool，请补充后重试', 'warning', 3400);
  return false;
}

function updateSettingsBadge(source = mapServices || DEFAULT_MAP_SERVICES) {
  if (!els.settingsCrsBadge) return;
  els.settingsCrsBadge.textContent =
    source?.autoGcjCorrection === false
      ? '当前：已关闭 GCJ-02 纠偏（国内源坐标可能偏移）'
      : '当前：国内源使用 GCJ-02 纠偏';
}

/** 设置面板中可选的接口：内置源 + 已填配置的扩展源（即使尚未启用）。 */
function getSettingsProviderOptions(services = mapServices || DEFAULT_MAP_SERVICES) {
  const providers = [...MAP_PROVIDERS];
  if (services.tianditu?.token || services.tianditu?.enabled) {
    providers.push(buildTiandituProvider(services.tianditu.token || ''));
  }
  if (services.mapbox?.token || services.mapbox?.enabled) {
    providers.push(buildMapboxProvider(services.mapbox.token || '', services.mapbox.style));
  }
  if ((services.customXyz?.name && services.customXyz?.url) || services.customXyz?.enabled) {
    providers.push(buildCustomProvider(services.customXyz));
  }
  return providers;
}

function fillProviderSelect(select, providers, value) {
  if (!select) return;
  select.replaceChildren();
  providers.forEach((provider) => {
    const option = document.createElement('option');
    option.value = provider.id;
    option.textContent = provider.name;
    select.append(option);
  });
  select.value = providers.some((provider) => provider.id === value)
    ? value
    : providers[0]?.id || '';
}

/** 自动切换关闭时，两个区域默认底图仍可见但不可编辑。 */
function updateRegionProviderFields() {
  const disabled = !els.setAutoSwitchRegion?.checked;
  if (els.setDomesticProvider) els.setDomesticProvider.disabled = disabled;
  if (els.setOverseasProvider) els.setOverseasProvider.disabled = disabled;
}

/** 三个默认底图选中的内置源不允许在「内置免费底图」中关闭。 */
function updateLockedProviderToggles() {
  const locked = new Set(
    [els.setDefaultProvider?.value, els.setDomesticProvider?.value, els.setOverseasProvider?.value].filter(Boolean)
  );
  const inputs = [
    [els.setEnableEsri, 'esri'],
    [els.setEnableOsm, 'osm'],
    [els.setEnableAmap, 'amap'],
    [els.setEnableTencent, 'tencent'],
  ];
  inputs.forEach(([input, id]) => {
    if (!input) return;
    const row = input.closest('.settings-source-row');
    const available = MAP_PROVIDERS.some((provider) => provider.id === id);
    if (row) row.hidden = !available;
    if (!available) return;
    const isLocked = locked.has(id);
    if (isLocked) input.checked = true;
    input.disabled = isLocked;
    input.title = isLocked ? '已被设为默认底图，不能关闭' : '';
    row?.classList.toggle('is-locked', isLocked);
  });
}

/** 把指定草稿填入表单。 */
let tiandituVerifiedDraft = false;

function isTiandituSearchReady(services) {
  return Boolean(services?.tianditu?.enabled && services.tianditu.token && services.tianditu.verified);
}

function populateSearchEngineSelect(select, services, preferred, { shortLabel = false } = {}) {
  if (!select) return;
  const allowTianditu = isTiandituSearchReady(services);
  select.replaceChildren();
  const osmOpt = document.createElement('option');
  osmOpt.value = 'nominatim';
  osmOpt.textContent = shortLabel ? 'OSM' : 'OpenStreetMap（Nominatim）';
  select.append(osmOpt);
  if (allowTianditu) {
    const tdtOpt = document.createElement('option');
    tdtOpt.value = 'tianditu';
    tdtOpt.textContent = '天地图';
    select.append(tdtOpt);
  }
  const desired = preferred === 'tianditu' && allowTianditu ? 'tianditu' : 'nominatim';
  select.value = desired;
}

function syncMapSearchEngineUI() {
  populateSearchEngineSelect(
    els.mapSearchEngine,
    mapServices || DEFAULT_MAP_SERVICES,
    mapServices?.defaultSearchEngine || 'nominatim',
    { shortLabel: true }
  );
}

function fillSettingsForm(source = mapServices || DEFAULT_MAP_SERVICES) {
  const s = source || DEFAULT_MAP_SERVICES;
  const providers = getSettingsProviderOptions(s);
  tiandituVerifiedDraft = Boolean(s.tianditu?.verified && s.tianditu?.token);

  fillProviderSelect(els.setDefaultProvider, providers, s.defaultProvider || 'esri');
  fillProviderSelect(els.setDomesticProvider, providers, s.domesticProvider || 'amap');
  fillProviderSelect(els.setOverseasProvider, providers, s.overseasProvider || 'esri');
  if (els.setDefaultLayer) els.setDefaultLayer.value = s.defaultLayer || 'satellite';
  populateSearchEngineSelect(els.setDefaultSearchEngine, s, s.defaultSearchEngine || 'nominatim');
  if (els.setPreferLocalGazetteer) els.setPreferLocalGazetteer.checked = s.preferLocalGazetteer !== false;

  const startup = document.querySelector(`input[name="startupLocation"][value="${s.startupLocation || 'restore'}"]`);
  if (startup) startup.checked = true;

  const enabled = new Set(s.enabledProviders || []);
  if (els.setEnableEsri) els.setEnableEsri.checked = enabled.has('esri');
  if (els.setEnableOsm) els.setEnableOsm.checked = enabled.has('osm');
  if (els.setEnableAmap) els.setEnableAmap.checked = enabled.has('amap');
  if (els.setEnableTencent) els.setEnableTencent.checked = enabled.has('tencent');
  if (els.setAutoSwitchRegion) els.setAutoSwitchRegion.checked = s.autoSwitchRegion !== false;
  if (els.setAutoGcj) els.setAutoGcj.checked = s.autoGcjCorrection !== false;

  if (els.setTiandituEnabled) els.setTiandituEnabled.checked = Boolean(s.tianditu?.enabled);
  if (els.setTiandituToken) els.setTiandituToken.value = s.tianditu?.token || '';
  if (els.tiandituTestStatus) els.tiandituTestStatus.textContent = '';
  if (els.setMapboxEnabled) els.setMapboxEnabled.checked = Boolean(s.mapbox?.enabled);
  if (els.setMapboxToken) els.setMapboxToken.value = s.mapbox?.token || '';
  if (els.setMapboxStyle) els.setMapboxStyle.value = s.mapbox?.style || 'streets-v11';
  if (els.setCustomEnabled) els.setCustomEnabled.checked = Boolean(s.customXyz?.enabled);
  if (els.setCustomName) els.setCustomName.value = s.customXyz?.name || '';
  if (els.setCustomUrl) els.setCustomUrl.value = s.customXyz?.url || '';
  if (els.setCustomCrs) els.setCustomCrs.value = s.customXyz?.crs || 'wgs84';

  if (els.setElevationAuto) els.setElevationAuto.checked = s.elevation?.auto !== false;
  if (els.setElevationSource) els.setElevationSource.value = s.elevation?.source || 'auto';
  if (els.setElevationTimeout) els.setElevationTimeout.value = s.elevation?.timeoutMs || 3500;
  updateRegionProviderFields();
  updateLockedProviderToggles();
  updateSettingsBadge(s);
}

/** 从表单收集设置草稿，提交前由主进程再次校验。 */
function collectSettingsForm() {
  const startup = document.querySelector('input[name="startupLocation"]:checked');
  const enabledProviders = [];
  if (els.setEnableEsri?.checked) enabledProviders.push('esri');
  if (els.setEnableOsm?.checked) enabledProviders.push('osm');
  if (els.setEnableAmap?.checked) enabledProviders.push('amap');
  if (els.setEnableTencent?.checked) enabledProviders.push('tencent');

  return {
    defaultProvider: els.setDefaultProvider?.value || 'esri',
    domesticProvider: els.setDomesticProvider?.value || 'amap',
    overseasProvider: els.setOverseasProvider?.value || 'esri',
    defaultLayer: els.setDefaultLayer?.value === 'street' ? 'street' : 'satellite',
    defaultSearchEngine: els.setDefaultSearchEngine?.value === 'tianditu' ? 'tianditu' : 'nominatim',
    preferLocalGazetteer: Boolean(els.setPreferLocalGazetteer?.checked),
    startupLocation: startup?.value || 'restore',
    autoSwitchRegion: Boolean(els.setAutoSwitchRegion?.checked),
    autoGcjCorrection: Boolean(els.setAutoGcj?.checked),
    enabledProviders,
    tianditu: {
      enabled: Boolean(els.setTiandituEnabled?.checked),
      token: els.setTiandituToken?.value || '',
      verified: Boolean(tiandituVerifiedDraft && (els.setTiandituToken?.value || '').trim()),
    },
    mapbox: {
      enabled: Boolean(els.setMapboxEnabled?.checked),
      token: els.setMapboxToken?.value || '',
      style: els.setMapboxStyle?.value || 'streets-v11',
    },
    customXyz: {
      enabled: Boolean(els.setCustomEnabled?.checked),
      name: els.setCustomName?.value || '',
      url: els.setCustomUrl?.value || '',
      crs: els.setCustomCrs?.value === 'gcj02' ? 'gcj02' : 'wgs84',
    },
    elevation: {
      auto: Boolean(els.setElevationAuto?.checked),
      source: els.setElevationSource?.value || 'auto',
      timeoutMs: Number(els.setElevationTimeout?.value) || 3500,
    },
  };
}

/** 当前草稿与已保存基线是否不同。 */
function settingsIsDirty(tab) {
  if (!settingsDrafts || !settingsBaseline) return false;
  const differs = (name) => {
    // lastDialogDir 是内部记住的目录，不属于用户可编辑项，不参与脏检查。
    const normalize = (value) => {
      const copy = { ...(value || {}) };
      delete copy.lastDialogDir;
      return JSON.stringify(copy);
    };
    return normalize(settingsDrafts[name]) !== normalize(settingsBaseline[name]);
  };
  if (tab === 'map') return differs('map');
  if (tab === 'general') return differs('general');
  return differs('map') || differs('general');
}

function updateSettingsDirtyUI() {
  const mapDirty = settingsIsDirty('map');
  const generalDirty = settingsIsDirty('general');
  const anyDirty = mapDirty || generalDirty;
  els.settingsTabMap?.classList.toggle('is-dirty', mapDirty);
  els.settingsTabGeneral?.classList.toggle('is-dirty', generalDirty);
  if (els.settingsHint) {
    els.settingsHint.textContent = anyDirty ? '有未保存的修改' : '设置保存在本机，不会上传';
    els.settingsHint.classList.toggle('is-dirty', anyDirty);
  }
}

/** 离开标签页前把表单写入对应草稿，保证切回来时修改仍在。 */
function captureSettingsTab(tab = activeSettingsTab) {
  if (!settingsDrafts) return;
  if (tab === 'map') {
    settingsDrafts.map = collectSettingsForm();
    const providers = getSettingsProviderOptions(settingsDrafts.map);
    fillProviderSelect(els.setDefaultProvider, providers, settingsDrafts.map.defaultProvider);
    fillProviderSelect(els.setDomesticProvider, providers, settingsDrafts.map.domesticProvider);
    fillProviderSelect(els.setOverseasProvider, providers, settingsDrafts.map.overseasProvider);
    populateSearchEngineSelect(els.setDefaultSearchEngine, settingsDrafts.map, settingsDrafts.map.defaultSearchEngine);
    updateLockedProviderToggles();
    updateSettingsBadge(settingsDrafts.map);
  } else if (tab === 'general') {
    settingsDrafts.general = collectGeneralSettingsForm();
    updateConfigPathNote();
    updateFolderBehaviorFields();
  }
  updateSettingsDirtyUI();
}

function switchSettingsTab(name) {
  const next = name === 'general' ? 'general' : 'map';
  const previous = activeSettingsTab;
  if (previous && previous !== next) captureSettingsTab(previous);
  activeSettingsTab = next;

  const isMap = next === 'map';
  if (els.settingsPaneGeneral) els.settingsPaneGeneral.hidden = isMap;
  if (els.settingsPaneMap) els.settingsPaneMap.hidden = !isMap;
  if (els.settingsTabGeneral) {
    els.settingsTabGeneral.classList.toggle('is-active', !isMap);
    els.settingsTabGeneral.setAttribute('aria-selected', isMap ? 'false' : 'true');
  }
  if (els.settingsTabMap) {
    els.settingsTabMap.classList.toggle('is-active', isMap);
    els.settingsTabMap.setAttribute('aria-selected', isMap ? 'true' : 'false');
  }
  if (isMap) fillSettingsForm(settingsDrafts?.map || settingsBaseline?.map || DEFAULT_MAP_SERVICES);
  else fillGeneralSettingsForm(settingsDrafts?.general || settingsBaseline?.general || generalSettings);
  updateSettingsDirtyUI();
}

function openSettings(initialTab = 'general') {
  settingsBaseline = {
    map: cloneSettings(mapServices || DEFAULT_MAP_SERVICES),
    general: cloneSettings(generalSettings || DEFAULT_GENERAL_SETTINGS),
  };
  settingsDrafts = {
    map: cloneSettings(settingsBaseline.map),
    general: cloneSettings(settingsBaseline.general),
  };
  activeSettingsTab = '';
  fillSettingsForm(settingsDrafts.map);
  fillGeneralSettingsForm(settingsDrafts.general);
  switchSettingsTab(initialTab === 'map' ? 'map' : 'general');
  if (els.settingsOverlay) els.settingsOverlay.hidden = false;
  refreshCacheStatsUI();
}

function refreshCacheStatsUI() {
  if (!api?.getCacheStats || !els.cacheStatus) return;
  api.getCacheStats()
    .then((stats) => {
      if (!stats?.ok || !els.cacheStatus) return;
      els.cacheStatus.textContent = stats.count > 0
        ? `当前缓存：${formatBytes(stats.bytes)}（${stats.count} 张）`
        : '当前无缓存';
    })
    .catch(() => {});
}

/** 关闭设置面板；若有未保存修改则先让用户确认。 */
async function closeSettings({ force = false } = {}) {
  if (!force && settingsIsDirty()) {
    let confirmed = false;
    try {
      if (api?.confirmDiscardSettings) {
        const result = await api.confirmDiscardSettings();
        confirmed = Boolean(result?.confirmed);
      } else {
        confirmed = window.confirm('设置已修改但尚未保存，确定要放弃修改吗？');
      }
    } catch {
      confirmed = false;
    }
    if (!confirmed) return false;
  }
  if (els.settingsOverlay) els.settingsOverlay.hidden = true;
  settingsDrafts = null;
  settingsBaseline = null;
  activeSettingsTab = 'map';
  updateSettingsDirtyUI();
  return true;
}

/** 把当前标签页恢复为初始默认状态，不影响其他标签页。 */
async function resetCurrentSettingsTab() {
  const tab = activeSettingsTab === 'general' ? 'general' : 'map';
  const label = tab === 'map' ? '地图服务' : '通用';
  let confirmed = false;
  try {
    if (api?.confirmResetSettingsTab) {
      const result = await api.confirmResetSettingsTab(tab);
      confirmed = Boolean(result?.confirmed);
    } else {
      confirmed = window.confirm(`确定将「${label}」标签页恢复为初始默认状态吗？`);
    }
  } catch {
    confirmed = false;
  }
  if (!confirmed) return;

  if (!settingsDrafts) return;
  if (tab === 'map') {
    settingsDrafts.map = cloneSettings(DEFAULT_MAP_SERVICES);
    fillSettingsForm(settingsDrafts.map);
  } else {
    settingsDrafts.general = cloneSettings(DEFAULT_GENERAL_SETTINGS);
    fillGeneralSettingsForm(settingsDrafts.general);
  }
  updateSettingsDirtyUI();
  showToast(`「${label}」已恢复默认值（尚未保存）`, 'success', 2600);
}

/**
 * 保存后把新设置应用到正在运行的地图：过滤接口、重建瓦片、重算 Marker 与坐标系。
 * 仅当用户确实改动了默认底图 / 图层时才切换当前视图，避免改海拔设置也顺带重置地图。
 */
function applyMapServices(next, { applyDefaultProvider = false } = {}) {
  const previousProvider = mapProvider;
  mapServices = next || DEFAULT_MAP_SERVICES;

  const available = getAvailableProviders();
  const desired = applyDefaultProvider
    ? available.find((provider) => provider.id === mapServices.defaultProvider) || available[0]
    : available.find((provider) => provider.id === mapProvider.id) || available[0];
  mapProvider = desired;
  if (applyDefaultProvider) {
    mapLayerType = mapServices.defaultLayer === 'street' ? 'street' : 'satellite';
  }

  if (map) {
    const center = fromProviderLatLng(previousProvider, map.getCenter());
    map.setMinZoom(mapProvider.minZoom);
    map.setMaxZoom(mapProvider.maxZoom);
    setTileLayer(mapProvider, mapLayerType);
    map.setView(toProviderLatLng(mapProvider, center.latitude, center.longitude), map.getZoom(), { animate: false });

    const photo = state.photos[state.selectedIndex];
    const gps = getPhotoGps(photo);
    if (gps && activeMarker) activeMarker.setLatLng(toProviderLatLng(mapProvider, gps.latitude, gps.longitude));
    if (searchMarker && searchResultGps) {
      searchMarker.setLatLng(toProviderLatLng(mapProvider, searchResultGps.latitude, searchResultGps.longitude));
    }
    syncGroupMarkers();
    syncSelectionMarkers();
    updateZoomUI();
    scheduleSaveMapState(0);
  }
  populateProviderSelect();
  syncMapSearchEngineUI();
  updateSettingsBadge();
}

async function saveSettings() {
  const generalDraft = collectGeneralSettingsForm();
  const mapDraft = collectSettingsForm();
  const previousMap = mapServices ? cloneSettings(mapServices) : null;
  const modeChanged = generalSettings.configPathMode !== generalDraft.configPathMode;
  try {
    let result = null;
    if (api?.saveAllSettings) {
      result = await api.saveAllSettings({ general: generalDraft, mapServices: mapDraft });
    } else {
      result = await api?.saveMapServices?.(mapDraft);
    }
    if (!result?.ok) {
      showToast(result?.error || '保存设置失败', 'error', 3200);
      return;
    }

    generalSettings = result.settings?.general || generalDraft;
    configPaths = result.paths || configPaths;
    fillGeneralSettingsForm(generalSettings);

    const savedMap = result.settings?.mapServices || result.settings || mapDraft;
    applyMapServices(savedMap, {
      applyDefaultProvider:
        !previousMap ||
        previousMap.defaultProvider !== savedMap.defaultProvider ||
        previousMap.defaultLayer !== savedMap.defaultLayer,
    });
    await closeSettings({ force: true });
    showToast(
      modeChanged ? '设置已保存，配置路径将在下次启动时生效' : '设置已保存并生效',
      'success',
      3200
    );
  } catch (error) {
    showToast(`保存设置失败：${getErrorMessage(error)}`, 'error', 3600);
  }
}

async function testTiandituConnection() {
  const token = els.setTiandituToken?.value.trim() || '';
  if (!token) {
    if (els.tiandituTestStatus) els.tiandituTestStatus.textContent = '请先填写 Token';
    return;
  }
  if (els.testTiandituBtn) els.testTiandituBtn.disabled = true;
  if (els.tiandituTestStatus) els.tiandituTestStatus.textContent = '正在测试…';
  try {
    const result = await api?.testTianditu?.(token);
    if (els.tiandituTestStatus) {
      els.tiandituTestStatus.textContent = result?.ok
        ? '连接成功，瓦片可访问'
        : `连接失败：${result?.error || '未知错误'}`;
    }
    tiandituVerifiedDraft = Boolean(result?.ok);
    captureSettingsTab('map');
  } catch (error) {
    if (els.tiandituTestStatus) els.tiandituTestStatus.textContent = `连接失败：${getErrorMessage(error)}`;
  } finally {
    if (els.testTiandituBtn) els.testTiandituBtn.disabled = false;
  }
}

/* --------------------------------------------------------------------------
   事件绑定与初始化
   -------------------------------------------------------------------------- */

function bindEvents() {
  els.openFolderBtn.addEventListener('click', handleOpenFolder);
  els.saveGpsBtn.addEventListener('click', handleSaveGps);
  const requestCloseSettings = () => { void closeSettings(); };
  els.settingsClose?.addEventListener('click', requestCloseSettings);
  els.settingsCancel?.addEventListener('click', requestCloseSettings);
  els.settingsSave?.addEventListener('click', () => { void saveSettings(); });
  els.settingsResetTab?.addEventListener('click', () => { void resetCurrentSettingsTab(); });
  els.settingsTabGeneral?.addEventListener('click', () => switchSettingsTab('general'));
  els.settingsTabMap?.addEventListener('click', () => switchSettingsTab('map'));
  els.settingsPaneMap?.addEventListener('input', () => captureSettingsTab('map'));
  els.settingsPaneMap?.addEventListener('change', () => captureSettingsTab('map'));
  els.settingsPaneGeneral?.addEventListener('input', () => captureSettingsTab('general'));
  els.settingsPaneGeneral?.addEventListener('change', () => captureSettingsTab('general'));
  els.setAutoSwitchRegion?.addEventListener('change', updateRegionProviderFields);
  els.chooseFolderBtn?.addEventListener('click', () => { void chooseDefaultFolder(); });
  els.chooseCacheDirBtn?.addEventListener('click', () => { void chooseCacheDirectory(); });
  els.clearCacheBtn?.addEventListener('click', () => { void clearPreviewCache(); });
  els.exifToolDownloadLink?.addEventListener('click', openExifToolDownload);
  els.setTiandituToken?.addEventListener('input', () => {
    tiandituVerifiedDraft = false;
  });
  els.testTiandituBtn?.addEventListener('click', testTiandituConnection);
  els.settingsOverlay?.addEventListener('click', (event) => {
    if (event.target === els.settingsOverlay) requestCloseSettings();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && els.settingsOverlay && !els.settingsOverlay.hidden) {
      event.preventDefault();
      event.stopImmediatePropagation();
      requestCloseSettings();
    }
  });
  els.previewPrevBtn.addEventListener('click', () => stepPhoto(-1));
  els.previewNextBtn.addEventListener('click', () => stepPhoto(1));

  // 预览图加载失败时退回占位图。
  els.previewImage.addEventListener('error', () => {
    if (els.previewImage.dataset.fallback === '1') return;
    if (!els.previewImage.getAttribute('src')) return;
    els.previewImage.dataset.fallback = '1';
    els.previewImage.src = FALLBACK_PREVIEW;
  });

  els.stripPrevBtn.addEventListener('click', () => scrollFilmstrip(-1));
  els.stripNextBtn.addEventListener('click', () => scrollFilmstrip(1));
  els.stripExpandBtn?.addEventListener('click', () => setFilmstripExpanded(!filmstripExpanded));
  els.stripFailBadge?.addEventListener('click', (event) => {
    event.stopPropagation();
    if (els.stripFailPopover) els.stripFailPopover.hidden = !els.stripFailPopover.hidden;
  });
  els.stripFailClose?.addEventListener('click', () => {
    if (els.stripFailPopover) els.stripFailPopover.hidden = true;
  });
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (els.stripFailPopover && !els.stripFailPopover.hidden && !els.stripFailWrap?.contains(event.target)) {
        els.stripFailPopover.hidden = true;
      }
    },
    true
  );
  els.filmstripBackdrop?.addEventListener('click', () => setFilmstripExpanded(false));
  els.filmstripTrack.addEventListener('scroll', updateStripButtons, { passive: true });

  // 左侧区域宽度分隔条：左右拖动（最大 40%），双击恢复 30%；键盘 ← / → 微调，Home 复位。
  els.leftWidthResizer.addEventListener('pointerdown', startLeftWidthResize);
  els.leftWidthResizer.addEventListener('dblclick', () => {
    if (!state.layoutLocked) applyLeftRatio(LEFT_RATIO_DEFAULT);
  });
  els.leftWidthResizer.addEventListener('keydown', (event) => {
    if (state.layoutLocked) return;
    let nextRatio = null;
    if (event.key === 'ArrowLeft') nextRatio = state.leftRatio - 0.02;
    else if (event.key === 'ArrowRight') nextRatio = state.leftRatio + 0.02;
    else if (event.key === 'Home') nextRatio = LEFT_RATIO_DEFAULT;
    if (nextRatio === null) return;
    event.preventDefault();
    event.stopPropagation();
    applyLeftRatio(nextRatio);
  });

  // 预览 / EXIF 高度分隔条：上下拖动，双击恢复均分；键盘 ↑ / ↓ 微调，Home 复位。
  els.leftHeightResizer.addEventListener('pointerdown', startLeftHeightResize);
  els.leftHeightResizer.addEventListener('dblclick', () => {
    if (!state.layoutLocked) applyPreviewRatio(PREVIEW_RATIO_DEFAULT);
  });
  els.leftHeightResizer.addEventListener('keydown', (event) => {
    if (state.layoutLocked) return;
    let nextRatio = null;
    if (event.key === 'ArrowUp') nextRatio = state.previewRatio - 0.03;
    else if (event.key === 'ArrowDown') nextRatio = state.previewRatio + 0.03;
    else if (event.key === 'Home') nextRatio = PREVIEW_RATIO_DEFAULT;
    if (nextRatio === null) return;
    event.preventDefault();
    event.stopPropagation();
    applyPreviewRatio(nextRatio);
  });

  // 胶片条顶部拖动条：上下拖动调整高度，双击恢复默认；键盘 ↑ / ↓ 微调，Home 复位。
  els.filmstripResizer.addEventListener('pointerdown', startFilmstripResize);
  els.filmstripResizer.addEventListener('dblclick', () => {
    if (!state.layoutLocked) applyFilmstripHeight(FILMSTRIP_DEFAULT_HEIGHT);
  });
  els.filmstripResizer.addEventListener('keydown', (event) => {
    if (state.layoutLocked) return;
    let nextHeight = null;
    if (event.key === 'ArrowUp') nextHeight = state.filmstripHeight + FILMSTRIP_RESIZE_STEP;
    else if (event.key === 'ArrowDown') nextHeight = state.filmstripHeight - FILMSTRIP_RESIZE_STEP;
    else if (event.key === 'Home') nextHeight = FILMSTRIP_DEFAULT_HEIGHT;
    if (nextHeight === null) return;
    event.preventDefault();
    event.stopPropagation();
    applyFilmstripHeight(nextHeight);
  });

  // 鼠标滚轮 / 触控板在胶片条任意位置都转换为横向滚动。
  // 不使用 CSS scroll-snap，避免小幅滚动被吸附回原位而出现“滚不动”的现象。
  const filmstripEl = els.filmstripTrack.closest('.filmstrip') || els.filmstripTrack;
  filmstripEl.addEventListener(
    'wheel',
    (event) => {
      if (filmstripExpanded) return;
      const track = els.filmstripTrack;
      const maxScroll = track.scrollWidth - track.clientWidth;
      if (maxScroll <= 0) return;

      // 纵向滚轮与横向触控板手势都用于横向浏览。
      const rawDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      if (rawDelta === 0) return;

      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? track.clientWidth : 1;
      const delta = rawDelta * unit;

      event.preventDefault();
      track.scrollLeft = Math.min(maxScroll, Math.max(0, track.scrollLeft + delta));
    },
    { passive: false }
  );

  els.zoomInBtn.addEventListener('click', () => {
    userFocusedMap = true;
    map?.zoomIn();
  });
  els.zoomOutBtn.addEventListener('click', () => {
    userFocusedMap = true;
    map?.zoomOut();
  });
  els.zoomResetBtn.addEventListener('click', resetMapView);

  els.layerStreetBtn.addEventListener('click', () => setMapLayer('street'));
  els.layerSatelliteBtn.addEventListener('click', () => setMapLayer('satellite'));
  els.mapProviderSelect.addEventListener('change', () => {
    userFocusedMap = true;
    applyProvider(els.mapProviderSelect.value, mapLayerType);
  });
  els.mapLockZoomCheck?.addEventListener('change', () => {
    mapLockZoom = Boolean(els.mapLockZoomCheck.checked);
  });
  els.mapCoordChip?.addEventListener('click', () => {
    if (!map || !hasValidGps(headerTargetGps)) return;
    userFocusedMap = true;
    const latlng = toProviderLatLng(mapProvider, headerTargetGps.latitude, headerTargetGps.longitude);
    const zoom = map.getZoom();
    if (prefersReducedMotion()) map.setView(latlng, zoom, { animate: false });
    else map.flyTo(latlng, zoom, { duration: 0.65 });
  });
  els.searchCoordFocus?.addEventListener('click', () => {
    if (!map || !hasValidGps(searchResultGps)) return;
    userFocusedMap = true;
    const latlng = toProviderLatLng(mapProvider, searchResultGps.latitude, searchResultGps.longitude);
    const zoom = map.getZoom();
    if (prefersReducedMotion()) map.setView(latlng, zoom, { animate: false });
    else map.flyTo(latlng, zoom, { duration: 0.65 });
  });
  els.searchCoordClose?.addEventListener('click', () => {
    if (searchMarker) {
      searchMarker.remove();
      searchMarker = null;
    }
    searchResultGps = null;
    if (els.searchCoordChip) els.searchCoordChip.hidden = true;
  });

  loadSearchHistory();
  els.mapSearchInput?.addEventListener('focus', () => showSearchHistoryDropdown());
  els.mapSearchInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void performMapSearch();
    } else if (event.key === 'Escape') {
      hideSearchDropdown();
      els.mapSearchInput.blur();
    }
  });
  els.mapSearchBtn?.addEventListener('click', () => {
    void performMapSearch();
  });
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (els.mapSearchBox && !els.mapSearchBox.contains(event.target)) {
        hideSearchDropdown();
      }
    },
    true
  );

  // 胶片条右键菜单：复制 / 粘贴 / 取消复制 / 清除 GPS。
  els.filmstripTrack.addEventListener('contextmenu', (event) => {
    const thumb = event.target.closest('.thumb');
    if (!thumb || state.photos.length === 0) return;
    event.preventDefault();
    const index = Number(thumb.dataset.index);
    if (Number.isInteger(index) && !state.selectedIndices.has(index)) {
      selectPhoto(index, { scrollThumb: false, animatePreview: true });
    }
    showFilmstripContextMenu(event.clientX, event.clientY);
  });
  els.filmCtxCopyGps?.addEventListener('click', copySelectedGps);
  els.filmCtxPasteGps?.addEventListener('click', pasteGpsToSelected);
  els.filmCtxCancelCopyGps?.addEventListener('click', cancelCopiedGps);
  els.filmCtxImportTrack?.addEventListener('click', () => {
    hideFilmstripContextMenu();
    void handleImportTrackForSelection();
  });

  els.trackMatchClose?.addEventListener('click', closeTrackMatchDialog);
  els.trackMatchCancel?.addEventListener('click', closeTrackMatchDialog);
  els.trackMatchApply?.addEventListener('click', confirmApplyTrackMatch);
  els.trackMatchOverlay?.addEventListener('click', (event) => {
    if (event.target === els.trackMatchOverlay) closeTrackMatchDialog();
  });
  els.trackPhotoTzSelect?.addEventListener('change', recomputeAndRenderTrackMatch);
  els.trackFileTzSelect?.addEventListener('change', recomputeAndRenderTrackMatch);
  els.trackClockShiftMin?.addEventListener('input', recomputeAndRenderTrackMatch);
  els.trackClockShiftSec?.addEventListener('input', recomputeAndRenderTrackMatch);
  els.trackClockShiftReset?.addEventListener('click', () => {
    if (els.trackClockShiftMin) els.trackClockShiftMin.value = '0';
    if (els.trackClockShiftSec) els.trackClockShiftSec.value = '0';
    recomputeAndRenderTrackMatch();
  });

  els.stripSortBy?.addEventListener('change', () => {
    applyFilmstripSortChange(els.stripSortBy.value, filmstripSort.sortOrder);
  });
  els.stripSortOrderBtn?.addEventListener('click', () => {
    const nextOrder = filmstripSort.sortOrder === 'desc' ? 'asc' : 'desc';
    applyFilmstripSortChange(filmstripSort.sortBy, nextOrder);
  });

  // 左下角 EXIF 参数 / 资源管理器标签切换与右键菜单（完全由用户手动控制并记忆选择）。
  els.exifTabExif?.addEventListener('click', () => setLeftBottomTab('exif', { persist: true }));
  els.exifTabExplorer?.addEventListener('click', () => setLeftBottomTab('explorer', { persist: true }));
  els.explorerRefreshRootsBtn?.addEventListener('click', () => {
    void ensureExplorerRootsLoaded({ force: true });
  });
  els.explorerContextMenu?.addEventListener('contextmenu', (event) => event.preventDefault());
  els.explorerCtxOpen?.addEventListener('click', () => {
    const targetNode = explorerState.contextNode;
    hideExplorerContextMenu();
    if (targetNode) void openFolderFromExplorer(targetNode);
  });
  els.explorerCtxRefresh?.addEventListener('click', () => {
    hideExplorerContextMenu();
    void handleRefreshFolder();
  });
  els.filmCtxInputGps?.addEventListener('click', openGpsInputDialog);
  els.filmCtxClearGps?.addEventListener('click', () => { void clearSelectedGps(); });
  els.gpsInputClose?.addEventListener('click', closeGpsInputDialog);
  els.gpsInputCancel?.addEventListener('click', closeGpsInputDialog);
  els.gpsInputConfirm?.addEventListener('click', confirmGpsInputDialog);
  els.gpsInputOverlay?.addEventListener('click', (event) => {
    if (event.target === els.gpsInputOverlay) closeGpsInputDialog();
  });
  [els.gpsInputLat, els.gpsInputLng, els.gpsInputAlt].forEach((input) => {
    input?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        confirmGpsInputDialog();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeGpsInputDialog();
      }
    });
  });
  els.filmstripContextMenu?.addEventListener('contextmenu', (event) => event.preventDefault());

  // 地图右键菜单：点击菜单项将坐标临时赋值给选中照片；点击菜单外区域或窗口失焦时收起。
  els.mapContextAssign.addEventListener('click', assignGpsToSelected);
  els.mapContextMenu.addEventListener('contextmenu', (event) => event.preventDefault());
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (els.mapContextMenu && !els.mapContextMenu.hidden && !els.mapContextMenu.contains(event.target)) {
        hideMapContextMenu();
      }
      if (els.filmstripContextMenu && !els.filmstripContextMenu.hidden && !els.filmstripContextMenu.contains(event.target)) {
        hideFilmstripContextMenu();
      }
      if (els.explorerContextMenu && !els.explorerContextMenu.hidden && !els.explorerContextMenu.contains(event.target)) {
        hideExplorerContextMenu();
      }
    },
    true
  );
  window.addEventListener('blur', () => {
    hideMapContextMenu();
    hideFilmstripContextMenu();
    hideExplorerContextMenu();
  });

  window.addEventListener('resize', () => {
    // 窗口尺寸变化后重新限制各区域比例在可用范围内（不把窗口缩放导致的临时夹取写回设置）。
    suppressLayoutPersist = true;
    applyFilmstripHeight(state.filmstripHeight);
    applyLeftRatio(state.leftRatio);
    applyPreviewRatio(state.previewRatio);
    suppressLayoutPersist = false;
    hideMapContextMenu();
    hideFilmstripContextMenu();
    hideExplorerContextMenu();
    updateStripButtons();
  });

  // 键盘：左右切换照片，Home / End 跳转首尾，Ctrl/Cmd + O / S 对应菜单动作，Ctrl/Cmd + Z / Shift+Z 撤销重做。
  window.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
      return;
    }

    if (event.key === 'Escape' && els.explorerContextMenu && !els.explorerContextMenu.hidden) {
      event.preventDefault();
      hideExplorerContextMenu();
      return;
    }

    if (event.key === 'Escape' && els.filmstripContextMenu && !els.filmstripContextMenu.hidden) {
      event.preventDefault();
      hideFilmstripContextMenu();
      return;
    }

    if (event.key === 'Escape' && els.stripFailPopover && !els.stripFailPopover.hidden) {
      event.preventDefault();
      els.stripFailPopover.hidden = true;
      return;
    }

    if (event.key === 'Escape' && els.mapContextMenu && !els.mapContextMenu.hidden) {
      event.preventDefault();
      hideMapContextMenu();
      return;
    }

    if (event.key === 'Escape' && filmstripExpanded) {
      event.preventDefault();
      setFilmstripExpanded(false);
      return;
    }

    if (event.key === 'Escape' && els.trackMatchOverlay && !els.trackMatchOverlay.hidden) {
      event.preventDefault();
      closeTrackMatchDialog();
      return;
    }

    if (event.key === 'Escape' && (!els.settingsOverlay || els.settingsOverlay.hidden) && (!els.gpsInputOverlay || els.gpsInputOverlay.hidden) && (!els.trackMatchOverlay || els.trackMatchOverlay.hidden) && state.selectedIndices.size > 0) {
      event.preventDefault();
      deselectAllPhotos();
      return;
    }

    if (event.key === 'Delete' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const caps = getSelectionGpsCapabilities();
      if (caps.canClear) {
        event.preventDefault();
        void clearSelectedGps();
      }
      return;
    }

    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redoGps();
        else undoGps();
      } else if (key === 'y') {
        event.preventDefault();
        redoGps();
      } else if (key === 'o') {
        event.preventDefault();
        handleOpenFolder();
      } else if (key === 's') {
        event.preventDefault();
        handleSaveGps();
      } else if (key === 'a') {
        event.preventDefault();
        selectAllPhotos();
      } else if (key === 'c') {
        const caps = getSelectionGpsCapabilities();
        if (caps.canCopy) {
          event.preventDefault();
          copySelectedGps();
        }
      } else if (key === 'v') {
        const caps = getSelectionGpsCapabilities();
        if (caps.canPaste) {
          event.preventDefault();
          pasteGpsToSelected();
        }
      }
      return;
    }

    if (event.altKey || event.ctrlKey || event.metaKey) return;

    // 地图获得焦点时，方向键与 Home / End 交给 Leaflet 平移地图。
    if (els.leafletMap?.contains(document.activeElement)) return;

    const focusInTrack = els.filmstripTrack.contains(document.activeElement);
    let handled = true;

    switch (event.key) {
      case 'ArrowLeft':
        stepPhoto(-1);
        break;
      case 'ArrowRight':
        stepPhoto(1);
        break;
      case 'Home':
        selectPhoto(0);
        break;
      case 'End':
        selectPhoto(state.photos.length - 1);
        break;
      default:
        handled = false;
    }

    if (handled) {
      event.preventDefault();
      if (focusInTrack) {
        els.filmstripTrack.children[state.selectedIndex]?.focus({ preventScroll: true });
      }
    }
  });

  // 阻止把文件拖入窗口时触发页面跳转。
  ['dragover', 'drop'].forEach((type) => {
    window.addEventListener(type, (event) => event.preventDefault());
  });

  // 原生菜单事件。
  if (api) {
    const unsubscribeSettings = api.onMenuSettings?.(() => openSettings());
    const unsubscribeOpen = api.onMenuOpenFolder(() => handleOpenFolder());
    const unsubscribeClose = api.onMenuCloseFolder?.(() => handleCloseFolder());
    const unsubscribeRefresh = api.onMenuRefreshFolder?.(() => handleRefreshFolder());
    const unsubscribeSave = api.onMenuSaveGps(() => handleSaveGps());
    const unsubscribeLock = api.onMenuLockLayout?.((locked) => setLayoutLocked(locked, { announce: true }));
    const unsubscribeUndo = api.onMenuUndo?.(() => undoGps());
    const unsubscribeRedo = api.onMenuRedo?.(() => redoGps());
    const unsubscribeCopyGps = api.onMenuCopyGps?.(() => copySelectedGps());
    const unsubscribePasteGps = api.onMenuPasteGps?.(() => pasteGpsToSelected());
    const unsubscribeCancelCopyGps = api.onMenuCancelCopyGps?.(() => cancelCopiedGps());
    const unsubscribeInputGps = api.onMenuInputGps?.(() => openGpsInputDialog());
    const unsubscribeImportTrack = api.onMenuImportTrack?.(() => { void handleImportTrackForSelection(); });
    const unsubscribeClearGps = api.onMenuClearGps?.(() => { void clearSelectedGps(); });
    const unsubscribeSaveProgress = api.onGpsSaveProgress?.((payload) => showSaveProgress(payload));
    const unsubscribeFolderLoad = api.onFolderLoadStart?.((payload) => showFolderLoading(payload));
    const unsubscribeFolderProgress = api.onFolderLoadProgress?.((payload) => updateFolderLoadingProgress(payload));
    const unsubscribeItemBatch = api.onFolderItemBatch?.((payload) => applyProgressiveItemBatch(payload));
    const unsubscribeItemFailed = api.onFolderItemFailed?.((payload) => applyProgressiveItemFailed(payload));
    const unsubscribeLoadComplete = api.onFolderLoadComplete?.((payload) => handleProgressiveLoadComplete(payload));
    els.saveProgressCancel?.addEventListener('click', () => {
      if (!busy.save || els.saveProgressCancel.disabled) return;
      els.saveProgressCancel.disabled = true;
      els.saveProgressCancel.textContent = '正在取消…';
      api.cancelSaveGps?.().catch(() => {});
    });
    window.addEventListener('beforeunload', () => {
      flushLayoutState();
      flushMapState();
      // 页面卸载后内存中的临时 GPS 赋值随之消失，同步清除主进程的未保存标记。
      api.setGpsDirty?.(false);
      unsubscribeSettings?.();
      unsubscribeOpen?.();
      unsubscribeClose?.();
      unsubscribeRefresh?.();
      unsubscribeSave?.();
      unsubscribeLock?.();
      unsubscribeUndo?.();
      unsubscribeRedo?.();
      unsubscribeCopyGps?.();
      unsubscribePasteGps?.();
      unsubscribeCancelCopyGps?.();
      unsubscribeInputGps?.();
      unsubscribeImportTrack?.();
      unsubscribeClearGps?.();
      unsubscribeSaveProgress?.();
      unsubscribeFolderLoad?.();
      unsubscribeFolderProgress?.();
      unsubscribeItemBatch?.();
      unsubscribeItemFailed?.();
      unsubscribeLoadComplete?.();
    });

    // 页面重新加载后同步主进程中的「锁定窗口比例」状态。
    api.getLayoutLocked?.()
      .then((locked) => applyLayoutLock(locked))
      .catch(() => {});
  }
}

function applyPlatformLabels() {
  const isMac = api?.platform === 'darwin' || /Mac/i.test(navigator.platform);
  if (!isMac) return;
  document.querySelectorAll('.btn-kbd').forEach((kbd) => {
    const key = kbd.dataset.shortcut;
    if (key) kbd.textContent = `⌘${key}`;
  });
}

async function init() {
  cacheElements();
  // 初始运行、尚未打开文件夹时，以「没有文件夹打开」的空状态启动。
  state.photos = [];
  state.albumName = '未打开文件夹';
  state.mode = 'empty';
  state.selectedIndex = 0;
  state.selectedIndices = new Set();
  state.selectionAnchor = 0;

  applyPlatformLabels();
  applyModeUI();

  // 读取地图服务设置：默认接口、可用源、纠偏与海拔查询都依赖它。
  try {
    mapServices = (await api?.getMapServices?.()) || DEFAULT_MAP_SERVICES;
  } catch {
    mapServices = DEFAULT_MAP_SERVICES;
  }
  updateSettingsBadge();
  syncMapSearchEngineUI();

  // 读取通用设置与配置路径信息。
  try {
    generalSettings = (await api?.getGeneralSettings?.()) || cloneSettings(DEFAULT_GENERAL_SETTINGS);
  } catch {
    generalSettings = cloneSettings(DEFAULT_GENERAL_SETTINGS);
  }
  try {
    configPaths = (await api?.getConfigPaths?.()) || configPaths;
  } catch {
    // 保留空路径，设置页会提示尚未加载。
  }
  fillGeneralSettingsForm(generalSettings);

  // 恢复上次保存的布局比例与锁定状态；没有记录时使用默认值。
  let savedLayout = null;
  try {
    savedLayout = await api?.getLayoutState?.();
  } catch {
    savedLayout = null;
  }
  const initialFilmstripHeight = Number.isFinite(savedLayout?.filmstripHeight)
    ? savedLayout.filmstripHeight
    : FILMSTRIP_DEFAULT_HEIGHT;
  const initialLeftRatio = Number.isFinite(savedLayout?.leftRatio) ? savedLayout.leftRatio : LEFT_RATIO_DEFAULT;
  const initialPreviewRatio = Number.isFinite(savedLayout?.previewRatio)
    ? savedLayout.previewRatio
    : PREVIEW_RATIO_DEFAULT;

  applyFilmstripHeight(initialFilmstripHeight);
  applyLeftRatio(initialLeftRatio);
  applyPreviewRatio(initialPreviewRatio);
  applyLayoutLock(Boolean(savedLayout?.locked));
  layoutStateReady = true;

  // 恢复上次保存的胶片条排序偏好（默认按生成时间升序）。
  try {
    const savedSort = await api?.getFilmstripSort?.();
    if (savedSort && typeof savedSort === 'object') {
      if (['takenAt', 'name', 'hasGps'].includes(savedSort.sortBy)) {
        filmstripSort.sortBy = savedSort.sortBy;
      }
      filmstripSort.sortOrder = savedSort.sortOrder === 'desc' ? 'desc' : 'asc';
    }
  } catch {
    // 忽略读取失败，使用默认排序。
  }
  syncFilmstripSortUI();

  await initMap();
  buildFilmstrip();
  updateSelection({ animatePreview: false, scrollThumb: false, focusMap: false });
  bindEvents();
  syncHistoryState();

  window.requestAnimationFrame(() => {
    map?.invalidateSize({ animate: false });
    updateStripButtons();
  });

  // 恢复用户上次选择的左下角标签页（EXIF 参数 / 资源管理器）。
  const initialLeftBottomTab = savedLayout?.leftBottomTab === 'explorer' ? 'explorer' : 'exif';
  setLeftBottomTab(initialLeftBottomTab);

  // 程序启动后尝试自动载入上次退出时的文件夹（初次运行或目录不存在则保持空状态）。
  if (api?.loadLastFolder) {
    setBusy('open', true);
    try {
      const lastResult = await api.loadLastFolder();
      if (lastResult?.ok && Array.isArray(lastResult.images) && lastResult.images.length > 0) {
        setBusy('open', false);
        loadLocalFolder(lastResult);
      }
    } catch {
      // 忽略自动载入失败，保持空状态。
    } finally {
      hideFolderLoading();
      setBusy('open', false);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
