'use strict';

const { nativeImage } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  RAW_EXTENSIONS,
  SIDECAR_RAW_EXTENSIONS,
  TIFF_EXTENSIONS,
  CACHE_ITEMS_DIRNAME,
  CACHE_INDEX_FILE,
  CACHE_TAIL_SAMPLE_BYTES,
  CACHE_MID_SAMPLE_BYTES,
  CACHE_DEFAULT_LIMIT_MB,
  CACHE_EVICT_TARGET_RATIO,
  THUMBNAIL_WIDTH,
  writeFileAtomic,
} = require('./constants');
const { normalizePathKey, safeResolveCacheFile } = require('./security');
const { parseGps, buildExifSummary } = require('./metadata');
const { applyJpegOrientation } = require('./jpeg-orientation');

function findSidecarPathFast(filePath) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  const lower = path.join(dir, `${base}.xmp`);
  if (fsSync.existsSync(lower)) return lower;
  const upper = path.join(dir, `${base}.XMP`);
  if (fsSync.existsSync(upper)) return upper;
  return null;
}

function computeXmpSignatureSync(filePath) {
  if (!filePath || !SIDECAR_RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    return '';
  }
  const sidecar = findSidecarPathFast(filePath);
  if (!sidecar) return '';
  try {
    const stat = fsSync.statSync(sidecar);
    return `${stat.size}:${Math.round(stat.mtimeMs)}`;
  } catch {
    return '';
  }
}

function createPreviewCache({ settingsStore, exiftool, runtime }) {
  let cacheIndex = { version: 1, entries: {} };
  let cacheIndexLoadedRoot = '';
  let cacheIndexSaveQueue = Promise.resolve();

  function getCacheItemsDir() {
    return path.join(settingsStore.getPreviewRoot(), CACHE_ITEMS_DIRNAME);
  }

  function getCacheIndexPath() {
    return path.join(settingsStore.getPreviewRoot(), CACHE_INDEX_FILE);
  }

  function resetLoadedRoot() {
    cacheIndexLoadedRoot = '';
    runtime.previewRootReady = false;
  }

  function loadCacheIndexSync() {
    const root = settingsStore.getPreviewRoot();
    if (cacheIndexLoadedRoot === root) return cacheIndex;
    cacheIndexLoadedRoot = root;
    try {
      const raw = JSON.parse(fsSync.readFileSync(getCacheIndexPath(), 'utf8'));
      if (raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object') {
        cacheIndex = { version: 1, entries: raw.entries };
        return cacheIndex;
      }
    } catch {
      // 索引不存在或损坏时重建空索引。
    }
    cacheIndex = { version: 1, entries: {} };
    return cacheIndex;
  }

  function saveCacheIndexSync() {
    const root = settingsStore.getPreviewRoot();
    const targetPath = getCacheIndexPath();
    const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
    try {
      fsSync.mkdirSync(root, { recursive: true });
      fsSync.writeFileSync(tmpPath, JSON.stringify(cacheIndex, null, 2), 'utf8');
      fsSync.renameSync(tmpPath, targetPath);
    } catch {
      try {
        fsSync.rmSync(tmpPath, { force: true });
      } catch {
        // 忽略临时文件清理失败。
      }
    }
  }

  function saveCacheIndexAsync() {
    const root = settingsStore.getPreviewRoot();
    const content = JSON.stringify(cacheIndex, null, 2);
    const task = cacheIndexSaveQueue.then(async () => {
      try {
        await writeFileAtomic(path.join(root, CACHE_INDEX_FILE), content);
      } catch {
        // 忽略索引写入失败。
      }
    });
    cacheIndexSaveQueue = task.catch(() => {});
    return task;
  }

  function buildCacheKey(normalizedPath) {
    return crypto.createHash('sha1').update(normalizedPath).digest('hex').slice(0, 16);
  }

  async function computeContentHash(filePath, fileSize) {
    let handle = null;
    try {
      handle = await fs.open(filePath, 'r');
      const size = Number.isFinite(fileSize) ? fileSize : (await handle.stat()).size;
      const hash = crypto.createHash('sha1');
      if (size <= CACHE_TAIL_SAMPLE_BYTES + CACHE_MID_SAMPLE_BYTES) {
        const buf = Buffer.allocUnsafe(size);
        const { bytesRead } = await handle.read(buf, 0, size, 0);
        hash.update(buf.subarray(0, bytesRead));
        return hash.digest('hex');
      }
      const tailBuf = Buffer.allocUnsafe(CACHE_TAIL_SAMPLE_BYTES);
      const tailRead = await handle.read(tailBuf, 0, CACHE_TAIL_SAMPLE_BYTES, size - CACHE_TAIL_SAMPLE_BYTES);
      hash.update(tailBuf.subarray(0, tailRead.bytesRead));

      const midOffset = Math.max(0, Math.floor(size / 2) - Math.floor(CACHE_MID_SAMPLE_BYTES / 2));
      if (midOffset + CACHE_MID_SAMPLE_BYTES <= size - CACHE_TAIL_SAMPLE_BYTES) {
        const midBuf = Buffer.allocUnsafe(CACHE_MID_SAMPLE_BYTES);
        const midRead = await handle.read(midBuf, 0, CACHE_MID_SAMPLE_BYTES, midOffset);
        hash.update(midBuf.subarray(0, midRead.bytesRead));
      }
      return hash.digest('hex');
    } catch {
      return '';
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  async function writeThumbnail(sourcePath, thumbPath, orientation = 0, dims = {}) {
    const image = nativeImage.createFromPath(sourcePath);
    if (image.isEmpty()) return false;
    const size = image.getSize();
    const target =
      size.width > THUMBNAIL_WIDTH
        ? image.resize({ width: THUMBNAIL_WIDTH, quality: 'good' })
        : image;
    const jpegBuf = applyJpegOrientation(target.toJPEG(82), orientation, dims);
    await fs.writeFile(thumbPath, jpegBuf);
    return true;
  }

  async function writeThumbnailFromBuffer(buffer, ext, width, thumbPath, orientation = 0, dims = {}) {
    // 若内嵌 ThumbnailImage 已经是合适尺寸的 JPEG，直接落盘，省去解码与重编码开销。
    if (ext === 'jpg' && Number.isFinite(width) && width > 0 && width <= THUMBNAIL_WIDTH) {
      const jpegBuf = applyJpegOrientation(buffer, orientation, dims);
      await fs.writeFile(thumbPath, jpegBuf);
      return true;
    }
    const image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) return false;
    const size = image.getSize();
    const target =
      size.width > THUMBNAIL_WIDTH
        ? image.resize({ width: THUMBNAIL_WIDTH, quality: 'good' })
        : image;
    const jpegBuf = applyJpegOrientation(target.toJPEG(82), orientation, dims);
    await fs.writeFile(thumbPath, jpegBuf);
    return true;
  }

  function enforceCacheLimitSync() {
    const settings = settingsStore.getSettings();
    const limitMb = Number(settings.general?.cacheLimitMb ?? CACHE_DEFAULT_LIMIT_MB);
    if (!Number.isFinite(limitMb) || limitMb <= 0) return 0;
    const limitBytes = limitMb * 1024 * 1024;
    const targetBytes = Math.floor(limitBytes * CACHE_EVICT_TARGET_RATIO);

    loadCacheIndexSync();
    const itemsDir = getCacheItemsDir();
    const pairs = Object.entries(cacheIndex.entries);
    let totalBytes = 0;
    for (const [, entry] of pairs) {
      totalBytes += Math.max(0, Number(entry?.bytes) || 0);
    }
    if (totalBytes <= limitBytes) return 0;

    pairs.sort((a, b) => (Number(a[1]?.lastUsedAt) || 0) - (Number(b[1]?.lastUsedAt) || 0));
    let evicted = 0;
    for (const [key, entry] of pairs) {
      if (totalBytes <= targetBytes) break;
      if (entry?.previewFile) {
        const target = safeResolveCacheFile(itemsDir, entry.previewFile);
        if (target) try { fsSync.rmSync(target, { force: true }); } catch { /* 忽略 */ }
      }
      if (entry?.thumbFile) {
        const target = safeResolveCacheFile(itemsDir, entry.thumbFile);
        if (target) try { fsSync.rmSync(target, { force: true }); } catch { /* 忽略 */ }
      }
      totalBytes -= Math.max(0, Number(entry?.bytes) || 0);
      delete cacheIndex.entries[key];
      evicted += 1;
    }
    if (evicted > 0) saveCacheIndexSync();
    return evicted;
  }

  function getCacheStats() {
    loadCacheIndexSync();
    const entries = Object.values(cacheIndex.entries);
    let bytes = 0;
    for (const entry of entries) {
      bytes += Math.max(0, Number(entry?.bytes) || 0);
    }
    return { ok: true, bytes, count: entries.length, root: settingsStore.getPreviewRoot() };
  }

  function clearAllCacheSync() {
    loadCacheIndexSync();
    const removed = Object.keys(cacheIndex.entries || {}).length;
    const root = settingsStore.getPreviewRoot();
    const itemsDir = getCacheItemsDir();
    fsSync.rmSync(itemsDir, { recursive: true, force: true });
    fsSync.mkdirSync(itemsDir, { recursive: true });
    settingsStore.removePreviewSessionDirs(root);
    cacheIndex = { version: 1, entries: {} };
    cacheIndexLoadedRoot = root;
    saveCacheIndexSync();
    return removed;
  }

  async function preparePreviewRoot() {
    const itemsDir = getCacheItemsDir();
    await fs.mkdir(itemsDir, { recursive: true });
    loadCacheIndexSync();
    runtime.previewRootReady = true;
  }

  async function createPreviewSession() {
    await preparePreviewRoot();
    return getCacheItemsDir();
  }

  async function getFileSizeSafe(filePath) {
    try {
      const stat = await fs.stat(filePath);
      return stat.size;
    } catch {
      return 0;
    }
  }

  function updateCacheEntryMetadataAfterSave(filePath, nextSize, nextModifiedAt) {
    loadCacheIndexSync();
    const key = normalizePathKey(filePath);
    const entry = cacheIndex.entries[key];
    if (!entry) return;
    entry.size = nextSize;
    entry.modifiedAt = nextModifiedAt;
    // 写入或清除 GPS 后失效轻量元数据摘要，下次打开重新读取最新 GPS（仍保留缩略图与预览图缓存）。
    entry.metaSummary = null;
    entry.xmpSig = '';
    entry.lastUsedAt = Date.now();
    saveCacheIndexAsync();
  }

  /**
   * 阶段 1 极速缓存命中检查：
   * 若 size + modifiedAt + xmpSig 均未变且本地缩略图与 metaSummary 完整，直接返回 ready 态条目（零 ExifTool 调用）。
   */
  function getFastCachedResult(image) {
    const ext = path.extname(image.path).toLowerCase();
    const isRawOrTiff = RAW_EXTENSIONS.has(ext) || TIFF_EXTENSIONS.has(ext);
    const key = normalizePathKey(image.path);
    loadCacheIndexSync();
    const cached = cacheIndex.entries[key];
    if (!cached || !cached.metaSummary || !cached.thumbFile) return null;
    if ((Number(cached.orientation) || 0) > 1 && !cached.orientationApplied) return null;
    if (cached.size !== image.size || cached.modifiedAt !== image.modifiedAt) return null;
    const xmpSig = computeXmpSignatureSync(image.path);
    if ((cached.xmpSig || '') !== xmpSig) return null;

    const itemsDir = getCacheItemsDir();
    const thumbFull = safeResolveCacheFile(itemsDir, cached.thumbFile);
    if (!thumbFull || !fsSync.existsSync(thumbFull)) return null;
    const thumbnailUrl = pathToFileURL(thumbFull).href;

    let previewUrl = null;
    let previewKind = cached.previewKind || 'original';
    let needsFullPreview = false;

    if (!isRawOrTiff) {
      previewUrl = image.url;
      previewKind = 'original';
    } else if (cached.previewFile) {
      const previewFull = safeResolveCacheFile(itemsDir, cached.previewFile);
      if (previewFull && fsSync.existsSync(previewFull)) {
        previewUrl = pathToFileURL(previewFull).href;
        previewKind = cached.previewKind || 'embedded';
      } else {
        previewUrl = thumbnailUrl;
        previewKind = 'thumbnail';
        needsFullPreview = true;
      }
    } else {
      previewUrl = thumbnailUrl;
      previewKind = 'thumbnail';
      needsFullPreview = true;
    }

    cached.lastUsedAt = Date.now();
    const summary = cached.metaSummary;
    const gps = summary.gps || null;
    return {
      name: image.name,
      path: image.path,
      url: image.url,
      previewUrl,
      thumbnailUrl,
      previewKind,
      needsFullPreview,
      size: image.size,
      modifiedAt: image.modifiedAt,
      modifiedAtMs: image.modifiedAtMs,
      createdAtMs: image.createdAtMs,
      exif: summary.exif || null,
      gps,
      gpsSource: gps ? summary.gpsSource || null : null,
      hasGps: Boolean(gps),
      loadStatus: 'ready',
    };
  }

  /**
   * 按需提取单张 RAW/TIFF 的高清 PreviewImage（当用户点选仅加载了缩略图的 RAW 时触发）。
   */
  async function ensureHighResPreview(filePath, previewDir) {
    const ext = path.extname(filePath).toLowerCase();
    const isRaw = RAW_EXTENSIONS.has(ext);
    const isTiff = TIFF_EXTENSIONS.has(ext);
    if (!isRaw && !isTiff) {
      return { ok: true, previewUrl: pathToFileURL(filePath).href, previewKind: 'original' };
    }

    const dir = previewDir || (await createPreviewSession());
    const key = normalizePathKey(filePath);
    loadCacheIndexSync();
    const existing = cacheIndex.entries[key];
    const orientation = Number(existing?.orientation) || 0;
    const dims = {
      rawWidth: Number(existing?.metaSummary?.exif?.width) || 0,
      rawHeight: Number(existing?.metaSummary?.exif?.height) || 0,
    };

    if (existing?.previewFile && (!(orientation > 1) || existing.orientationApplied)) {
      const existingFull = safeResolveCacheFile(dir, existing.previewFile);
      if (existingFull && fsSync.existsSync(existingFull)) {
        existing.lastUsedAt = Date.now();
        return {
          ok: true,
          previewUrl: pathToFileURL(existingFull).href,
          previewKind: existing.previewKind || 'embedded',
        };
      }
    }

    const cacheKey = existing?.cacheKey || buildCacheKey(key);
    let previewFile = '';
    let previewPath = '';
    let previewKind = 'none';

    const embedded = await exiftool.extractEmbeddedPreview(filePath, null);
    if (embedded) {
      previewFile = `${cacheKey}-preview.${embedded.ext}`;
      previewPath = path.join(dir, previewFile);
      const outBuf =
        embedded.ext === 'jpg' ? applyJpegOrientation(embedded.buffer, orientation, dims) : embedded.buffer;
      await fs.writeFile(previewPath, outBuf);
      previewKind = 'embedded';
    } else if (isTiff || ext === '.dng') {
      try {
        const source = await fs.readFile(filePath);
        const png = await exiftool.decodeTiffToPngAsync(source);
        previewFile = `${cacheKey}-preview.png`;
        previewPath = path.join(dir, previewFile);
        await fs.writeFile(previewPath, png);
        previewKind = 'converted';
      } catch {
        return { ok: false, error: '无法提取高清预览图' };
      }
    } else {
      return { ok: false, error: '未找到可用的内嵌高清预览图' };
    }

    if (existing) {
      existing.previewFile = previewFile;
      existing.previewKind = previewKind;
      existing.orientationApplied = true;
      existing.bytes =
        (await getFileSizeSafe(previewPath)) +
        (existing.thumbFile ? await getFileSizeSafe(path.join(dir, existing.thumbFile)) : 0);
      existing.lastUsedAt = Date.now();
      saveCacheIndexAsync();
    }

    return {
      ok: true,
      previewUrl: pathToFileURL(previewPath).href,
      previewKind,
    };
  }

  async function processImage(image, meta, previewDir, { thumbnailOnly = false } = {}) {
    const ext = path.extname(image.path).toLowerCase();
    const isRaw = RAW_EXTENSIONS.has(ext);
    const isTiff = TIFF_EXTENSIONS.has(ext);
    const gps = parseGps(meta);
    const gpsSource = gps ? (meta?.__futoGpsSource || (SIDECAR_RAW_EXTENSIONS.has(ext) ? 'raw' : 'exif')) : null;
    const exifSummary = buildExifSummary(meta, image.size);
    const orientation = Number(meta?.Orientation) || 0;
    const dims = {
      rawWidth: Number(exifSummary?.width) || 0,
      rawHeight: Number(exifSummary?.height) || 0,
    };
    const xmpSig = computeXmpSignatureSync(image.path);
    const key = normalizePathKey(image.path);

    loadCacheIndexSync();
    const existing = cacheIndex.entries[key];
    const needsPreviewFile = (isRaw || isTiff) && !thumbnailOnly;

    let contentHash = '';
    let cacheHit = false;
    if (existing && existing.thumbFile && (!needsPreviewFile || existing.previewFile)) {
      const thumbFull = safeResolveCacheFile(previewDir, existing.thumbFile) || '';
      const previewFull = existing.previewFile ? safeResolveCacheFile(previewDir, existing.previewFile) || '' : '';
      const filesExist =
        Boolean(thumbFull) &&
        fsSync.existsSync(thumbFull) &&
        (!needsPreviewFile || (Boolean(previewFull) && fsSync.existsSync(previewFull)));

      if (
        filesExist &&
        (Number(existing.orientation) || 0) === orientation &&
        (!(orientation > 1) || Boolean(existing.orientationApplied))
      ) {
        if (existing.size === image.size && existing.modifiedAt === image.modifiedAt) {
          cacheHit = true;
        } else if (existing.contentHash) {
          contentHash = await computeContentHash(image.path, image.size);
          if (contentHash && contentHash === existing.contentHash) {
            cacheHit = true;
            existing.size = image.size;
            existing.modifiedAt = image.modifiedAt;
          }
        }
      }

      if (cacheHit) {
        existing.lastUsedAt = Date.now();
        existing.xmpSig = xmpSig;
        existing.metaSummary = { exif: exifSummary, gps, gpsSource };
        const hasFullPreview = Boolean(previewFull) && fsSync.existsSync(previewFull);
        const thumbnailUrl = pathToFileURL(thumbFull).href;
        const previewUrl =
          isRaw || isTiff
            ? hasFullPreview
              ? pathToFileURL(previewFull).href
              : thumbnailUrl
            : image.url;
        return {
          name: image.name,
          path: image.path,
          url: image.url,
          previewUrl,
          thumbnailUrl,
          previewKind:
            isRaw || isTiff
              ? hasFullPreview
                ? existing.previewKind || 'embedded'
                : 'thumbnail'
              : 'original',
          needsFullPreview: (isRaw || isTiff) && !hasFullPreview,
          size: image.size,
          modifiedAt: image.modifiedAt,
          modifiedAtMs: image.modifiedAtMs,
          createdAtMs: image.createdAtMs,
          exif: exifSummary,
          gps,
          gpsSource,
          hasGps: Boolean(gps),
        };
      }
    }

    const cacheKey = existing?.cacheKey || buildCacheKey(key);
    let previewUrl = null;
    let previewPath = null;
    let previewFile = '';
    let previewKind = 'none';
    let thumbnailUrl = null;
    let thumbFile = '';
    let needsFullPreview = false;

    const candidateThumbFile = `${cacheKey}-thumb.jpg`;
    const thumbPath = path.join(previewDir, candidateThumbFile);

    if (!isRaw && !isTiff) {
      previewUrl = image.url;
      previewKind = 'original';
      try {
        if (await writeThumbnail(image.path, thumbPath, orientation, dims)) {
          thumbFile = candidateThumbFile;
          thumbnailUrl = pathToFileURL(thumbPath).href;
        } else {
          thumbnailUrl = previewUrl;
        }
      } catch {
        thumbnailUrl = previewUrl;
      }
    } else if (thumbnailOnly && isRaw) {
      // 两级渐进策略：优先只提取轻量 ThumbnailImage（15~50KB），大幅降低千张 RAW 扫描管道流量。
      const fastThumb = await exiftool.extractFastThumbnail(image.path, meta);
      if (fastThumb) {
        try {
          if (
            await writeThumbnailFromBuffer(
              fastThumb.buffer,
              fastThumb.ext,
              fastThumb.width,
              thumbPath,
              orientation,
              dims
            )
          ) {
            thumbFile = candidateThumbFile;
            thumbnailUrl = pathToFileURL(thumbPath).href;
            previewUrl = thumbnailUrl;
            previewKind = 'thumbnail';
            needsFullPreview = true;
          }
        } catch {
          // 轻量缩略图落盘失败时回退完整提取。
        }
      }
    }

    // 常规全量模式或轻量缩略图不可用时，提取完整内嵌预览图或离线工作线程解码 TIFF/DNG。
    if ((isRaw || isTiff) && !thumbnailUrl) {
      const embedded = await exiftool.extractEmbeddedPreview(image.path, meta);
      if (embedded) {
        previewFile = `${cacheKey}-preview.${embedded.ext}`;
        previewPath = path.join(previewDir, previewFile);
        const outBuf =
          embedded.ext === 'jpg' ? applyJpegOrientation(embedded.buffer, orientation, dims) : embedded.buffer;
        await fs.writeFile(previewPath, outBuf);
        previewUrl = pathToFileURL(previewPath).href;
        previewKind = 'embedded';
      } else if (isTiff || ext === '.dng') {
        try {
          const source = await fs.readFile(image.path);
          const png = await exiftool.decodeTiffToPngAsync(source);
          previewFile = `${cacheKey}-preview.png`;
          previewPath = path.join(previewDir, previewFile);
          await fs.writeFile(previewPath, png);
          previewUrl = pathToFileURL(previewPath).href;
          previewKind = 'converted';
        } catch {
          previewUrl = null;
          previewPath = null;
          previewFile = '';
          previewKind = 'none';
        }
      }

      thumbnailUrl = previewUrl;
      if (previewPath) {
        try {
          if (await writeThumbnail(previewPath, thumbPath, orientation, dims)) {
            thumbFile = candidateThumbFile;
            thumbnailUrl = pathToFileURL(thumbPath).href;
          }
        } catch {
          // 缩略图生成失败时退回使用预览图。
        }
      }
    }

    if (thumbFile || previewFile) {
      if (!contentHash) contentHash = await computeContentHash(image.path, image.size);
      const bytes =
        (previewFile ? await getFileSizeSafe(path.join(previewDir, previewFile)) : 0) +
        (thumbFile ? await getFileSizeSafe(thumbPath) : 0);
      cacheIndex.entries[key] = {
        cacheKey,
        size: image.size,
        modifiedAt: image.modifiedAt,
        contentHash,
        orientation,
        orientationApplied: true,
        previewFile,
        previewKind,
        thumbFile,
        bytes,
        xmpSig,
        metaSummary: { exif: exifSummary, gps, gpsSource },
        lastUsedAt: Date.now(),
      };
    }

    return {
      name: image.name,
      path: image.path,
      url: image.url,
      previewUrl,
      thumbnailUrl,
      previewKind,
      needsFullPreview,
      size: image.size,
      modifiedAt: image.modifiedAt,
      modifiedAtMs: image.modifiedAtMs,
      createdAtMs: image.createdAtMs,
      exif: exifSummary,
      gps,
      gpsSource,
      hasGps: Boolean(gps),
    };
  }

  return {
    getCacheItemsDir,
    resetLoadedRoot,
    loadCacheIndexSync,
    saveCacheIndexSync,
    saveCacheIndexAsync,
    enforceCacheLimitSync,
    getCacheStats,
    clearAllCacheSync,
    preparePreviewRoot,
    createPreviewSession,
    updateCacheEntryMetadataAfterSave,
    getFastCachedResult,
    ensureHighResPreview,
    processImage,
  };
}

module.exports = {
  computeXmpSignatureSync,
  createPreviewCache,
};
