'use strict';

/**
 * FutoGeo 主进程启动入口：负责组装 src/main/* 领域模块与 Electron 应用生命周期。
 */

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

const { isMac, IMAGE_EXTENSIONS } = require('./src/main/constants');
const { createTrustedIpcChecker, createGuardedIpcMain } = require('./src/main/security');
const { createSettingsStore } = require('./src/main/settings-store');
const { createExifToolService } = require('./src/main/exiftool-pool');
const { createPreviewCache } = require('./src/main/preview-cache');
const { createGpsWriter } = require('./src/main/gps-writer');
const { buildImageSignature, createFolderLoader } = require('./src/main/folder-loader');
const { createNetServices } = require('./src/main/net-services');
const { createExplorerService } = require('./src/main/explorer-service');
const { createGazetteerService } = require('./src/main/gazetteer-service');
const { createReverseGeoService } = require('./src/main/reverse-geo-service');
const { createMenuWindow } = require('./src/main/menu-window');
const { registerAllIpcHandlers } = require('./src/main/ipc-handlers');
const { stopTrackWorker } = require('./src/main/track-worker');

const runtime = {
  mainWindow: null,
  lastOpenedFolder: '',
  currentFolderPath: '',
  folderSnapshot: null,
  folderBusy: false,
  currentLoadSessionId: 0,
  folderLoading: false,
  activePreviewDir: '',
  previewRootReady: false,
  layoutLocked: false,
  windowStateReady: false,
  gpsDirty: false,
  gpsSaving: false,
  trackPreviewActive: false,
  previewExpandedActive: false,
  trackPendingUnsaved: false,
  saveCancelled: false,
  forceClose: false,
  closePromptOpen: false,
  switchPromptOpen: false,
};

const settingsStore = createSettingsStore({ rootDir: __dirname, runtime });
const exiftool = createExifToolService({ getBinExifToolInfo: settingsStore.getBinExifToolInfo });
const previewCache = createPreviewCache({ settingsStore, exiftool, runtime });
const menuWindow = createMenuWindow({ rootDir: __dirname, runtime, settingsStore });
const folderLoader = createFolderLoader({ runtime, settingsStore, exiftool, previewCache, menuWindow });
const gpsWriter = createGpsWriter({ runtime, exiftool, buildImageSignature });
const netServices = createNetServices({
  getSettings: settingsStore.getSettings,
  getMainWindow: () => runtime.mainWindow,
});
const explorerService = createExplorerService({ imageExtensions: IMAGE_EXTENSIONS });
const gazetteerService = createGazetteerService(path.join(__dirname, 'data', 'gazetteer.json'));
const reverseGeoService = createReverseGeoService({
  dataDir: path.join(__dirname, 'data', 'reverse'),
  getSettings: settingsStore.getSettings,
  getUserDataDir: () => app.getPath('userData'),
  getSystemLocale: () => app.getLocale(),
  fetchJsonWithTimeout: netServices.fetchJsonWithTimeout,
});
const isTrustedIpcEvent = createTrustedIpcChecker(path.join(__dirname, 'index.html'));

app.whenReady().then(async () => {
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.futogeo.desktop');
  }

  await settingsStore.loadSettingsAsync();
  settingsStore.applyProxySettings();
  registerAllIpcHandlers(createGuardedIpcMain(ipcMain, isTrustedIpcEvent), {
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
  });
  menuWindow.buildApplicationMenu();
  menuWindow.createWindow();

  // 若用户已启用离线反查，启动空闲时异步预热 manifest + 全球国家分片，避免首次查询阻塞交互
  const revWarmupTimer = setTimeout(() => {
    reverseGeoService.warmUp().catch(() => {});
  }, 1500);
  if (typeof revWarmupTimer.unref === 'function') revWarmupTimer.unref();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      menuWindow.createWindow();
    }
  });
});

app.on('login', (event, _webContents, _request, authInfo, callback) => {
  const proxy = settingsStore.getSettings().general?.proxy;
  if (authInfo?.isProxy && proxy?.enabled && proxy.username) {
    event.preventDefault();
    callback(proxy.username, proxy.password || '');
  }
});

app.on('window-all-closed', () => {
  if (!isMac) {
    app.quit();
  }
});

app.on('will-quit', () => {
  settingsStore.flushSettings();
  previewCache.enforceCacheLimitSync();
  previewCache.saveCacheIndexSync();
  exiftool.stop();
  stopTrackWorker();
  reverseGeoService.flushRemoteCacheSync();
});
