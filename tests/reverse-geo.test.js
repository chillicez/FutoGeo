'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const coords = require('../src/shared/coords');
const core = require('../src/shared/reverse-geocode-core');
const { loadReverseIndex } = require('../src/shared/reverse-geo-loader');
const { buildShard } = require('../scripts/reverse-geo/lib/shard');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data', 'reverse');

/* ------------------------------------------------------------------ */
/* 一、合成小夹具：纯函数与查询流程单测                                  */
/* ------------------------------------------------------------------ */

function rect(minLon, minLat, maxLon, maxLat) {
  return [
    [minLon, minLat],
    [maxLon, minLat],
    [maxLon, maxLat],
    [minLon, maxLat],
  ];
}

function buildFixtureIndex() {
  const countries = buildShard({
    country: 'GLOBAL',
    level: 'admin0',
    cell: 1,
    coordScale: 10000,
    features: [
      { code: 'AA', parent: null, names: { zh: '甲国', en: 'Country A' }, polygons: [[rect(0, 0, 10, 10)]] },
      { code: 'BB', parent: null, names: { zh: '乙国', en: 'Country B' }, polygons: [[rect(20, 0, 30, 10)]] },
      {
        code: 'ZZ',
        parent: null,
        names: { zh: '跨日界线', en: 'Dateline' },
        polygons: [[[[179, 0], [181, 0], [181, 5], [179, 5]]]],
      },
    ],
  }).shard;

  // 甲国一级行政区：P1 西半 0..4.995，P2 东半 5..10（带孔洞 7..9 × 4..6），中间留 0.005° 缝隙用于触发边界兜底
  const admin1 = buildShard({
    country: 'AA',
    level: 'admin1',
    parentLevel: 'admin0',
    cell: 1,
    coordScale: 10000,
    features: [
      { code: 'AA-1', parent: 'AA', names: { zh: '甲一省', en: 'Alpha' }, polygons: [[rect(0, 0, 4.995, 10)]] },
      {
        code: 'AA-2',
        parent: 'AA',
        names: { zh: '甲二省', en: 'Beta' },
        polygons: [[rect(5, 0, 10, 10), rect(7, 4, 9, 6)]],
      },
    ],
  }).shard;

  const admin2 = buildShard({
    country: 'AA',
    level: 'admin2',
    parentLevel: 'admin1',
    cell: 1,
    coordScale: 10000,
    features: [
      { code: 'AA-1-1', parent: 'AA-1', names: { zh: '甲一区' }, polygons: [[rect(0, 0, 2.5, 10)]] },
      { code: 'AA-1-2', parent: 'AA-1', names: { zh: '甲二区', en: 'D2' }, polygons: [[rect(2.5, 0, 4.995, 10)]] },
    ],
  }).shard;

  const admin3 = buildShard({
    country: 'AA',
    level: 'admin3',
    parentLevel: 'admin2',
    cell: 1,
    coordScale: 10000,
    features: [
      { code: 'AA-1-2-1', parent: 'AA-1-2', names: { local: '镇一' }, polygons: [[rect(2.5, 0, 4.995, 5)]] },
      { code: 'AA-1-2-2', parent: 'AA-1-2', names: { zh: '镇二' }, polygons: [[rect(2.5, 5, 4.995, 10)]] },
    ],
  }).shard;

  const manifest = {
    countries: {
      AA: { name: { zh: '甲国', en: 'Country A' } },
      BB: { name: { zh: '乙国', en: 'Country B' } },
    },
  };
  return core.buildReverseIndex({
    manifest,
    countries,
    admin1: null,
    shards: { AA: { admin1, admin2, admin3 } },
  });
}

const fixture = buildFixtureIndex();

test('validateLatLon 拒绝非法/非数值/越界坐标，接受 0 值与边界值', () => {
  for (const [lat, lon] of [
    [91, 0],
    [-90.0001, 0],
    [0, 181],
    [0, -180.0001],
    [NaN, 0],
    [0, Infinity],
    ['39.9', 116.4],
    [null, 116.4],
  ]) {
    const res = core.reverseGeocode(fixture, lat, lon);
    assert.equal(res.ok, false, `应拒绝 ${lat},${lon}`);
    assert.equal(res.accuracy, 'none');
    assert.equal(res.error.code, 'INVALID_COORDINATES');
  }
  for (const [lat, lon] of [
    [0, 0],
    [90, 180],
    [-90, -180],
  ]) {
    const res = core.reverseGeocode(fixture, lat, lon);
    assert.equal(res.ok, true);
  }
});

test('坐标系校验：拒绝 BD-09/baidu，GCJ-02 显式转换，未知坐标系报错', () => {
  for (const crs of ['bd09', 'BD-09', 'baidu', 'Baidu']) {
    const res = core.reverseGeocode(fixture, 5, 2.5, { crs });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'FORBIDDEN_CRS');
  }
  const gcj = core.normalizeInputCrs(39.9042, 116.4074, 'gcj02');
  assert.equal(gcj.ok, true);
  assert.equal(gcj.convertedFrom, 'gcj02');
  const [wLat, wLon] = coords.gcj02ToWgs84(39.9042, 116.4074);
  assert.equal(gcj.lat, wLat);
  assert.equal(gcj.lon, wLon);

  const bad = core.reverseGeocode(fixture, 5, 2.5, { crs: 'epsg:3857' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'UNSUPPORTED_CRS');
});

test('quantizeKey 按小数位量化并附带语言', () => {
  assert.equal(core.quantizeKey(5.00004, 2.50004, 'zh', 4), '5.0000,2.5000|zh');
  assert.equal(core.quantizeKey(5.00006, 2.50006, 'zh', 4), '5.0001,2.5001|zh');
  assert.equal(core.quantizeKey(5.00004, 2.50004, 'en', 3), '5.000,2.500|en');
  assert.equal(core.DEFAULT_CACHE_DIGITS, 4);
});

test('索引缺失时返回 INDEX_UNAVAILABLE', () => {
  const res = core.reverseGeocode(null, 0, 0);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'INDEX_UNAVAILABLE');
  const res2 = core.reverseGeocode({ countries: null }, 0, 0);
  assert.equal(res2.error.code, 'INDEX_UNAVAILABLE');
});

test('逐级精确命中：国家 → 一级 → 二级 → 三级，display 以 · 连接', () => {
  const res = core.reverseGeocode(fixture, 2.5, 3.5, { lang: 'zh' });
  assert.equal(res.ok, true);
  assert.equal(res.accuracy, 'exact');
  assert.equal(res.source, 'offline');
  assert.equal(res.country.code, 'AA');
  assert.equal(res.country.name, '甲国');
  assert.equal(res.admin1.code, 'AA-1');
  assert.equal(res.admin1.name, '甲一省');
  assert.equal(res.admin2.code, 'AA-1-2');
  assert.equal(res.admin2.name, '甲二区');
  assert.equal(res.admin3.code, 'AA-1-2-1');
  assert.equal(res.admin3.name, '镇一');
  assert.equal(res.display, '甲国 · 甲一省 · 甲二区 · 镇一');
  assert.equal(res.snappedLevel, null);
  assert.equal(res.distanceMeters, 0);
  assert.equal(res.cacheKey, '2.5000,3.5000|zh');
});

test('语言偏好回退链：按语种独立回退（en/ja 不泄露中文，CN 下 ja 回退中文），其他语言按 zh 处理', () => {
  const en = core.reverseGeocode(fixture, 2.5, 3.5, { lang: 'en' });
  assert.equal(en.country.name, 'Country A');
  assert.equal(en.admin1.name, 'Alpha');
  assert.equal(en.admin2.name, 'D2');
  assert.equal(en.admin3.name, '镇一'); // 仅 local 字段
  assert.equal(en.display, 'Country A · Alpha · D2 · 镇一');
  assert.equal(en.cacheKey, '2.5000,3.5000|en');

  const ja = core.reverseGeocode(fixture, 2.5, 3.5, { lang: 'ja' });
  assert.equal(ja.lang, 'ja');
  assert.equal(ja.country.name, 'Country A'); // 无 ja → 回退 en，不向日语输出泄露中文

  const fr = core.reverseGeocode(fixture, 2.5, 3.5, { lang: 'fr' });
  assert.equal(fr.lang, 'zh');

  assert.equal(core.pickName({ local: 'OnlyLocal' }, 'en'), 'OnlyLocal');
  assert.equal(core.pickName({ ja: '東京', zh: '东京' }, 'ja'), '東京');
  assert.equal(core.pickName({ zh: '纽约州', en: 'New York' }, 'ja', { countryCode: 'US' }), 'New York');
  assert.equal(core.pickName({ zh: '海珠区', en: 'Haizhu District' }, 'ja', { countryCode: 'CN' }), '海珠区');
  assert.equal(core.pickName({}, 'zh'), '');
});

test('PIP 孔洞：孔洞内不命中二级/一级要素，回落到国家层', () => {
  // 参数顺序为 (index, lat, lon)：(lat=5, lon=8) 位于 P2 的孔洞内且超出兜底容差
  const hole = core.reverseGeocode(fixture, 5, 8, { lang: 'zh' });
  assert.equal(hole.country.code, 'AA');
  assert.equal(hole.admin1, null);
  assert.equal(hole.display, '甲国');

  // 孔洞之外（lat=7, lon=8）仍正常命中
  const inside = core.reverseGeocode(fixture, 7, 8, { lang: 'zh' });
  assert.equal(inside.admin1.code, 'AA-2');
  assert.equal(inside.admin1.name, '甲二省');
});

test('一级行政区缝隙：小容差内最近边界兜底返回 boundary_snap', () => {
  const res = core.reverseGeocode(fixture, 2.0, 4.9975, { lang: 'zh' });
  assert.equal(res.accuracy, 'boundary_snap');
  assert.equal(res.snappedLevel, 'admin1');
  assert.ok(res.distanceMeters > 200 && res.distanceMeters < 350, `distanceMeters=${res.distanceMeters}`);
  assert.ok(res.admin1 && (res.admin1.code === 'AA-1' || res.admin1.code === 'AA-2'));
  assert.equal(res.admin2, null); // 非 exact 不再继续向下匹配
  assert.equal(res.country.code, 'AA');
});

test('沿海/国界外兜底：country_fallback 与超距 none', () => {
  const fb = core.reverseGeocode(fixture, -0.005, 5, { lang: 'zh' });
  assert.equal(fb.ok, true);
  assert.equal(fb.accuracy, 'country_fallback');
  assert.equal(fb.country.code, 'AA');
  assert.equal(fb.country.name, '甲国');
  assert.equal(fb.admin1, null);
  assert.equal(fb.admin2, null);
  assert.equal(fb.display, '甲国');
  assert.ok(fb.distanceMeters > 400 && fb.distanceMeters < 700, `distanceMeters=${fb.distanceMeters}`);

  // 容差可配置：缩小到 100m 后不再兜底
  const strict = core.reverseGeocode(fixture, -0.005, 5, { countryFallbackMeters: 100 });
  assert.equal(strict.accuracy, 'none');
  assert.equal(strict.country, null);

  const ocean = core.reverseGeocode(fixture, 50, 50);
  assert.equal(ocean.ok, true);
  assert.equal(ocean.accuracy, 'none');
  assert.equal(ocean.country, null);
  assert.equal(ocean.display, '');
});

test('跨 180° 经线：要素展开后两侧经度均可命中', () => {
  const west = core.reverseGeocode(fixture, 2, -179.5, { lang: 'zh' });
  assert.equal(west.accuracy, 'exact');
  assert.equal(west.country.code, 'ZZ');
  assert.equal(west.country.name, '跨日界线');
  assert.equal(west.admin1, null);

  const east = core.reverseGeocode(fixture, 2, 179.5, { lang: 'zh' });
  assert.equal(east.accuracy, 'exact');
  assert.equal(east.country.code, 'ZZ');
});

/* ------------------------------------------------------------------ */
/* 二、真实产物回归测试（data/reverse 不存在时跳过）                     */
/* ------------------------------------------------------------------ */

const hasData = fs.existsSync(path.join(DATA_DIR, 'manifest.json'));
let realIndex = null;
let manifest = null;
if (hasData) {
  manifest = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8'));
  realIndex = loadReverseIndex(DATA_DIR);
}

const realTest = (name, fn) => test(name, { skip: hasData ? false : 'data/reverse 未构建' }, fn);

function query(lat, lon, options = {}) {
  return core.reverseGeocode(realIndex, lat, lon, { lang: 'zh', ...options });
}

realTest('产物清单：schema / WGS-84 / 来源许可 / 统计 / 无 bd09 标记', () => {
  assert.equal(manifest.schema, 'futogeo-reverse-manifest-v1');
  assert.equal(manifest.defaultCrs, 'wgs84');
  assert.equal(manifest.sources.length, 7);
  const ids = manifest.sources.map((s) => s.id);
  for (const id of ['geoboundaries', 'gisco-nuts', 'gisco-lau', 'natural-earth', 'datav-reference', 'geonames-i18n', 'wikipedia-i18n']) {
    assert.ok(ids.includes(id), `缺少来源 ${id}`);
  }
  for (const s of manifest.sources) {
    assert.ok(s.license && s.license.length > 0, `${s.id} 缺少 license`);
    assert.ok(s.generatedAt === undefined);
  }
  assert.ok(manifest.generatedAt && !Number.isNaN(Date.parse(manifest.generatedAt)));
  assert.equal(manifest.stats.countries, 31);
  assert.equal(manifest.countries.CN.detail.admin1, 34);
  assert.equal(manifest.countries.CN.detail.admin2, 359);
  assert.equal(manifest.countries.CN.detail.admin3, 2850);
  assert.equal(manifest.countries.JP.detail.admin1, 47);
  assert.equal(manifest.countries.KR.detail.admin1, 17);
  assert.equal(manifest.countries.US.detail.admin1, 56);
  assert.equal(manifest.countries.US.detail.admin2, 3233);
  assert.equal(Object.keys(manifest.countries).filter((cc) => manifest.countries[cc].group === 'EU').length, 27);

  // 全库文本（crsNotes/usage 的说明文字除外）不得出现 bd09/baidu
  const clone = JSON.parse(JSON.stringify(manifest));
  delete clone.crsNotes;
  delete clone.usage;
  assert.equal(/bd09|baidu/i.test(JSON.stringify(clone)), false);
});

realTest('CN：省/市/区三级与港澳台、沿海回归', () => {
  const bj = query(39.9042, 116.4074);
  assert.equal(bj.accuracy, 'exact');
  assert.equal(bj.country.name, '中国');
  assert.equal(bj.admin1.name, '北京市');
  assert.equal(bj.admin3.name, '东城区');
  assert.equal(bj.display, '中国 · 北京市 · 东城区');

  const sh = query(31.2304, 121.4737);
  assert.equal(sh.admin1.name, '上海市');
  assert.equal(sh.admin3.name, '黄浦区');

  const gz = query(23.1291, 113.2644);
  assert.equal(gz.admin1.name, '广东省');
  assert.equal(gz.admin2.name, '广州市');
  assert.equal(gz.admin3.name, '越秀区');

  const sz = query(22.5431, 114.0579);
  assert.equal(sz.admin2.name, '深圳市');
  assert.equal(sz.admin3.name, '福田区');

  // 福建/辽宁：geoBoundaries CHN ADM1 存在边界缺陷，产物改为由 ADM3 按省融合
  const fz = query(26.0745, 119.2965);
  assert.equal(fz.admin1.name, '福建省');
  assert.equal(fz.admin2.name, '福州市');
  assert.equal(fz.admin3.name, '鼓楼区');

  const dl = query(38.914, 121.6147);
  assert.equal(dl.admin1.name, '辽宁省');
  assert.equal(dl.admin2.name, '大连市');

  const xm = query(24.4798, 118.0894);
  assert.equal(xm.admin1.name, '福建省');
  assert.equal(xm.admin2.name, '厦门市');
  assert.equal(xm.admin3.name, '思明区');

  const hk = query(22.2819, 114.1582);
  assert.equal(hk.accuracy, 'exact');
  assert.equal(hk.country.name, '中国');
  assert.equal(hk.admin1.name, '香港特别行政区');
  assert.equal(hk.admin2.name, '中西区');

  const mo = query(22.1987, 113.5439);
  assert.equal(mo.country.name, '中国');
  assert.equal(mo.admin1.name, '澳门特别行政区');
  assert.equal(mo.admin2.name, '花王堂区');

  const tp = query(25.033, 121.5654);
  assert.equal(tp.country.name, '中国');
  assert.equal(tp.admin1.name, '台湾省');

  // 东海海域（远离海岸）不应误判
  assert.equal(query(25, 125).accuracy, 'none');
  assert.equal(query(31.5, 123.5).accuracy, 'none');
});

realTest('JP：都道府县 / 市区町村与日语名称', () => {
  const tokyo = query(35.6762, 139.6503);
  assert.equal(tokyo.accuracy, 'exact');
  assert.equal(tokyo.country.name, '日本');
  assert.equal(tokyo.admin1.name, '东京都');
  assert.equal(tokyo.admin2.name, '杉并区');

  const tokyoJa = query(35.6762, 139.6503, { lang: 'ja' });
  assert.equal(tokyoJa.country.name, '日本');
  assert.equal(tokyoJa.admin1.name, '東京都');
  assert.equal(tokyoJa.admin2.name, '杉並区');

  const osaka = query(34.6937, 135.5023);
  assert.equal(osaka.admin1.name, '大阪府');
  assert.ok(osaka.admin2);

  const kyoto = query(35.0116, 135.7681);
  assert.equal(kyoto.admin1.name, '京都府');

  const sapporo = query(43.0618, 141.3545);
  assert.equal(sapporo.admin1.name, '北海道');
  assert.ok(sapporo.admin2);
});

realTest('KR：特别市/广域市与市郡区', () => {
  const seoul = query(37.5665, 126.978);
  assert.equal(seoul.accuracy, 'exact');
  assert.equal(seoul.country.name, '韩国');
  assert.equal(seoul.admin1.name, '首尔特别市');
  assert.equal(seoul.admin2.name, '钟路区');
  assert.equal(seoul.admin2.names.ko, '종로구');

  const busan = query(35.1796, 129.0756);
  assert.equal(busan.admin1.name, '釜山广域市');
  assert.ok(busan.admin2);
});

realTest('US：州 / 县两级', () => {
  const nyc = query(40.7128, -74.006);
  assert.equal(nyc.accuracy, 'exact');
  assert.equal(nyc.country.name, '美国');
  assert.equal(nyc.admin1.name, '纽约州');
  assert.equal(nyc.admin2.name, 'New York');

  const la = query(34.0522, -118.2437);
  assert.equal(la.admin1.name, '加利福尼亚州');
  assert.equal(la.admin2.name, 'Los Angeles');

  const chi = query(41.8781, -87.6298);
  assert.equal(chi.admin1.name, '伊利诺伊州');
  assert.equal(chi.admin2.name, 'Cook');

  const anchorage = query(61.2181, -149.9003);
  assert.equal(anchorage.admin1.name, '阿拉斯加州');

  const honolulu = query(21.3069, -157.8583);
  assert.equal(honolulu.admin1.name, '夏威夷州');
});

realTest('EU：NUTS 一级/二级 + LAU 市镇，覆盖 27 国且每国均有 LAU', () => {
  for (const cc of ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'EL', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']) {
    const entry = manifest.countries[cc];
    assert.ok(entry, `缺少 EU 国家 ${cc}`);
    assert.ok(entry.shards.admin3 && entry.shards.admin3.count > 0, `${cc} 缺少 LAU 分片`);
    assert.ok(entry.shards.admin1 && entry.shards.admin1.count > 0, `${cc} 缺少一级行政区分片`);
  }

  const berlin = query(52.52, 13.405);
  assert.equal(berlin.accuracy, 'exact');
  assert.equal(berlin.country.name, '德国');
  assert.equal(berlin.admin1.name, 'Berlin');
  assert.equal(berlin.admin2.name, 'Berlin');
  assert.equal(berlin.admin3.name, 'Berlin');

  const paris = query(48.8566, 2.3522);
  assert.equal(paris.country.name, '法国');
  assert.match(paris.admin1.name, /le-de-France/);
  assert.equal(paris.admin2.name, 'Paris');
  assert.equal(paris.admin3.name, 'Paris');

  const rome = query(41.9028, 12.4964);
  assert.equal(rome.country.name, '意大利');
  assert.equal(rome.admin1.name, 'Lazio');
  assert.match(rome.admin2.name, /Rom/);
  assert.match(rome.admin3.name, /Rom/);

  const madrid = query(40.4168, -3.7038);
  assert.equal(madrid.country.name, '西班牙');
  assert.match(madrid.admin1.name, /Madrid/);
  assert.equal(madrid.admin3.name, 'Madrid');

  const amsterdam = query(52.3676, 4.9041);
  assert.equal(amsterdam.country.name, '荷兰');
  assert.match(amsterdam.admin1.name, /Holland/);
  assert.equal(amsterdam.admin3.name, 'Amsterdam');

  const brussels = query(50.8503, 4.3517);
  assert.equal(brussels.country.name, '比利时');
  assert.match(brussels.admin1.name, /Brux|Brus/);
  assert.match(brussels.admin3.name, /Brus/);

  const vienna = query(48.2082, 16.3738);
  assert.equal(vienna.country.name, '奥地利');
  assert.match(vienna.admin1.name, /Wien|Vienna/);

  const warsaw = query(52.2297, 21.0122);
  assert.equal(warsaw.country.name, '波兰');
  assert.match(warsaw.admin3.name, /Wars/);

  const athens = query(37.9838, 23.7275);
  assert.equal(athens.country.name, '希腊');
  assert.equal(athens.admin1.name, 'Attiki');

  // 单要素 NUTS3 国家（CY/LU）：一级行政区保留，保证 LAU 的 parent 链
  const nicosia = query(35.1856, 33.3823);
  assert.equal(nicosia.accuracy, 'exact');
  assert.equal(nicosia.country.name, '塞浦路斯');
  assert.ok(nicosia.admin1);
  assert.ok(nicosia.admin3);

  const limassol = query(34.6786, 33.0413);
  assert.equal(limassol.accuracy, 'exact');
  assert.ok(limassol.admin3);

  const lux = query(49.6116, 6.1319);
  assert.equal(lux.accuracy, 'exact');
  assert.equal(lux.country.name, '卢森堡');
  assert.equal(lux.admin1.name, 'Luxembourg');
  assert.equal(lux.admin3.name, 'Luxembourg');
  assert.equal(lux.display, '卢森堡 · Luxembourg');

  const valletta = query(35.8989, 14.5146);
  assert.equal(valletta.country.name, '马耳他');
  assert.equal(valletta.admin3.name, 'Valletta');
});

realTest('EU 跨境与飞地：斯特拉斯堡/凯尔、德国飞地 Büsingen 归德国而非瑞士', () => {
  const strasbourg = query(48.5734, 7.7521);
  assert.equal(strasbourg.country.name, '法国');
  assert.equal(strasbourg.admin2.name, 'Bas-Rhin');
  assert.equal(strasbourg.admin3.name, 'Strasbourg');

  const kehl = query(48.572, 7.815);
  assert.equal(kehl.country.name, '德国');
  assert.equal(kehl.admin2.name, 'Ortenaukreis');
  assert.equal(kehl.admin3.name, 'Kehl');

  // Büsingen am Hochrhein 是德国被瑞士包围的飞地
  const busingen = query(47.6964, 8.6903);
  assert.equal(busingen.accuracy, 'exact');
  assert.equal(busingen.country.name, '德国');
  assert.match(busingen.admin1.name, /Baden-W[uü]rttemberg/);
  assert.equal(busingen.admin2.name, 'Konstanz');
  assert.equal(busingen.admin3.name, 'Büsingen am Hochrhein');

  const zurich = query(47.3769, 8.5417);
  assert.equal(zurich.country.name, '瑞士');
});

realTest('微型国家与国中国优先于包围国的一级行政区（摩纳哥 / 圣马力诺）', () => {
  const monaco = query(43.7396, 7.4265);
  assert.equal(monaco.accuracy, 'exact');
  assert.equal(monaco.country.name, '摩纳哥');
  assert.equal(monaco.country.code, 'MC');

  const sanMarino = query(43.9424, 12.4578);
  assert.equal(sanMarino.accuracy, 'exact');
  assert.equal(sanMarino.country.name, '圣马力诺');
  assert.equal(sanMarino.country.code, 'SM');
});

realTest('全球兜底：无细粒度分片的国家走 Natural Earth 国家/一级层', () => {
  const reykjavik = query(64.1466, -21.9426);
  assert.equal(reykjavik.accuracy, 'exact');
  assert.equal(reykjavik.country.name, '冰岛');
  assert.ok(reykjavik.admin1 && /雷克雅未克/.test(reykjavik.admin1.name));

  const sydney = query(-33.8688, 151.2093);
  assert.equal(sydney.country.name, '澳大利亚');
  assert.equal(sydney.admin1.name, '新南威尔士州');

  const cairo = query(30.0444, 31.2357);
  assert.equal(cairo.country.name, '埃及');
  assert.ok(cairo.admin1);

  // 跨 180° 的楚科奇半岛
  const chukotka = query(66, -179.9);
  assert.equal(chukotka.country.name, '俄罗斯');
  assert.equal(chukotka.accuracy, 'exact');
});

realTest('输入坐标系：WGS-84 与 GCJ-02 输入结果一致；BD-09 一律拒绝', () => {
  const wgsLat = 39.9042;
  const wgsLon = 116.4074;
  const [gcjLat, gcjLon] = coords.wgs84ToGcj02(wgsLat, wgsLon);
  const viaWgs = query(wgsLat, wgsLon);
  const viaGcj = query(gcjLat, gcjLon, { crs: 'gcj02' });
  assert.equal(viaGcj.convertedFrom, 'gcj02');
  assert.equal(viaGcj.input.crs, 'gcj02');
  assert.equal(viaGcj.accuracy, 'exact');
  assert.equal(viaGcj.admin1.name, viaWgs.admin1.name);
  assert.equal(viaGcj.admin3.name, viaWgs.admin3.name);
  assert.ok(Math.abs(viaGcj.lat - wgsLat) < 1e-4);
  assert.ok(Math.abs(viaGcj.lon - wgsLon) < 1e-4);

  const bd = query(39.9042, 116.4074, { crs: 'bd09' });
  assert.equal(bd.ok, false);
  assert.equal(bd.error.code, 'FORBIDDEN_CRS');
});

realTest('语言偏好与缓存键：zh / en / ja 输出及量化缓存键', () => {
  const zh = query(39.9042, 116.4074);
  const en = query(39.9042, 116.4074, { lang: 'en' });
  const ja = query(39.9042, 116.4074, { lang: 'ja' });
  assert.equal(zh.country.name, '中国');
  assert.equal(en.country.name, 'China');
  assert.equal(en.admin1.name, 'Beijing');
  assert.equal(en.admin3.name, 'Dongcheng District');
  assert.equal(ja.country.name, '中国');
  assert.equal(ja.admin1.name, '北京市');

  // 英/日/中增强回归：日本市区町村中/日文、韩国市郡区中/韩/日文、美/韩/欧不泄露简体中文、中国地级市干净英文
  const shibuyaZh = query(35.6595, 139.7004, { lang: 'zh' });
  assert.equal(shibuyaZh.display, '日本 · 东京都 · 涩谷区');
  const shibuyaJa = query(35.6595, 139.7004, { lang: 'ja' });
  assert.equal(shibuyaJa.display, '日本 · 東京都 · 渋谷区');
  const seoulZh = query(37.5796, 126.977, { lang: 'zh' });
  assert.equal(seoulZh.display, '韩国 · 首尔特别市 · 钟路区');
  const seoulJa = query(37.5796, 126.977, { lang: 'ja' });
  assert.equal(seoulJa.display, '韓国 · ソウル特別市 · 鐘路区');
  const nyJa = query(40.758, -73.9855, { lang: 'ja' });
  assert.equal(nyJa.country.name, 'アメリカ');
  assert.equal(nyJa.admin1.name, 'ニューヨーク州');
  const gzEn = query(23.1064, 113.3245, { lang: 'en' });
  assert.equal(gzEn.admin2.name, 'Guangzhou');
  const parisJa = query(48.8584, 2.2945, { lang: 'ja' });
  assert.equal(parisJa.country.name, 'フランス');
  assert.equal(parisJa.admin3.name, 'パリ');
  const athensEn = query(37.9715, 23.7257, { lang: 'en' });
  assert.equal(athensEn.admin3.name, 'Athens');

  const near = query(39.90421, 116.40739);
  assert.equal(near.cacheKey, zh.cacheKey);
  assert.equal(zh.cacheKey, '39.9042,116.4074|zh');
  assert.notEqual(en.cacheKey, zh.cacheKey);
  assert.equal(en.cacheKey, '39.9042,116.4074|en');

  const ocean = query(0, -160);
  assert.equal(ocean.ok, true);
  assert.equal(ocean.accuracy, 'none');
  assert.equal(ocean.display, '');
});

realTest('按需加载：仅加载 JP 时日本可精确反查，中国退化为国家+一级兜底', () => {
  const partial = loadReverseIndex(DATA_DIR, { countries: ['JP'] });
  const tokyo = core.reverseGeocode(partial, 35.6762, 139.6503, { lang: 'zh' });
  assert.equal(tokyo.accuracy, 'exact');
  assert.equal(tokyo.admin1.name, '东京都');
  assert.ok(tokyo.admin2);

  const beijing = core.reverseGeocode(partial, 39.9042, 116.4074, { lang: 'zh' });
  assert.equal(beijing.country.name, '中国');
  assert.equal(beijing.admin3, null);

  // 不加载国家层时明确返回 INDEX_UNAVAILABLE
  const noGlobal = loadReverseIndex(DATA_DIR, { countries: ['JP'], includeGlobal: false });
  const res = core.reverseGeocode(noGlobal, 35.6762, 139.6503);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'INDEX_UNAVAILABLE');
});
