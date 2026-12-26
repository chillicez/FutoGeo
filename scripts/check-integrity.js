'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'bin', 'photo_test', '.workbuddy-ai', 'docs']);

function collectJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

function checkSyntax() {
  const files = collectJsFiles(ROOT);
  let count = 0;
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    count += 1;
  }
  console.log(`[check] syntax OK (${count} JS files)`);
}

function globMatches(pattern, relPath) {
  const normPattern = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  const normRel = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normPattern.endsWith('/**/*')) {
    const prefix = normPattern.slice(0, -4);
    return normRel.startsWith(prefix);
  }
  return normPattern === normRel;
}

function isIncludedInBuildFiles(relPath, buildFiles) {
  let included = false;
  for (const pat of buildFiles) {
    if (pat.startsWith('!')) {
      if (globMatches(pat.slice(1), relPath)) included = false;
    } else if (globMatches(pat, relPath)) {
      included = true;
    }
  }
  return included;
}

function checkPackageBuildFiles() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const buildFiles = Array.isArray(pkg?.build?.files) ? pkg.build.files : [];
  if (buildFiles.length === 0) {
    throw new Error('package.json missing build.files');
  }

  // 检查 index.html 引用的本地脚本是否都存在且被 build.files 收录
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scriptRe = /<script\b[^>]*\bsrc=["']([^"']+)["']/gi;
  const missing = [];
  let match;
  while ((match = scriptRe.exec(html)) !== null) {
    const src = match[1].split(/[?#]/)[0];
    if (/^https?:/i.test(src)) continue;
    const abs = path.join(ROOT, src);
    if (!fs.existsSync(abs)) {
      missing.push(`index.html references missing file: ${src}`);
      continue;
    }
    if (!isIncludedInBuildFiles(src, buildFiles)) {
      missing.push(`build.files missing script referenced by index.html: ${src}`);
    }
  }

  // 检查 main.js 及 src/main/*.js 中 require('./...') 的本地文件是否被 build.files 收录
  const mainFiles = [path.join(ROOT, 'main.js')];
  const srcMainDir = path.join(ROOT, 'src', 'main');
  if (fs.existsSync(srcMainDir)) {
    for (const f of fs.readdirSync(srcMainDir)) {
      if (f.endsWith('.js')) mainFiles.push(path.join(srcMainDir, f));
    }
  }
  const reqRe = /require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  for (const fileAbs of mainFiles) {
    const content = fs.readFileSync(fileAbs, 'utf8');
    const fileDir = path.dirname(fileAbs);
    while ((match = reqRe.exec(content)) !== null) {
      let target = match[1];
      if (!target.endsWith('.js') && !target.endsWith('.json')) target += '.js';
      const rel = path.relative(ROOT, path.resolve(fileDir, target)).replace(/\\/g, '/');
      if (!fs.existsSync(path.join(ROOT, rel))) {
        missing.push(`${path.relative(ROOT, fileAbs)} requires missing file: ${rel}`);
        continue;
      }
      if (!isIncludedInBuildFiles(rel, buildFiles)) {
        missing.push(`build.files missing module required by ${path.relative(ROOT, fileAbs)}: ${rel}`);
      }
    }
  }

  // 检查数据来源与许可说明文件存在且被 build.files 收录
  const sourcesRel = 'data/SOURCES.md';
  if (!fs.existsSync(path.join(ROOT, sourcesRel))) {
    missing.push(`missing required attribution file: ${sourcesRel}`);
  } else if (!isIncludedInBuildFiles(sourcesRel, buildFiles)) {
    missing.push(`build.files missing required attribution file: ${sourcesRel}`);
  }

  if (missing.length > 0) {
    throw new Error(`Build manifest check failed:\n- ${missing.join('\n- ')}`);
  }
  console.log('[check] package.json build.files consistency OK');
}

function checkGazetteer() {
  const gazPath = path.join(ROOT, 'data', 'gazetteer.json');
  if (!fs.existsSync(gazPath)) {
    throw new Error('data/gazetteer.json missing');
  }
  const raw = JSON.parse(fs.readFileSync(gazPath, 'utf8'));
  if (!Array.isArray(raw?.entries) || raw.entries.length === 0) {
    throw new Error('data/gazetteer.json has no entries');
  }
  const ids = new Set();
  for (const e of raw.entries) {
    if (!e.id || !e.name || !e.type || !e.country || !e.crs) {
      throw new Error(`gazetteer entry missing required field: ${JSON.stringify(e).slice(0, 120)}`);
    }
    if (ids.has(e.id)) throw new Error(`duplicate gazetteer id: ${e.id}`);
    ids.add(e.id);
    if (!Number.isFinite(e.lat) || !Number.isFinite(e.lon) || Math.abs(e.lat) > 90 || Math.abs(e.lon) > 180) {
      throw new Error(`invalid coordinates in gazetteer entry: ${e.id}`);
    }
    if (e.lat === 0 && e.lon === 0) throw new Error(`zero coordinates in gazetteer entry: ${e.id}`);
    if (/bd09|baidu/i.test(String(e.crs))) {
      throw new Error(`forbidden CRS in gazetteer entry: ${e.id} (${e.crs})`);
    }
  }
  console.log(`[check] data/gazetteer.json OK (${raw.entries.length} entries)`);
}

function checkReverseData(rootDir = ROOT) {
  const reverseDir = path.join(rootDir, 'data', 'reverse');
  const manifestPath = path.join(reverseDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('data/reverse/manifest.json missing');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('data/reverse/manifest.json invalid');
  }

  const shardEntries = [];
  if (manifest.global && typeof manifest.global === 'object') {
    for (const [level, meta] of Object.entries(manifest.global)) {
      if (meta && typeof meta === 'object' && meta.file) {
        shardEntries.push({ label: `global.${level}`, meta });
      }
    }
  }
  if (!manifest.countries || typeof manifest.countries !== 'object' || Object.keys(manifest.countries).length === 0) {
    throw new Error('data/reverse/manifest.json missing countries');
  }
  for (const [cc, entry] of Object.entries(manifest.countries)) {
    if (!entry?.shards || typeof entry.shards !== 'object') {
      throw new Error(`data/reverse/manifest.json country ${cc} missing shards`);
    }
    for (const [level, meta] of Object.entries(entry.shards)) {
      if (meta && typeof meta === 'object' && meta.file) {
        shardEntries.push({ label: `${cc}.${level}`, meta });
      }
    }
  }
  if (shardEntries.length === 0) {
    throw new Error('data/reverse/manifest.json has no shards');
  }

  const errors = [];
  for (const { label, meta } of shardEntries) {
    const absPath = path.join(reverseDir, meta.file);
    if (!fs.existsSync(absPath)) {
      errors.push(`${label}: missing shard ${meta.file}`);
      continue;
    }
    const buf = fs.readFileSync(absPath);
    if (Number.isFinite(meta.bytes) && buf.length !== meta.bytes) {
      errors.push(`${label}: size mismatch for ${meta.file} (expected ${meta.bytes}, got ${buf.length})`);
    }
    if (typeof meta.sha256 === 'string' && meta.sha256) {
      const actualHash = crypto.createHash('sha256').update(buf).digest('hex');
      if (actualHash !== meta.sha256) {
        errors.push(`${label}: sha256 mismatch for ${meta.file}`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`data/reverse integrity check failed:\n- ${errors.join('\n- ')}`);
  }
  console.log(
    `[check] data/reverse OK (${Object.keys(manifest.countries).length} countries, ${shardEntries.length} shards verified)`
  );
  return { countries: Object.keys(manifest.countries).length, shards: shardEntries.length };
}

function main() {
  checkSyntax();
  checkPackageBuildFiles();
  checkGazetteer();
  checkReverseData();
  console.log('[check] ALL CHECKS PASSED');
}

if (require.main === module) {
  main();
}

module.exports = {
  checkSyntax,
  checkPackageBuildFiles,
  checkGazetteer,
  checkReverseData,
  isIncludedInBuildFiles,
};
