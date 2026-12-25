(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./coords'));
  } else {
    root.FutoReverseGeocode = factory(root.FutoCoords);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (coords) {
  'use strict';

  const SCHEMA_MANIFEST = 'futogeo-reverse-manifest-v1';
  const SCHEMA_SHARD = 'futogeo-reverse-shard-v1';
  const ACCURACY = {
    EXACT: 'exact',
    BOUNDARY_SNAP: 'boundary_snap',
    COUNTRY_FALLBACK: 'country_fallback',
    NONE: 'none',
  };
  const ERROR_CODES = {
    INVALID_COORDINATES: 'INVALID_COORDINATES',
    FORBIDDEN_CRS: 'FORBIDDEN_CRS',
    UNSUPPORTED_CRS: 'UNSUPPORTED_CRS',
    INDEX_UNAVAILABLE: 'INDEX_UNAVAILABLE',
  };
  const DEFAULT_SNAP_METERS = 1500;
  const DEFAULT_COUNTRY_FALLBACK_METERS = 10000;
  const DEFAULT_CACHE_DIGITS = 4;
  const EARTH_RADIUS_M = 6371000;
  const FORBIDDEN_CRS_RE = /bd[-_\s]?09|baidu/i;

  /* ---------------------------- 基础校验与坐标 ---------------------------- */

  function validateLatLon(lat, lon) {
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return { ok: false, code: ERROR_CODES.INVALID_COORDINATES, message: '经纬度必须为有限数值' };
    }
    if (lat < -90 || lat > 90) {
      return { ok: false, code: ERROR_CODES.INVALID_COORDINATES, message: `纬度超出范围 [-90, 90]: ${lat}` };
    }
    if (lon < -180 || lon > 180) {
      return { ok: false, code: ERROR_CODES.INVALID_COORDINATES, message: `经度超出范围 [-180, 180]: ${lon}` };
    }
    return { ok: true };
  }

  /** 仅接受 WGS-84 输入；GCJ-02 必须在调用前显式声明并转换；BD-09 一律拒绝。 */
  function normalizeInputCrs(lat, lon, crs) {
    const raw = String(crs || 'wgs84').trim().toLowerCase();
    if (FORBIDDEN_CRS_RE.test(raw)) {
      return { ok: false, code: ERROR_CODES.FORBIDDEN_CRS, message: '禁止使用 BD-09（bd09/baidu）坐标，请先转换为 WGS-84' };
    }
    if (raw === 'wgs84' || raw === 'wgs-84' || raw === 'wgs84/epsg:4326' || raw === 'epsg:4326') {
      return { ok: true, lat, lon, crs: 'wgs84', convertedFrom: null };
    }
    if (raw === 'gcj02' || raw === 'gcj-02') {
      if (!coords || typeof coords.gcj02ToWgs84 !== 'function') {
        return { ok: false, code: ERROR_CODES.UNSUPPORTED_CRS, message: '缺少 GCJ-02 → WGS-84 转换实现' };
      }
      const [wLat, wLon] = coords.gcj02ToWgs84(lat, lon);
      return { ok: true, lat: wLat, lon: wLon, crs: 'wgs84', convertedFrom: 'gcj02' };
    }
    return { ok: false, code: ERROR_CODES.UNSUPPORTED_CRS, message: `不支持的坐标系: ${crs}` };
  }

  function quantizeKey(lat, lon, lang = 'zh', digits = DEFAULT_CACHE_DIGITS) {
    return `${Number(lat).toFixed(digits)},${Number(lon).toFixed(digits)}|${lang}`;
  }

  /* ---------------------------- 分片解码与索引 ---------------------------- */

  function decodeRing(encoded, scale) {
    const n = encoded.length;
    const out = new Float64Array(n);
    let x = encoded[0];
    let y = encoded[1];
    out[0] = x / scale;
    out[1] = y / scale;
    for (let i = 2; i < n; i += 2) {
      x += encoded[i];
      y += encoded[i + 1];
      out[i] = x / scale;
      out[i + 1] = y / scale;
    }
    return out;
  }

  function planarRingArea(ring) {
    let area = 0;
    const n = ring.length;
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
      area += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
    }
    return area / 2;
  }

  function planarArea(rings) {
    let area = 0;
    for (const ring of rings) area += Math.abs(planarRingArea(ring));
    return area;
  }

  function decodeShard(raw) {
    const grid = raw.grid || {};
    const cell = Number(grid.cell) || 0.25;
    const cols = Number(grid.cols) || Math.round(360 / cell);
    const rows = Number(grid.rows) || Math.round(180 / cell);
    const scale = Number(raw.coordScale) || 10000;
    const features = (raw.features || []).map((f) => {
      const rings = (f.rings || []).map((r) => decodeRing(r, scale));
      return {
        id: f.id || `${raw.country}-${f.code}`,
        code: String(f.code),
        parent: f.parent === null || f.parent === undefined ? null : String(f.parent),
        names: f.names || {},
        bbox: f.bbox,
        rings,
        area: planarArea(rings),
      };
    });
    const cells = new Map();
    for (const [key, list] of Object.entries(grid.cells || {})) cells.set(key, list);
    let bbox = null;
    for (const feature of features) {
      const b = feature.bbox;
      if (!Array.isArray(b) || b.length !== 4) continue;
      if (!bbox) bbox = b.slice();
      else {
        if (b[0] < bbox[0]) bbox[0] = b[0];
        if (b[1] < bbox[1]) bbox[1] = b[1];
        if (b[2] > bbox[2]) bbox[2] = b[2];
        if (b[3] > bbox[3]) bbox[3] = b[3];
      }
    }
    return { country: raw.country, level: raw.level, cell, cols, rows, features, cells, bbox };
  }

  function buildReverseIndex({ manifest = null, countries = null, admin1 = null, shards = {} } = {}) {
    const detail = new Map();
    const detailList = [];
    const countryNames = new Map();
    for (const [cc, entry] of Object.entries((manifest && manifest.countries) || {})) {
      if (entry && entry.name) countryNames.set(cc, entry.name);
    }
    for (const [cc, levels] of Object.entries(shards || {})) {
      const entry = {};
      for (const lv of ['admin1', 'admin2', 'admin3']) {
        if (levels && levels[lv]) entry[lv] = decodeShard(levels[lv]);
      }
      if (Object.keys(entry).length > 0) {
        detail.set(cc, entry);
        if (entry.admin1 && entry.admin1.bbox) detailList.push({ cc, admin1: entry.admin1, bbox: entry.admin1.bbox });
      }
    }
    return {
      manifest,
      countries: countries ? decodeShard(countries) : null,
      admin1: admin1 ? decodeShard(admin1) : null,
      detail,
      detailList,
      countryNames,
    };
  }

  /* ---------------------------- 几何判定 ---------------------------- */

  function bboxContains(bbox, lon, lat) {
    return lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
  }

  /** 奇偶规则：同一要素所有环（外环 + 孔洞）统一计数。环为扁平 [lon,lat,...]，隐式闭合。 */
  function pointInFlatRings(lon, lat, rings) {
    let inside = false;
    for (const ring of rings) {
      const n = ring.length;
      for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
        const xi = ring[i];
        const yi = ring[i + 1];
        const xj = ring[j];
        const yj = ring[j + 1];
        if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
    }
    return inside;
  }

  function pointToFlatRingDistanceMeters(lon, lat, ring) {
    const cosLat = Math.cos((lat * Math.PI) / 180);
    const mPerLon = (Math.PI / 180) * EARTH_RADIUS_M * cosLat;
    const mPerLat = (Math.PI / 180) * EARTH_RADIUS_M;
    let best = Infinity;
    const n = ring.length;
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
      const ax = (ring[j] - lon) * mPerLon;
      const ay = (ring[j + 1] - lat) * mPerLat;
      const bx = (ring[i] - lon) * mPerLon;
      const by = (ring[i + 1] - lat) * mPerLat;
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

  function pointToFeatureDistanceMeters(feature, lon, lat) {
    let best = Infinity;
    for (const ring of feature.rings) {
      const d = pointToFlatRingDistanceMeters(lon, lat, ring);
      if (d < best) best = d;
    }
    return best;
  }

  /** 经度候选：跨 180° 经线展开后的要素（bbox 超出 ±180）需要测试 lon±360。 */
  function lonCandidates(feature, lon) {
    const list = [lon];
    if (feature.bbox[2] > 180 && lon < 0) list.push(lon + 360);
    if (feature.bbox[0] < -180 && lon > 0) list.push(lon - 360);
    return list;
  }

  function featureContains(feature, lon, lat) {
    for (const x of lonCandidates(feature, lon)) {
      if (bboxContains(feature.bbox, x, lat) && pointInFlatRings(x, lat, feature.rings)) return true;
    }
    return false;
  }

  function featureDistance(feature, lon, lat) {
    let best = Infinity;
    for (const x of lonCandidates(feature, lon)) {
      const d = pointToFeatureDistanceMeters(feature, x, lat);
      if (d < best) best = d;
    }
    return best;
  }

  function parentMatches(feature, expectedParent) {
    if (expectedParent === null || expectedParent === undefined) return true;
    return feature.parent === null || feature.parent === expectedParent;
  }

  function cellRange(shard, lon, lat) {
    const ix = Math.floor((lon + 180) / shard.cell);
    const iy = Math.floor((lat + 90) / shard.cell);
    if (ix < 0 || ix >= shard.cols || iy < 0 || iy >= shard.rows) return null;
    return [ix, iy];
  }

  function bucketCandidates(shard, lon, lat) {
    const pos = cellRange(shard, lon, lat);
    if (!pos) return [];
    return shard.cells.get(`${pos[0]},${pos[1]}`) || [];
  }

  /** 精确命中：返回包含该点的最小面积要素；无命中返回 null。 */
  function findContaining(shard, lon, lat, expectedParent = null) {
    if (!shard) return null;
    let best = null;
    for (const idx of bucketCandidates(shard, lon, lat)) {
      const feature = shard.features[idx];
      if (!parentMatches(feature, expectedParent)) continue;
      if (!featureContains(feature, lon, lat)) continue;
      if (!best || feature.area < best.area) best = feature;
    }
    return best;
  }

  /** 边界兜底：在 maxMeters 内找最近的、同父级（或父级为空）的要素。 */
  function findNearest(shard, lon, lat, maxMeters, expectedParent = null) {
    if (!shard || !(maxMeters > 0)) return null;
    const dLat = maxMeters / 111320;
    const cosLat = Math.max(0.05, Math.cos((lat * Math.PI) / 180));
    const dLon = maxMeters / (111320 * cosLat);
    const ix0 = Math.max(0, Math.floor((lon - dLon + 180) / shard.cell));
    const ix1 = Math.min(shard.cols - 1, Math.floor((lon + dLon + 180) / shard.cell));
    const iy0 = Math.max(0, Math.floor((lat - dLat + 90) / shard.cell));
    const iy1 = Math.min(shard.rows - 1, Math.floor((lat + dLat + 90) / shard.cell));
    if ((ix1 - ix0 + 1) * (iy1 - iy0 + 1) > 4096) return null;
    const seen = new Set();
    let best = null;
    for (let ix = ix0; ix <= ix1; ix += 1) {
      for (let iy = iy0; iy <= iy1; iy += 1) {
        const bucket = shard.cells.get(`${ix},${iy}`);
        if (!bucket) continue;
        for (const idx of bucket) {
          if (seen.has(idx)) continue;
          seen.add(idx);
          const feature = shard.features[idx];
          if (!parentMatches(feature, expectedParent)) continue;
          const bbox = feature.bbox;
          const nearBbox =
            lon >= bbox[0] - dLon - 360 && lon <= bbox[2] + dLon + 360 && lat >= bbox[1] - dLat && lat <= bbox[3] + dLat;
          if (!nearBbox) continue;
          const distance = featureDistance(feature, lon, lat);
          if (distance <= maxMeters && (!best || distance < best.distance)) {
            best = { feature, distance };
          }
        }
      }
    }
    return best;
  }

  /* ---------------------------- 名称与结果 ---------------------------- */

  const LANG_FALLBACK_CHAINS = {
    zh: ['zh', 'en', 'local', 'ja', 'ko'],
    en: ['en', 'local', 'zh', 'ja', 'ko'],
    ja: ['ja', 'en', 'local', 'zh', 'ko'],
  };

  function pickName(names, lang, { countryCode = null } = {}) {
    if (!names) return '';
    let chain;
    if (lang === 'ja' && countryCode === 'CN') {
      chain = ['ja', 'zh', 'en', 'local', 'ko'];
    } else if (lang === 'zh' && countryCode === 'JP') {
      chain = ['zh', 'ja', 'local', 'en', 'ko'];
    } else {
      chain = LANG_FALLBACK_CHAINS[lang] || LANG_FALLBACK_CHAINS.zh;
    }
    const seen = new Set();
    for (const key of chain) {
      if (seen.has(key)) continue;
      seen.add(key);
      const value = names[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    for (const value of Object.values(names)) {
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  }

  function levelResult(feature, lang, countryCode = null) {
    if (!feature) return null;
    return {
      id: feature.id,
      code: feature.code,
      name: pickName(feature.names, lang, { countryCode }),
      names: feature.names,
    };
  }

  function failure(code, message) {
    return {
      ok: false,
      accuracy: ACCURACY.NONE,
      error: { code, message },
      lat: null,
      lon: null,
      lang: null,
      convertedFrom: null,
      distanceMeters: 0,
      country: null,
      admin1: null,
      admin2: null,
      admin3: null,
      display: '',
      source: 'offline',
    };
  }

  /* ---------------------------- 反查主流程 ---------------------------- */

  /**
   * 离线反查行政区。
   * @param {object} index buildReverseIndex 生成的索引
   * @param {number} lat WGS-84 纬度（crs='gcj02' 时为 GCJ-02，函数内显式转换）
   * @param {number} lon WGS-84 经度
   * @param {object} [options]
   * @param {'zh'|'en'|'ja'} [options.lang='zh'] 输出语言偏好，缺失时按 zh/en/local 回退
   * @param {'wgs84'|'gcj02'} [options.crs='wgs84'] 输入坐标系；bd09/baidu 一律拒绝
   * @param {number} [options.snapMeters=1500] 边界/缝隙兜底容差（米）
   * @param {number} [options.countryFallbackMeters=10000] 沿海/国界外兜底容差（米）
   * @param {number} [options.cacheDigits=4] 量化缓存键小数位
   */
  function reverseGeocode(index, lat, lon, options = {}) {
    const lang = options.lang === 'en' || options.lang === 'ja' ? options.lang : 'zh';
    const snapMeters = Number.isFinite(options.snapMeters) ? options.snapMeters : DEFAULT_SNAP_METERS;
    const countryFallbackMeters = Number.isFinite(options.countryFallbackMeters)
      ? options.countryFallbackMeters
      : DEFAULT_COUNTRY_FALLBACK_METERS;
    const cacheDigits = Number.isFinite(options.cacheDigits) ? options.cacheDigits : DEFAULT_CACHE_DIGITS;

    const valid = validateLatLon(lat, lon);
    if (!valid.ok) return failure(valid.code, valid.message);

    const crsRes = normalizeInputCrs(lat, lon, options.crs);
    if (!crsRes.ok) return failure(crsRes.code, crsRes.message);
    const qLat = crsRes.lat;
    const qLon = crsRes.lon;

    if (!index || !index.countries) {
      return failure(ERROR_CODES.INDEX_UNAVAILABLE, '反查索引未加载国家层数据');
    }

    const base = {
      ok: true,
      accuracy: ACCURACY.EXACT,
      lat: qLat,
      lon: qLon,
      input: { lat, lon, crs: crsRes.convertedFrom ? 'gcj02' : 'wgs84' },
      lang,
      convertedFrom: crsRes.convertedFrom,
      distanceMeters: 0,
      cacheKey: quantizeKey(qLat, qLon, lang, cacheDigits),
      source: 'offline',
    };

    let accuracy = ACCURACY.EXACT;
    let distanceMeters = 0;
    let snappedLevel = null;
    let admin1 = null;
    let admin2 = null;
    let admin3 = null;
    let country = null;
    let detail = null;

    // 1) 优先用高精度分片的一级行政区定位国家（可正确识别飞地，如被瑞士包围的德国 Büsingen）
    let detailHit = null;
    for (const item of index.detailList || []) {
      const bb = item.bbox;
      if (qLon < bb[0] || qLon > bb[2] || qLat < bb[1] || qLat > bb[3]) continue;
      const hit = findContaining(item.admin1, qLon, qLat, null);
      if (hit && (!detailHit || hit.area < detailHit.feature.area)) detailHit = { feature: hit, cc: item.cc };
    }

    // 国中国/微型国家（摩纳哥、圣马力诺等）：若国家层存在面积远小于命中一级行政区的国家，优先该国家
    if (detailHit) {
      const small = findContaining(index.countries, qLon, qLat, null);
      if (
        small &&
        small.code !== detailHit.cc &&
        detailHit.feature.area > 0 &&
        small.area < detailHit.feature.area * 0.1
      ) {
        detailHit = null;
      }
    }

    if (detailHit) {
      const cc = detailHit.cc;
      const names = (index.countryNames && index.countryNames.get(cc)) || { en: cc, zh: cc };
      country = { id: `GLOBAL-${cc}`, code: cc, parent: null, names, area: 0 };
      admin1 = detailHit.feature;
      detail = index.detail.get(cc) || null;
    } else {
      country = findContaining(index.countries, qLon, qLat, null);
      if (!country) {
        const nearCountry = findNearest(index.countries, qLon, qLat, countryFallbackMeters, null);
        if (!nearCountry) {
          return {
            ...base,
            accuracy: ACCURACY.NONE,
            country: null,
            admin1: null,
            admin2: null,
            admin3: null,
            display: '',
          };
        }
        const fallbackCountry = levelResult(nearCountry.feature, lang);
        return {
          ...base,
          accuracy: ACCURACY.COUNTRY_FALLBACK,
          distanceMeters: Math.round(nearCountry.distance),
          country: fallbackCountry,
          admin1: null,
          admin2: null,
          admin3: null,
          display: fallbackCountry.name,
        };
      }
      detail = index.detail.get(country.code) || null;
    }

    if (!admin1) {
      if (detail && detail.admin1) {
        const exact = findContaining(detail.admin1, qLon, qLat, country.code);
        if (exact) {
          admin1 = exact;
        } else {
          const snap = findNearest(detail.admin1, qLon, qLat, snapMeters, country.code);
          if (snap) {
            admin1 = snap.feature;
            accuracy = ACCURACY.BOUNDARY_SNAP;
            distanceMeters = snap.distance;
            snappedLevel = 'admin1';
          }
        }
      } else if (index.admin1) {
        const exact = findContaining(index.admin1, qLon, qLat, country.code);
        if (exact) {
          admin1 = exact;
        } else {
          const snap = findNearest(index.admin1, qLon, qLat, snapMeters, country.code);
          if (snap) {
            admin1 = snap.feature;
            accuracy = ACCURACY.BOUNDARY_SNAP;
            distanceMeters = snap.distance;
            snappedLevel = 'admin1';
          }
        }
      }
    }

    // 无一级行政区的国家（如仅设 LAU 的城邦/微型国家）允许直接以国家代码作为子级 parent
    const admin2Parent = admin1 ? admin1.code : detail && !detail.admin1 ? country.code : null;
    if (admin2Parent && accuracy === ACCURACY.EXACT && detail && detail.admin2) {
      const exact = findContaining(detail.admin2, qLon, qLat, admin2Parent);
      if (exact) {
        admin2 = exact;
      } else {
        const snap = findNearest(detail.admin2, qLon, qLat, snapMeters, admin2Parent);
        if (snap) {
          admin2 = snap.feature;
          accuracy = ACCURACY.BOUNDARY_SNAP;
          distanceMeters = snap.distance;
          snappedLevel = 'admin2';
        }
      }
    }

    const admin3Parent = admin2 ? admin2.code : admin1 ? admin1.code : detail && !detail.admin1 ? country.code : null;
    if (admin3Parent && accuracy === ACCURACY.EXACT && detail && detail.admin3) {
      const exact = findContaining(detail.admin3, qLon, qLat, admin3Parent);
      if (exact) {
        admin3 = exact;
      } else {
        const snap = findNearest(detail.admin3, qLon, qLat, snapMeters, admin3Parent);
        if (snap) {
          admin3 = snap.feature;
          accuracy = ACCURACY.BOUNDARY_SNAP;
          distanceMeters = snap.distance;
          snappedLevel = 'admin3';
        }
      }
    }

    const cc = country ? country.code : null;
    const levels = {
      country: levelResult(country, lang, cc),
      admin1: levelResult(admin1, lang, cc),
      admin2: levelResult(admin2, lang, cc),
      admin3: levelResult(admin3, lang, cc),
    };
    // 相邻层级同名时去重（如 卢森堡 · Luxembourg · Luxembourg → 卢森堡 · Luxembourg）
    const parts = [];
    for (const item of [levels.country, levels.admin1, levels.admin2, levels.admin3]) {
      if (!item || !item.name) continue;
      if (parts.length > 0 && parts[parts.length - 1] === item.name) continue;
      parts.push(item.name);
    }

    return {
      ...base,
      accuracy,
      distanceMeters: Math.round(distanceMeters),
      snappedLevel,
      country: levels.country,
      admin1: levels.admin1,
      admin2: levels.admin2,
      admin3: levels.admin3,
      display: parts.join(' · '),
    };
  }

  return {
    SCHEMA_MANIFEST,
    SCHEMA_SHARD,
    ACCURACY,
    ERROR_CODES,
    DEFAULT_SNAP_METERS,
    DEFAULT_COUNTRY_FALLBACK_METERS,
    DEFAULT_CACHE_DIGITS,
    validateLatLon,
    normalizeInputCrs,
    quantizeKey,
    decodeRing,
    decodeShard,
    buildReverseIndex,
    pointInFlatRings,
    pointToFlatRingDistanceMeters,
    featureContains,
    featureDistance,
    pickName,
    findContaining,
    findNearest,
    reverseGeocode,
  };
});
