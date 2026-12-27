'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  resolveEffectiveLang,
  isRoughlyInJapan,
  hasLatinOnlySegment,
  createReverseGeoService,
} = require('../src/main/reverse-geo-service');

const DATA_DIR = path.resolve(__dirname, '..', 'data', 'reverse');

test('resolveEffectiveLang maps system locale to zh/en/ja and falls back to en for unsupported locales', () => {
  assert.equal(resolveEffectiveLang('system', 'zh-CN'), 'zh');
  assert.equal(resolveEffectiveLang('system', 'zh-TW'), 'zh');
  assert.equal(resolveEffectiveLang('system', 'ja-JP'), 'ja');
  assert.equal(resolveEffectiveLang('system', 'en-US'), 'en');
  assert.equal(resolveEffectiveLang('system', 'fr-FR'), 'en');
  assert.equal(resolveEffectiveLang('system', ''), 'en');
  assert.equal(resolveEffectiveLang('ja', 'zh-CN'), 'ja');
  assert.equal(resolveEffectiveLang('en', 'zh-CN'), 'en');
  assert.equal(resolveEffectiveLang('zh', 'en-US'), 'zh');
});

test('reverse-geo-service lazy-loads per country with LRU eviction and releases memory on disable', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-rev-lru-'));
  try {
    const settings = {
      mapServices: {
        tianditu: { enabled: false, token: '' },
        reverseGeocode: { enabled: false, useLocalDb: true, language: 'zh', useTiandituForNonZh: false },
      },
    };
    let remoteCalls = 0;
    const svc = createReverseGeoService({
      dataDir: DATA_DIR,
      getSettings: () => settings,
      getUserDataDir: () => tmpDir,
      getSystemLocale: () => 'zh-CN',
      fetchJsonWithTimeout: async () => {
        remoteCalls += 1;
        return {};
      },
      maxLoadedCountries: 2,
    });

    // 默认关闭时不加载任何离线分片
    const disabledRes = await svc.reverseGeocode(39.9042, 116.4074);
    assert.equal(disabledRes.disabled, true);
    assert.deepEqual(svc.getLoadedCountries(), []);

    // 开启后按国家懒加载（LRU 上限 2 国）
    settings.mapServices.reverseGeocode.enabled = true;
    const bj = await svc.reverseGeocode(39.9042, 116.4074);
    assert.equal(bj.ok, true);
    assert.equal(bj.source, 'local');
    assert.match(bj.display, /北京/);
    assert.deepEqual(svc.getLoadedCountries(), ['CN']);

    const tokyo = await svc.reverseGeocode(35.6812, 139.7671);
    assert.equal(tokyo.ok, true);
    assert.equal(tokyo.source, 'local');
    // 中文语言查日本区域，二级无中文时优先返回日语汉字（如 千代田区），而非英文罗马字
    assert.match(tokyo.display, /日本.*东京.*千代田区/);
    assert.deepEqual(svc.getLoadedCountries(), ['CN', 'JP']);

    // 加载第 3 个国家 US，最久未用的 CN 应被 LRU 淘汰
    const nyc = await svc.reverseGeocode(40.7128, -74.006);
    assert.equal(nyc.ok, true);
    assert.equal(nyc.source, 'local');
    assert.deepEqual(svc.getLoadedCountries(), ['JP', 'US']);
    assert.equal(remoteCalls, 0);

    // 释放离线索引后内存归零
    svc.releaseOfflineIndex();
    assert.deepEqual(svc.getLoadedCountries(), []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('reverse-geo-service fallback order (Tianditu CN vs non-Zh toggle -> OSM), disk cache persistence, and rate limit', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-rev-remote-'));
  try {
    const settings = {
      mapServices: {
        tianditu: { enabled: true, token: 'test-tdt-tk' },
        reverseGeocode: { enabled: true, useLocalDb: false, language: 'zh', useTiandituForNonZh: false },
      },
    };
    const fetchedUrls = [];
    const fetchTimes = [];
    const mockFetch = async (url) => {
      fetchedUrls.push(url);
      fetchTimes.push(Date.now());
      if (url.includes('api.tianditu.gov.cn')) {
        return {
          result: {
            addressComponent: { nation: '中国', province: '北京市', city: '北京市', county: '东城区' },
          },
        };
      }
      return {
        address: { country: 'China', state: 'Beijing', city: 'Dongcheng District' },
      };
    };

    const svc = createReverseGeoService({
      dataDir: DATA_DIR,
      getSettings: () => settings,
      getUserDataDir: () => tmpDir,
      getSystemLocale: () => 'zh-CN',
      fetchJsonWithTimeout: mockFetch,
      remoteMinIntervalMs: 120,
    });

    // 1. 纯远程 + 中文 + 中国坐标 + 已配天地图 -> 优先走天地图
    const r1 = await svc.reverseGeocode(39.9042, 116.4074);
    assert.equal(r1.source, 'tianditu');
    assert.equal(r1.display, '中国 · 北京市 · 东城区');
    assert.equal(fetchedUrls.length, 1);
    assert.match(fetchedUrls[0], /api\.tianditu\.gov\.cn/);

    // 2. 非中文且未勾选 useTiandituForNonZh -> 跳过天地图直接走 OSM（且遵守限速间隔）
    settings.mapServices.reverseGeocode.language = 'en';
    const r2 = await svc.reverseGeocode(39.9042, 116.4074);
    assert.equal(r2.source, 'osm');
    assert.equal(r2.display, 'China · Beijing · Dongcheng District');
    assert.match(fetchedUrls[1], /nominatim\.openstreetmap\.org/);
    assert.ok(fetchTimes[1] - fetchTimes[0] >= 100, 'should enforce serial rate limit between remote calls');

    // 3. 非中文但勾选 useTiandituForNonZh -> 允许走天地图返回中国中文地名
    settings.mapServices.reverseGeocode.useTiandituForNonZh = true;
    const r3 = await svc.reverseGeocode(39.9042, 116.4074);
    assert.equal(r3.source, 'tianditu');
    assert.equal(r3.display, '中国 · 北京市 · 东城区');

    // 4. 持久化落盘后，即使重新开启本地离线库，远程持久化缓存也优先于本地库返回更精细结果，且零远程请求
    svc.flushRemoteCacheSync();
    settings.mapServices.reverseGeocode.useLocalDb = true;
    let secondInstanceCalls = 0;
    const svc2 = createReverseGeoService({
      dataDir: DATA_DIR,
      getSettings: () => settings,
      getUserDataDir: () => tmpDir,
      getSystemLocale: () => 'zh-CN',
      fetchJsonWithTimeout: async () => {
        secondInstanceCalls += 1;
        return {};
      },
      remoteMinIntervalMs: 120,
    });
    const rCached = await svc2.reverseGeocode(39.9042, 116.4074);
    assert.equal(rCached.fromCache, true);
    assert.equal(rCached.source, 'tianditu');
    assert.equal(rCached.display, '中国 · 北京市 · 东城区');
    assert.equal(secondInstanceCalls, 0);

    // 5. 批量预查（allowRemote: false）：已缓存坐标立返，关闭本地库后未缓存坐标放入 pending
    settings.mapServices.reverseGeocode.useLocalDb = false;
    const batch = await svc2.reverseGeocodeBatch(
      [
        { lat: 39.9042, lon: 116.4074 },
        { lat: 48.8566, lon: 2.3522 },
      ],
      { allowRemote: false }
    );
    assert.equal(batch.ok, true);
    assert.equal(batch.results['39.9042,116.4074'].display, '中国 · 北京市 · 东城区');
    assert.equal(batch.pending.length, 1);
    assert.equal(batch.pending[0].coordId, '48.8566,2.3522');
    assert.equal(secondInstanceCalls, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('reverse-geo-service prefers Japanese over English for Japan coordinates in zh mode (remote OSM + stale cache)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-rev-jp-zh-'));
  try {
    const settings = {
      mapServices: {
        tianditu: { enabled: false, token: '' },
        reverseGeocode: { enabled: true, useLocalDb: false, language: 'zh', useTiandituForNonZh: false },
      },
    };
    const urls = [];
    const svc = createReverseGeoService({
      dataDir: DATA_DIR,
      getSettings: () => settings,
      getUserDataDir: () => tmpDir,
      getSystemLocale: () => 'zh-CN',
      fetchJsonWithTimeout: async (url) => {
        urls.push(url);
        if (url.includes('accept-language=ja')) {
          return { address: { country: '日本', state: '東京都', city: '渋谷区' } };
        }
        // 模拟 OSM 首次返回夹杂英文段
        return { address: { country: '日本', state: '东京都', city: 'Shibuya' } };
      },
      remoteMinIntervalMs: 10,
    });

    const res = await svc.reverseGeocode(35.658, 139.7016);
    assert.equal(res.ok, true);
    assert.equal(res.source, 'osm');
    assert.equal(res.display, '日本 · 東京都 · 渋谷区');
    assert.match(decodeURIComponent(urls[0]), /zh-CN,zh;q=0\.95,ja;q=0\.9,en;q=0\.3/);
    assert.match(decodeURIComponent(urls[1]), /accept-language=ja/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('reverse-geo-service sends FutoGeo User-Agent header on remote OSM and Tianditu requests', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-rev-ua-'));
  try {
    const settings = {
      mapServices: {
        tianditu: { enabled: true, token: 'tk-ua' },
        reverseGeocode: { enabled: true, useLocalDb: false, language: 'zh', useTiandituForNonZh: false },
      },
    };
    const seenHeaders = [];
    const svc = createReverseGeoService({
      dataDir: DATA_DIR,
      getSettings: () => settings,
      getUserDataDir: () => tmpDir,
      getSystemLocale: () => 'zh-CN',
      fetchJsonWithTimeout: async (url, _timeout, opts) => {
        seenHeaders.push({ url, ua: opts?.headers?.['User-Agent'] || '' });
        if (url.includes('api.tianditu.gov.cn')) {
          return { result: { addressComponent: { nation: '中国', province: '上海市' } } };
        }
        return { address: { country: 'France', state: 'Île-de-France', city: 'Paris' } };
      },
      remoteMinIntervalMs: 10,
    });

    await svc.reverseGeocode(31.2304, 121.4737);
    await svc.reverseGeocode(48.8566, 2.3522);
    assert.equal(seenHeaders.length, 2);
    for (const item of seenHeaders) {
      assert.match(item.ua, /^FutoGeo\/\d+\.\d+\.\d+/);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('reverse-geo-service caches failed country shard load and falls back to remote without repeated disk reads', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-rev-fail-cache-'));
  const fsPromises = require('node:fs/promises');
  const origReadFile = fsPromises.readFile;
  try {
    // 构造临时离线库：复制真实 GLOBAL-0.json，把 CN 分片指向一个损坏的 JSON 文件
    const fakeDataDir = path.join(tmpDir, 'reverse-data');
    const fakeShardsDir = path.join(fakeDataDir, 'shards');
    fs.mkdirSync(fakeShardsDir, { recursive: true });

    const realManifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
    const gcFile = realManifest.global.countries.file;
    fs.copyFileSync(path.join(DATA_DIR, gcFile), path.join(fakeDataDir, gcFile));
    fs.writeFileSync(path.join(fakeShardsDir, 'CN-1.json'), '{broken-json', 'utf8');

    const minimalManifest = {
      global: { countries: realManifest.global.countries },
      countries: {
        CN: {
          name: realManifest.countries.CN.name,
          bbox: realManifest.countries.CN.bbox,
          shards: { admin1: { file: 'shards/CN-1.json' } },
        },
      },
    };
    fs.writeFileSync(path.join(fakeDataDir, 'manifest.json'), JSON.stringify(minimalManifest), 'utf8');

    let brokenShardReadCount = 0;
    fsPromises.readFile = async function (targetPath, ...rest) {
      if (String(targetPath).endsWith('CN-1.json')) {
        brokenShardReadCount += 1;
      }
      return origReadFile.call(this, targetPath, ...rest);
    };

    const settings = {
      mapServices: {
        tianditu: { enabled: false, token: '' },
        reverseGeocode: { enabled: true, useLocalDb: true, language: 'zh', useTiandituForNonZh: false },
      },
    };
    const svc = createReverseGeoService({
      dataDir: fakeDataDir,
      getSettings: () => settings,
      getUserDataDir: () => path.join(tmpDir, 'user-data'),
      getSystemLocale: () => 'zh-CN',
      fetchJsonWithTimeout: async () => ({ address: { country: '中国', state: '北京市' } }),
      remoteMinIntervalMs: 5,
    });

    // 预热应加载 manifest + GLOBAL countries
    const warmed = await svc.warmUp();
    assert.equal(warmed, true);

    // 第一次查中国坐标：CN-1.json 损坏失败并记入 failedCountries，仍然正常降级（走 GLOBAL/远程）
    await svc.reverseGeocode(39.9042, 116.4074, { allowRemote: false });
    assert.equal(brokenShardReadCount, 1);

    // 第二次查另一中国坐标：不再重复读盘尝试加载损坏的 CN-1.json
    await svc.reverseGeocode(31.2304, 121.4737, { allowRemote: false });
    assert.equal(brokenShardReadCount, 1);
  } finally {
    fsPromises.readFile = origReadFile;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('isRoughlyInJapan excludes Korea/China and hasLatinOnlySegment ignores non-ASCII European proper nouns', () => {
  assert.equal(isRoughlyInJapan(35.6812, 139.7671), true); // Tokyo
  assert.equal(isRoughlyInJapan(37.5665, 126.978), false); // Seoul
  assert.equal(isRoughlyInJapan(39.9042, 116.4074), false); // Beijing

  assert.equal(hasLatinOnlySegment('日本 · 东京都 · Shibuya'), true);
  assert.equal(hasLatinOnlySegment('德国 · Büsingen am Hochrhein'), false);
  assert.equal(hasLatinOnlySegment('法国 · Île-de-France · 巴黎'), false);
  assert.equal(hasLatinOnlySegment('日本 · 东京都 · 千代田区'), false);
});

test('reverse-geo-service dropIfRateLimited skips remote queueing during rate-limit window', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-rev-drop-'));
  try {
    let fetchCalls = 0;
    const settings = {
      mapServices: {
        tianditu: { enabled: false, token: '' },
        reverseGeocode: { enabled: true, useLocalDb: false, language: 'zh', useTiandituForNonZh: false },
      },
    };
    const svc = createReverseGeoService({
      dataDir: DATA_DIR,
      getSettings: () => settings,
      getUserDataDir: () => tmpDir,
      getSystemLocale: () => 'zh-CN',
      fetchJsonWithTimeout: async () => {
        fetchCalls += 1;
        return { address: { country: '法国', city: '巴黎' } };
      },
      remoteMinIntervalMs: 2000,
    });

    // 第一次远程请求正常通过
    const first = await svc.reverseGeocode(48.8566, 2.3522, { allowRemote: true, dropIfRateLimited: true });
    assert.equal(first.ok, true);
    assert.match(first.display, /巴黎/);
    assert.equal(fetchCalls, 1);

    // 2 秒限速窗口内，携带 dropIfRateLimited: true 的悬停查询应立即返回 rateLimited 且不发远程请求
    const skipped = await svc.reverseGeocode(51.5074, -0.1278, { allowRemote: true, dropIfRateLimited: true });
    assert.equal(skipped.ok, true);
    assert.equal(skipped.display, '');
    assert.equal(skipped.rateLimited, true);
    assert.equal(fetchCalls, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
