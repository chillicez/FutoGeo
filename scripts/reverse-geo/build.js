'use strict';

/**
 * FutoGeo 离线反查（逆地理编码）行政区数据库构建 CLI。
 *
 * 用法：
 *   node scripts/reverse-geo/build.js [--only CN,JP,KR,US,EU,GLOBAL] [--out data/reverse] [--skip-lau]
 *
 * 输入：.cache/reverse-src/ 下的原始边界数据（由 download.js 预先下载并锁定 SHA-256）。
 * 输出：data/reverse/manifest.json + data/reverse/shards/*.json + reports/reverse-geo-build-report.json
 *
 * 约束：库内坐标统一 WGS-84；GCJ-02 参考数据仅在构建期显式转换为 WGS-84 用于归属匹配；
 *       产物不包含任何 bd09/baidu 标记；仅用于坐标→行政区名称查询，不用于边界渲染。
 */

const fs = require('node:fs');
const path = require('node:path');
const geo = require('./lib/geo');
const io = require('./lib/io');
const shardLib = require('./lib/shard');
const { simplifyFeatures } = require('./lib/simplify');
const { createSpatialIndex } = require('./lib/spatial');
const { createI18nEnricher } = require('./lib/i18n-enrich');
const coords = require('../../src/shared/coords');
const config = require('./config');
const { pinyin } = require('pinyin-pro');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, '.cache', 'reverse-src');
const WORK_DIR = path.join(ROOT, '.cache', 'reverse-work');
const REPORT_DIR = path.join(ROOT, 'reports');

function parseArgs(argv) {
  const args = { only: ['CN', 'JP', 'KR', 'US', 'EU', 'GLOBAL'], out: path.join(ROOT, 'data', 'reverse'), skipLau: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--only' && argv[i + 1]) {
      args.only = argv[i + 1].split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
      i += 1;
    } else if (a === '--out' && argv[i + 1]) {
      args.out = path.resolve(ROOT, argv[i + 1]);
      i += 1;
    } else if (a === '--skip-lau') {
      args.skipLau = true;
    }
  }
  return args;
}

function log(...parts) {
  console.log('[reverse-build]', ...parts);
}

function polygonsOf(feature) {
  return geo.polygonsFromGeometry(feature.geometry).polygons;
}

/** 构建期显式 GCJ-02 → WGS-84（用于 DataV 参考多边形的归属匹配；产物几何不来自 DataV）。 */
function gcjToWgs(polygons) {
  return polygons.map((polygon) =>
    polygon.map((ring) =>
      ring.map(([lon, lat]) => {
        const [wlat, wlon] = coords.gcj02ToWgs84(lat, lon);
        return [wlon, wlat];
      }),
    ),
  );
}

function pinyinName(zh) {
  try {
    const arr = pinyin(zh, { toneType: 'none', type: 'array' });
    const joined = arr.join('');
    return joined.charAt(0).toUpperCase() + joined.slice(1);
  } catch {
    return zh;
  }
}

function polygonsArea(polygons) {
  let area = 0;
  for (const polygon of polygons || []) area += Math.abs(geo.ringSignedArea(polygon[0]));
  return area;
}

function featureSpan(feature) {
  const bb = unionBbox((feature.polygons || []).map((poly) => geo.bboxOfRings(poly)));
  return Math.max(bb[2] - bb[0], bb[3] - bb[1]);
}

function levelIndex(level) {
  return level.slice(-1);
}

function finalizeShard({ country, level, parentLevel = null, features, key, alreadySimplified = false, outDir }) {
  const cfg = config.SIMPLIFY[key] || { percent: 20, cell: 0.25 };
  let list = features;
  if (!alreadySimplified) {
    const res = simplifyFeatures(features, { percent: cfg.percent, workDir: WORK_DIR, name: `${country}-${level}` });
    list = res.features;
  }
  const { shard, stats } = shardLib.buildShard({
    country,
    level,
    parentLevel,
    cell: cfg.cell,
    coordScale: cfg.coordScale || 10000,
    features: list,
  });
  const fileName = `${country}-${levelIndex(level)}.json`;
  const shardDir = path.join(outDir, 'shards');
  const written = shardLib.writeShard(shardDir, fileName, shard);
  const sha256 = io.sha256File(path.join(shardDir, fileName));
  log(
    `${country} ${level}: ${stats.features} features, ${stats.pointCount} pts, ${(written.bytes / 1024).toFixed(0)} KB, ` +
      `cells=${stats.cells}, dropped=${stats.droppedFeatures}`,
  );
  return {
    meta: {
      file: `shards/${fileName}`,
      count: stats.features,
      bytes: written.bytes,
      sha256,
      cell: cfg.cell,
      coordScale: cfg.coordScale || 10000,
      bbox: stats.bbox,
    },
    stats,
  };
}

/* ------------------------------------------------------------------ */
/* 中国 CN：geoBoundaries ADM1（省）+ ADM3（区县）+ DataV 名称/代码参考表 */
/* ------------------------------------------------------------------ */

function buildCN({ outDir, enricher }) {
  const datavDir = path.join(SRC, 'datav');
  const countyDir = path.join(SRC, 'datav-county');

  const gbProv = io.readJson(path.join(SRC, 'gb-CHN-ADM1.geojson')).features;
  const admin1Features = [];
  const unmatchedProv = [];
  for (let i = 0; i < gbProv.length; i += 1) {
    const f = gbProv[i];
    const polygons = polygonsOf(f);
    if (polygons.length === 0) continue;
    const shapeName = String(f.properties.shapeName || '').trim();
    const info = config.CN_PROVINCES[shapeName];
    if (!info) unmatchedProv.push(shapeName);
    const code = info ? info.code : `CN-X${i}`;
    const zh = info ? info.zh : shapeName;
    const en = info ? info.en : shapeName;
    const ja = info && info.ja ? info.ja : '';
    admin1Features.push({
      code,
      parent: 'CN',
      id: `CN-${code}`,
      names: ja ? { zh, en, ja, local: zh } : { zh, en, local: zh },
      polygons,
    });
  }
  const admin1Codes = new Set(admin1Features.map((f) => f.code));
  if (admin1Codes.size !== admin1Features.length || unmatchedProv.length > 0) {
    log(`CN admin1 匹配异常：unique=${admin1Codes.size}/${admin1Features.length} unmatched=${JSON.stringify(unmatchedProv)}`);
  }

  const prefectures = [];
  const prefSet = new Set();
  const countyRecords = [];
  for (const file of fs.readdirSync(datavDir)) {
    if (!/^\d+\.json$/.test(file)) continue;
    const fileAdcode = file.replace('.json', '');
    if (fileAdcode === '100000') continue;
    const j = io.readJson(path.join(datavDir, file));
    for (const f of j.features) {
      const p = f.properties || {};
      if (!p.adcode || !p.name) continue;
      const code = String(p.adcode);
      const polygons = gcjToWgs(polygonsOf(f));
      if (polygons.length === 0) continue;
      if (p.level === 'city') {
        if (code.slice(2, 4) === '90') {
          countyRecords.push({ code, name: p.name, parentAdcode: fileAdcode, kind: 'provinceDirect', polygons });
        } else {
          prefectures.push({ code, name: p.name, provinceCode: fileAdcode, polygons });
          prefSet.add(code);
        }
      } else if (p.level === 'district') {
        const kind = fileAdcode === '810000' || fileAdcode === '820000' ? 'hkMoDistrict' : 'municipalityDistrict';
        countyRecords.push({ code, name: p.name, parentAdcode: fileAdcode, kind, polygons });
      }
    }
  }
  for (const file of fs.readdirSync(countyDir)) {
    if (!file.endsWith('.json')) continue;
    const fileAdcode = file.replace('.json', '');
    const j = io.readJson(path.join(countyDir, file));
    for (const f of j.features) {
      const p = f.properties || {};
      if (!p.adcode || !p.name || p.level !== 'district') continue;
      const code = String(p.adcode);
      const polygons = gcjToWgs(polygonsOf(f));
      if (polygons.length === 0) continue;
      const parentAdcode = String((p.parent && p.parent.adcode) || fileAdcode);
      countyRecords.push({ code, name: p.name, parentAdcode, kind: 'county', polygons });
    }
  }

  const admin1Index = createSpatialIndex(admin1Features.map((f) => ({ code: f.code, polygons: f.polygons })));
  const admin1ByCode = new Map(admin1Features.map((f) => [f.code, f]));
  const prefProvince = new Map(prefectures.map((p) => [p.code, p.provinceCode]));
  const countyIndex = createSpatialIndex(countyRecords);

  const gbA3 = io.readJson(path.join(SRC, 'gb-CHN-ADM3.geojson')).features;
  const admin3Features = [];
  const hkMoAdmin2 = [];
  const unmatchedA3 = [];
  const nearestMatchedA3 = [];
  for (let i = 0; i < gbA3.length; i += 1) {
    const f = gbA3[i];
    const polygons = polygonsOf(f);
    if (polygons.length === 0) continue;
    const rp = geo.representativePoint(polygons);
    const en = String(f.properties.shapeName || '').trim() || null;
    const provHit = admin1Index.findContaining(rp[0], rp[1]);
    const provCode = provHit ? provHit.code : null;

    let rec = countyIndex.findContaining(rp[0], rp[1]);
    if (!rec) {
      const near = countyIndex.findNearest(rp[0], rp[1], 30000);
      if (near) {
        rec = near.item;
        nearestMatchedA3.push(en || `#${i}`);
      }
    }
    // 省级/地级归属优先取自 DataV 代码层级（省级代码 = 地级码前 2 位 + 0000），空间匹配仅作兜底
    let province = null;
    let prefecture = null;
    if (rec) {
      if (rec.kind === 'county') {
        if (prefSet.has(rec.parentAdcode)) {
          prefecture = rec.parentAdcode;
          province = prefProvince.get(prefecture) || `${prefecture.slice(0, 2)}0000`;
        } else {
          province = rec.parentAdcode;
        }
      } else {
        province = rec.parentAdcode;
      }
    }
    if (!province) province = provCode;

    if (!rec) {
      unmatchedA3.push(en || `#${i}`);
      const code = `CN-X${i}`;
      admin3Features.push({
        code,
        parent: province,
        province,
        id: `CN-${code}`,
        names: { en, local: en },
        polygons,
      });
      continue;
    }
    if (rec.kind === 'hkMoDistrict' && (province === '810000' || province === '820000')) {
      hkMoAdmin2.push({
        code: rec.code,
        parent: province,
        id: `CN-${rec.code}`,
        names: { zh: rec.name, en, local: rec.name },
        polygons,
      });
      continue;
    }
    admin3Features.push({
      code: rec.code,
      parent: prefecture || province,
      province,
      id: `CN-${rec.code}`,
      names: { zh: rec.name, en, local: rec.name },
      polygons,
    });
  }

  // geoBoundaries 存在新旧区划并存（同一 DataV 代码对应多个要素）：面积最大者保留原代码，其余追加后缀
  const byCode = new Map();
  for (const f of admin3Features) {
    const list = byCode.get(f.code) || [];
    list.push(f);
    byCode.set(f.code, list);
  }
  let renamedDupA3 = 0;
  for (const [code, list] of byCode) {
    if (list.length <= 1) continue;
    list.sort((a, b) => polygonsArea(b.polygons) - polygonsArea(a.polygons));
    for (let i = 1; i < list.length; i += 1) {
      list[i].code = `${code}-${i + 1}`;
      list[i].id = `CN-${list[i].code}`;
      renamedDupA3 += 1;
    }
  }

  const prefFeatures = admin3Features.filter((f) => f.parent && prefSet.has(f.parent));
  const dissolved = simplifyFeatures(
    prefFeatures.map((f) => ({ code: f.code, parent: f.parent, names: {}, polygons: f.polygons })),
    { percent: config.SIMPLIFY['CN:admin2'].percent, dissolveBy: 'parent', workDir: WORK_DIR, name: 'CN-admin2-dissolve' },
  ).features;
  const prefByCode = new Map(prefectures.map((p) => [p.code, p]));
  const admin2Features = [];
  const dissolvedCodes = new Set();
  for (const f of dissolved) {
    const pref = prefByCode.get(f.code);
    if (!pref) continue;
    dissolvedCodes.add(pref.code);
    admin2Features.push({
      code: pref.code,
      parent: pref.provinceCode,
      id: `CN-${pref.code}`,
      names: { zh: pref.name, en: pinyinName(pref.name), local: pref.name },
      polygons: f.polygons,
    });
  }
  let fallbackAdmin2 = 0;
  for (const pref of prefectures) {
    if (dissolvedCodes.has(pref.code)) continue;
    fallbackAdmin2 += 1;
    admin2Features.push({
      code: pref.code,
      parent: pref.provinceCode,
      id: `CN-${pref.code}`,
      names: { zh: pref.name, en: pinyinName(pref.name), local: pref.name },
      polygons: pref.polygons,
    });
  }
  // geoBoundaries CHN ADM3 只覆盖部分港澳分区，缺失部分用 DataV 参考多边形（构建期已转 WGS-84）补齐
  const usedHkMo = new Set(hkMoAdmin2.map((f) => f.code));
  for (const rec of countyRecords) {
    if (rec.kind !== 'hkMoDistrict' || usedHkMo.has(rec.code)) continue;
    usedHkMo.add(rec.code);
    hkMoAdmin2.push({
      code: rec.code,
      parent: rec.parentAdcode,
      id: `CN-${rec.code}`,
      names: { zh: rec.name, local: rec.name },
      polygons: rec.polygons,
    });
  }
  for (const f of hkMoAdmin2) admin2Features.push(f);
  if (enricher) enricher.enrichCnAdmin2(admin2Features);

  // 一级行政区：由 ADM3 按省级归属融合（与区县同源，避免 geoBoundaries CHN ADM1 中福建仅剩厦门、辽宁沿海缺口等数据缺陷）
  const provDissolved = simplifyFeatures(
    admin3Features
      .filter((f) => f.province)
      .map((f) => ({ code: f.code, parent: f.province, names: {}, polygons: f.polygons })),
    { percent: config.SIMPLIFY['CN:admin1'].percent, dissolveBy: 'parent', workDir: WORK_DIR, name: 'CN-admin1-dissolve' },
  ).features;
  const admin1Out = [];
  const coveredProv = new Set();
  for (const f of provDissolved) {
    const ref = admin1ByCode.get(f.code);
    if (!ref) continue;
    coveredProv.add(f.code);
    admin1Out.push({ code: f.code, parent: 'CN', id: `CN-${f.code}`, names: ref.names, polygons: f.polygons });
  }
  // 港澳面积很小：改用 DataV 分区融合多边形（构建期已显式 GCJ-02→WGS-84），保留完整精度
  const hkMoProv = simplifyFeatures(
    countyRecords
      .filter((r) => r.kind === 'hkMoDistrict')
      .map((r) => ({ code: r.code, parent: r.parentAdcode, names: {}, polygons: r.polygons })),
    { percent: 0, dissolveBy: 'parent', workDir: WORK_DIR, name: 'CN-admin1-hkmo' },
  ).features;
  const hkMoByCode = new Map(hkMoProv.map((f) => [f.code, f.polygons]));
  for (const f of admin1Features) {
    const replacement = hkMoByCode.get(f.code);
    if (replacement && replacement.length > 0) {
      coveredProv.add(f.code);
      admin1Out.push({ ...f, polygons: replacement });
    }
  }
  // 无 ADM3 覆盖的省级要素（台湾）：使用 geoBoundaries ADM1 原始多边形
  for (const f of admin1Features) {
    if (coveredProv.has(f.code)) continue;
    coveredProv.add(f.code);
    admin1Out.push(f);
  }
  const admin1 = finalizeShard({
    country: 'CN',
    level: 'admin1',
    features: admin1Out,
    key: 'CN:admin1',
    alreadySimplified: true,
    outDir,
  });
  const admin2 = finalizeShard({
    country: 'CN',
    level: 'admin2',
    parentLevel: 'admin1',
    features: admin2Features,
    key: 'CN:admin2',
    alreadySimplified: true,
    outDir,
  });
  const admin3 = finalizeShard({
    country: 'CN',
    level: 'admin3',
    parentLevel: 'admin2',
    features: admin3Features,
    key: 'CN:admin3',
    outDir,
  });

  const shards = { admin1: admin1.meta, admin2: admin2.meta, admin3: admin3.meta };
  const admin1NoAdm3 = admin1Features
    .filter((f) => !provDissolved.some((p) => p.code === f.code) && !hkMoByCode.has(f.code))
    .map((f) => f.code);
  const detail = {
    admin1: admin1Out.length,
    admin1FromDissolve: provDissolved.length,
    admin1Fallback: admin1NoAdm3,
    admin2: admin2Features.length,
    admin3: admin3Features.length,
    hkMoAdmin2: hkMoAdmin2.length,
    fallbackAdmin2,
    nearestMatchedA3: nearestMatchedA3.length,
    unmatchedA3: unmatchedA3.length,
    renamedDupA3,
    unmatchedA3Sample: unmatchedA3.slice(0, 30),
  };
  return { shards, detail };
}

/* ------------------------------------------------------------------ */
/* 日本 / 韩国 / 美国：geoBoundaries ADM1 + ADM2                        */
/* ------------------------------------------------------------------ */

function buildGbCountry({ cc, gb1, gb2, outDir, admin1Name, enrichAdmin2 = null }) {
  const raw1 = io.readJson(path.join(SRC, gb1)).features;
  const admin1Features = [];
  raw1.forEach((f, i) => {
    const polygons = polygonsOf(f);
    if (polygons.length === 0) return;
    const en = String(f.properties.shapeName || '').trim();
    const info = admin1Name(en, i);
    admin1Features.push({
      code: info.code,
      parent: cc,
      id: `${cc}-${info.code}`,
      names: info.names,
      polygons,
    });
  });
  const admin1Index = createSpatialIndex(admin1Features.map((f) => ({ code: f.code, polygons: f.polygons })));
  const raw2 = io.readJson(path.join(SRC, gb2)).features;
  const admin2Features = [];
  let orphanAdmin2 = 0;
  let unnamedAdmin2 = 0;
  raw2.forEach((f, i) => {
    const polygons = polygonsOf(f);
    if (polygons.length === 0) return;
    if (!String(f.properties.shapeName || '').trim()) {
      unnamedAdmin2 += 1;
      return;
    }
    const rp = geo.representativePoint(polygons);
    let hit = admin1Index.findContaining(rp[0], rp[1]);
    if (!hit) {
      const near = admin1Index.findNearest(rp[0], rp[1], 40000);
      hit = near ? near.item : null;
    }
    if (!hit) orphanAdmin2 += 1;
    const en = String(f.properties.shapeName || '').trim();
    const code = `${cc}-${String(i).padStart(4, '0')}`;
    admin2Features.push({
      code,
      parent: hit ? hit.code : null,
      id: `${cc}-${code}`,
      names: { en },
      polygons,
    });
  });

  if (enrichAdmin2) enrichAdmin2(admin2Features);
  const admin1 = finalizeShard({ country: cc, level: 'admin1', features: admin1Features, key: `${cc}:admin1`, outDir });
  const admin2 = finalizeShard({
    country: cc,
    level: 'admin2',
    parentLevel: 'admin1',
    features: admin2Features,
    key: `${cc}:admin2`,
    outDir,
  });
  return {
    shards: { admin1: admin1.meta, admin2: admin2.meta },
    detail: { admin1: admin1Features.length, admin2: admin2Features.length, orphanAdmin2, unnamedAdmin2 },
  };
}

function buildJP({ outDir, enricher }) {
  return buildGbCountry({
    cc: 'JP',
    gb1: 'gb-JPN-ADM1.geojson',
    gb2: 'gb-JPN-ADM2.geojson',
    outDir,
    enrichAdmin2: enricher ? (list) => enricher.enrichJpAdmin2(list) : null,
    admin1Name: (en, i) => {
      const key = en.replace(/\s+Prefecture$/, '');
      const info = config.JP_PREFECTURES[key];
      return {
        code: `JP-${String(i).padStart(2, '0')}`,
        names: {
          ja: info ? info.ja : key,
          zh: info ? info.zh : key,
          en: key,
          local: info ? info.ja : key,
        },
      };
    },
  });
}

function buildKR({ outDir, enricher }) {
  return buildGbCountry({
    cc: 'KR',
    gb1: 'gb-KOR-ADM1.geojson',
    gb2: 'gb-KOR-ADM2.geojson',
    outDir,
    enrichAdmin2: enricher ? (list) => enricher.enrichKrAdmin2(list) : null,
    admin1Name: (en, i) => {
      const info = config.KR_ADMIN1[en];
      const names = {
        ko: info ? info.ko : en,
        zh: info ? info.zh : en,
        en,
        local: info ? info.ko : en,
      };
      if (info && info.ja) names.ja = info.ja;
      return {
        code: `KR-${String(i).padStart(2, '0')}`,
        names,
      };
    },
  });
}

function buildUS({ outDir }) {
  return buildGbCountry({
    cc: 'US',
    gb1: 'gb-USA-ADM1.geojson',
    gb2: 'gb-USA-ADM2.geojson',
    outDir,
    admin1Name: (en) => {
      const names = {
        zh: config.US_ADMIN1_ZH[en] || en,
        en,
        local: en,
      };
      if (config.US_ADMIN1_JA[en]) names.ja = config.US_ADMIN1_JA[en];
      return {
        code: `US-${en.replace(/\s+/g, '-')}`,
        names,
      };
    },
  });
}

/* ------------------------------------------------------------------ */
/* 欧盟 EU：GISCO NUTS 2021（一级/二级）+ LAU 2021（市镇）              */
/* ------------------------------------------------------------------ */

function nutsToFeature(f) {
  const p = f.properties || {};
  const local = String(p.NUTS_NAME || p.NAME_LATN || '').trim();
  const en = String(p.NAME_LATN || p.NUTS_NAME || '').trim();
  return {
    code: String(p.NUTS_ID),
    parent: String(p.CNTR_CODE),
    id: `EU-${p.NUTS_ID}`,
    names: local === en ? { local } : { local, en },
    polygons: polygonsOf(f),
    country: String(p.CNTR_CODE),
  };
}

function longestPrefixCode(codes, code) {
  let best = null;
  for (const c of codes) {
    if (code === c) continue;
    if (code.startsWith(c) && (!best || c.length > best.length)) best = c;
  }
  return best;
}

function buildEU({ outDir, skipLau, countries, enricher }) {
  const nuts = {
    NUTS1: io.readJson(path.join(SRC, 'nuts1.geojson')).features,
    NUTS2: io.readJson(path.join(SRC, 'nuts2.geojson')).features,
    NUTS3: io.readJson(path.join(SRC, 'nuts3.geojson')).features,
  };
  const lauByCountry = new Map();
  let lauCount = 0;
  if (!skipLau) {
    lauCount = io.forEachFeature(path.join(SRC, 'lau2021.geojson'), (f) => {
      const p = f.properties || {};
      const cc = String(p.CNTR_CODE || '');
      if (!config.EU27.includes(cc)) return;
      const polygons = polygonsOf(f);
      if (polygons.length === 0) return;
      let arr = lauByCountry.get(cc);
      if (!arr) {
        arr = [];
        lauByCountry.set(cc, arr);
      }
      arr.push({ code: String(p.GISCO_ID), name: String(p.LAU_NAME || '').trim(), polygons });
    });
    log(`LAU 2021 读取完成：${lauCount} 条要素，EU27 保留 ${Array.from(lauByCountry.values()).reduce((s, a) => s + a.length, 0)} 条`);
  }

  const details = {};
  for (const cc of config.EU27) {
    const lv = config.EU_LEVELS[cc];
    let a1Raw = [];
    if (lv.admin1 === 'NUTS1') {
      a1Raw = nuts.NUTS1.filter((f) => f.properties.CNTR_CODE === cc && !(cc === 'FR' && /RUP|Ultrapériphériques/.test(f.properties.NUTS_NAME || '')));
    } else if (lv.admin1 === 'NUTS2') {
      a1Raw = nuts.NUTS2.filter((f) => f.properties.CNTR_CODE === cc);
    } else if (lv.admin1 === 'NUTS3') {
      a1Raw = nuts.NUTS3.filter((f) => f.properties.CNTR_CODE === cc);
    } else if (lv.admin1 === 'NUTS1+FRY') {
      a1Raw = nuts.NUTS1
        .filter((f) => f.properties.CNTR_CODE === cc && !/RUP|Ultrapériphériques/.test(f.properties.NUTS_NAME || ''))
        .concat(nuts.NUTS2.filter((f) => f.properties.CNTR_CODE === cc && String(f.properties.NUTS_ID).startsWith('FRY')));
    }
    let admin1Features = a1Raw.map(nutsToFeature).filter((f) => f.polygons.length > 0);
    // 单一 NUTS3 的国家（CY/LU）保留该要素作为一级行政区，保证 admin1→LAU 的 parent 链完整

    let admin2Features = [];
    if (lv.admin2 === 'NUTS2') admin2Features = nuts.NUTS2.filter((f) => f.properties.CNTR_CODE === cc).map(nutsToFeature).filter((f) => f.polygons.length > 0);
    else if (lv.admin2 === 'NUTS3') admin2Features = nuts.NUTS3.filter((f) => f.properties.CNTR_CODE === cc).map(nutsToFeature).filter((f) => f.polygons.length > 0);

    const admin1Codes = admin1Features.map((f) => f.code);
    for (const f of admin2Features) {
      f.parent = longestPrefixCode(admin1Codes, f.code) || null;
    }

    let admin3Features = [];
    let lauOrphan = 0;
    if (!skipLau) {
      const parentSource = admin2Features.length > 0 ? admin2Features : admin1Features;
      const parentIndex =
        parentSource.length > 0
          ? createSpatialIndex(parentSource.map((f) => ({ code: f.code, polygons: f.polygons })))
          : null;
      for (const item of lauByCountry.get(cc) || []) {
        const rp = geo.representativePoint(item.polygons);
        let parent = null;
        if (parentIndex) {
          let hit = parentIndex.findContaining(rp[0], rp[1]);
          if (!hit) {
            const near = parentIndex.findNearest(rp[0], rp[1], 20000);
            hit = near ? near.item : null;
          }
          parent = hit ? hit.code : null;
          if (!parent) lauOrphan += 1;
        } else {
          parent = cc;
        }
        admin3Features.push({
          code: item.code,
          parent,
          id: `EU-${item.code}`,
          names: { local: item.name },
          polygons: item.polygons,
        });
      }
    }

    if (enricher) {
      if (admin1Features.length > 0) enricher.enrichEuLevel(cc, 'admin1', admin1Features);
      if (admin2Features.length > 0) enricher.enrichEuLevel(cc, 'admin2', admin2Features);
      if (admin3Features.length > 0) enricher.enrichEuLevel(cc, 'admin3', admin3Features);
    }

    const shards = {};
    if (admin1Features.length > 0) {
      shards.admin1 = finalizeWithSmallPreserved({
        country: cc,
        level: 'admin1',
        features: admin1Features,
        key: 'EU:admin1',
        outDir,
        spanThreshold: 2,
      }).meta;
    }
    if (admin2Features.length > 0) {
      shards.admin2 = finalizeWithSmallPreserved({
        country: cc,
        level: 'admin2',
        parentLevel: 'admin1',
        features: admin2Features,
        key: 'EU:admin2',
        outDir,
        spanThreshold: 0.5,
      }).meta;
    }
    if (admin3Features.length > 0) {
      shards.admin3 = finalizeShard({
        country: cc,
        level: 'admin3',
        parentLevel: admin2Features.length > 0 ? 'admin2' : 'admin1',
        features: admin3Features,
        key: 'EU:admin3',
        outDir,
      }).meta;
    }
    details[cc] = {
      admin1: admin1Features.length,
      admin2: admin2Features.length,
      admin3: admin3Features.length,
      lauOrphan,
      levels: { admin1: lv.admin1, admin2: lv.admin2, admin3: lv.admin3 },
    };
    if (Object.keys(shards).length > 0) {
      countries[cc] = { group: 'EU', shards, detail: details[cc] };
    }
  }
  return details;
}

/* ------------------------------------------------------------------ */
/* 全球兜底：Natural Earth 10m 国家 + 10m 一级行政区                     */
/* ------------------------------------------------------------------ */

/** 小范围要素（港澳、新加坡、马耳他等）不简化，避免小岛/半岛在低百分比下被丢弃；其余按配置简化。 */
function finalizeWithSmallPreserved({ country, level, parentLevel = null, features, key, outDir, spanThreshold }) {
  const cfg = config.SIMPLIFY[key] || { percent: 20, cell: 0.25 };
  const small = [];
  const large = [];
  for (const f of features) {
    if (featureSpan(f) < spanThreshold) small.push(f);
    else large.push(f);
  }
  const simplified =
    large.length > 0
      ? simplifyFeatures(large, { percent: cfg.percent, workDir: WORK_DIR, name: `${country}-${level}` }).features
      : [];
  return finalizeShard({
    country,
    level,
    parentLevel,
    features: simplified.concat(small),
    key,
    alreadySimplified: true,
    outDir,
  });
}

function buildGlobal({ outDir }) {
  const ne0 = io.readJson(path.join(SRC, 'ne0_10m.geojson')).features;
  const cnNames = neCountryNames().get('CN');
  const countriesFeatures = [];
  const countryCodes = new Set();
  for (const f of ne0) {
    const p = f.properties || {};
    const nameEn = String(p.NAME_EN || '').trim();
    const a3 = String(p.ADM0_A3 || '');
    if (NE_SKIP_A3.has(a3)) continue;
    const polygons = polygonsOf(f);
    if (polygons.length === 0) continue;
    let code;
    let names;
    if (NE_CN_REMAP.has(nameEn)) {
      // 港澳台不作为独立国家：归并为 CN，用于补齐国家级多边形的沿海/岛屿缝隙
      code = 'CN';
      names = cnNames;
    } else {
      const iso = String(p.ISO_A2_EH || '');
      code = /^[A-Z]{2}$/.test(iso) ? iso : a3.slice(0, 2);
      names = {
        zh: p.NAME_ZH || p.NAME_EN || code,
        en: p.NAME_EN || code,
        ja: p.NAME_JA || '',
        local: p.NAME || p.NAME_EN || code,
      };
      if (NE_NAME_OVERRIDE[code]) Object.assign(names, NE_NAME_OVERRIDE[code]);
    }
    if (!code) continue;
    if (code !== 'CN' && countryCodes.has(code)) continue;
    countryCodes.add(code);
    countriesFeatures.push({
      code,
      parent: null,
      id: code === 'CN' && nameEn !== 'China' ? `GLOBAL-CN-${a3}` : `GLOBAL-${code}`,
      names,
      polygons,
    });
  }
  const ne1 = io.readJson(path.join(SRC, 'ne1_10m.geojson')).features;
  const admin1Features = [];
  const usedAdmin1Codes = new Set();
  let skippedAdmin1 = 0;
  ne1.forEach((f, i) => {
    const p = f.properties || {};
    const cc = String(p.iso_a2 || '').toUpperCase();
    if (!countryCodes.has(cc)) {
      skippedAdmin1 += 1;
      return;
    }
    const polygons = polygonsOf(f);
    if (polygons.length === 0) return;
    let code = String(p.iso_3166_2 || `${cc}-${String(i).padStart(3, '0')}`);
    if (usedAdmin1Codes.has(code)) {
      let suffix = 2;
      while (usedAdmin1Codes.has(`${code}-${suffix}`)) suffix += 1;
      code = `${code}-${suffix}`;
    }
    usedAdmin1Codes.add(code);
    admin1Features.push({
      code,
      parent: cc,
      id: `GLOBAL-${code}`,
      names: {
        zh: p.name_zh || p.name_en || p.name || code,
        en: p.name_en || p.name || code,
        ja: p.name_ja || '',
        local: p.name_local || p.name || code,
      },
      polygons,
    });
  });

  const countriesShard = finalizeWithSmallPreserved({
    country: 'GLOBAL',
    level: 'admin0',
    features: countriesFeatures,
    key: 'GLOBAL:admin0',
    outDir,
    spanThreshold: 6,
  });
  const admin1Shard = finalizeWithSmallPreserved({
    country: 'GLOBAL',
    level: 'admin1',
    parentLevel: 'admin0',
    features: admin1Features,
    key: 'GLOBAL:admin1',
    outDir,
    spanThreshold: 3,
  });
  return {
    global: {
      countries: countriesShard.meta,
      admin1: admin1Shard.meta,
      detail: { countries: countriesFeatures.length, admin1: admin1Features.length, skippedAdmin1 },
    },
  };
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

// 非 ISO 实体/争议小区域（NE 的 ADM0_A3），不作为国家级输出，避免 US/ES 等代码被 slice(0,2) 撞码
const NE_SKIP_A3 = new Set([
  'CYN', 'CNM', 'SOL', 'ESB', 'USG', 'KAS', 'WSB', 'SPI', 'BRT', 'PGA', 'BJN', 'SER', 'SCR',
]);
const NE_CN_REMAP = new Set(['Taiwan', 'Hong Kong', 'Macao', 'Macau']);
const NE_NAME_OVERRIDE = {
  CN: { zh: '中国', en: 'China', ja: '中国' },
  US: { en: 'United States', ja: 'アメリカ' },
  KR: { zh: '韩国', en: 'South Korea', ja: '韓国' },
  KP: { zh: '朝鲜', en: 'North Korea', ja: '北朝鮮' },
  GB: { en: 'United Kingdom', ja: 'イギリス' },
  RU: { en: 'Russia', ja: 'ロシア' },
  TH: { ja: 'タイ' },
};

function neCountryNames() {
  const ne0 = io.readJson(path.join(SRC, 'ne0_10m.geojson')).features;
  const map = new Map();
  const cn = ne0.find((f) => String(f.properties.ISO_A2_EH || '') === 'CN');
  const cnNames = { zh: '中国', en: 'China', ja: '中国', local: '中国' };
  for (const f of ne0) {
    const p = f.properties || {};
    const a3 = String(p.ADM0_A3 || '');
    if (NE_SKIP_A3.has(a3)) continue;
    const iso = String(p.ISO_A2_EH || '');
    let code = /^[A-Z]{2}$/.test(iso) ? iso : a3.slice(0, 2);
    if (NE_CN_REMAP.has(String(p.NAME_EN || '').trim())) code = 'CN';
    if (!code || map.has(code)) continue;
    const names = code === 'CN'
      ? cnNames
      : { zh: p.NAME_ZH || p.NAME_EN || code, en: p.NAME_EN || code, ja: p.NAME_JA || '' };
    if (NE_NAME_OVERRIDE[code]) Object.assign(names, NE_NAME_OVERRIDE[code]);
    map.set(code, names);
  }
  map.set('EL', map.get('GR') || { zh: '希腊', en: 'Greece', ja: 'ギリシャ' });
  return map;
}

function unionBbox(boxes) {
  const out = [180, 90, -180, -90];
  for (const b of boxes) {
    if (!b) continue;
    out[0] = Math.min(out[0], b[0]);
    out[1] = Math.min(out[1], b[1]);
    out[2] = Math.max(out[2], b[2]);
    out[3] = Math.max(out[3], b[3]);
  }
  return out;
}

function collectSourceFiles() {
  const files = [];
  const add = (file, source) => {
    const full = path.join(SRC, file);
    if (!fs.existsSync(full)) return;
    files.push({ file, source, bytes: fs.statSync(full).size, sha256: io.sha256File(full) });
  };
  for (const f of ['gb-CHN-ADM1.geojson', 'gb-CHN-ADM3.geojson', 'gb-JPN-ADM1.geojson', 'gb-JPN-ADM2.geojson', 'gb-KOR-ADM1.geojson', 'gb-KOR-ADM2.geojson', 'gb-USA-ADM1.geojson', 'gb-USA-ADM2.geojson']) add(f, 'geoboundaries');
  for (const f of ['nuts1.geojson', 'nuts2.geojson', 'nuts3.geojson']) add(f, 'gisco-nuts');
  add('lau2021.geojson', 'gisco-lau');
  for (const f of ['ne0_10m.geojson', 'ne1_10m.geojson']) add(f, 'natural-earth');
  for (const dir of ['datav', 'datav-county']) {
    const full = path.join(SRC, dir);
    if (!fs.existsSync(full)) continue;
    for (const f of fs.readdirSync(full).sort()) {
      if (f.endsWith('.json')) add(`${dir}/${f}`, 'datav-reference');
    }
  }
  return files;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = args.out;
  fs.mkdirSync(path.join(outDir, 'shards'), { recursive: true });
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const startedAt = Date.now();

  const gnDir = process.env.GEONAMES_SRC || path.join(ROOT, '.workbuddy-ai', 'tmp', 'gazetteer-src');
  const enricher = await createI18nEnricher({ srcDir: SRC, gnDir, eu27: config.EU27, log });

  const neNames = neCountryNames();
  const countries = {};
  const details = {};
  let global = null;

  if (args.only.includes('CN')) {
    const res = buildCN({ outDir, enricher });
    countries.CN = { group: 'CN', shards: res.shards, detail: res.detail };
    details.CN = res.detail;
  }
  if (args.only.includes('JP')) {
    const res = buildJP({ outDir, enricher });
    countries.JP = { group: 'JP', shards: res.shards, detail: res.detail };
    details.JP = res.detail;
  }
  if (args.only.includes('KR')) {
    const res = buildKR({ outDir, enricher });
    countries.KR = { group: 'KR', shards: res.shards, detail: res.detail };
    details.KR = res.detail;
  }
  if (args.only.includes('US')) {
    const res = buildUS({ outDir });
    countries.US = { group: 'US', shards: res.shards, detail: res.detail };
    details.US = res.detail;
  }
  if (args.only.includes('EU')) {
    const euDetails = buildEU({ outDir, skipLau: args.skipLau, countries, enricher });
    Object.assign(details, { EU: euDetails });
  }
  if (args.only.includes('GLOBAL')) {
    global = buildGlobal({ outDir });
  }

  // 补全国家名称与 bbox
  for (const [cc, entry] of Object.entries(countries)) {
    const names = neNames.get(cc) || { zh: cc, en: cc, ja: '' };
    entry.name = names;
    entry.levels = ['admin1', 'admin2', 'admin3'].filter((lv) => entry.shards[lv]);
    entry.bbox = unionBbox(Object.values(entry.shards).map((s) => s.bbox));
    for (const s of Object.values(entry.shards)) delete s.bbox;
  }

  const manifest = {
    schema: 'futogeo-reverse-manifest-v1',
    version: 1,
    generatedAt: new Date().toISOString(),
    defaultCrs: 'wgs84',
    crsNotes: {
      wgs84: '库内所有坐标与空间判定均为 WGS-84（与相机 EXIF / GPX 一致）。',
      gcj02: 'GCJ-02 输入必须在调用前显式转换；查询接口 crs:"gcj02" 会先转 WGS-84 再判定并标注 convertedFrom。',
      forbidden: '禁止收录或标记 BD-09（bd09/baidu）；校验器会拒绝任何 bd09/baidu 标记。',
    },
    usage: '仅用于坐标反查行政区名称（照片位置显示），不用于边界渲染或绘制领土/边界范围。',
    sources: config.SOURCES,
    sourceFiles: collectSourceFiles(),
    global: global ? global.global : null,
    countries,
  };

  // 统计
  const stats = { countries: Object.keys(countries).length, shards: 0, features: 0, bytes: 0, byCountry: {} };
  for (const [cc, entry] of Object.entries(countries)) {
    const row = { features: 0, bytes: 0, levels: {} };
    for (const [lv, meta] of Object.entries(entry.shards)) {
      stats.shards += 1;
      stats.features += meta.count;
      stats.bytes += meta.bytes;
      row.features += meta.count;
      row.bytes += meta.bytes;
      row.levels[lv] = meta.count;
    }
    stats.byCountry[cc] = row;
  }
  if (global) {
    for (const key of ['countries', 'admin1']) {
      const meta = global.global[key];
      stats.shards += 1;
      stats.features += meta.count;
      stats.bytes += meta.bytes;
      stats.byCountry[`GLOBAL:${key}`] = { features: meta.count, bytes: meta.bytes };
    }
  }
  manifest.stats = stats;

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const manifestBytes = fs.statSync(path.join(outDir, 'manifest.json')).size;
  const totalBytes = stats.bytes + manifestBytes;

  const report = {
    generatedAt: manifest.generatedAt,
    durationMs: Date.now() - startedAt,
    only: args.only,
    skipLau: args.skipLau,
    stats,
    totalBytes,
    manifestBytes,
    details,
  };
  fs.writeFileSync(path.join(REPORT_DIR, 'reverse-geo-build-report.json'), JSON.stringify(report, null, 2));

  if (args.only.length < 6) {
    log('注意：使用了 --only 局部构建，manifest 仅包含所选分组，产物不完整，仅用于调试；发布前请全量重建。');
  }
  log('构建完成：', JSON.stringify({ countries: stats.countries, shards: stats.shards, features: stats.features, totalMB: +(totalBytes / 1048576).toFixed(2) }));
  for (const [cc, row] of Object.entries(stats.byCountry)) {
    log(`  ${cc}: ${row.features} 条 / ${(row.bytes / 1048576).toFixed(2)} MB`, row.levels ? JSON.stringify(row.levels) : '');
  }
  if (details.CN) log('  CN 详情:', JSON.stringify({ ...details.CN, unmatchedA3Sample: undefined }));
}

main().catch((err) => {
  console.error('[reverse-build] FAILED:', err);
  process.exit(1);
});
