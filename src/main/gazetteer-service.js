'use strict';

const fs = require('node:fs/promises');
const gazetteerCore = require('../shared/gazetteer-core');

/**
 * 异步加载并缓存离线地名索引（data/gazetteer.json），复用 src/shared/gazetteer-core.js 纯算法。
 */
function createGazetteerService(gazetteerFilePath) {
  let indexCache = null; // null = 未加载, false = 加载失败
  let loadPromise = null;

  async function ensureLoaded() {
    if (indexCache !== null) return indexCache || null;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      try {
        const text = await fs.readFile(gazetteerFilePath, 'utf8');
        const raw = JSON.parse(text);
        indexCache = gazetteerCore.buildGazetteerIndex(raw);
        return indexCache;
      } catch {
        indexCache = false;
        return null;
      } finally {
        loadPromise = null;
      }
    })();
    return loadPromise;
  }

  async function searchExact(query, options) {
    const index = await ensureLoaded();
    if (!index) return [];
    return gazetteerCore.searchGazetteerExact(index, query, options);
  }

  async function searchApprox(query, options) {
    const index = await ensureLoaded();
    if (!index) return [];
    return gazetteerCore.searchGazetteerApprox(index, query, options);
  }

  function warmUp() {
    setImmediate(() => {
      void ensureLoaded();
    });
  }

  return {
    APPROX_MIN_SCORE: gazetteerCore.GAZETTEER_APPROX_MIN_SCORE,
    ensureLoaded,
    searchExact,
    searchApprox,
    warmUp,
  };
}

module.exports = {
  createGazetteerService,
};
