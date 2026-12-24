'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const isMac = process.platform === 'darwin';

/** 支持的图片扩展名（含常见 RAW 与 DNG）。 */
const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.bmp',
  '.png',
  '.tif',
  '.tiff',
  '.dng',
  '.cr2',
  '.cr3',
  '.nef',
  '.arw',
  '.raf',
  '.orf',
  '.rw2',
]);

/** 需要从文件中提取内嵌预览图的 RAW / DNG 扩展名。 */
const RAW_EXTENSIONS = new Set(['.dng', '.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2']);

/** 需要写入同名 XMP 伴生文件的专有 RAW 扩展名（DNG 自包含直接写原文件）。 */
const SIDECAR_RAW_EXTENSIONS = new Set(['.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2']);
const TIFF_EXTENSIONS = new Set(['.tif', '.tiff']);

const EXIFTOOL_DOWNLOAD_URL = 'https://exiftool.org/';
const BACKUP_DIRNAME = '.futogeo-backup';
const PREVIEW_DIRNAME = 'futogeo-previews';
const CACHE_ITEMS_DIRNAME = 'items';
const CACHE_INDEX_FILE = 'cache-index.json';
const CACHE_TAIL_SAMPLE_BYTES = 256 * 1024;
const CACHE_MID_SAMPLE_BYTES = 64 * 1024;
const CACHE_DEFAULT_LIMIT_MB = 1024;
const CACHE_EVICT_TARGET_RATIO = 0.85;

const THUMBNAIL_WIDTH = 368;
const MIN_PREVIEW_WIDTH = 1280;
const PROCESS_CONCURRENCY = 5;
const EXIFTOOL_TIMEOUT_MS = Math.max(1000, Number(process.env.FUTOGEO_EXIFTOOL_TIMEOUT) || 60000);
const METADATA_BATCH_SIZE = 40;
const GEO_LOOKUP_TIMEOUT = 4500;
const MAP_SEARCH_MIN_INTERVAL_MS = 1000;

const MAP_PROVIDER_ZOOM = {
  esri: { minZoom: 3, maxZoom: 19 },
  osm: { minZoom: 3, maxZoom: 19 },
  amap: { minZoom: 3, maxZoom: 18 },
  tencent: { minZoom: 3, maxZoom: 18 },
  tianditu: { minZoom: 3, maxZoom: 18 },
  mapbox: { minZoom: 3, maxZoom: 19 },
  custom: { minZoom: 3, maxZoom: 19 },
};
const MAP_ZOOM_FALLBACK = { minZoom: 3, maxZoom: 19 };

function getErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function writeFileAtomic(targetPath, content) {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  await fs.writeFile(tmpPath, content, 'utf8');
  await fs.rename(tmpPath, targetPath);
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function run() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(workers);
  return results;
}

module.exports = {
  isMac,
  IMAGE_EXTENSIONS,
  RAW_EXTENSIONS,
  SIDECAR_RAW_EXTENSIONS,
  TIFF_EXTENSIONS,
  EXIFTOOL_DOWNLOAD_URL,
  BACKUP_DIRNAME,
  PREVIEW_DIRNAME,
  CACHE_ITEMS_DIRNAME,
  CACHE_INDEX_FILE,
  CACHE_TAIL_SAMPLE_BYTES,
  CACHE_MID_SAMPLE_BYTES,
  CACHE_DEFAULT_LIMIT_MB,
  CACHE_EVICT_TARGET_RATIO,
  THUMBNAIL_WIDTH,
  MIN_PREVIEW_WIDTH,
  PROCESS_CONCURRENCY,
  EXIFTOOL_TIMEOUT_MS,
  METADATA_BATCH_SIZE,
  GEO_LOOKUP_TIMEOUT,
  MAP_SEARCH_MIN_INTERVAL_MS,
  MAP_PROVIDER_ZOOM,
  MAP_ZOOM_FALLBACK,
  getErrorMessage,
  writeFileAtomic,
  mapWithConcurrency,
};
