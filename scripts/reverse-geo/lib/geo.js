'use strict';

/**
 * 反查库构建期几何工具：只处理 WGS-84 经纬度（[lon, lat]），不依赖第三方几何库。
 */

const EARTH_RADIUS_M = 6371000;

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isValidLonLat(lon, lat) {
  return isFiniteNumber(lon) && isFiniteNumber(lat) && lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;
}

/** 从 GeoJSON geometry 提取 polygons: [[outerRing, holeRing...], ...]，并过滤非法坐标。 */
function polygonsFromGeometry(geometry) {
  const polygons = [];
  let invalid = 0;
  if (!geometry || typeof geometry !== 'object') return { polygons, invalid };
  const raw = geometry.type === 'Polygon'
    ? [geometry.coordinates]
    : geometry.type === 'MultiPolygon'
      ? geometry.coordinates
      : [];
  for (const polygon of raw) {
    if (!Array.isArray(polygon)) continue;
    const rings = [];
    for (const ring of polygon) {
      if (!Array.isArray(ring)) continue;
      const clean = [];
      for (const point of ring) {
        if (!Array.isArray(point) || point.length < 2) {
          invalid += 1;
          continue;
        }
        const lon = Number(point[0]);
        const lat = Number(point[1]);
        if (!isValidLonLat(lon, lat)) {
          invalid += 1;
          continue;
        }
        clean.push([lon, lat]);
      }
      if (clean.length >= 4) rings.push(clean);
    }
    if (rings.length > 0) polygons.push(rings);
  }
  return { polygons, invalid };
}

function flattenRings(polygons) {
  const rings = [];
  for (const polygon of polygons || []) {
    for (const ring of polygon) rings.push(ring);
  }
  return rings;
}

/** 将环的经度展开为连续值，跨 180° 经线的环会得到 >180 或 <-180 的经度。 */
function unwrapRing(ring, referenceLon) {
  if (!ring || ring.length === 0) return [];
  const out = [];
  let prevLon = isFiniteNumber(referenceLon) ? referenceLon : ring[0][0];
  let first = true;
  for (const [lon, lat] of ring) {
    let x = lon;
    if (!first) {
      while (x - prevLon > 180) x -= 360;
      while (x - prevLon < -180) x += 360;
    }
    first = false;
    out.push([x, lat]);
    prevLon = x;
  }
  return out;
}

/** 对每个多边形独立展开经度；孔洞跟随外环参考经度。 */
function unwrapPolygons(polygons) {
  const out = [];
  for (const polygon of polygons || []) {
    const rings = [];
    let reference = null;
    for (let i = 0; i < polygon.length; i += 1) {
      const ring = unwrapRing(polygon[i], i === 0 ? null : reference);
      if (i === 0 && ring.length > 0) reference = ring[0][0];
      rings.push(ring);
    }
    if (rings.length > 0) out.push(rings);
  }
  return out;
}

function bboxOfRings(rings) {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const ring of rings) {
    for (const [lon, lat] of ring) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }
  return [minLon, minLat, maxLon, maxLat];
}

function ringSignedArea(ring) {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return area / 2;
}

/** 奇偶规则点在多边形内判定：外环与孔洞统一计数，天然支持孔洞与多部件。 */
function pointInRings(lon, lat, rings) {
  let inside = false;
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
      const xi = ring[i][0];
      const yi = ring[i][1];
      const xj = ring[j][0];
      const yj = ring[j][1];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

function ringCentroid(ring) {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const x0 = ring[j][0];
    const y0 = ring[j][1];
    const x1 = ring[i][0];
    const y1 = ring[i][1];
    const cross = x0 * y1 - x1 * y0;
    area += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(area) < 1e-12) {
    let sx = 0;
    let sy = 0;
    for (const [x, y] of ring) {
      sx += x;
      sy += y;
    }
    return [sx / ring.length, sy / ring.length];
  }
  return [cx / (3 * area), cy / (3 * area)];
}

/** 在给定纬度上找环内部的水平区间中点（扫描线法）。 */
function scanlineInteriorPoint(rings, y) {
  const xs = [];
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
      const x1 = ring[j][0];
      const y1 = ring[j][1];
      const x2 = ring[i][0];
      const y2 = ring[i][1];
      if ((y1 > y) !== (y2 > y)) {
        xs.push(x1 + ((x2 - x1) * (y - y1)) / (y2 - y1));
      }
    }
  }
  xs.sort((a, b) => a - b);
  let best = null;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const width = xs[i + 1] - xs[i];
    if (width > 0 && (!best || width > best.width)) {
      best = { width, x: (xs[i] + xs[i + 1]) / 2 };
    }
  }
  return best ? [best.x, y] : null;
}

/** 取一个一定落在多边形内的代表点：面积质心 → 包围盒中心 → 扫描线中点。 */
function representativePoint(polygons) {
  const rings = flattenRings(polygons);
  if (rings.length === 0) return null;
  let largest = rings[0];
  let largestArea = 0;
  for (const polygon of polygons) {
    const outer = polygon[0];
    const area = Math.abs(ringSignedArea(outer));
    if (area > largestArea) {
      largestArea = area;
      largest = outer;
    }
  }
  const candidates = [];
  const c = ringCentroid(largest);
  candidates.push(c);
  const bbox = bboxOfRings([largest]);
  candidates.push([(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2]);
  candidates.push(scanlineInteriorPoint(rings, c[1]));
  candidates.push(scanlineInteriorPoint(rings, (bbox[1] + bbox[3]) / 2));
  for (const point of candidates) {
    if (point && pointInRings(point[0], point[1], rings)) return point;
  }
  return c;
}

/** 点到环边界的近似米距（局部等距投影，适用于反查容差级别）。 */
function pointToRingDistanceMeters(lon, lat, ring) {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const mPerLon = (Math.PI / 180) * EARTH_RADIUS_M * cosLat;
  const mPerLat = (Math.PI / 180) * EARTH_RADIUS_M;
  let best = Infinity;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const ax = (ring[j][0] - lon) * mPerLon;
    const ay = (ring[j][1] - lat) * mPerLat;
    const bx = (ring[i][0] - lon) * mPerLon;
    const by = (ring[i][1] - lat) * mPerLat;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = ax + t * dx;
    const py = ay + t * dy;
    const d2 = px * px + py * py;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

function pointToRingsDistanceMeters(lon, lat, rings) {
  let best = Infinity;
  for (const ring of rings) {
    const d = pointToRingDistanceMeters(lon, lat, ring);
    if (d < best) best = d;
  }
  return best;
}

function segmentsProperlyIntersect(a, b, c, d) {
  const orient = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
}

/**
 * 检测环的自交（非相邻边相交）；对超长环按步长采样限制 O(n^2) 开销。
 * 返回相交对数（最多 limit）。
 */
function countSelfIntersections(ring, { limit = 5, maxSegments = 400 } = {}) {
  const pts = ring.slice();
  if (pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) pts.pop();
  }
  const n = pts.length;
  if (n < 4) return 0;
  const step = n > maxSegments ? Math.ceil(n / maxSegments) : 1;
  const idx = [];
  for (let i = 0; i < n; i += step) idx.push(i);
  if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
  const segs = [];
  for (let k = 0; k < idx.length - 1; k += 1) {
    segs.push([pts[idx[k]], pts[idx[k + 1]]]);
  }
  let hits = 0;
  for (let i = 0; i < segs.length; i += 1) {
    const [a, b] = segs[i];
    const minAx = Math.min(a[0], b[0]);
    const maxAx = Math.max(a[0], b[0]);
    const minAy = Math.min(a[1], b[1]);
    const maxAy = Math.max(a[1], b[1]);
    for (let j = i + 2; j < segs.length; j += 1) {
      if (i === 0 && j === segs.length - 1) continue;
      const [c, d] = segs[j];
      if (Math.max(c[0], d[0]) < minAx || Math.min(c[0], d[0]) > maxAx) continue;
      if (Math.max(c[1], d[1]) < minAy || Math.min(c[1], d[1]) > maxAy) continue;
      if (segmentsProperlyIntersect(a, b, c, d)) {
        hits += 1;
        if (hits >= limit) return hits;
      }
    }
  }
  return hits;
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

module.exports = {
  EARTH_RADIUS_M,
  isFiniteNumber,
  isValidLonLat,
  polygonsFromGeometry,
  flattenRings,
  unwrapRing,
  unwrapPolygons,
  bboxOfRings,
  ringSignedArea,
  pointInRings,
  ringCentroid,
  representativePoint,
  pointToRingDistanceMeters,
  pointToRingsDistanceMeters,
  countSelfIntersections,
  haversineMeters,
};
