'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

test('all renderer scripts declared in index.html load cleanly in order without hoisting/TDZ errors', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 10, 'expected modular renderer scripts in index.html');

  const noop = () => {};
  const fakeEl = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === 'style') return { setProperty: noop };
        if (prop === 'classList') return { toggle: noop, add: noop, remove: noop, contains: () => false };
        if (prop === 'children') return [];
        return noop;
      },
    }
  );
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: noop,
    cancelAnimationFrame: noop,
    window: null,
    globalThis: null,
    document: {
      readyState: 'loading',
      addEventListener: noop,
      getElementById: () => fakeEl,
      querySelector: () => fakeEl,
      querySelectorAll: () => [],
      createElement: () => fakeEl,
      createDocumentFragment: () => fakeEl,
      body: fakeEl,
    },
    navigator: { platform: 'Win32' },
    L: { map: () => ({}), tileLayer: () => ({}), GridLayer: { extend: () => function () {} } },
    Intl,
    Date,
    Math,
    Map,
    Set,
    Promise,
    URL,
    encodeURIComponent,
    decodeURIComponent,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  for (const rel of scripts) {
    if (rel.startsWith('vendor/')) continue;
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(code, sandbox, { filename: rel });
  }

  assert.equal(typeof sandbox.init, 'function');
  assert.equal(typeof sandbox.cloneSettings, 'function');
  assert.equal(typeof sandbox.buildFilmstrip, 'function');
  assert.equal(typeof sandbox.initMap, 'function');
  assert.equal(typeof sandbox.handleOpenFolder, 'function');
  assert.equal(typeof sandbox.enterTrackMapPreview, 'function');
  assert.equal(typeof sandbox.returnFromTrackMapPreviewToDialog, 'function');
  assert.equal(typeof sandbox.isTrackMapPreviewActive, 'function');

  // 回归测试：打开设置并来回切换「通用」与「地图服务」标签页，未作任何修改时不应误判为 dirty
  sandbox.openSettings('general');
  assert.equal(sandbox.settingsIsDirty(), false, 'should not be dirty right after openSettings');
  sandbox.switchSettingsTab('map');
  assert.equal(sandbox.settingsIsDirty('general'), false, 'general tab should not become dirty after switching away');
  assert.equal(sandbox.settingsIsDirty('map'), false, 'map tab should not be dirty upon switching in');
  sandbox.switchSettingsTab('general');
  assert.equal(sandbox.settingsIsDirty('map'), false, 'map tab should not become dirty after switching away');
  assert.equal(sandbox.settingsIsDirty(), false, 'overall settings should remain clean without user edits');

  // 回归测试：后台渐进加载（含重新读取文件夹）时禁止 canImportTrack；轨迹地图预览激活时冻结全部选区 GPS 编辑能力
  vm.runInContext(
    `
    state.photos = [{
      id: 'p1',
      isLocal: true,
      filePath: 'C:/album/a.jpg',
      loadStatus: 'ready',
      takenWallMs: 1700000000000,
      gps: { latitude: 35.68, longitude: 139.76, altitude: 10 },
      tempGps: null,
      hasGps: true,
    }];
    state.selectedIndices = new Set([0]);
    state.selectedIndex = 0;
    `,
    sandbox
  );
  assert.equal(sandbox.getSelectionGpsCapabilities().canImportTrack, true);

  vm.runInContext('folderProgressiveLoading = true;', sandbox);
  assert.equal(
    sandbox.getSelectionGpsCapabilities().canImportTrack,
    false,
    'must disallow track import while folderProgressiveLoading is active'
  );
  vm.runInContext('folderProgressiveLoading = false;', sandbox);

  vm.runInContext('trackMatchState.mapPreviewActive = true;', sandbox);
  const frozenCaps = sandbox.getSelectionGpsCapabilities();
  assert.equal(frozenCaps.canCopy, false);
  assert.equal(frozenCaps.canPaste, false);
  assert.equal(frozenCaps.canInput, false);
  assert.equal(frozenCaps.canImportTrack, false);
  assert.equal(frozenCaps.canReloadGps, false);
  assert.equal(frozenCaps.canClear, false);
  vm.runInContext('trackMatchState.mapPreviewActive = false;', sandbox);

  // 回归测试：图片预览下方坐标接入反查地理位置 + 图片预览放大/复原模式冻结与退出复位普通模式
  vm.runInContext(
    `
    state.mode = 'local';
    mapServices = { reverseGeocode: { enabled: true, useLocalDb: true, language: 'zh', useTiandituForNonZh: false } };
    putRendererReverseCache(35.68, 139.76, '日本 · 东京都 · 千代田区');
    `,
    sandbox
  );
  const locWithRev = sandbox.formatPreviewLocationText(
    vm.runInContext('state.photos[0]', sandbox)
  );
  assert.match(locWithRev, /35\.68000° N.*日本 · 东京都 · 千代田区/);

  // 默认启动为普通显示模式
  assert.equal(sandbox.isPreviewExpanded(), false);

  // 常规态与轨迹地图预览态均支持进入图片放大模式，且冻结全部选区编辑操作
  sandbox.cacheElements();
  vm.runInContext(
    `
    els.settingsOverlay = { hidden: true };
    els.gpsInputOverlay = { hidden: true };
    els.trackMatchOverlay = { hidden: true };
    els.saveProgress = { hidden: true };
    els.loadingOverlay = { hidden: true };
    `,
    sandbox
  );
  sandbox.setPreviewExpanded(true);
  assert.equal(sandbox.isPreviewExpanded(), true);
  assert.equal(sandbox.getSelectionGpsCapabilities().canCopy, false);
  assert.equal(sandbox.getSelectionGpsCapabilities().canInput, false);

  // 轨迹地图预览态下同样允许切换图片放大与复原
  sandbox.setPreviewExpanded(false);
  assert.equal(sandbox.isPreviewExpanded(), false);
  vm.runInContext('trackMatchState.mapPreviewActive = true;', sandbox);
  sandbox.togglePreviewExpanded();
  assert.equal(sandbox.isPreviewExpanded(), true);
  sandbox.togglePreviewExpanded();
  assert.equal(sandbox.isPreviewExpanded(), false);
  vm.runInContext('trackMatchState.mapPreviewActive = false;', sandbox);

  // 关闭文件夹/置空时强制复位回普通显示模式
  sandbox.setPreviewExpanded(true);
  assert.equal(sandbox.isPreviewExpanded(), true);
  sandbox.setEmptyState();
  assert.equal(sandbox.isPreviewExpanded(), false);

  // 回归测试：初始地图比例换算（支持 restore / default / 50m~500km，超限时夹取到底图 maxZoom）
  const prov17 = { minZoom: 3, maxZoom: 17 };
  const prov18 = { minZoom: 3, maxZoom: 18 };
  vm.runInContext(`mapServices = { startupScale: 'restore' };`, sandbox);
  assert.equal(sandbox.resolveStartupZoom(prov18, 35.68, 15), 15);
  assert.equal(sandbox.resolveStartupZoom(prov18, 35.68, null), 11);

  vm.runInContext(`mapServices = { startupScale: 'default' };`, sandbox);
  assert.equal(sandbox.resolveStartupZoom(prov18, 35.68, 16), 11);

  vm.runInContext(`mapServices = { startupScale: '50' };`, sandbox);
  assert.equal(sandbox.resolveStartupZoom(prov18, 35.68, 11), 18);
  assert.equal(sandbox.resolveStartupZoom(prov17, 35.68, 11), 17, 'should clamp 50m to provider maxZoom=17');

  vm.runInContext(`mapServices = { startupScale: '500000' };`, sandbox);
  const wideZ = sandbox.resolveStartupZoom(prov18, 35.68, 15);
  assert.ok(wideZ >= 3 && wideZ <= 6, `expected 500km zoom in 3..6, got ${wideZ}`);

  // 回归测试：启动自动载入上次文件夹后，首张照片首次聚焦地图必须遵循「初始地图比例」，
  // 不得被 MAP_PHOTO_ZOOM=14（约 1 km）强行覆盖；后续手动切图仍按常规比例聚焦。
  vm.runInContext(
    `
    let startupFocusZooms = [];
    mapProvider = { id: 'esri', crs: 'wgs84', minZoom: 3, maxZoom: 18 };
    mapServices = { startupScale: '100', autoSwitchRegion: false, autoGcjCorrection: true };
    L.latLng = (lat, lng) => ({ lat, lng, distanceTo: () => 9999 });
    window.matchMedia = () => ({ matches: true });
    mapLockZoom = false;
    startupSavedZoom = 14;
    startupInitialFocusPending = true;
    map = {
      getZoom: () => 11,
      getCenter: () => L.latLng(31.23, 121.47),
      setView: (_c, z) => { startupFocusZooms.push({ mode: 'setView', z }); },
      flyTo: (_c, z) => { startupFocusZooms.push({ mode: 'flyTo', z }); },
    };
    focusMapOnGps({ latitude: 31.23, longitude: 121.47 }, 'normal', { showMarker: false });
    // 第二次聚焦（模拟用户切到下一张照片）应恢复为 MAP_PHOTO_ZOOM=14
    focusMapOnGps({ latitude: 31.24, longitude: 121.48 }, 'normal', { showMarker: false });
    `,
    sandbox
  );
  const startupZoomLog = vm.runInContext('startupFocusZooms', sandbox);
  assert.equal(startupZoomLog.length, 2);
  assert.equal(startupZoomLog[0].z, 17, 'startup auto-load focus must apply 100m scale (Z17) instead of Z14');
  assert.equal(startupZoomLog[0].mode, 'setView', 'startup auto-load focus should snap cleanly without flyTo bounce');
  assert.equal(startupZoomLog[1].z, 17, 'subsequent photo focus must also follow the default map scale (Z17)');
  assert.equal(vm.runInContext('startupInitialFocusPending', sandbox), false);

  // 同样验证 startupScale='restore' 与 'default' 在启动自动聚焦时生效
  vm.runInContext(
    `
    startupFocusZooms = [];
    mapServices = { startupScale: 'restore', autoSwitchRegion: false, autoGcjCorrection: true };
    startupSavedZoom = 16;
    startupInitialFocusPending = true;
    focusMapOnGps({ latitude: 31.23, longitude: 121.47 }, 'normal', { showMarker: false });

    mapServices = { startupScale: 'default', autoSwitchRegion: false, autoGcjCorrection: true };
    startupSavedZoom = 16;
    startupInitialFocusPending = true;
    focusMapOnGps({ latitude: 31.23, longitude: 121.47 }, 'normal', { showMarker: false });
    mapServices = { startupScale: 'restore', autoSwitchRegion: false, autoGcjCorrection: true };
    startupSavedZoom = null;
    focusMapOnGps({ latitude: 31.25, longitude: 121.49 }, 'normal', { showMarker: false });
    `,
    sandbox
  );
  const restoreDefaultLog = vm.runInContext('startupFocusZooms', sandbox);
  assert.equal(restoreDefaultLog[0].z, 16, 'restore mode must preserve savedZoom=16 on startup photo focus');
  assert.equal(restoreDefaultLog[1].z, 11, 'default mode must apply MAP_DEFAULT_ZOOM=11 on startup photo focus');
  assert.equal(restoreDefaultLog[2].z, 14, 'restore mode without saved zoom falls back to Z14');

  // 回归测试：「锁定底图」默认不勾选，勾选后切换国内外照片不再自动切换底图，且状态写入地图快照
  vm.runInContext(
    `
    let switchedTo = [];
    const origApplyProvider = applyProvider;
    applyProvider = (id) => { switchedTo.push(id); };
    mapProvider = { id: 'osm', crs: 'wgs84', minZoom: 3, maxZoom: 19 };
    mapServices = {
      autoSwitchRegion: true,
      domesticProvider: 'amap',
      overseasProvider: 'esri',
      enabledProviders: ['esri', 'osm', 'amap'],
      autoGcjCorrection: true,
    };
    MAP_PROVIDERS.splice(
      0,
      MAP_PROVIDERS.length,
      { id: 'esri', name: 'Esri', crs: 'wgs84', minZoom: 3, maxZoom: 19 },
      { id: 'osm', name: 'OSM', crs: 'wgs84', minZoom: 3, maxZoom: 19 },
      { id: 'amap', name: 'Amap', crs: 'gcj02', minZoom: 3, maxZoom: 18 }
    );

    // 默认未锁定：切到中国境内坐标应触发自动切换至 amap
    setMapLockProvider(false);
    autoSwitchProviderForGps({ latitude: 31.23, longitude: 121.47 });

    // 勾选锁定底图：切到中国境内与境外坐标均不得触发自动切换
    setMapLockProvider(true);
    autoSwitchProviderForGps({ latitude: 31.23, longitude: 121.47 });
    autoSwitchProviderForGps({ latitude: 35.68, longitude: 139.76 });
    const lockedSnap = getMapStateSnapshot();
    setMapLockProvider(false);
    applyProvider = origApplyProvider;
    globalThis.__lockProviderTestResult = { switchedTo, lockedSnap };
    `,
    sandbox
  );
  const lockRes = vm.runInContext('globalThis.__lockProviderTestResult', sandbox);
  assert.deepEqual(Array.from(lockRes.switchedTo), ['amap'], 'should only auto-switch when lockProvider is unchecked');
  assert.equal(lockRes.lockedSnap.lockProvider, true, 'map state snapshot must persist lockProvider');

  // 回归测试：保存 GPS 落盘后（updateSelection({ focusMap: false })），临时虚线 Marker 清除的同时必须立即生成实心 activeMarker
  vm.runInContext(
    `
    let shownMarkers = [];
    const origShowActiveMarker = showActiveMarker;
    const origClearActiveMarker = clearActiveMarker;
    showActiveMarker = (gps, variant) => { shownMarkers.push({ gps, variant }); };
    clearActiveMarker = () => {};
    state.mode = 'local';
    state.photos = [{
      id: 'p-save',
      title: 'SavedPhoto',
      fileName: 'saved.jpg',
      filePath: 'C:/album/saved.jpg',
      isLocal: true,
      loadStatus: 'ready',
      gps: null,
      tempGps: { latitude: 31.2304, longitude: 121.4737, altitude: 12 },
      hasGps: false,
    }];
    state.selectedIndex = 0;
    state.selectedIndices = new Set([0]);
    applyGpsSaveResults([{ index: 0, ok: true, latitude: 31.2304, longitude: 121.4737, altitude: 12, kind: 'exif' }]);
    showActiveMarker = origShowActiveMarker;
    clearActiveMarker = origClearActiveMarker;
    globalThis.__savedMarkerResult = shownMarkers;
    `,
    sandbox
  );
  const savedMarkers = Array.from(vm.runInContext('globalThis.__savedMarkerResult', sandbox));
  assert.equal(savedMarkers.length, 1, 'saving GPS must render solid activeMarker even when focusMap=false');
  assert.equal(savedMarkers[0].variant, 'normal', 'saved GPS marker must be solid (normal variant)');
  assert.equal(savedMarkers[0].gps.latitude, 31.2304);

  // 回归测试：胶片条缩略图悬停信息悬浮窗（未加载完成不触发、时间回退、GPS/海拔/反查地名、防遮挡定位）
  vm.runInContext(
    `
    mapServices = { reverseGeocode: { enabled: true, useLocalDb: true, language: 'zh', useTiandituForNonZh: false } };
    putRendererReverseCache(35.6812, 139.7671, '日本 · 东京都 · 千代田区');
    const loadingPhoto = { fileName: 'A.NEF', loadStatus: 'loading', takenAt: '—', fileTimeMs: 1700000000000, gps: null, tempGps: null };
    const readyNoTaken = { fileName: 'B.JPG', loadStatus: 'ready', takenAt: '—', fileTimeMs: Date.UTC(2026, 11, 20, 8, 30, 0), gps: null, tempGps: null };
    const readyWithGps = {
      fileName: 'C.NEF',
      loadStatus: 'ready',
      takenAt: '2026-12-21 09:15:00',
      fileTimeMs: 0,
      gps: { latitude: 35.6812, longitude: 139.7671, altitude: 42.3 },
      tempGps: null,
    };

    els.filmstripContextMenu = { hidden: true };
    const canLoading = canShowFilmstripHoverTip(loadingPhoto);
    const canReady = canShowFilmstripHoverTip(readyWithGps);
    const dataNoTaken = buildFilmstripHoverTipData(readyNoTaken);
    const dataWithGps = buildFilmstripHoverTipData(readyWithGps);

    window.innerWidth = 1280;
    window.innerHeight = 720;
    const fakeTip = {
      style: {},
      getBoundingClientRect: () => ({ width: 260, height: 70 }),
    };
    // 场景 1：底部横向胶片条缩略图（top=580）-> 应放在缩略图上方（top = 580 - 8 - 70 = 502），不遮挡图片
    positionFilmstripHoverTip(fakeTip, {
      getBoundingClientRect: () => ({ left: 400, right: 550, top: 580, bottom: 700, width: 150, height: 120 }),
    });
    const posAbove = { left: fakeTip.style.left, top: fakeTip.style.top };

    // 场景 2：展开网格首行贴近顶部（top=40, bottom=160）-> 上方不够放，应自动翻转到下方（top = 160 + 8 = 168）
    positionFilmstripHoverTip(fakeTip, {
      getBoundingClientRect: () => ({ left: 20, right: 170, top: 40, bottom: 160, width: 150, height: 120 }),
    });
    const posBelow = { left: fakeTip.style.left, top: fakeTip.style.top };

    globalThis.__hoverTipTest = { canLoading, canReady, dataNoTaken, dataWithGps, posAbove, posBelow };
    `,
    sandbox
  );
  const ht = vm.runInContext('globalThis.__hoverTipTest', sandbox);
  assert.equal(ht.canLoading, false, 'loading photos must not trigger hover tooltip');
  assert.equal(ht.canReady, true);
  assert.equal(ht.dataNoTaken.timeLabel, '创建时间');
  assert.notEqual(ht.dataNoTaken.timeText, '—');
  assert.equal(ht.dataNoTaken.gps, null);
  assert.equal(ht.dataWithGps.timeLabel, '拍摄时间');
  assert.equal(ht.dataWithGps.timeText, '2026-12-21 09:15:00');
  assert.match(ht.dataWithGps.coordText, /35\.68120° N.*海拔 42\.3 m/);
  assert.equal(ht.dataWithGps.place, '日本 · 东京都 · 千代田区');
  assert.equal(ht.posAbove.top, '502px', 'bottom filmstrip tooltip should open above thumb without overlapping');
  assert.equal(ht.posBelow.top, '168px', 'top-edge grid thumb tooltip should flip below thumb without overlapping');
  assert.equal(ht.posBelow.left, '10px', 'left-edge tooltip should clamp cleanly within viewport margin');

  // 回归测试：多选聚合中，小数点后 5 位完全相同的同坐标聚合 Marker 必须允许整体拖动，不同坐标聚合仍禁止拖动
  vm.runInContext(
    `
    const same5 = areClusterCoordsIdentical([
      { gps: { latitude: 35.681231, longitude: 139.767121 } },
      { gps: { latitude: 35.681234, longitude: 139.767124 } },
    ]);
    const diff5 = areClusterCoordsIdentical([
      { gps: { latitude: 35.68123, longitude: 139.76712 } },
      { gps: { latitude: 35.68125, longitude: 139.76712 } },
    ]);

    const createdMarkerOpts = [];
    const origLMarker = L.marker;
    const origDivIcon = L.divIcon;
    L.divIcon = (opts) => opts;
    L.marker = (_latlng, opts) => {
      createdMarkerOpts.push(opts);
      return {
        addTo() { return this; },
        bindTooltip() { return this; },
        on() { return this; },
        remove() {},
        getElement() { return null; },
      };
    };
    map = {
      latLngToContainerPoint: () => ({ x: 100, y: 100 }),
    };
    state.photos = [
      { id: 's1', title: 'P1', gps: { latitude: 31.230411, longitude: 121.473711 }, tempGps: null },
      { id: 's2', title: 'P2', gps: { latitude: 31.230414, longitude: 121.473714 }, tempGps: null },
    ];
    state.selectedIndices = new Set([0, 1]);
    state.selectedIndex = 0;
    syncSelectionMarkers();

    state.photos[1].gps = { latitude: 31.23045, longitude: 121.47371 };
    syncSelectionMarkers();

    L.marker = origLMarker;
    L.divIcon = origDivIcon;
    globalThis.__clusterDragTest = {
      same5,
      diff5,
      sameDraggable: createdMarkerOpts[0]?.draggable,
      diffDraggable: createdMarkerOpts[1]?.draggable,
    };
    `,
    sandbox
  );
  const cdt = vm.runInContext('globalThis.__clusterDragTest', sandbox);
  assert.equal(cdt.same5, true, 'coords matching to 5 decimal places must be treated as identical');
  assert.equal(cdt.diff5, false, 'coords differing at 5th decimal place must not be treated as identical');
  assert.equal(cdt.sameDraggable, true, 'same-coordinate cluster marker must be draggable');
  assert.equal(cdt.diffDraggable, false, 'different-coordinate cluster marker must remain non-draggable');

  // 回归测试：「按 GCJ-02 还原为 WGS-84」仅在全部选中照片含 GPS 时可用；国内直接写 tempGps 支持撤销，含境外坐标需二次确认
  await vm.runInContext(
    `(async () => {
      map = null;
      const [gcjLat, gcjLng] = window.FutoCoords.wgs84ToGcj02(31.2304, 121.4737);
      state.mode = 'local';
      state.photos = [
        { id: 'g1', title: 'CN', loadStatus: 'ready', gps: { latitude: gcjLat, longitude: gcjLng, altitude: 18.5 }, tempGps: null },
        { id: 'g2', title: 'NoGps', loadStatus: 'ready', gps: null, tempGps: null },
        { id: 'g3', title: 'JP', loadStatus: 'ready', gps: { latitude: 35.68, longitude: 139.76, altitude: 30 }, tempGps: null },
      ];
      history.undoStack = [];
      history.redoStack = [];

      // 混选含无 GPS 照片 -> 不可用
      state.selectedIndices = new Set([0, 1]);
      state.selectedIndex = 0;
      const capMixed = getSelectionGpsCapabilities().canConvertGcjToWgs;

      // 仅选中国境内含 GPS 照片 -> 可用，直接转换写入 tempGps（保留海拔）且可撤销，不弹境外确认框
      let confirmPrompts = 0;
      let confirmAnswer = false;
      window.confirm = () => { confirmPrompts += 1; return confirmAnswer; };
      state.selectedIndices = new Set([0]);
      state.selectedIndex = 0;
      const capCn = getSelectionGpsCapabilities().canConvertGcjToWgs;
      await convertSelectedGcjToWgs();
      const cnAfter = state.photos[0].tempGps ? { ...state.photos[0].tempGps } : null;
      const cnUndoLen = history.undoStack.length;
      const cnPrompts = confirmPrompts;

      // 撤销应还原 tempGps 为 null
      undoGps();
      const cnUndone = state.photos[0].tempGps;

      // 选含境外坐标照片：取消 -> 不转换；确认 -> 强制按公式换算写入 tempGps
      state.selectedIndices = new Set([2]);
      state.selectedIndex = 2;
      confirmAnswer = false;
      await convertSelectedGcjToWgs();
      const jpCanceledTemp = state.photos[2].tempGps;

      confirmAnswer = true;
      await convertSelectedGcjToWgs();
      const jpConfirmedTemp = state.photos[2].tempGps ? { ...state.photos[2].tempGps } : null;

      globalThis.__gcjConvertTest = {
        capMixed,
        capCn,
        cnAfter,
        cnUndoLen,
        cnPrompts,
        cnUndone,
        jpCanceledTemp,
        jpConfirmedTemp,
        confirmPrompts,
      };
    })()`,
    sandbox
  );
  const gct = vm.runInContext('globalThis.__gcjConvertTest', sandbox);
  assert.equal(gct.capMixed, false, 'must disable GCJ->WGS convert when any selected photo lacks GPS');
  assert.equal(gct.capCn, true, 'must enable GCJ->WGS convert when all selected photos have GPS');
  assert.equal(gct.cnPrompts, 0, 'in-China photo should convert directly without overseas confirmation');
  assert.ok(Math.abs(gct.cnAfter.latitude - 31.2304) < 1e-4 && Math.abs(gct.cnAfter.longitude - 121.4737) < 1e-4);
  assert.equal(gct.cnAfter.altitude, 18.5, 'must preserve original altitude');
  assert.equal(gct.cnUndoLen, 1, 'conversion must push an undo entry');
  assert.equal(gct.cnUndone, null, 'undo must restore tempGps to null');
  assert.equal(gct.jpCanceledTemp, null, 'canceling overseas confirmation must not modify tempGps');
  assert.ok(gct.jpConfirmedTemp && gct.jpConfirmedTemp.latitude !== 35.68, 'confirming overseas dialog must force-convert');
  assert.equal(gct.jpConfirmedTemp.altitude, 30);
  assert.equal(gct.confirmPrompts, 2);

  // 回归测试：锁定高缩放比例（如 Z17）时多选很近的照片，不得被 MAP_PHOTO_ZOOM=14 误判为超出范围而强制解锁缩小
  vm.runInContext(
    `
    let unlockedToast = '';
    let lastFlyZoom = null;
    mapProvider = { id: 'esri', crs: 'wgs84', minZoom: 3, maxZoom: 18 };
    mapServices = { autoSwitchRegion: false, autoGcjCorrection: true };
    L.latLng = (lat, lng) => ({ lat, lng });
    L.point = (x, y) => ({ x, y });
    L.latLngBounds = (pts) => ({ getCenter: () => pts[0] });
    window.matchMedia = () => ({ matches: true });
    map = {
      getZoom: () => 17,
      getBoundsZoom: () => 18,
      setView: (_c, z) => { lastFlyZoom = z; },
      flyTo: (_c, z) => { lastFlyZoom = z; },
      fitBounds: (_b, opts) => { lastFlyZoom = opts?.maxZoom; },
      flyToBounds: (_b, opts) => { lastFlyZoom = opts?.maxZoom; },
    };
    setMapLockZoom(true);
    focusMapOnSelection(
      [
        { gps: { latitude: 35.6812, longitude: 139.7671 } },
        { gps: { latitude: 35.6813, longitude: 139.7672 } },
      ],
      { latitude: 35.6812, longitude: 139.7671 }
    );
    `,
    sandbox
  );
  assert.equal(vm.runInContext('mapLockZoom', sandbox), true, 'lock zoom must remain active for nearby photos at Z17');
  assert.equal(vm.runInContext('lastFlyZoom', sandbox), 17, 'must stay at locked Z17 instead of zooming out to Z14');

  // 回归测试：setPreviewImageSmooth 后台预解码完成前保持旧图不清空，且快速切回旧图时取消在途解码防串帧
  await vm.runInContext(
    `(async () => {
      let currentAttrSrc = 'file:///a.jpg';
      els.previewImage = {
        alt: '',
        dataset: {},
        getAttribute: (k) => (k === 'src' ? currentAttrSrc : ''),
        set src(v) { currentAttrSrc = v; },
        get src() { return currentAttrSrc; },
      };
      let resolveB = null;
      window.Image = function () {
        this.complete = false;
        this.naturalWidth = 0;
        this.decode = () => new Promise((res) => { resolveB = () => { this.complete = true; this.naturalWidth = 800; res(); }; });
      };
      globalThis.Image = window.Image;

      // 切到 b.jpg（尚未解码完成）：此时屏幕必须继续保持 a.jpg，不得闪白或置空
      setPreviewImageSmooth('file:///b.jpg', 'B');
      if (els.previewImage.src !== 'file:///a.jpg') throw new Error('must keep previous image until decode finishes');

      // 在 b.jpg 解码完成前用户又切回 a.jpg：后续 b.jpg 解码完成也不得覆盖回 b.jpg
      setPreviewImageSmooth('file:///a.jpg', 'A');
      resolveB();
      await Promise.resolve();
      await Promise.resolve();
      if (els.previewImage.src !== 'file:///a.jpg') throw new Error('stale decode must not overwrite reverted image');

      // 再次切到已解码缓存的 b.jpg：命中 complete 缓存同步瞬切
      setPreviewImageSmooth('file:///b.jpg', 'B');
      if (els.previewImage.src !== 'file:///b.jpg') throw new Error('cached decoded image should swap immediately');

      delete window.Image;
      delete globalThis.Image;
    })()`,
    sandbox
  );
});
