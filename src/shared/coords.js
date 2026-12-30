(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FutoCoords = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const GCJ_A = 6378245.0;
  const GCJ_EE = 0.00669342162296594323;
  const EARTH_RADIUS_M = 6_371_000;

  /**
   * 中国大陆轮廓（经度, 纬度），用于判断是否应用 GCJ-02 偏移及国内外底图切换，
   * 覆盖新疆阿勒泰/喀纳斯、帕米尔、东北及西藏等边境地区。
   */
  const CHINA_OUTLINE = [
    // 西部与西北（喀什 / 帕米尔 → 伊犁 / 塔城 → 阿勒泰 / 喀纳斯 / 禾木）
    [73.4, 39.5], [74.5, 40.3], [76.5, 41.0], [78.8, 41.8], [80.0, 42.8], [80.0, 44.5],
    [82.0, 45.2], [83.0, 46.8], [85.0, 47.0], [85.8, 48.1], [86.7, 49.0], [87.6, 49.3],
    [88.6, 48.9], [90.2, 47.8], [91.1, 46.6], [91.6, 45.1], [93.5, 44.0], [96.0, 42.6],
    [99.5, 42.8], [102.0, 42.3], [105.0, 41.9], [108.5, 42.4], [111.5, 44.5], [114.5, 45.5],
    [115.6, 47.5], [116.8, 49.9], [119.5, 50.6], [120.8, 52.5], [122.4, 53.6], [125.0, 53.4],
    // 东北（漠河 → 黑河 → 抚远 → 延边 → 丹东）
    [127.8, 50.0], [130.5, 48.6], [134.8, 48.4], [134.8, 46.8], [133.2, 45.0], [131.2, 43.0],
    [130.5, 42.4], [128.1, 41.4], [124.5, 40.0],
    // 东部沿海
    [122.0, 39.5], [121.5, 38.5], [122.7, 37.3], [120.5, 35.8], [119.2, 34.4], [121.8, 31.6],
    [122.4, 30.2], [121.5, 28.0], [119.8, 25.5], [117.2, 23.5], [113.8, 22.1], [110.2, 21.2],
    [108.0, 21.4],
    // 西南（广西 / 云南 / 西藏 / 阿里 / 帕米尔南端）
    [106.5, 22.3], [104.2, 22.6], [101.6, 21.1], [99.6, 22.1], [97.5, 24.0], [98.5, 26.2],
    [97.6, 28.2], [95.0, 28.0], [92.0, 27.5], [89.0, 27.3], [86.9, 27.9], [85.0, 28.3],
    [82.5, 29.5], [80.8, 30.3], [79.0, 31.8], [78.4, 32.8], [77.0, 35.2], [75.8, 36.2],
    [74.7, 37.0], [73.8, 38.2], [73.4, 39.5],
  ];

  function isPointInPolygon(lat, lng, polygon) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
      const xi = polygon[i][0];
      const yi = polygon[i][1];
      const xj = polygon[j][0];
      const yj = polygon[j][1];
      const intersects = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function isOutOfChina(lat, lng) {
    if (lng < 73 || lng > 135.5 || lat < 18 || lat > 54) return true;
    // 海南岛
    if (lat >= 18 && lat <= 20.2 && lng >= 108.5 && lng <= 111.5) return false;
    // 台湾岛
    if (lat >= 21.5 && lat <= 25.5 && lng >= 119.5 && lng <= 122.5) return false;
    return !isPointInPolygon(lat, lng, CHINA_OUTLINE);
  }

  function transformLat(x, y) {
    let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
    ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
    return ret;
  }

  function transformLng(x, y) {
    let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
    ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
    return ret;
  }

  /** WGS-84 → GCJ-02（国内底图显示用；ignoreBoundary=true 时对境外坐标同样按公式换算）。 */
  function wgs84ToGcj02(lat, lng, { ignoreBoundary = false } = {}) {
    if (!ignoreBoundary && isOutOfChina(lat, lng)) return [lat, lng];
    let dLat = transformLat(lng - 105.0, lat - 35.0);
    let dLng = transformLng(lng - 105.0, lat - 35.0);
    const radLat = (lat / 180.0) * Math.PI;
    let magic = Math.sin(radLat);
    magic = 1 - GCJ_EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    const cosLat = Math.max(1e-6, Math.abs(Math.cos(radLat)));
    dLat = (dLat * 180.0) / (((GCJ_A * (1 - GCJ_EE)) / (magic * sqrtMagic)) * Math.PI);
    dLng = (dLng * 180.0) / ((GCJ_A / sqrtMagic) * cosLat * Math.PI);
    return [
      Math.max(-90, Math.min(90, lat + dLat)),
      Math.max(-180, Math.min(180, lng + dLng)),
    ];
  }

  /** GCJ-02 → WGS-84（迭代逼近，精确还原至毫米级；ignoreBoundary=true 时允许强制换算境外坐标）。 */
  function gcj02ToWgs84(lat, lng, { ignoreBoundary = false } = {}) {
    if (!ignoreBoundary && isOutOfChina(lat, lng)) return [lat, lng];
    let wgsLat = lat;
    let wgsLng = lng;
    for (let i = 0; i < 4; i += 1) {
      const [gLat, gLng] = wgs84ToGcj02(wgsLat, wgsLng, { ignoreBoundary });
      wgsLat += lat - gLat;
      wgsLng += lng - gLng;
    }
    return [
      Math.max(-90, Math.min(90, wgsLat)),
      Math.max(-180, Math.min(180, wgsLng)),
    ];
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const toRad = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRad;
    const dLon = (lon2 - lon1) * toRad;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
    return EARTH_RADIUS_M * c;
  }

  function interpolateLon(lon1, lon2, ratio) {
    let delta = lon2 - lon1;
    if (delta > 180) delta -= 360;
    else if (delta < -180) delta += 360;
    let lon = lon1 + delta * ratio;
    if (lon > 180) lon -= 360;
    else if (lon < -180) lon += 360;
    return lon;
  }

  return {
    CHINA_OUTLINE,
    isPointInPolygon,
    isOutOfChina,
    wgs84ToGcj02,
    gcj02ToWgs84,
    haversineMeters,
    interpolateLon,
  };
});
