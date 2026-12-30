'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * 注册只向渲染进程传递“菜单被点击”信号的监听器。
 * 不暴露 ipcRenderer 本身，避免渲染进程访问任意 IPC 通道。
 */
function subscribe(channel, callback) {
  if (typeof callback !== 'function') {
    return () => {};
  }
  const listener = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('futoGeo', {
  platform: process.platform,

  /** 启动时自动载入上次退出时的文件夹（不存在则返回 empty: true）。 */
  loadLastFolder: () => ipcRenderer.invoke('folder:load-last'),

  /** 保存 / 读取 / 清除未落盘的临时 GPS 草稿。 */
  saveGpsDraft: (payload) => ipcRenderer.invoke('gps:save-draft', payload),
  loadGpsDraft: (payload) => ipcRenderer.invoke('gps:load-draft', payload),
  clearGpsDraft: (folderPath) => ipcRenderer.invoke('gps:clear-draft', folderPath ? { folderPath } : undefined),
  confirmRestoreGpsDraft: (payload) => ipcRenderer.invoke('gps:confirm-restore-draft', payload),

  /** 打开系统文件夹选择框，并返回文件夹内的图片列表。 */
  openFolder: (options = {}) => ipcRenderer.invoke('dialog:open-folder', options),

  /** 按指定路径打开文件夹（供资源管理器双击或右键使用，网络路径带超时保护）。 */
  openFolderByPath: (folderPath, options = {}) =>
    ipcRenderer.invoke('folder:open-path', { folderPath, isNetwork: Boolean(options?.isNetwork) }),

  /** 资源管理器：列举磁盘分区与已连接网络共享、懒加载子目录、显示超时/错误对话框。 */
  listExplorerRoots: () => ipcRenderer.invoke('explorer:list-roots'),
  listExplorerSubdirs: (dirPath, options = {}) =>
    ipcRenderer.invoke('explorer:list-subdirs', { dirPath, isNetwork: Boolean(options?.isNetwork) }),
  showExplorerAlert: (payload) => ipcRenderer.invoke('explorer:show-alert', payload),

  /** 关闭当前文件夹，释放对它的访问并清空预览缓存。 */
  closeFolder: () => ipcRenderer.invoke('folder:close'),

  /** 增量刷新当前文件夹：复用未变化图片的预览图，移除已删除的照片。 */
  refreshFolder: () => ipcRenderer.invoke('folder:refresh'),

  /** 未保存数据下关闭 / 刷新前的三选一确认，返回 { action: 'save' | 'discard' | 'cancel' }。 */
  confirmFolderAction: (payload) => ipcRenderer.invoke('gps:confirm-folder-action', payload),

  /** 保存前弹出确认对话框，防止误触写入。 */
  confirmSaveGps: (payload) => ipcRenderer.invoke('gps:confirm-save', payload),

  /** 将临时坐标批量写入图片文件或同名 XMP 伴生文件。 */
  saveGpsToFiles: (payload) => ipcRenderer.invoke('gps:save-files', payload),

  /** 弹出原生对话框显示保存结果。 */
  showGpsSaveResult: (payload) => ipcRenderer.invoke('gps:show-save-result', payload),

  /** 接收主进程的批量保存进度。 */
  onGpsSaveProgress: (callback) => subscribe('gps:save-progress', callback),

  /** 请求取消当前批量保存（在途 ExifTool 会被终止，剩余项不写入）。 */
  cancelSaveGps: () => ipcRenderer.invoke('gps:cancel-save'),

  /** 主进程开始扫描文件夹时通知渲染层显示 Loading 遮罩。 */
  onFolderLoadStart: (callback) => subscribe('folder:load-start', callback),

  /** 接收文件夹扫描的分阶段进度（元数据 / 伴生文件 / 预览图）。 */
  onFolderLoadProgress: (callback) => subscribe('folder:load-progress', callback),

  /** 渐进式加载：接收已就绪的照片批次、失败项与加载完成信号。 */
  onFolderItemBatch: (callback) => subscribe('folder:item-batch', callback),
  onFolderItemFailed: (callback) => subscribe('folder:item-failed', callback),
  onFolderLoadComplete: (callback) => subscribe('folder:load-complete', callback),

  /** 视口优先调度：通知主进程将当前点选照片（P0）或可见区间（P1）插队优先读取。 */
  prioritizeFolderLoad: (payload) => ipcRenderer.invoke('folder:prioritize-range', payload),

  /** 取消当前后台渐进加载，保留已就绪的照片并立即允许编辑与保存 GPS。 */
  cancelFolderLoad: (sessionId) => ipcRenderer.invoke('folder:cancel-load', { sessionId }),

  /** 按需获取单张 RAW/TIFF 的高清 PreviewImage（P0 级无缝替换缩略图）。 */
  getHighResPreview: (filePath) => ipcRenderer.invoke('folder:get-preview', { filePath }),

  /** 查询当前是否锁定窗口各区域比例。 */
  getLayoutLocked: () => ipcRenderer.invoke('layout:get-locked'),

  /** 读取上次保存的布局状态（锁定状态、左列宽度比例、预览区高度比例、胶片条高度）。 */
  getLayoutState: () => ipcRenderer.invoke('layout:get-state'),

  /** 保存布局比例（左列宽度、预览区高度、胶片条高度）。 */
  saveLayoutState: (state) => ipcRenderer.invoke('layout:save-state', state),

  /** 读取 / 保存胶片条排序偏好（按生成时间 / 文件名 / 有无 GPS，升序 / 降序）。 */
  getFilmstripSort: () => ipcRenderer.invoke('filmstrip:get-sort'),
  saveFilmstripSort: (state) => ipcRenderer.invoke('filmstrip:save-sort', state),

  /** 读取上次关闭时保存的地图接口、图层类型与视图位置。 */
  getMapState: () => ipcRenderer.invoke('map:get-state'),

  /** 保存当前地图接口、图层类型与视图位置。 */
  saveMapState: (state) => ipcRenderer.invoke('map:save-state', state),

  /** 尝试通过 IP 粗略定位获取当前位置（无可用结果时返回 null）。 */
  getCurrentLocation: () => ipcRenderer.invoke('location:get-current'),

  /** 查询指定 WGS-84 坐标的地面海拔（米），失败时返回 { ok: false }。 */
  getElevation: (latitude, longitude) => ipcRenderer.invoke('geo:get-elevation', { latitude, longitude }),

  /** 反查指定 WGS-84 坐标的地理位置名称（本地离线库 -> 天地图 -> OSM，仅用于界面显示）。 */
  reverseGeocode: (latitude, longitude, options = {}) =>
    ipcRenderer.invoke('geo:reverse-geocode', {
      latitude,
      longitude,
      allowRemote: options?.allowRemote !== false,
      dropIfRateLimited: Boolean(options?.dropIfRateLimited),
    }),

  /** 批量反查坐标列表（优先返回本地离线库与缓存命中项，未命中项标记 pending 供后台 2 秒/次异步拉取）。 */
  reverseGeocodeBatch: (points, options = {}) =>
    ipcRenderer.invoke('geo:reverse-geocode-batch', { points, allowRemote: Boolean(options?.allowRemote) }),

  /** 同步撤销 / 重做菜单项的可用状态。 */
  setEditState: (state) => ipcRenderer.invoke('edit:set-state', state),

  /** 通知主进程是否存在未保存的临时 GPS 赋值（用于退出前提示）。 */
  setGpsDirty: (dirty) => ipcRenderer.send('gps:set-dirty', Boolean(dirty)),

  /** 按 GCJ-02 还原为 WGS-84 时若包含中国境外坐标，弹出确认对话框。 */
  confirmConvertGcjOverseas: (payload) => ipcRenderer.invoke('gps:confirm-convert-gcj-overseas', payload),

  /** 弹出确认对话框，警告用户清除 GPS 操作不可逆。 */
  confirmClearGps: (payload) => ipcRenderer.invoke('gps:confirm-clear', payload),

  /** 批量清除照片内存 / 磁盘 EXIF / 伴生 XMP 中的 GPS 信息。 */
  clearGpsFiles: (payload) => ipcRenderer.invoke('gps:clear-files', payload),

  /** 重新读取 GPS 前若有未保存修改，弹出确认对话框。 */
  confirmReloadGps: (payload) => ipcRenderer.invoke('gps:confirm-reload', payload),

  /** 从磁盘文件 EXIF / 伴生 XMP 重新读取选中照片的 GPS 信息。 */
  reloadGpsFiles: (filePaths) => ipcRenderer.invoke('gps:reload-files', { filePaths }),

  /** 打开 GPX / KML 轨迹文件并解析返回航点数组与摘要。 */
  openAndParseTrack: () => ipcRenderer.invoke('track:open-and-parse'),

  /** 原生菜单「编辑 → 撤销 / 重做 / 复制 / 粘贴 / 取消复制 / 清除 GPS」触发。 */
  onMenuUndo: (callback) => subscribe('menu:undo', callback),
  onMenuRedo: (callback) => subscribe('menu:redo', callback),
  onMenuCopyGps: (callback) => subscribe('menu:copy-gps', callback),
  onMenuPasteGps: (callback) => subscribe('menu:paste-gps', callback),
  onMenuCancelCopyGps: (callback) => subscribe('menu:cancel-copy-gps', callback),
  onMenuInputGps: (callback) => subscribe('menu:input-gps', callback),
  onMenuImportTrack: (callback) => subscribe('menu:import-track', callback),
  onMenuConvertGcjToWgs: (callback) => subscribe('menu:convert-gcj-to-wgs', callback),
  onMenuClearGps: (callback) => subscribe('menu:clear-gps', callback),

  /** 原生菜单「文件 → 设置…」触发。 */
  onMenuSettings: (callback) => subscribe('menu:settings', callback),

  /** 读取「地图服务」设置。 */
  getMapServices: () => ipcRenderer.invoke('settings:get-map-services'),

  /** 保存「地图服务」设置。 */
  saveMapServices: (settings) => ipcRenderer.invoke('settings:save-map-services', settings),

  /** 确认把当前设置标签页恢复为初始默认状态。 */
  confirmResetSettingsTab: (tab) => ipcRenderer.invoke('settings:confirm-reset-tab', { tab }),

  /** 确认放弃尚未保存的设置修改。 */
  confirmDiscardSettings: () => ipcRenderer.invoke('settings:confirm-discard'),

  /** 读取「通用」设置。 */
  getGeneralSettings: () => ipcRenderer.invoke('settings:get-general'),

  /** 读取配置保存路径（默认用户目录 / portable / 当前实际目录）。 */
  getConfigPaths: () => ipcRenderer.invoke('settings:get-config-paths'),

  /** 同时保存通用与地图服务设置。 */
  saveAllSettings: (payload) => ipcRenderer.invoke('settings:save-all', payload),

  /** 查询当前 ExifTool 是否可用。 */
  getExifToolStatus: () => ipcRenderer.invoke('exiftool:status'),

  /** 提示未设置 ExifTool 并提供官方下载链接。 */
  confirmExifToolSetup: () => ipcRenderer.invoke('exiftool:confirm-setup'),

  /** 提示 ExifTool 版本低于 13.x：提供官方更新链接，选否则二次确认继续或退出程序。 */
  confirmExifToolOutdated: () => ipcRenderer.invoke('exiftool:confirm-outdated'),

  /** 选择默认打开的照片文件夹。 */
  chooseFolder: () => ipcRenderer.invoke('settings:choose-folder'),

  /** 选择预览缓存目录。 */
  chooseCacheDir: () => ipcRenderer.invoke('settings:choose-cache-dir'),

  /** 查询持久化预览缓存占用空间与条目数。 */
  getCacheStats: () => ipcRenderer.invoke('settings:get-cache-stats'),

  /** 清理预览缓存（清空持久化 items/ 与旧会话目录）。 */
  clearPreviewCache: () => ipcRenderer.invoke('settings:clear-cache'),

  /** 用系统浏览器打开外部链接。 */
  openExternal: (url) => ipcRenderer.invoke('open-external', { url }),

  /** 将纯文本写入系统剪贴板（用于复制 GPS 坐标）。 */
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard:write-text', { text }),

  /** 搜索地点（engine: 'nominatim' | 'tianditu'，主进程严格限速 1 次/秒）。 */
  searchPlace: (engine, query) => ipcRenderer.invoke('map:search-place', { engine, query }),

  /** 测试天地图 Token 是否能取到瓦片。 */
  testTianditu: (token) => ipcRenderer.invoke('map:test-tianditu', { token }),

  /** 原生菜单「文件 → 打开文件夹…」触发。 */
  onMenuOpenFolder: (callback) => subscribe('menu:open-folder', callback),

  /** 原生菜单「文件 → 关闭文件夹」触发。 */
  onMenuCloseFolder: (callback) => subscribe('menu:close-folder', callback),

  /** 原生菜单「文件 → 刷新当前文件夹」触发。 */
  onMenuRefreshFolder: (callback) => subscribe('menu:refresh-folder', callback),

  /** 原生菜单「文件 → 保存 GPS」触发。 */
  onMenuSaveGps: (callback) => subscribe('menu:save-gps', callback),

  /** 原生菜单「视图 → 锁定窗口比例」触发，参数为是否锁定。 */
  onMenuLockLayout: (callback) => subscribe('menu:lock-layout', callback),

  /** 点击原生标题栏或菜单栏时，通知渲染层退出图片预览放大模式。 */
  onPreviewCollapse: (callback) => subscribe('preview:collapse', callback),
});
