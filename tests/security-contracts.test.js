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
      },
    });
    assert.equal(saveRes.ok, true);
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
    assert.ok(encAes.startsWith('enc:aes:'), 'should use enc:aes: prefix when safeStorage unavailable');
    assert.equal(encAes.includes('my-tdt-secret-token-123'), false, 'ciphertext must not contain plaintext');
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
