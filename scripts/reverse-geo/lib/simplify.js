'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const geo = require('./geo');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const MAPSHAPER_BIN = path.join(ROOT, 'node_modules', 'mapshaper', 'bin', 'mapshaper');

function closeRing(ring) {
  if (!ring || ring.length === 0) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) return ring.concat([[first[0], first[1]]]);
  return ring;
}

function polygonsToGeometry(polygons) {
  const closed = (polygons || []).map((polygon) => polygon.map(closeRing));
  if (closed.length === 1) return { type: 'Polygon', coordinates: closed[0] };
  return { type: 'MultiPolygon', coordinates: closed };
}

function toFeatureCollection(features) {
  return {
    type: 'FeatureCollection',
    features: features.map((f) => ({
      type: 'Feature',
      properties: {
        code: String(f.code),
        parent: f.parent ? String(f.parent) : '',
        id: f.id || '',
        names: JSON.stringify(f.names || {}),
      },
      geometry: polygonsToGeometry(f.polygons),
    })),
  };
}

function fromFeatureCollection(collection, { codeFromParent = false } = {}) {
  const out = [];
  let invalid = 0;
  for (const feature of collection?.features || []) {
    const props = feature.properties || {};
    const { polygons, invalid: bad } = geo.polygonsFromGeometry(feature.geometry);
    invalid += bad;
    if (polygons.length === 0) continue;
    let names = {};
    try {
      names = JSON.parse(props.names || '{}');
    } catch {
      names = {};
    }
    const parent = props.parent ? String(props.parent) : null;
    out.push({
      code: codeFromParent ? parent : String(props.code || ''),
      parent,
      id: props.id || '',
      names,
      polygons,
    });
  }
  return { features: out, invalid };
}

/**
 * 调用 mapshaper CLI 做拓扑保持简化（可选先按 parent 融合），输入输出均为 GeoJSON。
 * 仅构建期使用，不进入 Electron 运行时。
 */
function simplifyFeatures(features, { percent = 20, dissolveBy = null, workDir = null, name = 'shard' } = {}) {
  const dir = workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-rev-'));
  fs.mkdirSync(dir, { recursive: true });
  const input = path.join(dir, `${name}.in.geojson`);
  const output = path.join(dir, `${name}.out.geojson`);
  fs.writeFileSync(input, JSON.stringify(toFeatureCollection(features)));

  const args = [MAPSHAPER_BIN, '-i', input];
  if (dissolveBy) args.push('-dissolve', dissolveBy);
  if (percent > 0) args.push('-simplify', `${percent}%`, 'keep-shapes');
  args.push('-o', output, 'format=geojson');

  const result = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`mapshaper 失败 (${name}): ${(result.stderr || result.stdout || '').slice(-800)}`);
  }
  if (!fs.existsSync(output)) throw new Error(`mapshaper 未生成输出: ${output}`);
  const collection = JSON.parse(fs.readFileSync(output, 'utf8'));
  const parsed = fromFeatureCollection(collection, { codeFromParent: Boolean(dissolveBy) });
  if (!workDir) fs.rmSync(dir, { recursive: true, force: true });
  return parsed;
}

module.exports = {
  MAPSHAPER_BIN,
  toFeatureCollection,
  fromFeatureCollection,
  simplifyFeatures,
};
