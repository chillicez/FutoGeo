'use strict';

const { app, Menu, dialog, shell, clipboard } = require('electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  SIDECAR_RAW_EXTENSIONS,
  EXIFTOOL_DOWNLOAD_URL,
  MAP_SEARCH_MIN_INTERVAL_MS,
  getErrorMessage,
  writeFileAtomic,
} = require('./constants');
const { normalizePathKey } = require('./security');
const { toFiniteNumberOrNull, parseGps } = require('./metadata');
const { MAX_TRACK_FILE_BYTES } = require('../shared/track-parser');
const { parseTrackFileAsync } = require('./track-worker');

function registerAllIpcHandlers(ipcMain, ctx) {
  const {
    runtime,
    settingsStore,
    exiftool,
    previewCache,
    gpsWriter,
    folderLoader,
    netServices,
    explorerService,
    gazetteerService,
    reverseGeoService,
    menuWindow,
  } = ctx;

  let mapSearchQueue = Promise.resolve();
  let lastMapSearchAt = 0;

  gazetteerService.warmUp();

  async function scanImageFolderSafe(folderPath, isNetworkHint = false) {
    if (process.platform === 'win32' && (isNetworkHint || explorerService.isNetworkTargetPath(folderPath))) {
      return explorerService.scanNetworkImageFolder(folderPath, 8000);
    }
    return folderLoader.scanImageFolder(folderPath);
  }

  /**
   * 统一打开文件夹会话（供 dialog:open-folder 与 folder:open-path 共用）：
   * 具备 folderBusy 互斥守卫、网络超时扫描、阶段 1 缓存秒级命中判定与快照初始化。
   */
  async function openFolderSession(folderPath, sender, { isNetwork = false, canceledOnError = false } = {}) {
    if (runtime.folderBusy) {
      return {
        canceled: canceledOnError,
        error: '正在载入或刷新文件夹，请稍候再试',
      };
    }

    settingsStore.rememberDialogDir(folderPath);
    runtime.folderBusy = true;
    menuWindow.syncFolderMenu();

    try {
      runtime.currentLoadSessionId += 1;
      runtime.folderLoading = false;
      const scanned = await scanImageFolderSafe(folderPath, isNetwork);
      const sessionId = ++runtime.currentLoadSessionId;
      runtime.folderLoading = scanned.length > 0;
      runtime.lastOpenedFolder = folderPath;
      runtime.currentFolderPath = scanned.length > 0 ? folderPath : '';
      settingsStore.getSettings().lastFolder = folderPath;
      settingsStore.persistSettings();
      runtime.folderSnapshot =
        scanned.length > 0 ? { path: normalizePathKey(folderPath), previewDir: '', images: [] } : null;
      menuWindow.syncFolderMenu();
      menuWindow.syncSaveGpsMenu();

      if (scanned.length === 0) {
        return {
          canceled: false,
          sessionId,
          folderPath,
          folderName: path.basename(folderPath) || folderPath,
          images: [],
          progressive: false,
        };
      }

      const placeholders = folderLoader.buildInitialPlaceholders(scanned);
      const allCachedReady = placeholders.length > 0 && placeholders.every((item) => item.loadStatus === 'ready');
      if (allCachedReady) {
        folderLoader.finalizeCachedFolderSession(folderPath, placeholders);
      } else {
        void folderLoader.populateFolderSession(sessionId, folderPath, scanned, sender, placeholders);
      }

      return {
        canceled: false,
        sessionId,
        folderPath,
        folderName: path.basename(folderPath) || folderPath,
        images: placeholders,
        progressive: !allCachedReady,
      };
    } catch (error) {
      return {
        canceled: canceledOnError,
        timedOut: Boolean(error?.timedOut),
        error: `无法读取该文件夹：${getErrorMessage(error)}`,
      };
    } finally {
      runtime.folderBusy = false;
      menuWindow.syncFolderMenu();
    }
  }

  ipcMain.handle('dialog:open-folder', async (event, payload) => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
    if (runtime.folderBusy) {
      return { canceled: false, error: '正在载入或刷新文件夹，请稍候再试' };
    }

    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择照片文件夹',
      buttonLabel: '打开文件夹',
      defaultPath: settingsStore.getFolderDialogDefaultPath(),
      properties: ['openDirectory'],
    });

    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    const folderPath = result.filePaths[0];

    if (runtime.gpsDirty && !payload?.skipUnsavedCheck) {
      if (runtime.switchPromptOpen) return { canceled: true };
      runtime.switchPromptOpen = true;
      let confirmed = false;
      try {
        confirmed = await menuWindow.confirmDiscardUnsavedGps('切换文件夹');
      } finally {
        runtime.switchPromptOpen = false;
      }
      if (!confirmed) return { canceled: true };
    }

    return openFolderSession(folderPath, event.sender, {
      isNetwork: explorerService.isNetworkTargetPath(folderPath),
      canceledOnError: false,
    });
  });

  ipcMain.handle('folder:load-last', async (event) => {
    const folderPath = settingsStore.getSettings().lastFolder || '';
    if (!folderPath) return { ok: false, empty: true };
    if (!settingsStore.getBinExifToolInfo().ok) return { ok: false, empty: true, missingExifTool: true };

    const isNet = process.platform === 'win32' && explorerService.isNetworkTargetPath(folderPath);
    if (isNet) {
      const probe = await explorerService.probeNetworkDirAccess(folderPath);
      if (!probe.ok) return { ok: false, empty: true, timedOut: Boolean(probe.timedOut) };
    } else {
      try {
        const stat = await fs.stat(folderPath);
        if (!stat.isDirectory()) return { ok: false, empty: true };
      } catch {
        return { ok: false, empty: true };
      }
    }

    try {
      const scanned = await scanImageFolderSafe(folderPath, isNet);
      if (scanned.length === 0) return { ok: false, empty: true };
      const sessionId = ++runtime.currentLoadSessionId;
      runtime.folderLoading = true;
      runtime.lastOpenedFolder = folderPath;
      runtime.currentFolderPath = folderPath;
      runtime.folderSnapshot = { path: normalizePathKey(folderPath), previewDir: '', images: [] };
      menuWindow.syncFolderMenu();
      menuWindow.syncSaveGpsMenu();

      const placeholders = folderLoader.buildInitialPlaceholders(scanned);
      const allCachedReady = placeholders.length > 0 && placeholders.every((item) => item.loadStatus === 'ready');
      if (allCachedReady) {
        folderLoader.finalizeCachedFolderSession(folderPath, placeholders);
      } else {
        void folderLoader.populateFolderSession(sessionId, folderPath, scanned, event.sender, placeholders);
      }

      return {
        ok: true,
        sessionId,
        folderPath,
        folderName: path.basename(folderPath) || folderPath,
        images: placeholders,
        progressive: !allCachedReady,
      };
    } catch (error) {
      return { ok: false, empty: true, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle('gps:save-draft', async (_event, payload) => {
    const folderPath = runtime.currentFolderPath;
    if (!folderPath) return { ok: true, cleared: false };
    const draftPath = gpsWriter.getGpsDraftPath(folderPath);
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const safeItems = items.filter((item) => gpsWriter.isPathInsideCurrentFolder(item?.filePath));
    if (safeItems.length === 0) {
      await fs.rm(draftPath, { force: true }).catch(() => {});
      return { ok: true, cleared: true };
    }
    try {
      await writeFileAtomic(
        draftPath,
        JSON.stringify({ version: 1, folderPath, updatedAt: new Date().toISOString(), items: safeItems }, null, 2)
      );
      return { ok: true };
    } catch (error) {
      return { ok: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle('gps:load-draft', async (_event, payload) => {
    const targetFolder = typeof payload?.folderPath === 'string' && payload.folderPath
      ? payload.folderPath
      : runtime.currentFolderPath;
    if (!targetFolder) return { ok: true, draft: null };
    const draftPath = gpsWriter.getGpsDraftPath(targetFolder);
    try {
      const raw = JSON.parse(await fs.readFile(draftPath, 'utf8'));
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items) || raw.items.length === 0) {
        return { ok: true, draft: null };
      }
      if (!raw.folderPath || normalizePathKey(raw.folderPath) !== normalizePathKey(targetFolder)) {
        return { ok: true, draft: null };
      }
      return { ok: true, draft: raw };
    } catch {
      return { ok: true, draft: null };
    }
  });

  ipcMain.handle('gps:clear-draft', async (_event, payload) => {
    const targetFolder = typeof payload?.folderPath === 'string' && payload.folderPath
      ? payload.folderPath
      : runtime.currentFolderPath;
    if (targetFolder) {
      const draftPath = gpsWriter.getGpsDraftPath(targetFolder);
      if (draftPath) await fs.rm(draftPath, { force: true }).catch(() => {});
    }
    return { ok: true };
  });

  ipcMain.handle('gps:confirm-restore-draft', async (_event, payload) => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { action: 'cancel', restore: false };
    const count = Number(payload?.count) || 0;
    if (count <= 0) return { action: 'cancel', restore: false };
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '发现未保存的 GPS 数据',
      message: `检测到该文件夹有 ${count} 张照片存在未保存的临时 GPS 数据`,
      detail: '是否载入这些临时 GPS 坐标继续编辑？选择「丢弃」将删除草稿文件；按 Esc 或取消将保留草稿不处理。',
      buttons: ['取消', '丢弃', '载入'],
      defaultId: 2,
      cancelId: 0,
      noLink: true,
    });
    const action = response === 2 ? 'restore' : response === 1 ? 'discard' : 'cancel';
    return { action, restore: action === 'restore' };
  });

  ipcMain.handle('folder:close', async () => {
    runtime.trackPreviewActive = false;
    runtime.previewExpandedActive = false;
    runtime.trackPendingUnsaved = false;
    menuWindow.syncTrackPreviewMenu?.();
    await folderLoader.closeCurrentFolder();
    return { ok: true };
  });

  ipcMain.handle('folder:refresh', async (event) => {
    const folderPath = runtime.currentFolderPath;
    if (!folderPath) return { canceled: true, error: '当前没有打开的文件夹' };
    if (runtime.folderBusy || runtime.folderLoading) return { canceled: true, error: '正在载入或刷新文件夹，请稍候' };
    runtime.folderBusy = true;
    menuWindow.syncFolderMenu();
    try {
      const scanned = await scanImageFolderSafe(folderPath);
      if (runtime.currentFolderPath !== folderPath) {
        return { canceled: true };
      }
      const sessionId = ++runtime.currentLoadSessionId;

      if (scanned.length === 0) {
        runtime.currentFolderPath = '';
        runtime.folderSnapshot = null;
        runtime.activePreviewDir = '';
        runtime.folderLoading = false;
        menuWindow.syncFolderMenu();
        menuWindow.syncSaveGpsMenu();
        await previewCache.saveCacheIndexAsync();
        settingsStore.removePreviewSessionDirs(settingsStore.getPreviewRoot());
        return {
          canceled: false,
          sessionId,
          folderPath,
          folderName: path.basename(folderPath) || folderPath,
          images: [],
          progressive: false,
          stats: { reused: 0, refreshed: 0, removed: 0, total: 0 },
        };
      }

      const { placeholders, reusedCount, changedCount, removedCount } =
        folderLoader.prepareIncrementalRefresh(folderPath, scanned);
      const stats = {
        reused: reusedCount,
        refreshed: changedCount,
        removed: removedCount,
        total: scanned.length,
      };

      if (changedCount === 0) {
        folderLoader.finalizeCachedFolderSession(folderPath, placeholders);
      } else {
        runtime.folderLoading = true;
        menuWindow.syncFolderMenu();
        menuWindow.syncSaveGpsMenu();
        void folderLoader.populateFolderSession(sessionId, folderPath, scanned, event.sender, placeholders);
      }

      return {
        canceled: false,
        sessionId,
        folderPath,
        folderName: path.basename(folderPath) || folderPath,
        images: placeholders,
        progressive: changedCount > 0,
        stats,
      };
    } catch (error) {
      return {
        canceled: false,
        error: `无法刷新该文件夹：${getErrorMessage(error)}`,
      };
    } finally {
      runtime.folderBusy = false;
      menuWindow.syncFolderMenu();
    }
  });

  ipcMain.handle('gps:confirm-folder-action', async (_event, payload) => {
    const raw = typeof payload?.verb === 'string' ? payload.verb.trim() : '';
    const allowed = new Set(['关闭文件夹', '刷新文件夹', '切换文件夹']);
    const verb = allowed.has(raw) ? raw : '关闭文件夹';
    return { action: await menuWindow.confirmUnsavedGpsAction(verb) };
  });

  ipcMain.handle('layout:get-locked', () => runtime.layoutLocked);

  ipcMain.handle('layout:get-state', () => {
    const settings = settingsStore.getSettings();
    return {
      locked: runtime.layoutLocked,
      leftRatio: settings.layout.leftRatio,
      previewRatio: settings.layout.previewRatio,
      exifLabelRatio: settings.layout.exifLabelRatio,
      filmstripHeight: settings.layout.filmstripHeight,
      leftBottomTab: settings.layout.leftBottomTab === 'explorer' ? 'explorer' : 'exif',
    };
  });

  ipcMain.handle('layout:save-state', (_event, payload) => {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '布局状态无效' };
    const settings = settingsStore.getSettings();
    if (payload.leftRatio !== undefined) {
      settings.layout.leftRatio = settingsStore.clampSetting(payload.leftRatio, 0.2, 0.4, settings.layout.leftRatio);
    }
    if (payload.previewRatio !== undefined) {
      settings.layout.previewRatio = settingsStore.clampSetting(payload.previewRatio, 0.15, 0.85, settings.layout.previewRatio);
    }
    if (payload.exifLabelRatio !== undefined) {
      settings.layout.exifLabelRatio = settingsStore.clampSetting(payload.exifLabelRatio, 0.18, 0.65, settings.layout.exifLabelRatio ?? 0.33);
    }
    if (payload.filmstripHeight !== undefined) {
      settings.layout.filmstripHeight = Math.round(
        settingsStore.clampSetting(payload.filmstripHeight, 132, 560, settings.layout.filmstripHeight)
      );
    }
    if (payload.leftBottomTab === 'exif' || payload.leftBottomTab === 'explorer') {
      settings.layout.leftBottomTab = payload.leftBottomTab;
    }
    settingsStore.schedulePersistSettings(150);
    return { ok: true };
  });

  ipcMain.handle('filmstrip:get-sort', () => {
    const settings = settingsStore.getSettings();
    return {
      sortBy: settings.filmstrip?.sortBy || 'takenAt',
      sortOrder: settings.filmstrip?.sortOrder === 'desc' ? 'desc' : 'asc',
    };
  });

  ipcMain.handle('filmstrip:save-sort', (_event, payload) => {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '排序参数无效' };
    const sortBy = ['takenAt', 'name', 'hasGps'].includes(payload.sortBy) ? payload.sortBy : 'takenAt';
    const sortOrder = payload.sortOrder === 'desc' ? 'desc' : 'asc';
    settingsStore.getSettings().filmstrip = { sortBy, sortOrder };
    settingsStore.schedulePersistSettings(150);
    return { ok: true, sortBy, sortOrder };
  });

  ipcMain.handle('map:get-state', async () => settingsStore.readMapState());
  ipcMain.handle('map:save-state', async (_event, payload) => settingsStore.writeMapState(payload));
  ipcMain.handle('settings:get-map-services', () => settingsStore.getSettings().mapServices);

  ipcMain.handle('settings:save-map-services', async (_event, payload) => {
    const settings = settingsStore.getSettings();
    settings.mapServices = settingsStore.sanitizeMapServices(payload);
    await settingsStore.persistSettingsAsync();
    return { ok: true, settings: settings.mapServices };
  });

  ipcMain.handle('settings:confirm-reset-tab', async (_event, payload) => {
    const tab = payload?.tab === 'general' ? 'general' : 'map';
    const label = tab === 'map' ? '地图服务' : '通用';
    const result = await dialog.showMessageBox(runtime.mainWindow, {
      type: 'question',
      title: '恢复默认设置',
      message: `确定将「${label}」标签页恢复为初始默认状态吗？`,
      detail: '仅影响当前标签页，未保存的修改会被替换；其他标签页保持不变。',
      buttons: ['取消', '恢复默认'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: result.response === 1 };
  });

  ipcMain.handle('settings:confirm-discard', async () => {
    const result = await dialog.showMessageBox(runtime.mainWindow, {
      type: 'question',
      title: '放弃未保存的设置',
      message: '设置已修改但尚未保存，确定要放弃修改吗？',
      detail: '取消后本次修改不会写入 settings.json。',
      buttons: ['取消', '放弃修改'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: result.response === 1 };
  });

  ipcMain.handle('settings:get-general', () => settingsStore.getSettings().general);

  ipcMain.handle('settings:get-config-paths', () => ({
    defaultUserData: settingsStore.BOOT_USER_DATA,
    userData: settingsStore.BOOT_USER_DATA,
    portable: settingsStore.getPortableDataDir(),
    current: app.getPath('userData'),
  }));

  ipcMain.handle('settings:save-all', async (_event, payload) => {
    const settings = settingsStore.getSettings();
    const previousMode = settings.general.configPathMode;
    const previousCacheDir = settings.general.cacheDir;
    const general = settingsStore.sanitizeSettings({
      ...settings,
      general: { ...settings.general, ...(payload?.general || {}) },
    }).general;
    const mapServices = settingsStore.sanitizeMapServices(payload?.mapServices || settings.mapServices);
    const validation = await settingsStore.validateGeneralPaths(general);
    if (!validation.ok) return { ok: false, error: validation.error };
    if (general.configPathMode !== previousMode) {
      const modeResult = settingsStore.applyStorageModeChange(general.configPathMode);
      if (!modeResult.ok) return { ok: false, error: modeResult.error };
    }
    settings.general = general;
    settings.mapServices = mapServices;
    if (general.cacheDir !== previousCacheDir) {
      previewCache.resetLoadedRoot();
    }
    await settingsStore.persistSettingsAsync();
    settingsStore.applyProxySettings();
    previewCache.enforceCacheLimitSync();
    if (!settings.mapServices.reverseGeocode?.enabled || !settings.mapServices.reverseGeocode?.useLocalDb) {
      reverseGeoService?.releaseOfflineIndex?.();
    }
    const paths = {
      defaultUserData: settingsStore.BOOT_USER_DATA,
      userData: settingsStore.BOOT_USER_DATA,
      portable: settingsStore.getPortableDataDir(),
      current: app.getPath('userData'),
    };
    return {
      ok: true,
      general: settings.general,
      mapServices: settings.mapServices,
      settings: {
        general: settings.general,
        mapServices: settings.mapServices,
      },
      paths,
      configDir: paths.current,
    };
  });

  ipcMain.handle('exiftool:status', async () =>
    typeof settingsStore.getExifToolStatusAsync === 'function'
      ? settingsStore.getExifToolStatusAsync()
      : settingsStore.getExifToolStatus()
  );

  ipcMain.handle('exiftool:confirm-outdated', async () => {
    const status =
      typeof settingsStore.getExifToolStatusAsync === 'function'
        ? await settingsStore.getExifToolStatusAsync()
        : settingsStore.getExifToolStatus();
    if (!status?.ok) return { action: 'missing', proceed: false };
    if (!status.versionOutdated) return { action: 'ok', proceed: true };

    const fp = status.fingerprint || status.path || '';
    if (runtime.exifToolOutdatedAcceptedKey && runtime.exifToolOutdatedAcceptedKey === fp) {
      return { action: 'continue', proceed: true };
    }

    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { action: 'cancel', proceed: false };

    const versionLabel = status.version ? `v${status.version}` : '未知版本';
    const { response: firstResponse } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'ExifTool 版本过旧',
      message: `检测到当前 ExifTool 版本过旧（${versionLabel}），请更新至 13.x 及以上版本`,
      detail: [
        '为确保能正确读取现代 RAW 等格式元数据，程序要求 bin 目录下的 ExifTool 版本为 13.x 及以上。',
        `当前路径：${status.path}`,
        `官方下载地址：${EXIFTOOL_DOWNLOAD_URL}`,
        '',
        '是否现在打开官方下载页更新 ExifTool？',
      ].join('\n'),
      buttons: ['否', '打开官方下载页'],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });

    if (firstResponse === 1) {
      void shell.openExternal(EXIFTOOL_DOWNLOAD_URL);
      return { action: 'download', proceed: false };
    }

    const { response: secondResponse } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '确认是否继续使用旧版 ExifTool',
      message: '后续操作不保证数据准确性，是否继续还是退出？',
      detail: [
        `当前 ExifTool 版本（${versionLabel}）低于要求的 13.x，读取或写入 RAW、XMP 及 EXIF 元数据时可能出现字段缺失、方向异常或数据不准确。`,
        '',
        '请选择「继续」忽略风险继续使用，或选择「退出程序」关闭软件。',
      ].join('\n'),
      buttons: ['继续', '退出程序'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });

    if (secondResponse === 0) {
      runtime.exifToolOutdatedAcceptedKey = fp;
      return { action: 'continue', proceed: true };
    }

    runtime.forceClose = true;
    app.quit();
    return { action: 'quit', proceed: false };
  });

  ipcMain.handle('exiftool:confirm-setup', async () => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { action: 'cancel' };
    const info = settingsStore.getBinExifToolInfo();
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '未检测到 ExifTool',
      message: '未在程序 bin 目录检测到完整的 ExifTool 组件',
      detail: [
        `程序固定从以下目录加载 ExifTool：\n${info.binDir}`,
        info.missing ? `当前缺少：${info.missing}` : '',
        '',
        '请从 ExifTool 官网下载后，将 exiftool.exe（或 exiftool(-k).exe）及 exiftool_files 目录放入上述 bin 目录，然后重试。',
      ]
        .filter(Boolean)
        .join('\n'),
      buttons: ['取消', '打开官方下载页'],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });
    if (response === 1) {
      void shell.openExternal(EXIFTOOL_DOWNLOAD_URL);
      return { action: 'download' };
    }
    return { action: 'cancel' };
  });

  ipcMain.handle('settings:choose-folder', async () => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
    const settings = settingsStore.getSettings();
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择默认照片文件夹',
      buttonLabel: '选择',
      defaultPath: settings.general?.folderBehavior?.customPath || settingsStore.getFolderDialogDefaultPath(),
      properties: ['openDirectory'],
    });
    if (picked.canceled || picked.filePaths.length === 0) return { canceled: true };
    return { canceled: false, path: picked.filePaths[0] };
  });

  ipcMain.handle('settings:choose-cache-dir', async () => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择预览缓存目录',
      buttonLabel: '选择',
      defaultPath: settingsStore.getPreviewRoot(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || picked.filePaths.length === 0) return { canceled: true };
    return { canceled: false, path: picked.filePaths[0] };
  });

  ipcMain.handle('settings:get-cache-stats', () => previewCache.getCacheStats());

  ipcMain.handle('settings:clear-cache', async () => {
    if (runtime.folderBusy || runtime.folderLoading) {
      return { ok: false, error: '正在载入或刷新文件夹，请等待完成后再清理缓存' };
    }
    if (runtime.currentFolderPath) {
      return { ok: false, error: '当前已打开照片文件夹，请先关闭文件夹后再清理预览缓存' };
    }
    try {
      const removed = previewCache.clearAllCacheSync();
      return { ok: true, removed, stats: previewCache.getCacheStats() };
    } catch (error) {
      return { ok: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle('open-external', async (_event, payload) => {
    const raw = typeof payload?.url === 'string' ? payload.url.trim() : '';
    if (!/^https?:\/\//i.test(raw)) return { ok: false, error: '仅支持打开 http/https 链接' };
    try {
      await shell.openExternal(raw);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle('clipboard:write-text', (_event, payload) => {
    const text = typeof payload?.text === 'string' ? payload.text.slice(0, 512) : '';
    if (!text) return { ok: false };
    try {
      clipboard.writeText(text);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: getErrorMessage(error) };
    }
  });

  ipcMain.handle('map:test-tianditu', async (_event, payload) => {
    const token = typeof payload?.token === 'string' ? payload.token.trim() : '';
    if (!token) return { ok: false, error: '请先填写天地图 Token' };
    const testUrl = `https://t0.tianditu.gov.cn/DataServer?T=vec_w&x=0&y=0&l=1&tk=${encodeURIComponent(token)}`;
    const ua =
      (runtime.mainWindow && !runtime.mainWindow.isDestroyed() ? runtime.mainWindow.webContents.getUserAgent() : '') ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    try {
      const response = await netServices.fetchResponseWithTimeout(testUrl, 7000, {
        headers: { 'User-Agent': ua },
        throwOnHttpError: false,
      });
      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      if (!response.ok) {
        let detail = '';
        try {
          const text = (await response.text()).trim();
          const parsed = JSON.parse(text);
          detail = parsed.resolve || parsed.msg || text;
        } catch {
          // 忽略非 JSON 响应体。
        }
        if (response.status === 403) {
          return {
            ok: false,
            error: detail
              ? `天地图返回 403：${detail}`
              : '天地图拒绝访问（HTTP 403）：请确认 Token 有效、类型为「浏览器端」且未限制 Referer 白名单',
          };
        }
        return { ok: false, error: `天地图返回 HTTP ${response.status}${detail ? `：${detail}` : ''}` };
      }
      if (!contentType.startsWith('image/')) {
        const text = (await response.text()).slice(0, 120).trim();
        return { ok: false, error: `天地图未返回瓦片图像（${contentType || '未知类型'}${text ? `：${text}` : ''}）` };
      }
      return { ok: true, message: '连接成功，天地图 Token 可正常获取瓦片' };
    } catch (error) {
      const message = error?.name === 'AbortError' ? '请求超时，请检查网络或代理设置' : getErrorMessage(error);
      return { ok: false, error: `连接失败：${message}` };
    }
  });

  ipcMain.handle('map:search-place', async (_event, payload) => {
    const engine = payload?.engine === 'tianditu' ? 'tianditu' : 'nominatim';
    const query = typeof payload?.query === 'string' ? payload.query.trim().slice(0, 200) : '';
    if (!query) return { ok: false, error: '请输入搜索关键词', results: [] };

    const preferLocal = settingsStore.getSettings().mapServices?.preferLocalGazetteer !== false;

    if (preferLocal) {
      const exactMatches = await gazetteerService.searchExact(query);
      if (exactMatches.length > 0) {
        return { ok: true, results: exactMatches, localResults: [], source: 'local-exact' };
      }
    }

    const task = mapSearchQueue.then(async () => {
      const waitMs = Math.max(0, lastMapSearchAt + MAP_SEARCH_MIN_INTERVAL_MS - Date.now());
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      lastMapSearchAt = Date.now();
      let remoteRes;
      try {
        remoteRes = await netServices.executeMapSearch(engine, query);
      } catch (error) {
        remoteRes = { ok: false, networkError: true, error: getErrorMessage(error), results: [] };
      }

      if (!preferLocal) return remoteRes;
      const approxLocal = await gazetteerService.searchApprox(query, {
        minScore: gazetteerService.APPROX_MIN_SCORE,
        limit: 2,
      });

      if (remoteRes?.ok) {
        const remoteList = Array.isArray(remoteRes.results) ? remoteRes.results : [];
        if (remoteList.length >= 2) {
          return { ok: true, results: remoteList, localResults: approxLocal, source: 'remote' };
        }
        if (remoteList.length === 1) {
          return { ok: true, results: remoteList, localResults: [], source: 'remote' };
        }
        if (approxLocal.length > 0) {
          return { ok: true, results: [], localResults: approxLocal, remoteNotice: '无远程结果', source: 'local-fallback' };
        }
        return remoteRes;
      }

      if (approxLocal.length > 0) {
        const notice = remoteRes?.missingToken ? '未配置远程搜索 Token' : '无法连接网络（远程搜索失败）';
        return {
          ok: true,
          results: [],
          localResults: approxLocal,
          remoteNotice: notice,
          remoteError: remoteRes?.error || '',
          source: 'local-fallback',
        };
      }
      return remoteRes;
    });
    mapSearchQueue = task.catch(() => {});
    return task;
  });

  ipcMain.handle('location:get-current', async () => netServices.resolveIpLocation());

  ipcMain.handle('geo:get-elevation', async (_event, payload) => {
    const latitude = toFiniteNumberOrNull(payload?.latitude);
    const longitude = toFiniteNumberOrNull(payload?.longitude);
    if (latitude === null || longitude === null) return { ok: false };
    const elevation = await netServices.resolveElevation(latitude, longitude);
    if (elevation === null) return { ok: false };
    return { ok: true, elevation: Math.round(elevation * 10) / 10 };
  });

  ipcMain.handle('geo:reverse-geocode', async (_event, payload) => {
    if (!reverseGeoService) return { ok: false, display: '' };
    const latitude = toFiniteNumberOrNull(payload?.latitude);
    const longitude = toFiniteNumberOrNull(payload?.longitude);
    if (latitude === null || longitude === null) return { ok: false, display: '' };
    return reverseGeoService.reverseGeocode(latitude, longitude, {
      allowRemote: payload?.allowRemote !== false,
      dropIfRateLimited: Boolean(payload?.dropIfRateLimited),
    });
  });

  ipcMain.handle('geo:reverse-geocode-batch', async (_event, payload) => {
    if (!reverseGeoService) return { ok: false, results: {}, pending: [] };
    const points = Array.isArray(payload?.points) ? payload.points : [];
    return reverseGeoService.reverseGeocodeBatch(points, {
      allowRemote: Boolean(payload?.allowRemote),
    });
  });

  ipcMain.handle('gps:confirm-convert-gcj-overseas', async (_event, payload) => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { confirmed: false };
    const overseasCount = Math.max(0, Number(payload?.overseasCount) || 0);
    const totalCount = Math.max(overseasCount, Number(payload?.totalCount) || 0);
    if (overseasCount <= 0) return { confirmed: true };
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '包含中国境外坐标',
      message:
        totalCount > 1
          ? `所选 ${totalCount} 张照片中有 ${overseasCount} 张包含中国境外坐标，是否继续？`
          : '当前照片包含中国境外坐标，是否继续按 GCJ-02 还原为 WGS-84？',
      detail:
        'GCJ-02 偏移通常用于中国境内地图；若这些照片确实由高德等国内地图的境外服务标注，可选择「继续转换」强制换算（仅写入内存，不修改原文件，支持 Ctrl+Z 撤销）。',
      buttons: ['取消', '继续转换'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: response === 1 };
  });

  ipcMain.handle('edit:set-state', (_event, payload) => {
    const inPreview = Boolean(payload?.inTrackPreview);
    const inExpanded = Boolean(payload?.inPreviewExpanded);
    const prevFrozen = Boolean(runtime.trackPreviewActive || runtime.previewExpandedActive);
    const prevExpanded = Boolean(runtime.previewExpandedActive);
    runtime.trackPreviewActive = inPreview;
    runtime.previewExpandedActive = inExpanded;
    runtime.trackPendingUnsaved = Boolean(payload?.hasPendingTrackMatch);
    const modalFrozen = Boolean(inPreview || inExpanded);
    if (prevFrozen !== modalFrozen || prevExpanded !== inExpanded) {
      if (typeof menuWindow.syncTrackPreviewMenu === 'function') {
        menuWindow.syncTrackPreviewMenu();
      } else {
        menuWindow.syncFolderMenu?.();
        menuWindow.syncSaveGpsMenu?.();
      }
    }
    const menu = Menu.getApplicationMenu();
    const setEnabled = (id, value) => {
      const item = menu?.getMenuItemById(id);
      if (item && value !== undefined) item.enabled = !modalFrozen && Boolean(value);
    };
    setEnabled('edit-undo', payload?.canUndo);
    setEnabled('edit-redo', payload?.canRedo);
    setEnabled('edit-copy-gps', payload?.canCopyGps);
    setEnabled('edit-paste-gps', payload?.canPasteGps);
    setEnabled('edit-cancel-copy-gps', payload?.canCancelCopyGps);
    setEnabled('edit-input-gps', payload?.canInputGps);
    setEnabled('edit-import-track', payload?.canImportTrack);
    setEnabled('edit-convert-gcj-to-wgs', payload?.canConvertGcjToWgs);
    setEnabled('edit-clear-gps', payload?.canClearGps);
    return { ok: true };
  });

  ipcMain.handle('track:open-and-parse', async () => {
    if (runtime.folderBusy || runtime.folderLoading || runtime.gpsSaving) {
      return {
        canceled: false,
        ok: false,
        error: '正在后台读取或保存照片信息，请等待完成后再导入轨迹',
      };
    }
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择 GPX / KML 轨迹文件',
      buttonLabel: '打开轨迹',
      defaultPath: settingsStore.getFolderDialogDefaultPath(),
      properties: ['openFile'],
      filters: [{ name: '轨迹文件 (GPX / KML)', extensions: ['gpx', 'kml'] }],
    });

    if (picked.canceled || !Array.isArray(picked.filePaths) || picked.filePaths.length === 0) {
      return { canceled: true };
    }

    const filePath = picked.filePaths[0];
    const ext = path.extname(filePath).toLowerCase();
    if (ext !== '.gpx' && ext !== '.kml') {
      return { canceled: false, ok: false, error: '仅支持 .gpx 或 .kml 轨迹文件' };
    }

    settingsStore.rememberDialogDir(path.dirname(filePath));

    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) return { canceled: false, ok: false, error: '所选路径不是有效文件' };
      if (stat.size > MAX_TRACK_FILE_BYTES) {
        return { canceled: false, ok: false, error: '轨迹文件超过 20 MB 大小限制，无法解析' };
      }
      const parsed = await parseTrackFileAsync(filePath, ext);
      if (!parsed.ok) {
        return { canceled: false, ok: false, error: parsed.error || '轨迹文件解析失败' };
      }
      return {
        canceled: false,
        ok: true,
        fileName: path.basename(filePath),
        format: parsed.format,
        detectedOffsetMin: parsed.detectedOffsetMin,
        pointCount: parsed.pointCount,
        points: parsed.points,
      };
    } catch (error) {
      return { canceled: false, ok: false, error: `读取轨迹文件失败：${getErrorMessage(error)}` };
    }
  });

  ipcMain.handle('gps:confirm-clear', async (_event, payload) => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { confirmed: false };
    const total = Number(payload?.total) || 0;
    const diskCount = Number(payload?.diskCount) || 0;
    if (total === 0) return { confirmed: false };
    const detailLines = [];
    if (diskCount > 0) {
      detailLines.push(`其中 ${diskCount} 张照片包含已写入磁盘的 GPS 信息，将从原文件 EXIF 或伴生 .xmp 文件中永久移除经纬度与海拔。`);
      detailLines.push('此操作不可逆，无法通过撤销恢复。');
    } else {
      detailLines.push('选中的照片仅包含尚未写入文件的临时 GPS 坐标，清除后将直接从内存中移除，且不可撤销。');
    }
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '清除 GPS 坐标',
      message: `确定清除 ${total} 张照片的 GPS 坐标与海拔信息吗？`,
      detail: detailLines.join('\n'),
      buttons: ['取消', '确认清除'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: response === 1 };
  });

  ipcMain.handle('gps:clear-files', async (_event, payload) => {
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const results = [];
    const xmpBatchState = { autoReloadAll: false, canceled: false };
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (xmpBatchState.canceled) {
        results.push({ index: item?.index, ok: false, canceled: true, error: '已取消，未清除' });
        continue;
      }
      const filePath = typeof item?.filePath === 'string' ? item.filePath : '';
      const clearDisk = Boolean(item?.clearDisk && filePath);
      if (!clearDisk) {
        results.push({ index: item?.index, ok: true, kind: 'memory' });
        continue;
      }
      if (!gpsWriter.isPathInsideCurrentFolder(filePath)) {
        results.push({ index: item?.index, ok: false, error: '文件路径不在当前打开的文件夹内或格式不支持' });
        continue;
      }
      const ext = path.extname(filePath).toLowerCase();
      const isSidecarRaw = SIDECAR_RAW_EXTENSIONS.has(ext);
      let xmpReloaded = false;
      try {
        if (isSidecarRaw) {
          const check = await gpsWriter.verifyAndReloadExternalXmp(filePath, '清除 GPS', xmpBatchState);
          if (check.action === 'cancel') {
            results.push({ index: item?.index, ok: false, kind: 'xmp-sidecar', canceled: true, error: '检测到 XMP 被外部修改，已取消清除' });
            continue;
          }
          if (check.action === 'skip') {
            results.push({ index: item?.index, ok: false, kind: 'xmp-sidecar', skipped: true, error: `检测到${check.reason}，已跳过清除` });
            continue;
          }
          xmpReloaded = Boolean(check.reloaded);

          const sidecarPath = gpsWriter.findSidecarPath(filePath);
          if (!sidecarPath) {
            if (item?.gpsSource === 'raw') {
              results.push({
                index: item?.index,
                ok: false,
                kind: 'raw-embedded',
                rawEmbedded: true,
                error: 'GPS 位于 RAW 原文件内部，为保护原片程序不会修改 RAW 文件',
              });
              continue;
            }
            results.push({ index: item?.index, ok: true, kind: 'memory', xmpReloaded });
            continue;
          }
          const backupRes = await gpsWriter.withFileBackup(sidecarPath, async () => {
            const cleared = await exiftool.runExifToolArgs(['-overwrite_original', '-gps:all=', sidecarPath]);
            if (cleared.code !== 0) return { ok: false, error: cleared.error };
            return { ok: true };
          });
          if (!backupRes || !backupRes.ok) {
            results.push({ index: item?.index, ok: false, kind: 'xmp-sidecar', error: backupRes?.error || '清除失败' });
            continue;
          }

          let embeddedGps = null;
          try {
            const rawMetaList = await exiftool.readExifBatchOnce([filePath]);
            embeddedGps = parseGps(Array.isArray(rawMetaList) ? rawMetaList[0] : null);
          } catch {
            embeddedGps = null;
          }

          if (runtime.folderSnapshot) {
            const itemKey = normalizePathKey(filePath);
            const snapEntry = runtime.folderSnapshot.images.find((entry) => normalizePathKey(entry.path) === itemKey);
            try {
              const stat = await fs.stat(filePath);
              const nextSize = stat.size;
              const nextModifiedAt = stat.mtime.toISOString();
              if (snapEntry) {
                const nextImage = {
                  ...snapEntry.result,
                  size: nextSize,
                  modifiedAt: nextModifiedAt,
                  gps: embeddedGps,
                  gpsSource: embeddedGps ? 'raw' : null,
                  hasGps: Boolean(embeddedGps),
                };
                snapEntry.result = nextImage;
                snapEntry.signature = folderLoader.buildImageSignature(nextImage);
                snapEntry.xmpSnapshot = await gpsWriter.captureXmpSnapshotAsync(filePath);
              }
              previewCache.updateCacheEntryMetadataAfterSave(filePath, nextSize, nextModifiedAt);
            } catch {
              // 忽略 stat 失败。
            }
          }

          if (embeddedGps || item?.gpsSource === 'raw') {
            results.push({
              index: item?.index,
              ok: false,
              kind: 'raw-embedded',
              rawEmbedded: true,
              xmpCleared: true,
              embeddedGps,
              xmpReloaded,
              error: '已清除伴生 .xmp 中的 GPS，但 RAW 原文件内部仍自带 GPS（程序不会修改 RAW 原文件）',
            });
            continue;
          }
          results.push({ index: item?.index, ok: true, kind: 'xmp-sidecar', xmpReloaded });
          continue;
        } else {
          const backupRes = await gpsWriter.withFileBackup(filePath, async () => {
            const cleared = await exiftool.runExifToolArgs(['-overwrite_original', '-gps:all=', filePath]);
            if (cleared.code !== 0) return { ok: false, error: cleared.error };
            return { ok: true };
          });
          if (!backupRes || !backupRes.ok) {
            results.push({ index: item?.index, ok: false, kind: 'original', error: backupRes?.error || '清除失败' });
            continue;
          }
        }
        if (runtime.folderSnapshot) {
          const itemKey = normalizePathKey(filePath);
          const snapEntry = runtime.folderSnapshot.images.find((entry) => normalizePathKey(entry.path) === itemKey);
          try {
            const stat = await fs.stat(filePath);
            const nextSize = stat.size;
            const nextModifiedAt = stat.mtime.toISOString();
            if (snapEntry) {
              const nextImage = {
                ...snapEntry.result,
                size: nextSize,
                modifiedAt: nextModifiedAt,
                gps: null,
                gpsSource: null,
                hasGps: false,
              };
              snapEntry.result = nextImage;
              snapEntry.signature = folderLoader.buildImageSignature(nextImage);
            }
            previewCache.updateCacheEntryMetadataAfterSave(filePath, nextSize, nextModifiedAt);
          } catch {
            // 忽略 stat 失败。
          }
        }
        results.push({ index: item?.index, ok: true, kind: 'original', xmpReloaded });
      } catch (error) {
        results.push({
          index: item?.index,
          ok: false,
          kind: isSidecarRaw ? 'xmp-sidecar' : 'original',
          ...exiftool.describeExifToolError(error),
        });
      }
    }
    return { ok: true, results };
  });

  ipcMain.on('gps:set-dirty', (_event, dirty) => {
    runtime.gpsDirty = Boolean(dirty);
    menuWindow.syncSaveGpsMenu();
  });

  ipcMain.handle('gps:confirm-save', async (_event, payload) => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { confirmed: false };
    const items = Array.isArray(payload?.items) ? payload.items : [];
    if (items.length === 0) return { confirmed: false };

    let regularCount = 0;
    let rawCount = 0;
    let missingCount = 0;
    for (const item of items) {
      const filePath = typeof item?.filePath === 'string' ? item.filePath : '';
      if (!filePath) {
        missingCount += 1;
        continue;
      }
      if (SIDECAR_RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase())) rawCount += 1;
      else regularCount += 1;
    }

    const detailLines = [];
    if (regularCount > 0) {
      detailLines.push(`· 常规格式与 DNG ${regularCount} 张：直接写入原文件，其他 EXIF 数据保持不变；原文件会被修改，无法自动恢复。`);
    }
    if (rawCount > 0) {
      detailLines.push(`· 专有 RAW ${rawCount} 张：写入或更新同目录同名 .xmp 伴生文件，不修改原文件。`);
    }
    if (missingCount > 0) {
      detailLines.push(`· 无磁盘文件 ${missingCount} 张（如演示数据）：没有可写入的文件，将标记为失败。`);
    }
    detailLines.push('', '保存过程中请勿关闭程序，结束后会显示详细结果。');

    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '确认保存 GPS',
      message: `确定将 ${items.length} 张照片的 GPS 坐标写入文件吗？`,
      detail: detailLines.join('\n'),
      buttons: ['取消', '确认写入'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: response === 1 };
  });

  ipcMain.handle('gps:save-files', async (event, payload) => {
    const items = Array.isArray(payload?.items) ? payload.items : [];
    if (items.length === 0) return { ok: false, error: '没有需要保存的坐标赋值', results: [] };
    if (runtime.gpsSaving) return { ok: false, error: '正在保存 GPS，请稍候', results: [] };

    runtime.gpsSaving = true;
    runtime.saveCancelled = false;
    menuWindow.syncSaveGpsMenu();
    const results = [];
    const makeResult = (item, result) => ({
      index: item?.index,
      latitude: Number(item?.latitude),
      longitude: Number(item?.longitude),
      altitude: item?.altitude === null || item?.altitude === undefined ? null : Number(item.altitude),
      ...result,
    });

    try {
      const xmpBatchState = { autoReloadAll: false, canceled: false };
      for (let i = 0; i < items.length; i += 1) {
        if (runtime.saveCancelled || xmpBatchState.canceled) {
          for (let j = i; j < items.length; j += 1) {
            results.push(makeResult(items[j], { ok: false, error: '已取消，未写入', canceled: true }));
          }
          break;
        }

        const item = items[i];
        if (event.sender && !event.sender.isDestroyed()) {
          event.sender.send('gps:save-progress', {
            current: i + 1,
            total: items.length,
            fileName: String(item?.fileName || ''),
            index: item?.index,
            canceled: runtime.saveCancelled,
          });
        }
        const result = await gpsWriter.saveItemGps(item, xmpBatchState);
        if (xmpBatchState.canceled) runtime.saveCancelled = true;
        if (result.ok && runtime.folderSnapshot && item?.filePath) {
          const itemKey = normalizePathKey(item.filePath);
          const snapEntry = runtime.folderSnapshot.images.find((entry) => normalizePathKey(entry.path) === itemKey);
          if (snapEntry) {
            try {
              const stat = await fs.stat(item.filePath);
              const nextSize = stat.size;
              const nextModifiedAt = stat.mtime.toISOString();
              const nextImage = {
                ...snapEntry.result,
                size: nextSize,
                modifiedAt: nextModifiedAt,
                gps: {
                  latitude: Number(item.latitude),
                  longitude: Number(item.longitude),
                  altitude: item.altitude === null || item.altitude === undefined ? null : Number(item.altitude),
                },
                gpsSource: result.kind === 'xmp-sidecar' ? 'xmp' : 'exif',
                hasGps: true,
              };
              snapEntry.result = nextImage;
              snapEntry.signature = folderLoader.buildImageSignature(nextImage);
              if (SIDECAR_RAW_EXTENSIONS.has(path.extname(item.filePath).toLowerCase())) {
                snapEntry.xmpSnapshot = await gpsWriter.captureXmpSnapshotAsync(item.filePath);
              }
              previewCache.updateCacheEntryMetadataAfterSave(item.filePath, nextSize, nextModifiedAt);
            } catch {
              // 忽略 stat 失败。
            }
          }
        }
        results.push(makeResult(item, result));
      }
      return {
        ok: true,
        results,
        canceled: runtime.saveCancelled,
        timedOut: results.some((item) => item.timedOut === true),
      };
    } catch (error) {
      return {
        ok: false,
        error: `保存 GPS 时发生错误：${getErrorMessage(error)}`,
        results,
        canceled: runtime.saveCancelled,
      };
    } finally {
      runtime.gpsSaving = false;
      runtime.saveCancelled = false;
      menuWindow.syncSaveGpsMenu();
    }
  });

  ipcMain.handle('gps:cancel-save', () => {
    if (!runtime.gpsSaving) return { ok: false, error: '当前没有正在进行的保存' };
    runtime.saveCancelled = true;
    exiftool.killActiveExifTool();
    return { ok: true };
  });

  ipcMain.handle('gps:show-save-result', async (_event, payload) => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const allowedTypes = new Set(['none', 'info', 'error', 'question', 'warning']);
    const type = allowedTypes.has(payload?.type) ? payload.type : 'info';
    await dialog.showMessageBox(mainWindow, {
      type,
      title: String(payload?.title || '保存 GPS'),
      message: String(payload?.message || ''),
      detail: String(payload?.detail || ''),
      buttons: ['确定'],
      defaultId: 0,
      noLink: true,
    });
    return { ok: true };
  });

  ipcMain.handle('explorer:list-roots', async () => {
    try {
      if (process.platform === 'win32') {
        const roots = await explorerService.listRootsWindows();
        return { ok: true, roots };
      }
      const home = os.homedir();
      return {
        ok: true,
        roots: [
          { name: '主目录', path: home, kind: 'drive', isNetwork: false, remotePath: '' },
          { name: '根目录 (/)', path: '/', kind: 'drive', isNetwork: false, remotePath: '' },
        ],
      };
    } catch (error) {
      return { ok: false, roots: [], error: getErrorMessage(error) };
    }
  });

  ipcMain.handle('explorer:list-subdirs', async (_event, payload) => {
    const dirPath = typeof payload?.dirPath === 'string' ? payload.dirPath.trim() : '';
    if (!dirPath) return { ok: false, entries: [], error: '目录路径为空' };
    return explorerService.listSubdirs(dirPath, Boolean(payload?.isNetwork));
  });

  ipcMain.handle('explorer:show-alert', async (_event, payload) => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    await dialog.showMessageBox(mainWindow, {
      type: payload?.type === 'error' ? 'error' : 'warning',
      title: String(payload?.title || '无法访问文件夹'),
      message: String(payload?.message || '访问文件夹失败'),
      detail: String(payload?.detail || ''),
      buttons: ['确定'],
      defaultId: 0,
      noLink: true,
    });
    return { ok: true };
  });

  ipcMain.handle('folder:open-path', async (event, payload) => {
    const folderPath = typeof payload?.folderPath === 'string' ? payload.folderPath.trim() : '';
    if (!folderPath) return { canceled: true, error: '文件夹路径无效' };
    if (runtime.folderBusy) {
      return { canceled: true, error: '正在载入或刷新文件夹，请稍候再试' };
    }

    const isNet = Boolean(payload?.isNetwork) || explorerService.isNetworkTargetPath(folderPath);
    if (isNet && process.platform === 'win32') {
      const probe = await explorerService.probeNetworkDirAccess(folderPath);
      if (!probe.ok) {
        return { canceled: true, timedOut: Boolean(probe.timedOut), error: probe.error };
      }
    } else {
      try {
        const stat = await fs.stat(folderPath);
        if (!stat.isDirectory()) return { canceled: true, error: '目标路径不是有效的文件夹' };
      } catch (error) {
        return { canceled: true, error: `无法访问该文件夹：${getErrorMessage(error)}` };
      }
    }

    return openFolderSession(folderPath, event.sender, {
      isNetwork: isNet,
      canceledOnError: true,
    });
  });

  ipcMain.handle('gps:confirm-reload', async (_event, payload) => {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return { confirmed: false };
    const unsavedCount = Math.max(1, Number(payload?.unsavedCount) || 1);
    const totalCount = Math.max(unsavedCount, Number(payload?.totalCount) || unsavedCount);
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: '确认重新读取 GPS 信息',
      message: `所选的 ${totalCount} 张照片中，有 ${unsavedCount} 张存在尚未保存的临时 GPS 修改。`,
      detail: '重新读取文件 EXIF 或伴生 .xmp 中的 GPS 信息将放弃这些未保存的修改，是否继续？',
      buttons: ['取消', '放弃未保存修改并重新读取'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return { confirmed: response === 1 };
  });

  ipcMain.handle('gps:reload-files', async (_event, payload) => {
    if (runtime.folderLoading) {
      return { ok: false, error: '文件夹正在载入中，请稍后再试' };
    }
    const rawPaths = Array.isArray(payload?.filePaths) ? payload.filePaths : [];
    const uniquePaths = [];
    const seen = new Set();
    for (const raw of rawPaths) {
      if (typeof raw !== 'string' || !raw) continue;
      if (!gpsWriter.isPathInsideCurrentFolder(raw)) continue;
      const key = normalizePathKey(raw);
      if (seen.has(key)) continue;
      seen.add(key);
      uniquePaths.push(raw);
    }
    if (uniquePaths.length === 0) {
      return { ok: false, error: '没有可重新读取的有效本地照片' };
    }

    try {
      const metadata = await exiftool.readExifBatchOnce(uniquePaths, {
        tags: ['-SourceFile', '-FileName', '-GPSLatitude', '-GPSLongitude', '-GPSAltitude', '-GPSAltitudeRef'],
        fast: true,
      });
      const byPath = new Map();
      const byName = new Map();
      for (const entry of metadata) {
        if (!entry) continue;
        if (entry.SourceFile) byPath.set(normalizePathKey(entry.SourceFile), entry);
        if (entry.FileName) byName.set(String(entry.FileName).toLowerCase(), entry);
      }

      // 专有 RAW 优先读取同名 .xmp 伴生文件中的 GPS
      const sidecarPairs = [];
      for (const filePath of uniquePaths) {
        if (!SIDECAR_RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase())) continue;
        const sidecar = gpsWriter.findSidecarPath(filePath);
        if (sidecar) sidecarPairs.push({ filePath, sidecar });
      }
      const xmpGpsByPhotoKey = new Map();
      if (sidecarPairs.length > 0) {
        try {
          const readSidecar =
            typeof exiftool.readSidecarGpsBatch === 'function'
              ? exiftool.readSidecarGpsBatch
              : exiftool.readExifBatch;
          const sidecarMeta = await readSidecar(sidecarPairs.map((pair) => pair.sidecar));
          const bySidecar = new Map();
          for (const entry of sidecarMeta) {
            if (entry?.SourceFile) bySidecar.set(normalizePathKey(entry.SourceFile), entry);
          }
          for (const pair of sidecarPairs) {
            const entry = bySidecar.get(normalizePathKey(pair.sidecar));
            const xmpGps = parseGps(entry);
            if (xmpGps) xmpGpsByPhotoKey.set(normalizePathKey(pair.filePath), xmpGps);
          }
        } catch {
          // 伴生文件读取失败时回退 RAW 本体 GPS。
        }
      }

      const snapByKey = new Map();
      if (runtime.folderSnapshot && Array.isArray(runtime.folderSnapshot.images)) {
        for (const item of runtime.folderSnapshot.images) {
          snapByKey.set(normalizePathKey(item.path), item);
        }
      }

      const results = [];
      for (const filePath of uniquePaths) {
        const key = normalizePathKey(filePath);
        const ext = path.extname(filePath).toLowerCase();
        const isSidecarRaw = SIDECAR_RAW_EXTENSIONS.has(ext);
        const meta = byPath.get(key) || byName.get(path.basename(filePath).toLowerCase()) || null;
        const xmpGps = isSidecarRaw ? xmpGpsByPhotoKey.get(key) || null : null;
        const rawOrExifGps = parseGps(meta);

        let gps = null;
        let gpsSource = null;
        if (xmpGps) {
          gps = xmpGps;
          gpsSource = 'xmp';
        } else if (rawOrExifGps) {
          gps = rawOrExifGps;
          gpsSource = isSidecarRaw ? 'raw' : 'exif';
        }

        // 同步更新 folderSnapshot 与缓存元数据，确保 XMP 外部改写检测和二次打开缓存保持一致。
        try {
          const stat = await fs.stat(filePath);
          const nextModifiedAt = stat.mtime.toISOString();
          previewCache.updateCacheEntryMetadataAfterSave(filePath, stat.size, nextModifiedAt);
          const snap = snapByKey.get(key);
          if (snap) {
            snap.xmpSnapshot = gpsWriter.captureXmpSnapshotSync(filePath);
            snap.signature = folderLoader.buildImageSignature({
              path: filePath,
              size: stat.size,
              modifiedAt: nextModifiedAt,
            });
            if (snap.result) {
              snap.result.gps = gps;
              snap.result.gpsSource = gpsSource;
              snap.result.hasGps = Boolean(gps);
            }
          }
        } catch {
          // 忽略单个文件 stat 失败。
        }

        results.push({ filePath, ok: true, gps, gpsSource });
      }

      return { ok: true, results };
    } catch (error) {
      return { ok: false, error: getErrorMessage(error) || '重新读取 GPS 信息失败' };
    }
  });

  ipcMain.handle('folder:prioritize-range', async (_event, payload) => {
    const sessionId = Number(payload?.sessionId);
    if (!Number.isInteger(sessionId) || sessionId <= 0) return { ok: false };
    const activeIndex = Number.isInteger(payload?.activeIndex) ? payload.activeIndex : null;
    const startIndex = Number.isInteger(payload?.startIndex) ? payload.startIndex : null;
    const endIndex = Number.isInteger(payload?.endIndex) ? payload.endIndex : null;
    const ok = folderLoader.prioritizeSessionRange({ sessionId, activeIndex, startIndex, endIndex });
    return { ok };
  });

  ipcMain.handle('folder:cancel-load', async (_event, payload) => {
    const sessionId = Number(payload?.sessionId) || 0;
    return folderLoader.cancelFolderLoad(sessionId);
  });

  ipcMain.handle('folder:get-preview', async (_event, payload) => {
    const filePath = typeof payload?.filePath === 'string' ? payload.filePath : '';
    if (!filePath || !gpsWriter.isPathInsideCurrentFolder(filePath)) {
      return { ok: false, error: '文件路径不在当前打开的文件夹内' };
    }
    try {
      return await previewCache.ensureHighResPreview(filePath, runtime.activePreviewDir);
    } catch (error) {
      return { ok: false, error: getErrorMessage(error) };
    }
  });
}

module.exports = {
  registerAllIpcHandlers,
};
