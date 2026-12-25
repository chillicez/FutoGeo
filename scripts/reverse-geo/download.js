'use strict';

/**
 * FutoGeo 离线反查数据源下载脚本（仅构建期使用，不进入 Electron 运行时）。
 *
 * 用法：
 *   node scripts/reverse-geo/download.js [--force] [--only gb,nuts,lau,ne,datav]
 *
 * 下载并缓存到 .cache/reverse-src/（已在 .gitignore 中忽略，不随仓库分发）：
 *   - geoBoundaries gbOpen：CN/JP/KR/US 的 ADM1/ADM2（CN 仅 ADM1/ADM3）
 *   - Eurostat GISCO NUTS 2021 1:10M（LEVL 1/2/3）
 *   - Eurostat GISCO LAU 2021 1:1M（约 126 MB）
 *   - Natural Earth 1:10m admin 0 countries / admin 1 states_provinces
 *   - 阿里云 DataV.GeoAtlas 行政区划参考表（名称/代码/层级参考 + 少量兜底多边形，GCJ-02）
 */

const fs = require('node:fs');
const path = require('node:path');
const io = require('./lib/io');
const config = require('./config');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, '.cache', 'reverse-src');

const GB_TARGETS = [
  ['CHN', 'ADM1'],
  ['CHN', 'ADM2'], // 仅用于本地对照/校验，不参与产物构建
  ['CHN', 'ADM3'],
  ['JPN', 'ADM1'],
  ['JPN', 'ADM2'],
  ['KOR', 'ADM1'],
  ['KOR', 'ADM2'],
  ['USA', 'ADM1'],
  ['USA', 'ADM2'],
];

const GISCO_FILES = [
  ['nuts1.geojson', 'https://gisco-services.ec.europa.eu/distribution/v2/nuts/geojson/NUTS_RG_10M_2021_4326_LEVL_1.geojson'],
  ['nuts2.geojson', 'https://gisco-services.ec.europa.eu/distribution/v2/nuts/geojson/NUTS_RG_10M_2021_4326_LEVL_2.geojson'],
  ['nuts3.geojson', 'https://gisco-services.ec.europa.eu/distribution/v2/nuts/geojson/NUTS_RG_10M_2021_4326_LEVL_3.geojson'],
  ['lau2021.geojson', 'https://gisco-services.ec.europa.eu/distribution/v2/lau/geojson/LAU_RG_01M_2021_4326.geojson'],
];

const NE_FILES = [
  [
    'ne0_10m.geojson',
    'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson',
  ],
  [
    'ne1_10m.geojson',
    'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_states_provinces.geojson',
  ],
];

// 31 个省级行政区 + 香港 + 澳门（台湾在 DataV 无数据，CN_PROVINCES 中台湾边界取自 geoBoundaries ADM1）
const DATAV_PROVINCE_CODES = [
  '110000', '120000', '130000', '140000', '150000', '210000', '220000', '230000', '310000', '320000', '330000',
  '340000', '350000', '360000', '370000', '410000', '420000', '430000', '440000', '450000', '460000', '500000',
  '510000', '520000', '530000', '540000', '610000', '620000', '630000', '640000', '650000', '810000', '820000',
];

function parseArgs(argv) {
  const args = { force: false, only: ['gb', 'nuts', 'lau', 'ne', 'datav'] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--force') args.force = true;
    else if (argv[i] === '--only' && argv[i + 1]) {
      args.only = argv[i + 1].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      i += 1;
    }
  }
  return args;
}

function log(...parts) {
  console.log('[reverse-download]', ...parts);
}

async function fetchJson(url, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': 'FutoGeo-reverse-build/1.0' } });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}: ${url}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function downloadIfNeeded(url, dest, { force = false, optional = false } = {}) {
  if (!force && fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    return { skipped: true, bytes: fs.statSync(dest).size };
  }
  try {
    const res = await io.downloadToFile(url, dest, { timeoutMs: 600000 });
    log(`下载完成 ${path.basename(dest)} (${(res.bytes / 1048576).toFixed(2)} MB)`);
    return res;
  } catch (error) {
    if (optional && /HTTP 404/.test(String(error && error.message))) {
      log(`跳过（源站无此文件 404） ${url}`);
      return { missing: true };
    }
    throw error;
  }
}

async function runPool(items, concurrency, worker) {
  const results = [];
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()));
  return results;
}

async function downloadGeoBoundaries(force) {
  const metaPath = path.join(SRC, 'gb-meta.json');
  const meta = fs.existsSync(metaPath) ? io.readJson(metaPath) : {};
  for (const [iso, adm] of GB_TARGETS) {
    const key = `${iso}/${adm}`;
    const dest = path.join(SRC, `gb-${iso}-${adm}.geojson`);
    if (!force && fs.existsSync(dest) && fs.statSync(dest).size > 0) {
      log(`已存在 gb-${iso}-${adm}.geojson，跳过`);
      continue;
    }
    const api = `https://www.geoboundaries.org/api/current/gbOpen/${iso}/${adm}/`;
    const info = await fetchJson(api);
    if (!info || !info.downloadURL) throw new Error(`geoBoundaries 未返回 downloadURL: ${api}`);
    await io.downloadToFile(info.downloadURL, dest, { timeoutMs: 600000 });
    meta[key] = {
      api,
      boundaryID: info.boundaryID,
      boundaryType: info.boundaryType,
      boundaryName: info.boundaryName,
      boundaryYearRepresented: info.boundaryYearRepresented,
      boundarySource: info.boundarySource,
      boundarySourceURL: info.boundarySourceURL,
      licenseDetail: info.licenseDetail,
      licenseSource: info.licenseSource,
      downloadURL: info.downloadURL,
      admUnitCount: info.admUnitCount,
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    log(`下载完成 gb-${iso}-${adm}.geojson`);
  }
}

async function downloadGisco(force) {
  for (const [name, url] of GISCO_FILES) {
    await downloadIfNeeded(url, path.join(SRC, name), { force });
  }
}

async function downloadNaturalEarth(force) {
  for (const [name, url] of NE_FILES) {
    await downloadIfNeeded(url, path.join(SRC, name), { force });
  }
}

async function downloadDataV(force) {
  const base = 'https://geo.datav.aliyun.com/areas_v3/bound/';
  const provDir = path.join(SRC, 'datav');
  const countyDir = path.join(SRC, 'datav-county');
  fs.mkdirSync(provDir, { recursive: true });
  fs.mkdirSync(countyDir, { recursive: true });

  const provJobs = DATAV_PROVINCE_CODES.map((code) => ({ code, dest: path.join(provDir, `${code}.json`) }));
  await runPool(provJobs, 3, async ({ code, dest }) => {
    await downloadIfNeeded(`${base}${code}_full.json`, dest, { force, optional: true });
  });

  // 从省级文件解析地级行政区（level=city 且非省直辖县级 xx90xx），再下载其区县文件
  const prefCodes = new Set();
  for (const code of DATAV_PROVINCE_CODES) {
    const file = path.join(provDir, `${code}.json`);
    if (!fs.existsSync(file)) continue;
    const j = io.readJson(file);
    for (const f of j.features || []) {
      const p = f.properties || {};
      if (p.level === 'city' && p.adcode && String(p.adcode).slice(2, 4) !== '90') prefCodes.add(String(p.adcode));
    }
  }
  const countyJobs = Array.from(prefCodes)
    .sort()
    .map((code) => ({ code, dest: path.join(countyDir, `${code}.json`) }));
  let done = 0;
  await runPool(countyJobs, 3, async ({ code, dest }) => {
    await downloadIfNeeded(`${base}${code}_full.json`, dest, { force, optional: true });
    done += 1;
    if (done % 50 === 0) log(`DataV 地级文件进度 ${done}/${countyJobs.length}`);
  });
  log(`DataV 参考表就绪：省级 ${DATAV_PROVINCE_CODES.length} 个，地级 ${countyJobs.length} 个（源站缺失的 4 个不设区地级市自动跳过）`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(SRC, { recursive: true });
  log('缓存目录:', SRC);
  if (args.only.includes('gb')) await downloadGeoBoundaries(args.force);
  if (args.only.includes('nuts') || args.only.includes('lau')) await downloadGisco(args.force);
  if (args.only.includes('ne')) await downloadNaturalEarth(args.force);
  if (args.only.includes('datav')) await downloadDataV(args.force);
  log('全部完成。下一步：node scripts/reverse-geo/build.js');
  log('已记录来源许可：', config.SOURCES.map((s) => s.id).join(', '));
}

main().catch((error) => {
  console.error('[reverse-download] 失败:', error && error.message ? error.message : error);
  process.exit(1);
});
