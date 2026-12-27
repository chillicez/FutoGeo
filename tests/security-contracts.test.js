'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Module = require('node:module');

const {
  isPathInsideFolder,
  safeResolveCacheFile,
  createTrustedIpcChecker,
  createGuardedIpcMain,
} = require('../src/main/security');
const { parseTrackFileAsync, stopTrackWorker } = require('../src/main/track-worker');

function requireWithMockElectron(modulePath, mockElectron) {
  const resolved = require.resolve(modulePath);
  delete require.cache[resolved];
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return mockElectron;
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    return require(resolved);
  } finally {
    Module._load = origLoad;
  }
}

test('safeResolveCacheFile blocks path traversal and accepts valid cache filenames', () => {
  const itemsDir = path.join(os.tmpdir(), 'futogeo-cache-items');
  assert.equal(safeResolveCacheFile(itemsDir, '..'), null);
  assert.equal(safeResolveCacheFile(itemsDir, '.'), null);
  assert.equal(safeResolveCacheFile(itemsDir, '../secret.json'), null);
  assert.equal(safeResolveCacheFile(itemsDir, '..\\secret.json'), null);
  assert.equal(safeResolveCacheFile(itemsDir, 'sub/a.jpg'), null);
  assert.equal(safeResolveCacheFile(itemsDir, ''), null);
  const ok = safeResolveCacheFile(itemsDir, 'a1b2c3d4e5f60718-thumb.jpg');
  assert.equal(ok, path.join(path.resolve(itemsDir), 'a1b2c3d4e5f60718-thumb.jpg'));
});

test('createTrustedIpcChecker and createGuardedIpcMain enforce senderFrame origin', () => {
  const indexHtml = path.resolve(__dirname, '..', 'index.html');
  const checker = createTrustedIpcChecker(indexHtml);
  const validUrl = pathToFileURL(indexHtml).href;

  assert.equal(checker({ senderFrame: { url: validUrl } }), true);
  assert.equal(checker({ senderFrame: { url: `${validUrl}?dev=1#top` } }), true);
  assert.equal(checker({ senderFrame: { url: 'https://evil.example/index.html' } }), false);
  assert.equal(checker({ senderFrame: { url: 'file:///C:/other/index.html' } }), false);
  assert.equal(checker({}), false);

  const handlers = new Map();
  const guarded = createGuardedIpcMain(
    {
      handle: (ch, fn) => handlers.set(ch, fn),
      on: (ch, fn) => handlers.set(`on:${ch}`, fn),
    },
    checker
  );
  guarded.handle('test:ping', () => 'pong');
  assert.equal(handlers.get('test:ping')({ senderFrame: { url: validUrl } }), 'pong');
  assert.throws(() => handlers.get('test:ping')({ senderFrame: { url: 'https://evil.example' } }), /拒绝/);
});

test('isPathInsideFolder rejects directory escape on real filesystem', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-sec-'));
  try {
    const insideDir = path.join(tmpBase, 'album');
    const outsideDir = path.join(tmpBase, 'album-other');
    fs.mkdirSync(insideDir);
    fs.mkdirSync(outsideDir);
    const inFile = path.join(insideDir, 'ok.jpg');
    const outFile = path.join(outsideDir, 'escape.jpg');
    fs.writeFileSync(inFile, 'x');
    fs.writeFileSync(outFile, 'x');

    const allowed = new Set(['.jpg']);
    assert.equal(isPathInsideFolder(insideDir, inFile, allowed), true);
    assert.equal(isPathInsideFolder(insideDir, outFile, allowed), false);
    assert.equal(isPathInsideFolder(insideDir, path.join(insideDir, '..', 'album-other', 'escape.jpg'), allowed), false);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('Contract #1: sanitizeMapState accepts both canonical and legacy renderer snapshots', () => {
  const { sanitizeMapState } = requireWithMockElectron('../src/main/settings-store', {
    app: { getPath: () => os.tmpdir(), isPackaged: false },
    session: { defaultSession: { setProxy: () => Promise.resolve() } },
  });

  // 规范快照（当前 getMapStateSnapshot 输出）
  const canonical = sanitizeMapState({
    providerId: 'osm',
    layer: 'street',
    latitude: 35.681236,
    longitude: 139.767125,
    zoom: 14,
  });
  assert.deepEqual(canonical, {
    providerId: 'osm',
    layer: 'street',
    latitude: 35.681236,
    longitude: 139.767125,
    zoom: 14,
  });

  // 旧版快照（layerType + center）兼容
  const legacy = sanitizeMapState({
    providerId: 'esri',
    layerType: 'street',
    center: { latitude: 31.2304, longitude: 121.4737 },
    zoom: 12.4,
  });
  assert.deepEqual(legacy, {
    providerId: 'esri',
    layer: 'street',
    latitude: 31.2304,
    longitude: 121.4737,
    zoom: 12,
  });

  assert.equal(sanitizeMapState({ providerId: 'osm', layer: 'street', zoom: 10 }), null);

  // 含 lockProvider 字段时透传布尔值（重启记忆「锁定底图」状态）
  const withLock = sanitizeMapState({
    providerId: 'osm',
    layer: 'street',
    latitude: 35.681236,
    longitude: 139.767125,
    zoom: 14,
    lockProvider: true,
  });
  assert.equal(withLock.lockProvider, true);
  const withLockFalse = sanitizeMapState({
    providerId: 'osm',
    layer: 'street',
    latitude: 35.681236,
    longitude: 139.767125,
    zoom: 14,
    lockProvider: 0,
  });
  assert.equal(withLockFalse.lockProvider, false);
});

test('Contract #2 & #3: settings:save-all and settings:clear-cache IPC shapes & open-folder guard', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-ipc-contract-'));
  try {
    const mockElectron = {
      app: {
        getPath: () => tmpDir,
        setPath: () => {},
        isPackaged: false,
      },
      Menu: { getApplicationMenu: () => null },
      dialog: { showMessageBox: async () => ({ response: 0 }), showOpenDialog: async () => ({ canceled: true }) },
      shell: { openExternal: async () => {} },
      session: { defaultSession: { setProxy: () => Promise.resolve() } },
      nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createFromBuffer: () => ({ isEmpty: () => true }) },
    };

    const { createSettingsStore } = requireWithMockElectron('../src/main/settings-store', mockElectron);
    const { createPreviewCache } = requireWithMockElectron('../src/main/preview-cache', mockElectron);
    const { registerAllIpcHandlers } = requireWithMockElectron('../src/main/ipc-handlers', mockElectron);

    const runtime = {
      mainWindow: null,
      currentFolderPath: '',
      folderBusy: false,
      folderLoading: false,
      previewRootReady: false,
    };
    const isolatedCacheDir = path.join(tmpDir, 'isolated-cache');
    fs.mkdirSync(isolatedCacheDir, { recursive: true });
    const settingsStore = createSettingsStore({ rootDir: tmpDir, runtime });
    settingsStore.loadSettings();
    settingsStore.getSettings().general.cacheDir = isolatedCacheDir;
    const previewCache = createPreviewCache({ settingsStore, exiftool: {}, runtime });

    // 预置 2 条缓存记录用于验证 settings:clear-cache 的 removed 返回计数
    await previewCache.preparePreviewRoot();
    const cacheIndex = previewCache.loadCacheIndexSync();
    cacheIndex.entries['a.jpg'] = { cacheKey: '1', bytes: 100 };
    cacheIndex.entries['b.jpg'] = { cacheKey: '2', bytes: 200 };
    previewCache.saveCacheIndexSync();

    let reverseReleaseCalls = 0;
    const handlers = new Map();
    const fakeIpc = {
      handle: (ch, fn) => handlers.set(ch, fn),
      on: () => {},
    };
    registerAllIpcHandlers(fakeIpc, {
      runtime,
      settingsStore,
      exiftool: {},
      previewCache,
      gpsWriter: { isPathInsideCurrentFolder: () => false },
      folderLoader: {},
      netServices: {},
      explorerService: { isNetworkTargetPath: () => false },
      gazetteerService: { warmUp: () => {} },
      reverseGeoService: {
        releaseOfflineIndex: () => {
          reverseReleaseCalls += 1;
        },
      },
      menuWindow: { syncFolderMenu: () => {}, syncSaveGpsMenu: () => {} },
    });

    // 验证 settings:save-all 返回体契约（含规范化拦截 http:// 自定义瓦片、补全代理 http://、夹取 cacheLimitMb）
    const saveRes = await handlers.get('settings:save-all')(null, {
      general: {
        cacheDir: isolatedCacheDir,
        cacheLimitMb: 999999,
        proxy: { enabled: true, url: '127.0.0.1:7890' },
      },
      mapServices: {
        customXyz: { enabled: true, name: 'Insecure', url: 'http://insecure.example/{z}/{x}/{y}.png', crs: 'wgs84' },
        reverseGeocode: { enabled: false, useLocalDb: true },
        startupScale: '50',
      },
    });
    assert.equal(saveRes.ok, true);
    assert.equal(saveRes.settings.mapServices.startupScale, '50');
    assert.ok(reverseReleaseCalls >= 1, 'should release offline reverse-geo index when disabled');
    assert.ok(saveRes.settings && saveRes.settings.general && saveRes.settings.mapServices);
    assert.ok(saveRes.paths && typeof saveRes.paths.current === 'string');
    assert.equal(saveRes.settings.general.cacheLimitMb, 20480);
    assert.equal(saveRes.settings.general.proxy.url, 'http://127.0.0.1:7890');
    assert.equal(saveRes.settings.mapServices.customXyz.url, '');
    assert.equal(saveRes.settings.mapServices.customXyz.enabled, false);

    // 验证打开文件夹期间拒绝清理缓存，避免当前会话缩略图 404
    runtime.currentFolderPath = path.join(tmpDir, 'open-album');
    const blockedClear = await handlers.get('settings:clear-cache')();
    assert.equal(blockedClear.ok, false);
    assert.match(blockedClear.error, /关闭文件夹/);
    assert.equal(previewCache.getCacheStats().count, 2);

    // 关闭文件夹后允许清理，且精确返回 removed: 2
    runtime.currentFolderPath = '';
    const okClear = await handlers.get('settings:clear-cache')();
    assert.equal(okClear.ok, true);
    assert.equal(okClear.removed, 2);
    assert.equal(okClear.stats.count, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Secret storage encrypts tokens & proxy password (safeStorage async + AES fallback + plaintext migration)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-secret-store-'));
  try {
    // 1. 测试 AES-256-GCM 降级路径（safeStorage 不可用）
    const storeAes = requireWithMockElectron('../src/main/settings-store', {
      app: { getPath: () => tmpDir, setPath: () => {}, isPackaged: false },
      session: { defaultSession: { setProxy: () => Promise.resolve() } },
      safeStorage: { isAsyncEncryptionAvailable: async () => false },
    });
    const encAes = await storeAes.encryptSecretAsync('my-tdt-secret-token-123');
    assert.ok(encAes.startsWith('enc:aes:v2:'), 'should use enc:aes:v2: random-key prefix when safeStorage unavailable');
    assert.equal(encAes.includes('my-tdt-secret-token-123'), false, 'ciphertext must not contain plaintext');
    const keyFile = path.join(tmpDir, '.futogeo-fallback.key');
    assert.equal(fs.existsSync(keyFile), true, 'should persist random 32-byte fallback key file');
    assert.match(fs.readFileSync(keyFile, 'utf8').trim(), /^[0-9a-f]{64}$/i);
    assert.deepEqual(await storeAes.decryptSecretAsync(encAes), { value: 'my-tdt-secret-token-123', wasPlaintext: false });

    // 2. 测试 Electron safeStorage 异步 API (DPAPI) 路径
    const storeDpapi = requireWithMockElectron('../src/main/settings-store', {
      app: { getPath: () => tmpDir, setPath: () => {}, isPackaged: false },
      session: { defaultSession: { setProxy: () => Promise.resolve() } },
      safeStorage: {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: async (s) => Buffer.from(`dpapi::${s}`, 'utf8'),
        decryptStringAsync: async (b) => {
          const text = b.toString('utf8');
          if (!text.startsWith('dpapi::')) throw new Error('bad key');
          return text.slice('dpapi::'.length);
        },
      },
    });
    const encDpapi = await storeDpapi.encryptSecretAsync('pk.eyJ1.mapbox.token');
    assert.ok(encDpapi.startsWith('enc:dpapi:'));
    assert.deepEqual(await storeDpapi.decryptSecretAsync(encDpapi), { value: 'pk.eyJ1.mapbox.token', wasPlaintext: false });
    // 损坏/跨机 DPAPI 密文应安全置空不抛错
    const corrupt = await storeDpapi.decryptSecretAsync(`enc:dpapi:${Buffer.from('wrong-machine').toString('base64')}`);
    assert.equal(corrupt.value, '');
    assert.equal(corrupt.failed, true);

    // 3. 测试旧版明文 settings.json 读取时自动迁移为密文落盘
    const legacyFile = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(
      legacyFile,
      JSON.stringify({
        general: { proxy: { enabled: true, url: 'http://127.0.0.1:7890', username: 'u', password: 'plain-proxy-pw' } },
        mapServices: {
          tianditu: { enabled: true, token: 'plain-tdt-tk', verified: true },
          mapbox: { enabled: true, token: 'plain-mapbox-tk', style: 'streets-v11' },
        },
      }),
      'utf8'
    );
    const runtime = { lastOpenedFolder: '', layoutLocked: false };
    const inst = storeDpapi.createSettingsStore({ rootDir: tmpDir, runtime });
    const loaded = await inst.loadSettingsAsync();
    assert.equal(loaded.mapServices.tianditu.token, 'plain-tdt-tk');
    assert.equal(loaded.mapServices.mapbox.token, 'plain-mapbox-tk');
    assert.equal(loaded.general.proxy.password, 'plain-proxy-pw');

    const diskAfter = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
    assert.ok(diskAfter.mapServices.tianditu.token.startsWith('enc:dpapi:'));
    assert.ok(diskAfter.mapServices.mapbox.token.startsWith('enc:dpapi:'));
    assert.ok(diskAfter.general.proxy.password.startsWith('enc:dpapi:'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('track-worker parseTrackFileAsync parses GPX in worker_threads off the main thread', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-track-worker-'));
  try {
    const gpxPath = path.join(tmpDir, 'sample.gpx');
    fs.writeFileSync(
      gpxPath,
      `<?xml version="1.0" encoding="UTF-8"?>
      <gpx version="1.1"><trk><trkseg>
        <trkpt lat="35.6812" lon="139.7671"><ele>12.5</ele><time>2026-05-01T01:00:00Z</time></trkpt>
        <trkpt lat="35.6820" lon="139.7680"><ele>14.0</ele><time>2026-05-01T01:01:00Z</time></trkpt>
      </trkseg></trk></gpx>`,
      'utf8'
    );
    const parsed = await parseTrackFileAsync(gpxPath, '.gpx');
    assert.equal(parsed.ok, true);
    assert.equal(parsed.pointCount, 2);
    assert.equal(parsed.points[0].lat, 35.6812);
  } finally {
    stopTrackWorker();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Contract #4: layout:get-state returns exifLabelRatio and matches expected layout schema', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-layout-contract-'));
  try {
    const mockElectron = {
      app: { getPath: () => tmpDir, setPath: () => {}, isPackaged: false },
      Menu: { getApplicationMenu: () => null },
      dialog: { showMessageBox: async () => ({ response: 0 }), showOpenDialog: async () => ({ canceled: true }) },
      shell: { openExternal: async () => {} },
      session: { defaultSession: { setProxy: () => Promise.resolve() } },
      nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createFromBuffer: () => ({ isEmpty: () => true }) },
    };

    const { createSettingsStore } = requireWithMockElectron('../src/main/settings-store', mockElectron);
    const { registerAllIpcHandlers } = requireWithMockElectron('../src/main/ipc-handlers', mockElectron);

    const runtime = { mainWindow: null, layoutLocked: false, currentFolderPath: '' };
    const settingsStore = createSettingsStore({ rootDir: tmpDir, runtime });
    settingsStore.loadSettings();

    const handlers = new Map();
    registerAllIpcHandlers(
      { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
      {
        runtime,
        settingsStore,
        exiftool: {},
        previewCache: {},
        gpsWriter: { isPathInsideCurrentFolder: () => false },
        folderLoader: {},
        netServices: {},
        explorerService: { isNetworkTargetPath: () => false },
        gazetteerService: { warmUp: () => {} },
        menuWindow: { syncFolderMenu: () => {}, syncSaveGpsMenu: () => {} },
      }
    );

    const initial = handlers.get('layout:get-state')();
    assert.deepEqual(Object.keys(initial).sort(), [
      'exifLabelRatio',
      'filmstripHeight',
      'leftBottomTab',
      'leftRatio',
      'locked',
      'previewRatio',
    ]);
    assert.equal(initial.exifLabelRatio, 0.33);

    handlers.get('layout:save-state')(null, { exifLabelRatio: 0.5 });
    assert.equal(handlers.get('layout:get-state')().exifLabelRatio, 0.5);

    handlers.get('layout:save-state')(null, { exifLabelRatio: 0.99 });
    assert.equal(handlers.get('layout:get-state')().exifLabelRatio, 0.65);

    handlers.get('layout:save-state')(null, { exifLabelRatio: 0.05 });
    assert.equal(handlers.get('layout:get-state')().exifLabelRatio, 0.18);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Contract #5: settings:save-map-services persists secrets asynchronously via DPAPI when available', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-map-svc-dpapi-'));
  try {
    const mockElectron = {
      app: { getPath: () => tmpDir, setPath: () => {}, isPackaged: false },
      Menu: { getApplicationMenu: () => null },
      dialog: { showMessageBox: async () => ({ response: 0 }), showOpenDialog: async () => ({ canceled: true }) },
      shell: { openExternal: async () => {} },
      session: { defaultSession: { setProxy: () => Promise.resolve() } },
      nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createFromBuffer: () => ({ isEmpty: () => true }) },
      safeStorage: {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: async (s) => Buffer.from(`dpapi::${s}`, 'utf8'),
        decryptStringAsync: async (b) => b.toString('utf8').replace(/^dpapi::/, ''),
      },
    };

    const { createSettingsStore } = requireWithMockElectron('../src/main/settings-store', mockElectron);
    const { registerAllIpcHandlers } = requireWithMockElectron('../src/main/ipc-handlers', mockElectron);

    const runtime = { mainWindow: null, layoutLocked: false, currentFolderPath: '' };
    const settingsStore = createSettingsStore({ rootDir: tmpDir, runtime });
    await settingsStore.loadSettingsAsync();

    const handlers = new Map();
    registerAllIpcHandlers(
      { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
      {
        runtime,
        settingsStore,
        exiftool: {},
        previewCache: {},
        gpsWriter: { isPathInsideCurrentFolder: () => false },
        folderLoader: {},
        netServices: {},
        explorerService: { isNetworkTargetPath: () => false },
        gazetteerService: { warmUp: () => {} },
        menuWindow: { syncFolderMenu: () => {}, syncSaveGpsMenu: () => {} },
      }
    );

    const res = await handlers.get('settings:save-map-services')(null, {
      tianditu: { enabled: true, token: 'fresh-tdt-token-999', verified: true },
    });
    assert.equal(res.ok, true);
    const disk = JSON.parse(fs.readFileSync(path.join(tmpDir, 'settings.json'), 'utf8'));
    assert.ok(
      disk.mapServices.tianditu.token.startsWith('enc:dpapi:'),
      `expected enc:dpapi: prefix, got ${disk.mapServices.tianditu.token}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Contract #6: checkReverseData detects missing and tampered shards', () => {
  const { checkReverseData } = require('../scripts/check-integrity');
  const ok = checkReverseData();
  assert.ok(ok.countries >= 1 && ok.shards >= 1);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-rev-check-'));
  try {
    const revDir = path.join(tmpRoot, 'data', 'reverse');
    const shardsDir = path.join(revDir, 'shards');
    fs.mkdirSync(shardsDir, { recursive: true });
    const sampleBuf = Buffer.from('{"test":1}', 'utf8');
    const sha = require('node:crypto').createHash('sha256').update(sampleBuf).digest('hex');
    fs.writeFileSync(path.join(shardsDir, 'G-0.json'), sampleBuf);
    fs.writeFileSync(path.join(shardsDir, 'XX-1.json'), sampleBuf);
    fs.writeFileSync(
      path.join(revDir, 'manifest.json'),
      JSON.stringify({
        global: { countries: { file: 'shards/G-0.json', bytes: sampleBuf.length, sha256: sha } },
        countries: {
          XX: { shards: { admin1: { file: 'shards/XX-1.json', bytes: sampleBuf.length, sha256: sha } } },
        },
      }),
      'utf8'
    );

    assert.deepEqual(checkReverseData(tmpRoot), { countries: 1, shards: 2 });

    // 篡改 1 字节应触发 sha256 mismatch
    fs.writeFileSync(path.join(shardsDir, 'XX-1.json'), Buffer.from('{"test":2}', 'utf8'));
    assert.throws(() => checkReverseData(tmpRoot), /sha256 mismatch/);

    // 删除分片应触发 missing shard
    fs.rmSync(path.join(shardsDir, 'XX-1.json'));
    assert.throws(() => checkReverseData(tmpRoot), /missing shard/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Contract #7: track preview freezes native menus, blocks import during progressive load, and prompts on unapplied exit', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-track-freeze-'));
  try {
    const menuItems = new Map([
      ['file-open-folder', { enabled: true }],
      ['file-refresh-folder', { enabled: true }],
      ['file-close-folder', { enabled: true }],
      ['file-save-gps', { enabled: false }],
      ['file-settings', { enabled: true }],
      ['view-lock-layout', { enabled: true }],
      ['edit-undo', { enabled: false }],
      ['edit-redo', { enabled: false }],
      ['edit-copy-gps', { enabled: false }],
      ['edit-paste-gps', { enabled: false }],
      ['edit-cancel-copy-gps', { enabled: false }],
      ['edit-input-gps', { enabled: false }],
      ['edit-import-track', { enabled: false }],
      ['edit-clear-gps', { enabled: false }],
    ]);
    let lastDialogOptions = null;
    const mockElectron = {
      app: { getPath: () => tmpDir, setPath: () => {}, isPackaged: false, name: 'FutoGeo', getVersion: () => '1.3.0' },
      BrowserWindow: function () {},
      Menu: {
        getApplicationMenu: () => ({ getMenuItemById: (id) => menuItems.get(id) || null }),
        buildFromTemplate: () => ({}),
        setApplicationMenu: () => {},
      },
      dialog: {
        showMessageBox: async (_win, opts) => {
          lastDialogOptions = opts;
          return { response: 1 };
        },
        showOpenDialog: async () => ({ canceled: true }),
      },
      screen: { getPrimaryDisplay: () => ({ workArea: { width: 1920, height: 1080 } }) },
      shell: { openExternal: async () => {} },
      session: { defaultSession: { setProxy: () => Promise.resolve() } },
      nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createFromBuffer: () => ({ isEmpty: () => true }) },
    };

    const { createSettingsStore } = requireWithMockElectron('../src/main/settings-store', mockElectron);
    const { createMenuWindow } = requireWithMockElectron('../src/main/menu-window', mockElectron);
    const { registerAllIpcHandlers } = requireWithMockElectron('../src/main/ipc-handlers', mockElectron);

    const runtime = {
      mainWindow: { isDestroyed: () => false },
      currentFolderPath: path.join(tmpDir, 'album'),
      folderBusy: false,
      folderLoading: false,
      gpsDirty: false,
      gpsSaving: false,
      trackPreviewActive: false,
      previewExpandedActive: false,
      trackPendingUnsaved: false,
    };
    const settingsStore = createSettingsStore({ rootDir: tmpDir, runtime });
    settingsStore.loadSettings();
    const menuWindow = createMenuWindow({ rootDir: tmpDir, runtime, settingsStore });

    const handlers = new Map();
    registerAllIpcHandlers(
      { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
      {
        runtime,
        settingsStore,
        exiftool: {},
        previewCache: {},
        gpsWriter: { isPathInsideCurrentFolder: () => false },
        folderLoader: { closeCurrentFolder: async () => {} },
        netServices: {},
        explorerService: { isNetworkTargetPath: () => false },
        gazetteerService: { warmUp: () => {} },
        menuWindow,
      }
    );

    // 1. 后台渐进加载或重新读取文件夹期间，主进程拒绝 track:open-and-parse
    runtime.folderLoading = true;
    const blockedTrack = await handlers.get('track:open-and-parse')();
    assert.equal(blockedTrack.ok, false);
    assert.match(blockedTrack.error, /读取|载入/);
    runtime.folderLoading = false;

    // 2. 进入轨迹地图预览态：文件/设置与全部编辑菜单项必须被置灰禁用，即使传入 canUndo: true
    runtime.gpsDirty = true;
    handlers.get('edit:set-state')(null, {
      canUndo: true,
      canCopyGps: true,
      canImportTrack: true,
      inTrackPreview: true,
      hasPendingTrackMatch: true,
    });
    assert.equal(runtime.trackPreviewActive, true);
    assert.equal(runtime.trackPendingUnsaved, true);
    assert.equal(menuItems.get('file-open-folder').enabled, false);
    assert.equal(menuItems.get('file-refresh-folder').enabled, false);
    assert.equal(menuItems.get('file-close-folder').enabled, false);
    assert.equal(menuItems.get('file-save-gps').enabled, false);
    assert.equal(menuItems.get('file-settings').enabled, false);
    assert.equal(menuItems.get('edit-undo').enabled, false);
    assert.equal(menuItems.get('edit-copy-gps').enabled, false);
    assert.equal(menuItems.get('edit-import-track').enabled, false);

    // 3. 即使没有既有 tempGps（gpsDirty = false），只要有未应用的轨迹匹配/预览，退出前确认框也必须触发轨迹专属提示
    runtime.gpsDirty = false;
    const confirmed = await menuWindow.confirmDiscardUnsavedGps('退出');
    assert.equal(confirmed, true);
    assert.match(lastDialogOptions.message, /轨迹匹配|地图预览/);

    // 4. 退出轨迹预览态后，文件和编辑菜单按正常条件恢复
    handlers.get('edit:set-state')(null, {
      canUndo: true,
      canCopyGps: true,
      canImportTrack: true,
      inTrackPreview: false,
      hasPendingTrackMatch: false,
    });
    assert.equal(runtime.trackPreviewActive, false);
    assert.equal(runtime.trackPendingUnsaved, false);
    assert.equal(menuItems.get('file-open-folder').enabled, true);
    assert.equal(menuItems.get('file-refresh-folder').enabled, true);
    assert.equal(menuItems.get('file-close-folder').enabled, true);
    assert.equal(menuItems.get('file-settings').enabled, true);
    assert.equal(menuItems.get('edit-undo').enabled, true);
    assert.equal(menuItems.get('edit-copy-gps').enabled, true);
    assert.equal(menuItems.get('edit-import-track').enabled, true);
    assert.equal(menuItems.get('view-lock-layout').enabled, true);

    // 5. 图片预览放大显示态（inPreviewExpanded）：连同「锁定窗口比例」在内全部冻结，复原后全部恢复普通模式状态
    handlers.get('edit:set-state')(null, {
      canUndo: true,
      canCopyGps: true,
      canImportTrack: true,
      inTrackPreview: false,
      inPreviewExpanded: true,
      hasPendingTrackMatch: false,
    });
    assert.equal(runtime.previewExpandedActive, true);
    assert.equal(menuItems.get('file-open-folder').enabled, false);
    assert.equal(menuItems.get('file-settings').enabled, false);
    assert.equal(menuItems.get('view-lock-layout').enabled, false);
    assert.equal(menuItems.get('edit-undo').enabled, false);
    assert.equal(menuItems.get('edit-copy-gps').enabled, false);

    handlers.get('edit:set-state')(null, {
      canUndo: true,
      canCopyGps: true,
      canImportTrack: true,
      inTrackPreview: false,
      inPreviewExpanded: false,
      hasPendingTrackMatch: false,
    });
    assert.equal(runtime.previewExpandedActive, false);
    assert.equal(menuItems.get('file-open-folder').enabled, true);
    assert.equal(menuItems.get('view-lock-layout').enabled, true);
    assert.equal(menuItems.get('edit-undo').enabled, true);

    // 6. 放大预览态下点击原生标题栏/菜单栏触发 collapsePreviewIfExpanded：立即恢复菜单并通知渲染层复原预览
    const sentChannels = [];
    runtime.mainWindow = {
      isDestroyed: () => false,
      webContents: { send: (ch) => sentChannels.push(ch) },
    };
    handlers.get('edit:set-state')(null, {
      canUndo: true,
      canCopyGps: true,
      canImportTrack: true,
      inTrackPreview: false,
      inPreviewExpanded: true,
      hasPendingTrackMatch: false,
    });
    assert.equal(runtime.previewExpandedActive, true);
    menuWindow.collapsePreviewIfExpanded();
    assert.equal(runtime.previewExpandedActive, false);
    assert.equal(menuItems.get('file-open-folder').enabled, true);
    assert.equal(menuItems.get('view-lock-layout').enabled, true);
    assert.deepEqual(sentChannels, ['preview:collapse']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Contract #8: ExifTool 13.x version check and outdated two-step confirmation flow', async () => {
  const openedUrls = [];
  let quitCalls = 0;
  let dialogResponses = [];
  const dialogTitles = [];
  const mockElectron = {
    app: {
      getPath: () => os.tmpdir(),
      setPath: () => {},
      isPackaged: false,
      quit: () => { quitCalls += 1; },
    },
    Menu: { getApplicationMenu: () => null },
    dialog: {
      showMessageBox: async (_win, opts) => {
        dialogTitles.push(opts?.title || '');
        const response = dialogResponses.length > 0 ? dialogResponses.shift() : 0;
        return { response };
      },
      showOpenDialog: async () => ({ canceled: true }),
    },
    shell: {
      openExternal: async (url) => { openedUrls.push(url); },
    },
    session: { defaultSession: { setProxy: () => Promise.resolve() } },
  };

  const { parseExifToolVersion, isExifToolVersionSupported } = requireWithMockElectron(
    '../src/main/settings-store',
    mockElectron
  );
  assert.deepEqual(parseExifToolVersion('13.69\r\n'), { raw: '13.69', major: 13, minor: 69 });
  assert.equal(isExifToolVersionSupported('13.00'), true);
  assert.equal(isExifToolVersionSupported('13.69'), true);
  assert.equal(isExifToolVersionSupported('14.01'), true);
  assert.equal(isExifToolVersionSupported('12.76'), false);
  assert.equal(isExifToolVersionSupported(''), false);

  const { registerAllIpcHandlers } = requireWithMockElectron('../src/main/ipc-handlers', mockElectron);
  const runtime = {
    mainWindow: { isDestroyed: () => false },
    layoutLocked: false,
    currentFolderPath: '',
  };
  let mockStatus = {
    ok: true,
    path: 'C:/FutoGeo/bin/exiftool.exe',
    binDir: 'C:/FutoGeo/bin',
    missing: '',
    version: '13.69',
    versionMajor: 13,
    versionSupported: true,
    versionOutdated: false,
    fingerprint: 'fp-1369',
  };
  const handlers = new Map();
  registerAllIpcHandlers(
    { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
    {
      runtime,
      settingsStore: {
        getExifToolStatusAsync: async () => mockStatus,
        getExifToolStatus: () => mockStatus,
        getBinExifToolInfo: () => mockStatus,
      },
      exiftool: {},
      previewCache: {},
      gpsWriter: { isPathInsideCurrentFolder: () => false },
      folderLoader: {},
      netServices: {},
      explorerService: { isNetworkTargetPath: () => false },
      gazetteerService: { warmUp: () => {} },
      menuWindow: { syncFolderMenu: () => {}, syncSaveGpsMenu: () => {} },
    }
  );

  const confirmOutdated = handlers.get('exiftool:confirm-outdated');

  // 1. 13.69 正常放行，不弹窗
  const okRes = await confirmOutdated();
  assert.deepEqual(okRes, { action: 'ok', proceed: true });
  assert.equal(dialogTitles.length, 0);

  // 2. 12.76：点击「打开官方下载页」-> 打开官网链接并中止当前操作
  mockStatus = {
    ...mockStatus,
    version: '12.76',
    versionMajor: 12,
    versionSupported: false,
    versionOutdated: true,
    fingerprint: 'fp-1276',
  };
  dialogResponses = [1];
  const dlRes = await confirmOutdated();
  assert.deepEqual(dlRes, { action: 'download', proceed: false });
  assert.equal(openedUrls.length, 1);
  assert.match(openedUrls[0], /^https:\/\/exiftool\.org/);

  // 3. 12.76：第一次选「否」(0)，第二次选「退出程序」(1) -> 调用 app.quit()
  dialogTitles.length = 0;
  dialogResponses = [0, 1];
  const quitRes = await confirmOutdated();
  assert.deepEqual(quitRes, { action: 'quit', proceed: false });
  assert.equal(dialogTitles.length, 2);
  assert.equal(quitCalls, 1);

  // 4. 12.76：第一次选「否」(0)，第二次选「继续」(0) -> 放行并记忆本次会话不再重复弹窗
  dialogTitles.length = 0;
  dialogResponses = [0, 0];
  const contRes = await confirmOutdated();
  assert.deepEqual(contRes, { action: 'continue', proceed: true });
  assert.equal(dialogTitles.length, 2);

  dialogTitles.length = 0;
  const cachedRes = await confirmOutdated();
  assert.deepEqual(cachedRes, { action: 'continue', proceed: true });
  assert.equal(dialogTitles.length, 0, 'should not re-prompt after user chose continue for same binary');
});
