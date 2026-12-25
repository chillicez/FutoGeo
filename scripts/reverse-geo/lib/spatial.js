'use strict';

const geo = require('./geo');

/**
 * 构建期空间索引：用于把下级行政区代表点匹配到上级多边形（包含判定 / 最近兜底）。
 * items: [{ code, polygons, rings?, bbox?, area? }]
 */
function createSpatialIndex(items, { cell = 0.25 } = {}) {
  const { cols, rows } = { cols: Math.round(360 / cell), rows: Math.round(180 / cell) };
  const cells = new Map();
  const prepared = items.map((item, index) => {
    const polygons = item.polygons || [];
    const rings = geo.flattenRings(polygons);
    const bbox = geo.bboxOfRings(rings);
    const area = polygons.reduce((sum, polygon) => sum + Math.abs(geo.ringSignedArea(polygon[0])), 0);
    return { item, index, rings, bbox, area };
  });
  for (const entry of prepared) {
    const [minLon, minLat, maxLon, maxLat] = entry.bbox;
    const ix0 = Math.max(0, Math.floor((minLon + 180) / cell));
    const ix1 = Math.min(cols - 1, Math.floor((maxLon + 180) / cell));
    const iy0 = Math.max(0, Math.floor((minLat + 90) / cell));
    const iy1 = Math.min(rows - 1, Math.floor((maxLat + 90) / cell));
    for (let ix = ix0; ix <= ix1; ix += 1) {
      for (let iy = iy0; iy <= iy1; iy += 1) {
        const key = `${ix},${iy}`;
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(entry.index);
      }
    }
  }

  function bucketAt(lon, lat) {
    const ix = Math.floor((lon + 180) / cell);
    const iy = Math.floor((lat + 90) / cell);
    if (ix < 0 || ix >= cols || iy < 0 || iy >= rows) return [];
    return cells.get(`${ix},${iy}`) || [];
  }

  /** 返回包含该点的最小面积条目；没有则返回 null。 */
  function findContaining(lon, lat) {
    let best = null;
    for (const idx of bucketAt(lon, lat)) {
      const entry = prepared[idx];
      if (lon < entry.bbox[0] || lon > entry.bbox[2] || lat < entry.bbox[1] || lat > entry.bbox[3]) continue;
      if (!geo.pointInRings(lon, lat, entry.rings)) continue;
      if (!best || entry.area < best.area) best = entry;
    }
    return best ? best.item : null;
  }

  /** 在 maxMeters 内找边界最近的条目；没有则返回 null。 */
  function findNearest(lon, lat, maxMeters) {
    const dLat = maxMeters / 111320;
    const dLon = maxMeters / (111320 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
    const ix0 = Math.max(0, Math.floor((lon - dLon + 180) / cell));
    const ix1 = Math.min(cols - 1, Math.floor((lon + dLon + 180) / cell));
    const iy0 = Math.max(0, Math.floor((lat - dLat + 90) / cell));
    const iy1 = Math.min(rows - 1, Math.floor((lat + dLat + 90) / cell));
    const seen = new Set();
    let best = null;
    for (let ix = ix0; ix <= ix1; ix += 1) {
      for (let iy = iy0; iy <= iy1; iy += 1) {
        for (const idx of cells.get(`${ix},${iy}`) || []) {
          if (seen.has(idx)) continue;
          seen.add(idx);
          const entry = prepared[idx];
          if (
            lon < entry.bbox[0] - dLon ||
            lon > entry.bbox[2] + dLon ||
            lat < entry.bbox[1] - dLat ||
            lat > entry.bbox[3] + dLat
          ) {
            continue;
          }
          const distance = geo.pointToRingsDistanceMeters(lon, lat, entry.rings);
          if (distance <= maxMeters && (!best || distance < best.distance)) {
            best = { item: entry.item, distance };
          }
        }
      }
    }
    return best;
  }

  return { findContaining, findNearest, items: prepared.map((p) => p.item) };
}

module.exports = { createSpatialIndex };
