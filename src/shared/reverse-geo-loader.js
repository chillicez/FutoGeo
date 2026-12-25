'use strict';

const fs = require('node:fs');
const path = require('node:path');
const core = require('./reverse-geocode-core');

/**
 * 从 data/reverse 目录加载反查索引（Node 环境）。
 * options.countries 可限定只加载部分国家分片（如 ['CN','JP']），用于测试或按需加载；
 * options.includeGlobal 默认 true，加载全球国家层与一级兜底层。
 */
function loadReverseIndex(dataDir, { countries = null, includeGlobal = true } = {}) {
  const dir = path.resolve(dataDir);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const readShard = (meta) => JSON.parse(fs.readFileSync(path.join(dir, meta.file), 'utf8'));

  const countriesRaw = includeGlobal && manifest.global && manifest.global.countries ? readShard(manifest.global.countries) : null;
  const admin1Raw = includeGlobal && manifest.global && manifest.global.admin1 ? readShard(manifest.global.admin1) : null;
  const wanted = countries ? new Set(countries.map((c) => String(c).toUpperCase())) : null;
  const shards = {};
  for (const [cc, entry] of Object.entries(manifest.countries || {})) {
    if (wanted && !wanted.has(cc)) continue;
    const levels = {};
    for (const [level, meta] of Object.entries(entry.shards || {})) {
      levels[level] = readShard(meta);
    }
    if (Object.keys(levels).length > 0) shards[cc] = levels;
  }
  return core.buildReverseIndex({ manifest, countries: countriesRaw, admin1: admin1Raw, shards });
}

module.exports = { loadReverseIndex };
