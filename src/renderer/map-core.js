'use strict';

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

const { isOutOfChina, wgs84ToGcj02, gcj02ToWgs84 } = window.FutoCoords;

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
let mapLockProvider = false;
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
/** 启动时读取到的 map-state.json 缩放级别，供启动自动载入文件夹聚焦首张照片时应用「初始地图比例」。 */
let startupSavedZoom = null;
/** 启动自动载入上次文件夹后，首张照片首次聚焦地图时是否沿用「初始地图比例」。 */
let startupInitialFocusPending = false;
let TencentSatelliteLayer = null;
/** 「地图服务」设置：控制默认接口、可用源、坐标系纠偏与海拔查询。 */
let mapServices = null;

const DEFAULT_MAP_SERVICES = {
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
