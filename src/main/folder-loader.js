'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const {
  IMAGE_EXTENSIONS,
  RAW_EXTENSIONS,
  SIDECAR_RAW_EXTENSIONS,
  TIFF_EXTENSIONS,
  PROCESS_CONCURRENCY,
  getErrorMessage,
  mapWithConcurrency,
} = require('./constants');
const { normalizePathKey, safeResolveCacheFile } = require('./security');
const { parseGps, buildExifSummary, validateImageMeta } = require('./metadata');
const { findSidecarPath, captureXmpSnapshotSync } = require('./gps-writer');
const { PriorityLoadQueue } = require('../shared/priority-queue');

function isLocalUrlFilePresent(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr) return false;
  if (!urlStr.startsWith('file:')) return true;
  try {
    return fsSync.existsSync(fileURLToPath(urlStr));
  } catch {
    return false;
  }
}

function isSnapshotResultUsable(result) {
  if (!result || typeof result !== 'object') return false;
  if (!result.thumbnailUrl && !result.previewUrl) return false;
  if (result.thumbnailUrl && !isLocalUrlFilePresent(result.thumbnailUrl)) return false;
  if (result.previewUrl && !isLocalUrlFilePresent(result.previewUrl)) return false;
  return true;
}

function buildImageSignature(image) {
  let sig = `${image.size}|${image.modifiedAt}`;
  if (image.path && SIDECAR_RAW_EXTENSIONS.has(path.extname(image.path).toLowerCase())) {
    const sidecar = findSidecarPath(image.path);
    if (sidecar) {
      try {
        const stat = fsSync.statSync(sidecar);
        sig += `|xmp:${stat.size}:${stat.mtime.toISOString()}`;
      } catch {
        // 读取伴生文件状态失败时忽略。
      }
    }
  }
  return sig;
}

async function scanImageFolder(folderPath) {
  const entries = await fs.readdir(folderPath, { withFileTypes: true });
  const imageNames = entries
    .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));

  const images = (
    await mapWithConcurrency(imageNames, 16, async (name) => {
      const fullPath = path.join(folderPath, name);
      try {
        const stat = await fs.stat(fullPath);
        const modifiedAtMs = Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0;
        const createdAtMs = Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0 ? stat.birthtimeMs : modifiedAtMs;
        return {
          name,
          path: fullPath,
          url: pathToFileURL(fullPath).href,
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          modifiedAtMs,
          createdAtMs,
        };
      } catch {
        return null;
      }
    })
  ).filter(Boolean);
  return images;
}

function createFolderLoader({ runtime, settingsStore, exiftool, previewCache, menuWindow }) {
  let activeSession = null;

  async function applyRawSidecarGps(images, byPath, byName, onProgress) {
    const rawImages = images.filter((image) =>
      SIDECAR_RAW_EXTENSIONS.has(path.extname(image.path).toLowerCase())
    );
    if (rawImages.length === 0) return;

    const pairs = [];
    for (const image of rawImages) {
      const sidecar = findSidecarPath(image.path);
      if (sidecar) pairs.push({ image, sidecar });
    }
    if (pairs.length === 0) return;

    try {
      const readSidecar = typeof exiftool.readSidecarGpsBatch === 'function'
        ? exiftool.readSidecarGpsBatch
        : exiftool.readExifBatch;
      const sidecarMetadata = await readSidecar(pairs.map((pair) => pair.sidecar), {
        onProgress: (payload) => onProgress?.({ stage: 'sidecar', ...payload }),
      });
      const bySidecar = new Map();
      for (const entry of sidecarMetadata) {
        if (entry?.SourceFile) bySidecar.set(normalizePathKey(entry.SourceFile), entry);
      }

      for (const pair of pairs) {
        const entry = bySidecar.get(normalizePathKey(pair.sidecar));
        const gps = parseGps(entry);
        if (!gps) continue;
        const key = normalizePathKey(pair.image.path);
        const base = byPath.get(key) || byName.get(pair.image.name.toLowerCase()) || {
          SourceFile: pair.image.path,
          FileName: pair.image.name,
        };
        const merged = {
          ...base,
          GPSLatitude: gps.latitude,
          GPSLongitude: gps.longitude,
          GPSAltitude: gps.altitude,
          GPSAltitudeRef: gps.altitude !== null && gps.altitude < 0 ? 1 : 0,
          __futoGpsSource: 'xmp',
        };
        byPath.set(key, merged);
        byName.set(pair.image.name.toLowerCase(), merged);
      }
    } catch {
      // 伴生文件读取失败时忽略，继续使用 RAW 自身的元数据。
    }
  }

  async function refreshFolderImages(onProgress) {
    const folderPath = runtime.currentFolderPath;
    if (!folderPath) return { images: [], previewDir: '', stats: null };

    const scanned = await scanImageFolder(folderPath);
    if (scanned.length === 0) {
      runtime.currentFolderPath = '';
      runtime.folderSnapshot = null;
      runtime.activePreviewDir = '';
      menuWindow.syncFolderMenu();
      await previewCache.saveCacheIndexAsync();
      settingsStore.removePreviewSessionDirs(settingsStore.getPreviewRoot());
      return { images: [], previewDir: '', stats: { reused: 0, refreshed: 0, removed: 0, total: 0 } };
    }

    const snapshot =
      runtime.folderSnapshot && runtime.folderSnapshot.path === normalizePathKey(folderPath)
        ? runtime.folderSnapshot
        : null;
    const oldByKey = new Map();
    if (snapshot) {
      for (const image of snapshot.images) oldByKey.set(normalizePathKey(image.path), image);
    }

    const reused = [];
    const changed = [];
    const scannedKeys = new Set();
    for (const image of scanned) {
      const key = normalizePathKey(image.path);
      scannedKeys.add(key);
      const old = oldByKey.get(key);
      if (old && old.signature === buildImageSignature(image) && isSnapshotResultUsable(old.result)) {
        reused.push(old.result);
      } else {
        changed.push(image);
      }
    }
    let removed = 0;
    for (const key of oldByKey.keys()) if (!scannedKeys.has(key)) removed += 1;

    let previewDir = runtime.activePreviewDir;
    if (!previewDir) previewDir = await previewCache.createPreviewSession();

    const processedChanged = [];
    if (changed.length > 0) {
      const metadata = await exiftool.readExifBatch(changed.map((image) => image.path), {
        onProgress: (payload) => onProgress?.({ stage: 'metadata', ...payload }),
      });
      const byPath = new Map();
      const byName = new Map();
      for (const entry of metadata) {
        if (!entry) continue;
        if (entry.SourceFile) byPath.set(normalizePathKey(entry.SourceFile), entry);
        if (entry.FileName) byName.set(String(entry.FileName).toLowerCase(), entry);
      }
      await applyRawSidecarGps(changed, byPath, byName, onProgress);

      processedChanged.push(
        ...(await mapWithConcurrency(changed, PROCESS_CONCURRENCY, async (image, index) => {
          const meta = byPath.get(normalizePathKey(image.path)) || byName.get(image.name.toLowerCase()) || null;
          let result;
          try {
            result = await previewCache.processImage(image, meta, previewDir, { thumbnailOnly: true });
          } catch (error) {
            const gps = parseGps(meta);
            const asOriginal = TIFF_EXTENSIONS.has(path.extname(image.name).toLowerCase());
            result = {
              name: image.name,
              path: image.path,
              url: image.url,
              previewUrl: asOriginal ? null : image.url,
              thumbnailUrl: asOriginal ? null : image.url,
              previewKind: asOriginal ? 'none' : 'original',
              needsFullPreview: false,
              size: image.size,
              modifiedAt: image.modifiedAt,
              modifiedAtMs: image.modifiedAtMs,
              createdAtMs: image.createdAtMs,
              exif: buildExifSummary(meta, image.size),
              gps,
              hasGps: Boolean(gps),
              warning: error instanceof Error ? error.message : String(error),
            };
          }
          onProgress?.({ stage: 'preview', current: index + 1, total: changed.length, detail: image.name });
          return result;
        }))
      );
    }

    const changedByKey = new Map(processedChanged.map((image) => [normalizePathKey(image.path), image]));
    const images = scanned
      .map((image) => {
        const key = normalizePathKey(image.path);
        return changedByKey.get(key) || oldByKey.get(key)?.result || null;
      })
      .filter(Boolean);

    runtime.folderSnapshot = {
      path: normalizePathKey(folderPath),
      previewDir,
      images: images.map((image) => ({
        path: image.path,
        signature: buildImageSignature(image),
        xmpSnapshot: captureXmpSnapshotSync(image.path),
        result: image,
      })),
    };

    await previewCache.saveCacheIndexAsync();
    previewCache.enforceCacheLimitSync();
    return {
      images,
      previewDir,
      stats: { reused: reused.length, refreshed: processedChanged.length, removed, total: images.length },
    };
  }

  /**
   * 增量刷新预扫描：与当前 folderSnapshot 比对，未变化的照片直接以 ready 态复用，
   * 仅新增或发生变更的文件标记为 loading 交由后台渐进队列读取（不弹阻塞遮罩）。
   */
  function prepareIncrementalRefresh(folderPath, scannedImages) {
    const snapshot =
      runtime.folderSnapshot && runtime.folderSnapshot.path === normalizePathKey(folderPath)
        ? runtime.folderSnapshot
        : null;
    const oldByKey = new Map();
    if (snapshot) {
      for (const image of snapshot.images) oldByKey.set(normalizePathKey(image.path), image);
    }

    const cacheIndex = previewCache.loadCacheIndexSync();
    const itemsDir = previewCache.getCacheItemsDir();
    const scannedKeys = new Set();
    let reusedCount = 0;
    let changedCount = 0;

    const placeholders = scannedImages.map((image) => {
      const key = normalizePathKey(image.path);
      scannedKeys.add(key);
      const old = oldByKey.get(key);
      if (old && old.signature === buildImageSignature(image) && isSnapshotResultUsable(old.result)) {
        reusedCount += 1;
        return { ...old.result, loadStatus: 'ready' };
      }

      changedCount += 1;
      const ext = path.extname(image.path).toLowerCase();
      const isRawOrTiff = RAW_EXTENSIONS.has(ext) || TIFF_EXTENSIONS.has(ext);
      const cached = cacheIndex.entries[key];
      let thumbnailUrl = null;
      let previewUrl = null;
      if (cached && cached.size === image.size && cached.modifiedAt === image.modifiedAt && cached.thumbFile) {
        const thumbPath = safeResolveCacheFile(itemsDir, cached.thumbFile);
        if (thumbPath && fsSync.existsSync(thumbPath)) thumbnailUrl = pathToFileURL(thumbPath).href;
        if (isRawOrTiff && cached.previewFile) {
          const previewPath = safeResolveCacheFile(itemsDir, cached.previewFile);
          if (previewPath && fsSync.existsSync(previewPath)) previewUrl = pathToFileURL(previewPath).href;
        } else if (!isRawOrTiff) {
          previewUrl = image.url;
        }
      }
      return {
        name: image.name,
        path: image.path,
        url: image.url,
        size: image.size,
        modifiedAt: image.modifiedAt,
        modifiedAtMs: image.modifiedAtMs,
        createdAtMs: image.createdAtMs,
        previewUrl,
        thumbnailUrl,
        previewKind: 'none',
        needsFullPreview: false,
        exif: null,
        gps: null,
        gpsSource: null,
        hasGps: false,
        loadStatus: 'loading',
      };
    });

    let removedCount = 0;
    for (const key of oldByKey.keys()) {
      if (!scannedKeys.has(key)) removedCount += 1;
    }

    return { placeholders, reusedCount, changedCount, removedCount };
  }

  function buildInitialPlaceholders(scannedImages) {
    const cacheIndex = previewCache.loadCacheIndexSync();
    const itemsDir = previewCache.getCacheItemsDir();
    return scannedImages.map((image) => {
      // 阶段 1 优先检查轻量元数据摘要缓存：命中后零 ExifTool 调用、直接 ready。
      if (typeof previewCache.getFastCachedResult === 'function') {
        const fastHit = previewCache.getFastCachedResult(image);
        if (fastHit) return fastHit;
      }

      const ext = path.extname(image.path).toLowerCase();
      const isRawOrTiff = RAW_EXTENSIONS.has(ext) || TIFF_EXTENSIONS.has(ext);
      const key = normalizePathKey(image.path);
      const cached = cacheIndex.entries[key];
      let thumbnailUrl = null;
      let previewUrl = null;
      if (cached && cached.size === image.size && cached.modifiedAt === image.modifiedAt && cached.thumbFile) {
        const thumbPath = safeResolveCacheFile(itemsDir, cached.thumbFile);
        if (thumbPath && fsSync.existsSync(thumbPath)) {
          thumbnailUrl = pathToFileURL(thumbPath).href;
        }
        if (isRawOrTiff && cached.previewFile) {
          const previewPath = safeResolveCacheFile(itemsDir, cached.previewFile);
          if (previewPath && fsSync.existsSync(previewPath)) {
            previewUrl = pathToFileURL(previewPath).href;
          }
        } else if (!isRawOrTiff) {
          previewUrl = image.url;
        }
      }
      return {
        name: image.name,
        path: image.path,
        url: image.url,
        size: image.size,
        modifiedAt: image.modifiedAt,
        modifiedAtMs: image.modifiedAtMs,
        createdAtMs: image.createdAtMs,
        previewUrl,
        thumbnailUrl,
        previewKind: 'none',
        needsFullPreview: false,
        exif: null,
        gps: null,
        gpsSource: null,
        hasGps: false,
        loadStatus: 'loading',
      };
    });
  }

  /**
   * 全部照片均在阶段 1 命中元数据缓存时，直接落定 folderSnapshot，无需启动后台渐进队列。
   */
  function finalizeCachedFolderSession(folderPath, readyItems) {
    activeSession = null;
    runtime.folderLoading = false;
    runtime.activePreviewDir = previewCache.getCacheItemsDir();
    runtime.folderSnapshot = {
      path: normalizePathKey(folderPath),
      previewDir: runtime.activePreviewDir,
      images: readyItems.map((image) => ({
        path: image.path,
        signature: buildImageSignature(image),
        xmpSnapshot: captureXmpSnapshotSync(image.path),
        result: image,
      })),
    };
    menuWindow.syncFolderMenu();
    menuWindow.syncSaveGpsMenu();
    void previewCache.saveCacheIndexAsync();
  }

  function prioritizeSessionRange({ sessionId, activeIndex = null, startIndex = null, endIndex = null } = {}) {
    if (!activeSession || activeSession.sessionId !== sessionId) return false;
    activeSession.queue.setPriority({ activeIndex, startIndex, endIndex });
    return true;
  }

  function finishFolderSnapshot(folderPath, scannedImages, validResults) {
    const resultByKey = new Map(validResults.map((img) => [normalizePathKey(img.path), img]));
    const orderedValid = scannedImages
      .map((img) => resultByKey.get(normalizePathKey(img.path)))
      .filter(Boolean);

    if (orderedValid.length === 0) {
      runtime.currentFolderPath = '';
      runtime.folderSnapshot = null;
      runtime.activePreviewDir = '';
    } else {
      runtime.folderSnapshot = {
        path: normalizePathKey(folderPath),
        previewDir: runtime.activePreviewDir,
        images: orderedValid.map((image) => ({
          path: image.path,
          signature: buildImageSignature(image),
          xmpSnapshot: captureXmpSnapshotSync(image.path),
          result: image,
        })),
      };
    }
    return orderedValid;
  }

  async function cancelFolderLoad(sessionId) {
    if (!activeSession) return { ok: false, canceled: false };
    if (sessionId && activeSession.sessionId !== sessionId) {
      return { ok: false, canceled: false };
    }
    const target = activeSession;
    activeSession = null;
    runtime.currentLoadSessionId += 1;
    runtime.folderLoading = false;

    await previewCache.saveCacheIndexAsync();
    const orderedValid = finishFolderSnapshot(target.folderPath, target.scannedImages, target.validResults);
    menuWindow.syncFolderMenu();
    menuWindow.syncSaveGpsMenu();

    if (target.sender && !target.sender.isDestroyed()) {
      target.sender.send('folder:load-complete', {
        sessionId: target.sessionId,
        folderPath: target.folderPath,
        loadedCount: orderedValid.length,
        failedCount: target.failedItems.length,
        failedItems: target.failedItems,
        canceled: true,
      });
    }
    return { ok: true, canceled: true, loadedCount: orderedValid.length };
  }

  async function populateFolderSession(sessionId, folderPath, scannedImages, sender, initialPlaceholders = null) {
    const send = (channel, payload) => {
      if (sessionId !== runtime.currentLoadSessionId) return;
      if (sender && !sender.isDestroyed()) sender.send(channel, payload);
    };

    const validResults = [];
    const failedItems = [];
    const pendingIndices = [];
    const total = scannedImages.length;

    if (Array.isArray(initialPlaceholders) && initialPlaceholders.length === total) {
      for (let i = 0; i < total; i += 1) {
        if (initialPlaceholders[i]?.loadStatus === 'ready') {
          validResults.push(initialPlaceholders[i]);
        } else {
          pendingIndices.push(i);
        }
      }
    } else {
      for (let i = 0; i < total; i += 1) pendingIndices.push(i);
    }

    let processedCount = validResults.length;

    // 全部命中缓存：直接结束
    if (pendingIndices.length === 0) {
      finalizeCachedFolderSession(folderPath, validResults);
      send('folder:load-complete', {
        sessionId,
        folderPath,
        loadedCount: validResults.length,
        failedCount: 0,
        failedItems: [],
      });
      return;
    }

    const queue = new PriorityLoadQueue(pendingIndices);
    // 默认预热：第 0 张为 P0，前 24 张为 P1，保证首屏秒亮且当前选中的第一张即刻出高清图。
    queue.setPriority({ activeIndex: pendingIndices[0], startIndex: 0, endIndex: Math.min(total - 1, 24) });

    activeSession = {
      sessionId,
      folderPath,
      scannedImages,
      queue,
      validResults,
      failedItems,
      sender,
    };

    runtime.folderLoading = true;
    menuWindow.syncFolderMenu();
    menuWindow.syncSaveGpsMenu();

    try {
      const previewDir = await previewCache.createPreviewSession();
      if (sessionId !== runtime.currentLoadSessionId) return;
      runtime.activePreviewDir = previewDir;

      const workerCount = Math.min(2, Math.max(1, Number(exiftool.readPoolSize) || 2));
      const batchSize = 10;

      async function runWorkerLoop() {
        while (sessionId === runtime.currentLoadSessionId) {
          const next = queue.takeNextBatch(batchSize);
          if (!next) break;
          const isP0 = next.priority === 'P0';
          const chunk = next.indices.map((idx) => scannedImages[idx]).filter(Boolean);
          if (chunk.length === 0) continue;

          await new Promise((resolve) => setImmediate(resolve));
          if (sessionId !== runtime.currentLoadSessionId) return;

          let metadata = [];
          try {
            metadata = await exiftool.readExifBatchOnce(chunk.map((img) => img.path));
          } catch (err) {
            const reason = getErrorMessage(err) || 'ExifTool 读取失败';
            for (const image of chunk) {
              failedItems.push({ path: image.path, name: image.name, reason });
              processedCount += 1;
            }
            send('folder:item-failed', {
              sessionId,
              items: chunk.map((image) => ({ path: image.path, name: image.name, reason })),
              current: processedCount,
              total,
            });
            continue;
          }

          if (sessionId !== runtime.currentLoadSessionId) return;
          const byPath = new Map();
          const byName = new Map();
          for (const entry of metadata) {
            if (!entry) continue;
            if (entry.SourceFile) byPath.set(normalizePathKey(entry.SourceFile), entry);
            if (entry.FileName) byName.set(String(entry.FileName).toLowerCase(), entry);
          }

          await applyRawSidecarGps(chunk, byPath, byName);
          if (sessionId !== runtime.currentLoadSessionId) return;

          const batchReady = [];
          const batchFailed = [];

          await mapWithConcurrency(chunk, 2, async (image) => {
            if (sessionId !== runtime.currentLoadSessionId) return;
            const meta = byPath.get(normalizePathKey(image.path)) || byName.get(image.name.toLowerCase()) || null;
            const validCheck = validateImageMeta(meta);
            if (!validCheck.ok) {
              const fail = { path: image.path, name: image.name, reason: validCheck.reason };
              batchFailed.push(fail);
              failedItems.push(fail);
              processedCount += 1;
              return;
            }
            try {
              // P0 当前点选照片直接提取高清预览，P1/P2 后台队列优先只提轻量缩略图。
              const result = await previewCache.processImage(image, meta, previewDir, {
                thumbnailOnly: !isP0,
              });
              if (sessionId !== runtime.currentLoadSessionId) return;
              if (!result.thumbnailUrl && !result.previewUrl) {
                const fail = { path: image.path, name: image.name, reason: '无法生成预览图或缩略图' };
                batchFailed.push(fail);
                failedItems.push(fail);
              } else {
                const ready = { ...result, loadStatus: 'ready' };
                batchReady.push(ready);
                validResults.push(ready);
              }
            } catch (error) {
              const fail = { path: image.path, name: image.name, reason: getErrorMessage(error) || '处理图片失败' };
              batchFailed.push(fail);
              failedItems.push(fail);
            }
            processedCount += 1;
          });

          if (sessionId !== runtime.currentLoadSessionId) return;
          if (batchReady.length > 0) {
            send('folder:item-batch', { sessionId, items: batchReady, current: processedCount, total });
          }
          if (batchFailed.length > 0) {
            send('folder:item-failed', { sessionId, items: batchFailed, current: processedCount, total });
          }
        }
      }

      await Promise.all(Array.from({ length: workerCount }, () => runWorkerLoop()));

      if (sessionId !== runtime.currentLoadSessionId) {
        await previewCache.saveCacheIndexAsync();
        return;
      }

      if (activeSession?.sessionId === sessionId) activeSession = null;
      await previewCache.saveCacheIndexAsync();
      previewCache.enforceCacheLimitSync();

      const orderedValid = finishFolderSnapshot(folderPath, scannedImages, validResults);

      runtime.folderLoading = false;
      menuWindow.syncFolderMenu();
      menuWindow.syncSaveGpsMenu();
      send('folder:load-complete', {
        sessionId,
        folderPath,
        loadedCount: orderedValid.length,
        failedCount: failedItems.length,
        failedItems,
      });
    } catch (error) {
      if (activeSession?.sessionId === sessionId) activeSession = null;
      if (sessionId === runtime.currentLoadSessionId) {
        runtime.folderLoading = false;
        menuWindow.syncFolderMenu();
        menuWindow.syncSaveGpsMenu();
        send('folder:load-complete', {
          sessionId,
          folderPath,
          loadedCount: validResults.length,
          failedCount: failedItems.length,
          failedItems,
          error: getErrorMessage(error),
        });
      }
    }
  }

  async function closeCurrentFolder() {
    activeSession = null;
    runtime.currentLoadSessionId += 1;
    runtime.folderLoading = false;
    runtime.currentFolderPath = '';
    runtime.folderSnapshot = null;
    runtime.activePreviewDir = '';
    runtime.gpsDirty = false;
    menuWindow.syncFolderMenu();
    menuWindow.syncSaveGpsMenu();
  }

  return {
    scanImageFolder,
    buildImageSignature,
    refreshFolderImages,
    prepareIncrementalRefresh,
    buildInitialPlaceholders,
    finalizeCachedFolderSession,
    prioritizeSessionRange,
    cancelFolderLoad,
    populateFolderSession,
    closeCurrentFolder,
  };
}

module.exports = {
  buildImageSignature,
  scanImageFolder,
  createFolderLoader,
};
