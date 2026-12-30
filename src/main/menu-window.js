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
    const modalFrozen = Boolean(runtime.trackPreviewActive || runtime.previewExpandedActive);
    if (item) {
      item.enabled = !modalFrozen && runtime.gpsDirty && !runtime.gpsSaving && !runtime.folderLoading;
    }
  }

  function syncFolderMenu() {
    const menu = Menu.getApplicationMenu();
    const modalFrozen = Boolean(runtime.trackPreviewActive || runtime.previewExpandedActive);
    const inExpanded = Boolean(runtime.previewExpandedActive);
    const openItem = menu?.getMenuItemById('file-open-folder');
    const closeItem = menu?.getMenuItemById('file-close-folder');
    const refreshItem = menu?.getMenuItemById('file-refresh-folder');
    const settingsItem = menu?.getMenuItemById('file-settings');
    const reloadItem = menu?.getMenuItemById('view-reload');
    const lockLayoutItem = menu?.getMenuItemById('view-lock-layout');
    if (openItem) openItem.enabled = !modalFrozen && !runtime.folderBusy;
    if (closeItem) closeItem.enabled = !modalFrozen && Boolean(runtime.currentFolderPath) && !runtime.folderBusy;
    if (refreshItem) {
      refreshItem.enabled =
        !modalFrozen && Boolean(runtime.currentFolderPath) && !runtime.folderBusy && !runtime.folderLoading;
    }
    if (settingsItem) settingsItem.enabled = !modalFrozen;
    if (reloadItem) reloadItem.enabled = !modalFrozen;
    if (lockLayoutItem) lockLayoutItem.enabled = !inExpanded;
  }

  function syncTrackPreviewMenu() {
    syncFolderMenu();
    syncSaveGpsMenu();
  }

  function collapsePreviewIfExpanded() {
    if (!runtime.previewExpandedActive) return;
    runtime.previewExpandedActive = false;
    syncTrackPreviewMenu();
    sendMenuAction('preview:collapse');
  }

  async function confirmDiscardUnsavedGps(verb) {
    const mainWindow = runtime.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const hasGps = Boolean(runtime.gpsDirty);
    const hasTrack = Boolean(runtime.trackPendingUnsaved);
    let title = '有未保存的 GPS 赋值';
    let message = '有临时 GPS 赋值尚未写入照片';
    let detail = `这些赋值目前只保存在内存中，${verb}后会全部丢失。确定仍要${verb}吗？`;
    if (hasGps && hasTrack) {
      message = '有未保存的临时 GPS 赋值，且当前轨迹匹配/预览尚未应用';
      detail = `未写入照片的临时 GPS 与本次尚未点击“应用”的 GPX/KML 轨迹匹配及精调结果在${verb}后都会丢失。确定仍要${verb}吗？`;
    } else if (hasTrack && !hasGps) {
      title = '轨迹匹配尚未应用';
      message = '当前 GPX / KML 轨迹匹配或地图预览尚未点击“应用”';
      detail = `本次轨迹匹配与地图手动精调结果目前仅在预览内存中，${verb}后将全部丢失。确定仍要${verb}吗？`;
    }
    try {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: ['取消', `仍然${verb}`],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title,
        message,
        detail,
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
            id: 'file-open-folder',
            label: '打开文件夹…',
            accelerator: 'CmdOrCtrl+O',
            enabled: !runtime.trackPreviewActive && !runtime.previewExpandedActive && !runtime.folderBusy,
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
            id: 'file-settings',
            label: '设置…',
            accelerator: 'CmdOrCtrl+,',
            enabled: !runtime.trackPreviewActive && !runtime.previewExpandedActive,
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
            id: 'edit-convert-gcj-to-wgs',
            label: '按 GCJ-02 还原为 WGS-84',
            enabled: false,
            click: () => sendMenuAction('menu:convert-gcj-to-wgs'),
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
        {
          id: 'view-reload',
          role: 'reload',
          label: '重新加载',
          enabled: !runtime.trackPreviewActive && !runtime.previewExpandedActive,
        },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' }
      );
    }
    viewSubmenu.push(
      {
        id: 'view-lock-layout',
        label: '锁定窗口比例',
        type: 'checkbox',
        checked: runtime.layoutLocked,
        enabled: !runtime.previewExpandedActive,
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

    const attachMenuWillShow = (targetMenu) => {
      if (!targetMenu) return;
      if (typeof targetMenu.on === 'function') {
        targetMenu.on('menu-will-show', () => collapsePreviewIfExpanded());
      }
      if (Array.isArray(targetMenu.items)) {
        for (const item of targetMenu.items) {
          if (item?.submenu) attachMenuWillShow(item.submenu);
        }
      }
    };

    const menu = Menu.buildFromTemplate(template);
    attachMenuWillShow(menu);
    Menu.setApplicationMenu(menu);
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
    mainWindow.webContents.on('did-start-loading', () => {
      if (runtime.trackPreviewActive || runtime.previewExpandedActive || runtime.trackPendingUnsaved) {
        runtime.trackPreviewActive = false;
        runtime.previewExpandedActive = false;
        runtime.trackPendingUnsaved = false;
        syncTrackPreviewMenu();
      }
    });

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

    // Windows：放大显示预览图时，点击原生标题栏或菜单栏（含菜单项与菜单栏空白处）均自动复原预览
    if (process.platform === 'win32' && typeof mainWindow.hookWindowMessage === 'function') {
      const WM_NCLBUTTONDOWN = 0x00a1;
      const WM_NCRBUTTONDOWN = 0x00a4;
      const WM_LBUTTONDOWN = 0x0201;
      const WM_RBUTTONDOWN = 0x0204;
      const WM_ENTERMENULOOP = 0x0211;
      const HTCAPTION = 2;
      const HTSYSMENU = 3;
      const HTMENU = 5;
      const handleNcButtonDown = (wParam) => {
        if (!runtime.previewExpandedActive) return;
        let hitTest = 0;
        try {
          if (Buffer.isBuffer(wParam) && wParam.length >= 4) {
            hitTest = wParam.readUInt32LE(0);
          } else if (Number.isFinite(Number(wParam))) {
            hitTest = Number(wParam);
          }
        } catch {
          hitTest = 0;
        }
        if (hitTest === HTCAPTION || hitTest === HTSYSMENU || hitTest === HTMENU) {
          collapsePreviewIfExpanded();
        }
      };
      // Electron Windows 菜单栏由 Chromium Views 绘制在客户区顶部，点击菜单项或菜单栏空白处会触发客户区鼠标消息；
      // 通过比对鼠标屏幕 Y 与 webContents 内容区顶边（contentBounds.y）精确区分菜单栏与网页内容区。
      const handleClientButtonDown = () => {
        if (!runtime.previewExpandedActive) return;
        try {
          const cursor = screen.getCursorScreenPoint();
          const contentBounds = mainWindow.getContentBounds();
          if (cursor && contentBounds && cursor.y < contentBounds.y) {
            collapsePreviewIfExpanded();
          }
        } catch {
          // 忽略坐标读取异常。
        }
      };
      mainWindow.hookWindowMessage(WM_NCLBUTTONDOWN, handleNcButtonDown);
      mainWindow.hookWindowMessage(WM_NCRBUTTONDOWN, handleNcButtonDown);
      mainWindow.hookWindowMessage(WM_LBUTTONDOWN, handleClientButtonDown);
      mainWindow.hookWindowMessage(WM_RBUTTONDOWN, handleClientButtonDown);
      mainWindow.hookWindowMessage(WM_ENTERMENULOOP, () => {
        collapsePreviewIfExpanded();
      });
    }

    mainWindow.on('close', (event) => {
      settingsStore.captureWindowState();
      settingsStore.flushSettings();
      if (runtime.forceClose || (!runtime.gpsDirty && !runtime.trackPendingUnsaved)) return;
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
    syncTrackPreviewMenu,
    collapsePreviewIfExpanded,
    confirmDiscardUnsavedGps,
    confirmUnsavedGpsAction,
    buildApplicationMenu,
    createWindow,
  };
}

module.exports = {
  createMenuWindow,
};
