'use strict';

/**
 * 反查库校验 CLI：
 *   node scripts/reverse-geo/validate.js [--dir data/reverse] [--report reports/reverse-geo-validation.json]
 *
 * 校验项：schema、sha256/字节数、WGS-84 坐标范围、环有效性与隐式闭合、自交告警、bbox 一致性、
 *         网格索引完整性、父子层级引用、禁止 bd09/baidu 标记。
 */

const fs = require('node:fs');
const path = require('node:path');
const geo = require('./lib/geo');
const io = require('./lib/io');
const core = require('../../src/shared/reverse-geocode-core');

const ROOT = path.resolve(__dirname, '..', '..');
const FORBIDDEN_RE = /bd09|baidu/i;

function parseArgs(argv) {
  const args = { dir: path.join(ROOT, 'data', 'reverse'), report: path.join(ROOT, 'reports', 'reverse-geo-validation.json') };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir' && argv[i + 1]) {
      args.dir = path.resolve(ROOT, argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--report' && argv[i + 1]) {
      args.report = path.resolve(ROOT, argv[i + 1]);
      i += 1;
    }
  }
  return args;
}

function decodeRingPoints(encoded, scale) {
  const ring = core.decodeRing(encoded, scale);
  const points = [];
  for (let i = 0; i < ring.length; i += 2) points.push([ring[i], ring[i + 1]]);
  return { ring, points };
}

function validateShard({ dir, country, level, meta, parentCodes, allowLonWrap, report }) {
  const errors = [];
  const warnings = [];
  const filePath = path.join(dir, meta.file);
  if (!fs.existsSync(filePath)) {
    errors.push(`分片文件不存在: ${meta.file}`);
    return { errors, warnings, features: 0, bytes: 0 };
  }
  const rawText = fs.readFileSync(filePath, 'utf8');
  const bytes = Buffer.byteLength(rawText);
  if (meta.bytes !== bytes) errors.push(`${meta.file} 字节数不一致: manifest=${meta.bytes} actual=${bytes}`);
  const sha256 = io.sha256File(filePath);
  if (meta.sha256 !== sha256) errors.push(`${meta.file} sha256 不一致`);

  let shard;
  try {
    shard = JSON.parse(rawText);
  } catch (error) {
    errors.push(`${meta.file} JSON 解析失败: ${error.message}`);
    return { errors, warnings, features: 0, bytes };
  }
  if (shard.schema !== core.SCHEMA_SHARD) errors.push(`${meta.file} schema 非法: ${shard.schema}`);
  if (shard.country !== country) errors.push(`${meta.file} country 不一致: ${shard.country} vs ${country}`);
  if (shard.level !== level) errors.push(`${meta.file} level 不一致: ${shard.level} vs ${level}`);
  if (shard.coordScale !== meta.coordScale) errors.push(`${meta.file} coordScale 不一致`);
  const features = Array.isArray(shard.features) ? shard.features : [];
  if (features.length !== meta.count) errors.push(`${meta.file} 要素数不一致: manifest=${meta.count} actual=${features.length}`);

  const grid = shard.grid || {};
  const { cols, rows, cell } = grid;
  if (!(cell > 0) || !(cols > 0) || !(rows > 0)) errors.push(`${meta.file} 网格参数非法`);
  if (Math.abs(cols * cell - 360) > 1e-6) errors.push(`${meta.file} cols*cell != 360`);

  const codeSet = new Set();
  const indexed = new Set();
  const cellCount = Object.keys(grid.cells || {}).length;
  for (const [key, list] of Object.entries(grid.cells || {})) {
    const [ixs, iys] = key.split(',');
    const ix = Number(ixs);
    const iy = Number(iys);
    if (!Number.isInteger(ix) || !Number.isInteger(iy) || ix < 0 || ix >= cols || iy < 0 || iy >= rows) {
      errors.push(`${meta.file} 网格键越界: ${key}`);
      continue;
    }
    if (!Array.isArray(list) || list.length === 0) {
      errors.push(`${meta.file} 网格桶为空: ${key}`);
      continue;
    }
    for (const idx of list) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= features.length) {
        errors.push(`${meta.file} 网格桶引用越界: ${key} -> ${idx}`);
      } else {
        indexed.add(idx);
      }
    }
  }

  const scale = shard.coordScale;
  const tolerance = 1.5 / scale + 1e-9;
  let selfIntersectRings = 0;
  let selfIntersectFeatures = 0;
  const selfIntersectSamples = [];
  let totalPoints = 0;
  let orphanParent = 0;
  let minLon = 180;
  let maxLon = -180;
  let minLat = 90;
  let maxLat = -90;

  for (let fi = 0; fi < features.length; fi += 1) {
    const f = features[fi];
    if (!f || typeof f !== 'object') {
      errors.push(`${meta.file} 要素 #${fi} 非对象`);
      continue;
    }
    if (typeof f.code !== 'string' || !f.code) errors.push(`${meta.file} 要素 #${fi} code 缺失`);
    const allowDupCode = country === 'GLOBAL' && level === 'admin0';
    if (codeSet.has(f.code) && !allowDupCode) errors.push(`${meta.file} 重复 code: ${f.code}`);
    codeSet.add(f.code);
    if (!f.names || typeof f.names !== 'object' || Object.keys(f.names).length === 0) {
      errors.push(`${meta.file} 要素 ${f.code} 缺少 names`);
    }
    const forbiddenText = [f.id, f.code, f.parent, ...Object.values(f.names || {})].join('|');
    if (FORBIDDEN_RE.test(forbiddenText)) errors.push(`${meta.file} 要素 ${f.code} 含禁止的 bd09/baidu 标记`);
    if (parentCodes && f.parent !== null && f.parent !== undefined && !parentCodes.has(f.parent)) {
      orphanParent += 1;
      if (selfIntersectSamples.length < 5) selfIntersectSamples.push(`orphan:${f.code}->${f.parent}`);
    }
    if (!Array.isArray(f.bbox) || f.bbox.length !== 4 || f.bbox.some((v) => !Number.isFinite(v))) {
      errors.push(`${meta.file} 要素 ${f.code} bbox 非法`);
      continue;
    }
    if (!Array.isArray(f.rings) || f.rings.length === 0) {
      errors.push(`${meta.file} 要素 ${f.code} 缺少 rings`);
      continue;
    }
    const wrapFeature = f.bbox[2] > 180.0001 || f.bbox[0] < -180.0001;
    let fMinLon = Infinity;
    let fMinLat = Infinity;
    let fMaxLon = -Infinity;
    let fMaxLat = -Infinity;
    let featureIntersects = false;
    for (const encoded of f.rings) {
      if (!Array.isArray(encoded) || encoded.length < 6 || encoded.length % 2 !== 0) {
        errors.push(`${meta.file} 要素 ${f.code} 存在退化环`);
        continue;
      }
      const { points } = decodeRingPoints(encoded, scale);
      totalPoints += points.length;
      const first = points[0];
      const last = points[points.length - 1];
      if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) {
        warnings.push(`${meta.file} 要素 ${f.code} 存储了显式闭合点`);
      }
      for (const [lon, lat] of points) {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) errors.push(`${meta.file} 要素 ${f.code} 存在非有限坐标`);
        if (lat < -90 || lat > 90) errors.push(`${meta.file} 要素 ${f.code} 纬度越界: ${lat}`);
        if (!wrapFeature && (lon < -180 || lon > 180)) errors.push(`${meta.file} 要素 ${f.code} 经度越界: ${lon}`);
        if (lon < -540 || lon > 540) errors.push(`${meta.file} 要素 ${f.code} 经度越界: ${lon}`);
        if (lon < fMinLon) fMinLon = lon;
        if (lon > fMaxLon) fMaxLon = lon;
        if (lat < fMinLat) fMinLat = lat;
        if (lat > fMaxLat) fMaxLat = lat;
      }
      if (geo.countSelfIntersections(points, { limit: 3 }) > 0) {
        selfIntersectRings += 1;
        featureIntersects = true;
        if (selfIntersectSamples.length < 8) selfIntersectSamples.push(f.code);
      }
    }
    if (featureIntersects) selfIntersectFeatures += 1;
    if (
      Math.abs(fMinLon - f.bbox[0]) > tolerance ||
      Math.abs(fMinLat - f.bbox[1]) > tolerance ||
      Math.abs(fMaxLon - f.bbox[2]) > tolerance ||
      Math.abs(fMaxLat - f.bbox[3]) > tolerance
    ) {
      errors.push(`${meta.file} 要素 ${f.code} bbox 与几何不一致`);
    }
    minLon = Math.min(minLon, fMinLon);
    maxLon = Math.max(maxLon, fMaxLon);
    minLat = Math.min(minLat, fMinLat);
    maxLat = Math.max(maxLat, fMaxLat);
  }

  let unindexed = 0;
  for (let i = 0; i < features.length; i += 1) {
    if (!indexed.has(i)) {
      unindexed += 1;
      if (unindexed <= 3) errors.push(`${meta.file} 要素 #${i} 未被任何网格桶收录`);
    }
  }
  if (orphanParent > 0) warnings.push(`${meta.file} 有 ${orphanParent} 个要素 parent 未在上级分片中找到（查询时按孤儿兜底）`);
  if (selfIntersectRings > 0) warnings.push(`${meta.file} 有 ${selfIntersectRings} 个环存在自交（简化/舍入产生，已告警）`);

  report.shards.push({
    country,
    level,
    file: meta.file,
    features: features.length,
    bytes,
    cells: cellCount,
    points: totalPoints,
    selfIntersectRings,
    selfIntersectFeatures,
    orphanParent,
    unindexed,
    errors: errors.length,
    warnings: warnings.length,
  });
  return { errors, warnings, features: features.length, bytes };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = args.dir;
  const manifestPath = path.join(dir, 'manifest.json');
  const report = {
    generatedAt: new Date().toISOString(),
    dir,
    ok: true,
    errors: [],
    warnings: [],
    shards: [],
    summary: {},
  };

  if (!fs.existsSync(manifestPath)) {
    console.error('[reverse-validate] manifest.json 不存在:', manifestPath);
    process.exit(1);
  }
  const manifestText = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText);
  if (manifest.schema !== core.SCHEMA_MANIFEST) report.errors.push(`manifest schema 非法: ${manifest.schema}`);
  if (manifest.defaultCrs !== 'wgs84') report.errors.push(`manifest defaultCrs 必须为 wgs84: ${manifest.defaultCrs}`);
  if (!manifest.generatedAt) report.errors.push('manifest 缺少 generatedAt');
  if (!Array.isArray(manifest.sources) || manifest.sources.length === 0) {
    report.errors.push('manifest 缺少 sources 许可清单');
  } else {
    for (const s of manifest.sources) {
      if (!s.id || !s.name || !s.license) report.errors.push(`source 缺少 id/name/license: ${JSON.stringify(s).slice(0, 80)}`);
    }
  }
  const manifestForbiddenCheck = JSON.stringify({ ...manifest, crsNotes: undefined, usage: undefined });
  if (FORBIDDEN_RE.test(manifestForbiddenCheck)) report.errors.push('manifest 包含禁止的 bd09/baidu 标记');

  // 全局兜底层
  if (manifest.global) {
    if (manifest.global.countries) {
      const res = validateShard({
        dir,
        country: 'GLOBAL',
        level: 'admin0',
        meta: manifest.global.countries,
        parentCodes: null,
        allowLonWrap: true,
        report,
      });
      report.errors.push(...res.errors);
      report.warnings.push(...res.warnings);
    }
    if (manifest.global.admin1) {
      const res = validateShard({
        dir,
        country: 'GLOBAL',
        level: 'admin1',
        meta: manifest.global.admin1,
        parentCodes: null,
        allowLonWrap: true,
        report,
      });
      report.errors.push(...res.errors);
      report.warnings.push(...res.warnings);
    }
  } else {
    report.warnings.push('manifest 未包含 global 兜底层');
  }

  // 各国分片
  for (const [cc, entry] of Object.entries(manifest.countries || {})) {
    const shards = entry.shards || {};
    const levelCodes = {};
    const readCodes = (meta) => {
      const raw = io.readJson(path.join(dir, meta.file));
      return new Set((raw.features || []).map((f) => f.code));
    };
    const admin1Codes = shards.admin1 ? readCodes(shards.admin1) : new Set();
    const admin2Codes = shards.admin2 ? readCodes(shards.admin2) : new Set();
    const admin3Codes = shards.admin3 ? readCodes(shards.admin3) : new Set();
    levelCodes.admin1 = admin1Codes;
    levelCodes.admin2 = admin2Codes;
    levelCodes.admin3 = admin3Codes;

    for (const level of ['admin1', 'admin2', 'admin3']) {
      const meta = shards[level];
      if (!meta) continue;
      let parentCodes = null;
      if (level === 'admin1') parentCodes = new Set(['CN', 'JP', 'KR', 'US', ...Object.keys(manifest.countries)]);
      else if (level === 'admin2') parentCodes = admin1Codes;
      else if (level === 'admin3') parentCodes = new Set([cc, ...admin2Codes, ...admin1Codes]);
      const res = validateShard({ dir, country: cc, level, meta, parentCodes, allowLonWrap: false, report });
      report.errors.push(...res.errors);
      report.warnings.push(...res.warnings);
    }
  }

  // 汇总
  const stats = { shards: report.shards.length, features: 0, bytes: 0, cells: 0, points: 0, selfIntersectRings: 0, warnings: report.warnings.length, errors: report.errors.length };
  for (const s of report.shards) {
    stats.features += s.features;
    stats.bytes += s.bytes;
    stats.cells += s.cells;
    stats.points += s.points;
    stats.selfIntersectRings += s.selfIntersectRings;
  }
  stats.totalMB = +((stats.bytes + Buffer.byteLength(manifestText)) / 1048576).toFixed(2);
  report.summary = stats;
  report.ok = report.errors.length === 0;

  fs.mkdirSync(path.dirname(args.report), { recursive: true });
  fs.writeFileSync(args.report, JSON.stringify(report, null, 2));

  console.log(`[reverse-validate] shards=${stats.shards} features=${stats.features} cells=${stats.cells} points=${stats.points}`);
  console.log(`[reverse-validate] bytes=${stats.bytes} (${stats.totalMB} MB incl. manifest) selfIntersectRings=${stats.selfIntersectRings}`);
  console.log(`[reverse-validate] errors=${report.errors.length} warnings=${report.warnings.length}`);
  if (report.errors.length > 0) {
    for (const e of report.errors.slice(0, 20)) console.error('  ERROR:', e);
    process.exit(1);
  }
  if (report.warnings.length > 0) {
    for (const w of report.warnings.slice(0, 12)) console.log('  WARN:', w);
    if (report.warnings.length > 12) console.log(`  ... 其余 ${report.warnings.length - 12} 条告警见报告`);
  }
  console.log('[reverse-validate] PASSED');
}

main();
