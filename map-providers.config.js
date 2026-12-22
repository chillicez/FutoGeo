'use strict';

/**
 * FutoGeo 内置底图配置（开源 main 分支版本）。
 *
 * 合规说明：
 * - 中国区地图请通过「设置 → 地图服务」填写天地图 Token，或配置自定义 XYZ 瓦片。
 */
(function () {
  const ESRI_SATELLITE_LAYER = {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    options: { maxZoom: 19 },
    attribution: '© Esri, Maxar, Earthstar Geographics · WGS-84',
  };

  const ESRI_STREET_LAYER = {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    options: { maxZoom: 19 },
    attribution: '© Esri · World Street Map · WGS-84',
  };

  window.FUTOGEO_BUILTIN_PROVIDERS = [
    {
      id: 'esri',
      name: 'Esri / ArcGIS（WGS-84）',
      crs: 'wgs84',
      minZoom: 3,
      maxZoom: 19,
      layers: { street: ESRI_STREET_LAYER, satellite: ESRI_SATELLITE_LAYER },
    },
    {
      id: 'osm',
      name: 'OpenStreetMap（WGS-84）',
      crs: 'wgs84',
      minZoom: 3,
      maxZoom: 19,
      layers: {
        street: {
          url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
          options: { maxZoom: 19 },
          attribution: '© OpenStreetMap contributors · WGS-84',
        },
        satellite: ESRI_SATELLITE_LAYER,
      },
    },
  ];
})();
