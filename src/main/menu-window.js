'use strict';

const { app, BrowserWindow, Menu, dialog, screen } = require('electron');
const path = require('node:path');
const { isMac } = require('./constants');

function createMenuWindow({ rootDir, runtime, settingsStore }) {
  function sendMenuAction(channel, payload) {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (payload === undefined) mainWindow.webContents.send(channel);
    else mainWindow.webContents.send(channel, payload);
  }

  function syncSaveGpsMenu() {
    const menu = Menu.getApplicationMenu();
    const item = menu?.getMenuItemById('file-save-gps');
    if (item) item.enabled = runtime.gpsDirty && !runtime.gpsSaving && !runtime.folderLoading;
  }

  function syncFolderMenu() {
    const menu = Menu.getApplicationMenu();
    const closeItem = menu?.getMenuItemById('file-close-folder');
    const refreshItem = menu?.getMenuItemById('file-refresh-folder');
    if (closeItem) closeItem.enabled = Boolean(runtime.currentFolderPath) && !runtime.folderBusy;
    if (refreshItem) refreshItem.enabled = Boolean(runtime.currentFolderPath) && !runtime.folderBusy && !runtime.folderLoading;
  }

  async function confirmDiscardUnsavedGps(verb) {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    try {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: ['取消', `仍然${verb}`],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: '有未保存的 GPS 赋值',
        message: '有临时 GPS 赋值尚未写入照片',
        detail: `这些赋值目前只保存在内存中，${verb}后会全部丢失。确定仍要${verb}吗？`,
      });
      return response === 1;
    } catch {
      return false;
    }
  }

  async function confirmUnsavedGpsAction(verb) {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return 'cancel';
    try {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: ['取消', `不保存并${verb}`, `保存 GPS 并${verb}`],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: '有未保存的 GPS 赋值',
        message: `有临时 GPS 赋值尚未写入照片，${verb}前要如何处理？`,
        detail: `这些赋值目前只保存在内存中，${verb}后会被清除。选择「保存 GPS」会先写入文件再继续。`,
      });
      return response === 2 ? 'save' : response === 1 ? 'discard' : 'cancel';
    } catch {
      return 'cancel';
    }
  }

  function buildApplicationMenu() {
    const settings = settingsStore.getSettings();
    const template = [];

    if (isMac) {
      template.push({
        label: app.name,
        submenu: [
          { role: 'about', label: '关于 FutoGeo' },
          { type: 'separator' },
          { role: 'hide', label: '隐藏 FutoGeo' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '显示全部' },
          { type: 'separator' },
          { role: 'quit', label: '退出 FutoGeo' },
        ],
      });
    }

    template.push(
      {
        label: '文件',
        submenu: [
          {
            label: '打开文件夹…',
            accelerator: 'CmdOrCtrl+O',
            click: () => sendMenuAction('menu:open-folder'),
          },
          {
            id: 'file-refresh-folder',
            label: '刷新当前文件夹',
            accelerator: 'F5',
            enabled: Boolean(runtime.currentFolderPath) && !runtime.folderBusy && !runtime.folderLoading,
            click: () => sendMenuAction('menu:refresh-folder'),
          },
          {
            id: 'file-close-folder',
            label: '关闭文件夹',
            enabled: Boolean(runtime.currentFolderPath) && !runtime.folderBusy,
            click: () => sendMenuAction('menu:close-folder'),
          },
          {
            id: 'file-save-gps',
            label: '保存 GPS 到文件',
            accelerator: 'CmdOrCtrl+S',
            enabled: runtime.gpsDirty && !runtime.gpsSaving && !runtime.folderLoading,
            click: () => sendMenuAction('menu:save-gps'),
          },
          { type: 'separator' },
          {
            label: '设置…',
            accelerator: 'CmdOrCtrl+,',
            click: () => sendMenuAction('menu:settings'),
          },
          {
            label: '关于 FutoGeo…',
            click: () => {
              const mainWindow = runtime.mainWindow;
              if (!mainWindow || mainWindow.isDestroyed()) return;
              const version = app.getVersion() || '1.2.0';
              dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: '关于 FutoGeo',
                message: `FutoGeo v${version}`,
                detail: [
                  '轻量级照片 GPS 地理标记桌面工具',
                  '',
                  `Electron：${process.versions.electron}`,
                  `Chromium：${process.versions.chrome}`,
                  `Node.js：${process.versions.node}`,
                  `平台：${process.platform} (${process.arch})`,
                  '许可协议：MITNC-1.0 (LicenseRef-MITNC-1.0)',
                ].join('\n'),
                buttons: ['确定'],
                defaultId: 0,
                noLink: true,
              }).catch(() => {});
            },
          },
          { type: 'separator' },
          isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出' },
        ],
      },
      {
        label: '编辑',
        submenu: [
          {
            id: 'edit-undo',
            label: '撤销',
            accelerator: 'CmdOrCtrl+Z',
            enabled: false,
            click: () => sendMenuAction('menu:undo'),
          },
          {
            id: 'edit-redo',
            label: '重做',
            accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y',
            enabled: false,
            click: () => sendMenuAction('menu:redo'),
          },
          { type: 'separator' },
          {
            id: 'edit-copy-gps',
            label: '复制 GPS 信息',
            enabled: false,
            click: () => sendMenuAction('menu:copy-gps'),
          },
          {
            id: 'edit-paste-gps',
            label: '粘贴 GPS 信息',
            enabled: false,
            click: () => sendMenuAction('menu:paste-gps'),
          },
          {
            id: 'edit-cancel-copy-gps',
            label: '取消复制',
            enabled: false,
            click: () => sendMenuAction('menu:cancel-copy-gps'),
          },
          { type: 'separator' },
          {
            id: 'edit-input-gps',
            label: '输入/修改 GPS 坐标…',
            enabled: false,
            click: () => sendMenuAction('menu:input-gps'),
          },
          {
            id: 'edit-import-track',
            label: '导入 GPX / KML 匹配 GPS…',
            enabled: false,
            click: () => sendMenuAction('menu:import-track'),
          },
          {
            id: 'edit-clear-gps',
            label: '清除 GPS 坐标',
            enabled: false,
            click: () => sendMenuAction('menu:clear-gps'),
          },
        ],
      }
    );

    const viewSubmenu = [];
    if (process.argv.includes('--dev')) {
      viewSubmenu.push(
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' }
      );
    }
    viewSubmenu.push(
      {
        label: '锁定窗口比例',
        type: 'checkbox',
        checked: runtime.layoutLocked,
        click: (menuItem) => {
          runtime.layoutLocked = Boolean(menuItem.checked);
          settings.layout.locked = runtime.layoutLocked;
          settingsStore.schedulePersistSettings(150);
          sendMenuAction('menu:lock-layout', runtime.layoutLocked);
        },
      },
      { type: 'separator' },
      { role: 'togglefullscreen', label: '切换全屏' }
    );
    template.push({ label: '视图', submenu: viewSubmenu });

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  function createWindow() {
    const settings = settingsStore.getSettings();
    const bounds = settingsStore.getInitialWindowBounds();
    const primaryWorkArea = screen.getPrimaryDisplay().workArea;
    const mainWindow = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      minWidth: Math.min(1080, primaryWorkArea.width),
      minHeight: Math.min(700, primaryWorkArea.height),
      show: false,
      title: 'FutoGeo',
      icon: path.join(rootDir, 'assets', 'icon.png'),
      backgroundColor: '#e8ebef',
      autoHideMenuBar: false,
      webPreferences: {
        preload: path.join(rootDir, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    runtime.mainWindow = mainWindow;
    mainWindow.setBounds(bounds);
    mainWindow.setMenuBarVisibility(true);

    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());

    mainWindow.once('ready-to-show', () => {
      if (settings.window.maximized) {
        mainWindow.maximize();
      }
      mainWindow.show();
      setTimeout(() => {
        runtime.windowStateReady = true;
      }, 600);
    });

    ['resize', 'move', 'maximize', 'unmaximize'].forEach((eventName) => {
      mainWindow.on(eventName, () => settingsStore.captureWindowState());
    });

    mainWindow.on('close', (event) => {
      settingsStore.captureWindowState();
      settingsStore.flushSettings();
      if (runtime.forceClose || !runtime.gpsDirty) return;
      event.preventDefault();
      if (runtime.closePromptOpen) return;
      runtime.closePromptOpen = true;
      confirmDiscardUnsavedGps('退出')
        .then((confirmed) => {
          runtime.closePromptOpen = false;
          if (confirmed && runtime.mainWindow && !runtime.mainWindow.isDestroyed()) {
            runtime.forceClose = true;
            runtime.mainWindow.close();
          }
        })
        .catch(() => {
          runtime.closePromptOpen = false;
        });
    });

    mainWindow.on('closed', () => {
      runtime.mainWindow = null;
    });

    mainWindow.loadFile(path.join(rootDir, 'index.html'));

    if (process.argv.includes('--dev')) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  }

  return {
    sendMenuAction,
    syncSaveGpsMenu,
    syncFolderMenu,
    confirmDiscardUnsavedGps,
    confirmUnsavedGpsAction,
    buildApplicationMenu,
    createWindow,
  };
}

module.exports = {
  createMenuWindow,
};
