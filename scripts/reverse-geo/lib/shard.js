'use strict';

const fs = require('node:fs');
const path = require('node:path');
const geo = require('./geo');

const SHARD_SCHEMA = 'futogeo-reverse-shard-v1';
const GRID_KEY_SEP = ',';

function gridDims(cell) {
  const cols = Math.round(360 / cell);
  const rows = Math.round(180 / cell);
  return { cols, rows };
}

function cellIndexFor(lon, lat, cell) {
  const { cols, rows } = gridDims(cell);
  let ix = Math.floor((lon + 180) / cell);
  let iy = Math.floor((lat + 90) / cell);
  ix = ((ix % cols) + cols) % cols;
  if (iy < 0) iy = 0;
  if (iy >= rows) iy = rows - 1;
  return [ix, iy];
}

function cellKey(ix, iy) {
  return `${ix}${GRID_KEY_SEP}${iy}`;
}

/** 将环编码为 delta 整数数组；返回 null 表示退化环（少于 3 个不同点）。 */
function encodeRing(ring, scale) {
  const pts = [];
  let prevX = null;
  let prevY = null;
  for (const [lon, lat] of ring) {
    const x = Math.round(lon * scale);
    const y = Math.round(lat * scale);
    if (pts.length > 0 && x === prevX && y === prevY) continue;
    pts.push([x, y]);
    prevX = x;
    prevY = y;
  }
  if (pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) pts.pop();
  }
  if (pts.length < 3) return null;
  const out = [pts[0][0], pts[0][1]];
  let px = pts[0][0];
  let py = pts[0][1];
  for (let i = 1; i < pts.length; i += 1) {
    out.push(pts[i][0] - px, pts[i][1] - py);
    px = pts[i][0];
    py = pts[i][1];
  }
  return out;
}

function roundTo(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * 构建分片对象。
 * features: [{ code, parent, names, polygons }]
 */
function buildShard({
  country,
  level,
  parentLevel = null,
  cell = 0.25,
  coordScale = 10000,
  features,
  stats: extraStats = {},
}) {
  const { cols, rows } = gridDims(cell);
  const bboxDigits = coordScale >= 10000 ? 4 : 3;
  const outFeatures = [];
  const cells = new Map();
  const stats = {
    inputFeatures: features.length,
    droppedFeatures: 0,
    droppedRings: 0,
    ringCount: 0,
    pointCount: 0,
    bbox: [180, 90, -180, -90],
    ...extraStats,
  };

  for (const feature of features) {
    const polygons = geo.unwrapPolygons(feature.polygons || []);
    const rings = [];
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (const polygon of polygons) {
      for (const ring of polygon) {
        const encoded = encodeRing(ring, coordScale);
        if (!encoded) {
          stats.droppedRings += 1;
          continue;
        }
        rings.push(encoded);
        stats.ringCount += 1;
        stats.pointCount += encoded.length / 2;
        let x = encoded[0];
        let y = encoded[1];
        if (x < minLon) minLon = x;
        if (x > maxLon) maxLon = x;
        if (y < minLat) minLat = y;
        if (y > maxLat) maxLat = y;
        for (let i = 2; i < encoded.length; i += 2) {
          x += encoded[i];
          y += encoded[i + 1];
          if (x < minLon) minLon = x;
          if (x > maxLon) maxLon = x;
          if (y < minLat) minLat = y;
          if (y > maxLat) maxLat = y;
        }
      }
    }
    if (rings.length === 0) {
      stats.droppedFeatures += 1;
      continue;
    }
    const bbox = [
      roundTo(minLon / coordScale, bboxDigits),
      roundTo(minLat / coordScale, bboxDigits),
      roundTo(maxLon / coordScale, bboxDigits),
      roundTo(maxLat / coordScale, bboxDigits),
    ];
    const names = {};
    for (const [key, value] of Object.entries(feature.names || {})) {
      if (typeof value === 'string' && value.trim()) names[key] = value.trim();
    }
    const index = outFeatures.length;
    const record = {
      code: String(feature.code),
      parent: feature.parent ? String(feature.parent) : null,
      names,
      bbox,
      rings,
    };
    if (feature.id) record.id = String(feature.id);
    outFeatures.push(record);
    stats.bbox[0] = Math.min(stats.bbox[0], bbox[0]);
    stats.bbox[1] = Math.min(stats.bbox[1], bbox[1]);
    stats.bbox[2] = Math.max(stats.bbox[2], bbox[2]);
    stats.bbox[3] = Math.max(stats.bbox[3], bbox[3]);

    const ix0 = Math.floor((bbox[0] + 180) / cell);
    const ix1 = Math.floor((bbox[2] + 180) / cell);
    const iy0 = Math.max(0, Math.floor((bbox[1] + 90) / cell));
    const iy1 = Math.min(rows - 1, Math.floor((bbox[3] + 90) / cell));
    for (let ix = ix0; ix <= ix1; ix += 1) {
      const wix = ((ix % cols) + cols) % cols;
      for (let iy = iy0; iy <= iy1; iy += 1) {
        const key = cellKey(wix, iy);
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(index);
      }
    }
  }

  const gridCells = {};
  for (const key of Array.from(cells.keys()).sort()) gridCells[key] = cells.get(key);

  const shard = {
    schema: SHARD_SCHEMA,
    country,
    level,
    parentLevel,
    coordScale,
    grid: { cell, cols, rows, cells: gridCells },
    features: outFeatures,
  };
  stats.features = outFeatures.length;
  stats.cells = Object.keys(gridCells).length;
  return { shard, stats };
}

function writeShard(dir, file, shard) {
  fs.mkdirSync(dir, { recursive: true });
  const full = path.join(dir, file);
  const text = JSON.stringify(shard);
  fs.writeFileSync(full, text);
  return { file, bytes: Buffer.byteLength(text) };
}

module.exports = {
  SHARD_SCHEMA,
  gridDims,
  cellIndexFor,
  cellKey,
  encodeRing,
  buildShard,
  writeShard,
};
