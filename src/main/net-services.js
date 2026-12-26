'use strict';

const { net } = require('electron');
const { GEO_LOOKUP_TIMEOUT } = require('./constants');
const { toFiniteNumberOrNull } = require('./metadata');
const { version: APP_VERSION } = require('../../package.json');

const APP_USER_AGENT = `FutoGeo/${APP_VERSION || '1.0.0'} (+https://github.com/chillicez/FutoGeo)`;

function getAppUserAgent() {
  return APP_USER_AGENT;
}

const GEO_ENDPOINTS = [
  'https://ipwho.is/?fields=success,latitude,longitude,city,region,country',
  'https://ipapi.co/json/',
];

function createNetServices({ getSettings, getMainWindow }) {
  async function fetchJsonWithTimeout(url, timeoutMs = GEO_LOOKUP_TIMEOUT, { headers = {} } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await net.fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': APP_USER_AGENT,
          ...headers,
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchResponseWithTimeout(url, timeoutMs = 6000, { headers = {}, throwOnHttpError = true } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await net.fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'image/avif,image/webp,image/*,*/*;q=0.8', ...headers },
      });
      if (throwOnHttpError && !response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  function normalizeGeoResult(data) {
    if (!data || typeof data !== 'object' || data.success === false || data.error) return null;
    const latitude = Number(data.latitude);
    const longitude = Number(data.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null;
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
    return {
      latitude,
      longitude,
      city: String(data.city || '').slice(0, 80),
      region: String(data.region || '').slice(0, 80),
      country: String(data.country || data.country_name || '').slice(0, 80),
      source: 'ip',
    };
  }

  async function resolveIpLocation() {
    for (const endpoint of GEO_ENDPOINTS) {
      try {
        const data = await fetchJsonWithTimeout(endpoint);
        const location = normalizeGeoResult(data);
        if (location) return location;
      } catch {
        // 单个接口超时或被屏蔽时继续尝试下一个。
      }
    }
    return null;
  }

  async function resolveElevation(latitude, longitude) {
    const settings = getSettings();
    const elevationConfig = settings.mapServices?.elevation;
    if (elevationConfig && elevationConfig.auto === false) return null;
    const timeoutMs = Number(elevationConfig?.timeoutMs) || 3500;
    const preferred = elevationConfig?.source || 'auto';
    const lat = Number(latitude).toFixed(6);
    const lng = Number(longitude).toFixed(6);
    const openMeteo = {
      url: `https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lng}`,
      extract: (data) => (Array.isArray(data?.elevation) ? toFiniteNumberOrNull(data.elevation[0]) : null),
    };
    const openTopo = {
      url: `https://api.opentopodata.org/v1/srtm90m?locations=${lat},${lng}`,
      extract: (data) =>
        Array.isArray(data?.results) ? toFiniteNumberOrNull(data.results[0]?.elevation) : null,
    };
    const endpoints =
      preferred === 'open-meteo'
        ? [openMeteo]
        : preferred === 'opentopodata'
          ? [openTopo]
          : [openMeteo, openTopo];

    for (const endpoint of endpoints) {
      try {
        const data = await fetchJsonWithTimeout(endpoint.url, timeoutMs);
        const value = endpoint.extract(data);
        if (value !== null && value > -500 && value < 9000) {
          return value;
        }
      } catch {
        // 单个海拔接口不可达或超时时尝试下一个。
      }
    }
    return null;
  }

  async function executeMapSearch(engine, query) {
    const trimmed = String(query || '').trim();
    if (!trimmed) return { ok: false, error: '请输入搜索关键词', results: [] };
    const settings = getSettings();
    const mainWindow = getMainWindow();

    if (engine === 'tianditu') {
      const token = settings.mapServices?.tianditu?.token?.trim() || '';
      if (!token) {
        return { ok: false, missingToken: true, error: '请先在「设置 → 地图服务」中填写天地图 Token', results: [] };
      }
      const postStr = JSON.stringify({
        keyWord: trimmed,
        queryType: '1',
        start: '0',
        count: '6',
        level: '12',
        mapBound: '-180,-90,180,90',
      });
      const url = `https://api.tianditu.gov.cn/v2/search?postStr=${encodeURIComponent(postStr)}&type=query&tk=${encodeURIComponent(token)}`;
      const ua =
        (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getUserAgent() : '') ||
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
      const response = await fetchResponseWithTimeout(url, 8000, {
        headers: { 'User-Agent': ua, Accept: 'application/json' },
        throwOnHttpError: false,
      });
      const text = await response.text();
      if (!response.ok) {
        try {
          const parsed = JSON.parse(text);
          return { ok: false, error: `天地图搜索失败（HTTP ${response.status}）：${parsed.resolve || parsed.msg || text.slice(0, 100)}`, results: [] };
        } catch {
          return { ok: false, error: `天地图搜索失败（HTTP ${response.status}）`, results: [] };
        }
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        return { ok: false, error: '天地图返回格式无效', results: [] };
      }
      const results = [];
      const parseLonLat = (str) => {
        if (typeof str !== 'string') return null;
        const parts = str.split(/[\s,]+/).map(Number);
        if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
        const lng = parts[0];
        const lat = parts[1];
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
        return { latitude: lat, longitude: lng };
      };
      if (Array.isArray(data?.pois)) {
        for (const poi of data.pois) {
          const coords = parseLonLat(poi?.lonlat);
          if (!coords) continue;
          results.push({
            name: String(poi.name || trimmed).slice(0, 80),
            detail: String(poi.address || poi.city || '').slice(0, 120),
            latitude: coords.latitude,
            longitude: coords.longitude,
          });
        }
      }
      if (results.length === 0 && data?.area?.lonlat) {
        const coords = parseLonLat(data.area.lonlat);
        if (coords) {
          results.push({
            name: String(data.area.name || trimmed).slice(0, 80),
            detail: '行政区',
            latitude: coords.latitude,
            longitude: coords.longitude,
          });
        }
      }
      if (results.length === 0) {
        return { ok: true, results: [], message: '未找到匹配地点' };
      }
      return { ok: true, results: results.slice(0, 6) };
    }

    // 默认：OpenStreetMap Nominatim（WGS-84）
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=6&accept-language=zh-CN,en&q=${encodeURIComponent(trimmed)}`;
    const response = await fetchResponseWithTimeout(url, 8000, {
      headers: {
        'User-Agent': APP_USER_AGENT,
        Accept: 'application/json',
      },
      throwOnHttpError: false,
    });
    if (!response.ok) {
      return { ok: false, error: `Nominatim 搜索失败（HTTP ${response.status}）`, results: [] };
    }
    const list = await response.json();
    if (!Array.isArray(list)) return { ok: false, error: 'Nominatim 返回格式无效', results: [] };
    const results = list
      .map((item) => {
        const lat = Number(item?.lat);
        const lng = Number(item?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        const display = String(item.display_name || '');
        const parts = display.split(',').map((s) => s.trim()).filter(Boolean);
        return {
          name: (parts[0] || item.name || trimmed).slice(0, 80),
          detail: parts.slice(1, 4).join('，').slice(0, 120),
          latitude: lat,
          longitude: lng,
        };
      })
      .filter(Boolean);
    return { ok: true, results, message: results.length === 0 ? '未找到匹配地点' : '' };
  }

  return {
    fetchJsonWithTimeout,
    fetchResponseWithTimeout,
    resolveIpLocation,
    resolveElevation,
    executeMapSearch,
  };
}

module.exports = {
  createNetServices,
};
