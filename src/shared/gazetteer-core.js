(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const coords = require('./coords');
    module.exports = factory(coords);
  } else {
    root.FutoGazetteer = factory(root.FutoCoords);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (coords) {
  'use strict';

  const GAZETTEER_APPROX_MIN_SCORE = 0.8;
  const GAZETTEER_TYPE_PRIORITY = { landmark: 4, city: 3, admin1: 2, country: 1 };

  function katakanaToHiragana(str) {
    return str.replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  }

  function normalizeGazetteerBase(str) {
    if (typeof str !== 'string') return '';
    return katakanaToHiragana(str.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' '));
  }

  function normalizeGazetteerCompact(str) {
    const base = normalizeGazetteerBase(str);
    if (!base) return '';
    return base
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[\s\-''’‘.,·•_/()（）]+/g, '');
  }

  function levenshteinDistance(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j += 1) prev[j] = j;
    for (let i = 1; i <= m; i += 1) {
      curr[0] = i;
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= n; j += 1) {
        const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
    }
    return prev[n];
  }

  function buildGazetteerIndex(raw) {
    const rawEntries = Array.isArray(raw?.entries) ? raw.entries : [];
    const exactMap = new Map();
    const entries = [];

    const addExactKey = (key, record, matchRank) => {
      if (!key) return;
      let bucket = exactMap.get(key);
      if (!bucket) {
        bucket = [];
        exactMap.set(key, bucket);
      }
      bucket.push({ record, matchRank });
    };

    for (const item of rawEntries) {
      if (!item || typeof item !== 'object') continue;
      const crs = String(item.crs || 'wgs84').toLowerCase();
      if (crs !== 'wgs84' && crs !== 'gcj02') continue;
      const rawLat = Number(item.lat);
      const rawLon = Number(item.lon);
      if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) continue;
      if (rawLat < -90 || rawLat > 90 || rawLon < -180 || rawLon > 180) continue;
      if (rawLat === 0 && rawLon === 0) continue;

      let latitude = rawLat;
      let longitude = rawLon;
      if (crs === 'gcj02' && coords?.gcj02ToWgs84) {
        [latitude, longitude] = coords.gcj02ToWgs84(rawLat, rawLon);
      }

      const name = String(item.name || '').trim();
      if (!name) continue;
      const fullName = typeof item.fullName === 'string' ? item.fullName.trim() : '';
      const aliases = Array.isArray(item.aliases)
        ? item.aliases.filter((a) => typeof a === 'string' && a.trim())
        : [];

      const detailParts = [];
      if (item.admin1 && item.admin1 !== name) detailParts.push(String(item.admin1));
      if (item.countryName && item.countryName !== name && item.countryName !== item.admin1) {
        detailParts.push(String(item.countryName));
      }

      const termsSet = new Set();
      const terms = [];
      const pushTerm = (rawText, rank) => {
        const base = normalizeGazetteerBase(rawText);
        const compact = normalizeGazetteerCompact(rawText);
        if (base && !termsSet.has(base)) {
          termsSet.add(base);
          terms.push({ base, compact, rank });
        }
        return { base, compact };
      };

      const nameNorm = pushTerm(name, 3);
      const fullNorm = fullName ? pushTerm(fullName, 2) : null;
      const aliasNorms = aliases.map((a) => pushTerm(a, 1));

      const record = {
        id: String(item.id || ''),
        name,
        detail: detailParts.join(' · '),
        latitude,
        longitude,
        typePriority: GAZETTEER_TYPE_PRIORITY[item.type] || 0,
        importance: Number(item.importance) || 0,
        population: Number(item.population) || 0,
        terms,
      };
      entries.push(record);

      addExactKey(nameNorm.base, record, 3);
      if (nameNorm.compact && nameNorm.compact !== nameNorm.base) addExactKey(nameNorm.compact, record, 3);
      if (fullNorm) {
        addExactKey(fullNorm.base, record, 2);
        if (fullNorm.compact && fullNorm.compact !== fullNorm.base) addExactKey(fullNorm.compact, record, 2);
      }
      for (const an of aliasNorms) {
        addExactKey(an.base, record, 1);
        if (an.compact && an.compact !== an.base) addExactKey(an.compact, record, 1);
      }
    }

    return { entries, exactMap };
  }

  function toSearchItem(record) {
    return {
      name: record.name.slice(0, 80),
      detail: record.detail.slice(0, 120),
      latitude: record.latitude,
      longitude: record.longitude,
      source: 'local',
    };
  }

  function searchGazetteerExact(index, query, { limit = 8 } = {}) {
    if (!index) return [];
    const qBase = normalizeGazetteerBase(query);
    const qCompact = normalizeGazetteerCompact(query);
    if (!qBase && !qCompact) return [];

    const matched = new Map();
    const collect = (key) => {
      if (!key) return;
      const bucket = index.exactMap.get(key);
      if (!bucket) return;
      for (const hit of bucket) {
        const prev = matched.get(hit.record.id);
        if (!prev || hit.matchRank > prev.matchRank) {
          matched.set(hit.record.id, hit);
        }
      }
    };
    collect(qBase);
    if (qCompact && qCompact !== qBase) collect(qCompact);

    return Array.from(matched.values())
      .sort((a, b) => {
        if (b.matchRank !== a.matchRank) return b.matchRank - a.matchRank;
        if (b.record.typePriority !== a.record.typePriority) return b.record.typePriority - a.record.typePriority;
        if (b.record.importance !== a.record.importance) return b.record.importance - a.record.importance;
        if (b.record.population !== a.record.population) return b.record.population - a.record.population;
        return a.record.name.length - b.record.name.length;
      })
      .slice(0, limit)
      .map((hit) => toSearchItem(hit.record));
  }

  function computeTermSimilarity(qBase, qCompact, term) {
    const tBase = term.base;
    const tCompact = term.compact || tBase;
    if (!qBase || !tBase) return 0;
    if (qBase === tBase || (qCompact && qCompact === tCompact)) return 1.0;

    const cjkRe = /[\u3040-\u30ff\u3400-\u9fff]/;
    const isCjk = cjkRe.test(qCompact || qBase);
    const q = qCompact || qBase;
    const t = tCompact;
    const minLen = Math.min(q.length, t.length);
    const maxLen = Math.max(q.length, t.length);
    if (minLen < 2) return 0;

    let best = 0;

    if (t.startsWith(q) || q.startsWith(t)) {
      const ratio = minLen / maxLen;
      best = Math.max(best, 0.72 + 0.26 * ratio);
    } else if (t.includes(q) || q.includes(t)) {
      const ratio = minLen / maxLen;
      best = Math.max(best, 0.62 + 0.34 * ratio);
    }

    if (maxLen >= 4 && (!isCjk || minLen >= 4)) {
      if (Math.abs(q.length - t.length) <= Math.ceil(maxLen * 0.25)) {
        const dist = levenshteinDistance(q, t);
        const sim = 1 - dist / maxLen;
        if (sim > best) best = sim;
      }
    }

    return best;
  }

  function searchGazetteerApprox(index, query, { minScore = GAZETTEER_APPROX_MIN_SCORE, limit = 2 } = {}) {
    if (!index) return [];
    const qBase = normalizeGazetteerBase(query);
    const qCompact = normalizeGazetteerCompact(query);
    if (!qBase || (qCompact || qBase).length < 2) return [];

    const scored = [];
    for (const record of index.entries) {
      let bestScore = 0;
      for (const term of record.terms) {
        const s = computeTermSimilarity(qBase, qCompact, term);
        if (s > bestScore) {
          bestScore = s;
          if (bestScore >= 0.99) break;
        }
      }
      if (bestScore > minScore) {
        scored.push({ record, score: bestScore });
      }
    }

    scored.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.005) return b.score - a.score;
      if (b.record.importance !== a.record.importance) return b.record.importance - a.record.importance;
      if (b.record.population !== a.record.population) return b.record.population - a.record.population;
      return b.record.typePriority - a.record.typePriority;
    });

    return scored.slice(0, limit).map((item) => toSearchItem(item.record));
  }

  return {
    GAZETTEER_APPROX_MIN_SCORE,
    katakanaToHiragana,
    normalizeGazetteerBase,
    normalizeGazetteerCompact,
    levenshteinDistance,
    computeTermSimilarity,
    buildGazetteerIndex,
    searchGazetteerExact,
    searchGazetteerApprox,
  };
});
