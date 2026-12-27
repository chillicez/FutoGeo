'use strict';

/* --------------------------------------------------------------------------
   设置面板
   -------------------------------------------------------------------------- */

function getCheckedRadioValue(name, fallback) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value || fallback;
}

function updateConfigPathNote() {
  if (!els.configPathNote) return;
  const mode = getCheckedRadioValue('configPathMode', 'userData');
  const target = mode === 'portable'
    ? configPaths.portable
    : configPaths.defaultUserData || configPaths.userData;
  els.configPathNote.textContent = target
    ? `切换后立即迁移配置，下次启动自动沿用：${target}`
    : '切换后会立即迁移配置，下次启动自动沿用；路径信息尚未加载';
}

function updateFolderBehaviorFields() {
  const custom = getCheckedRadioValue('folderBehaviorMode', 'last') === 'custom';
  if (els.setCustomFolderPath) els.setCustomFolderPath.disabled = !custom;
  if (els.chooseFolderBtn) els.chooseFolderBtn.disabled = !custom;
}

function fillGeneralSettingsForm(source = generalSettings) {
  const s = source || DEFAULT_GENERAL_SETTINGS;
  const mode = s.configPathMode === 'portable' ? 'portable' : 'userData';
  const configRadio = document.querySelector(`input[name="configPathMode"][value="${mode}"]`);
  if (configRadio) configRadio.checked = true;

  if (els.exifToolStatus) {
    if (api?.getExifToolStatus) {
      api.getExifToolStatus()
        .then((status) => {
          if (!els.exifToolStatus) return;
          els.exifToolStatus.textContent = !status?.ok
            ? `缺失：${status?.missing || 'exiftool.exe / exiftool_files'}`
            : status.versionOutdated
              ? `版本过旧（${status.version ? `v${status.version}` : '未知版本'}，需 13.x 及以上）· ${status.path}`
              : `已就绪${status.version ? `（v${status.version}）` : ''} · ${status.path}`;
        })
        .catch(() => {});
    } else {
      els.exifToolStatus.textContent = '固定从 bin 目录加载';
    }
  }

  const behavior = s.folderBehavior || {};
  const behaviorRadio = document.querySelector(`input[name="folderBehaviorMode"][value="${['last', 'pictures', 'custom'].includes(behavior.mode) ? behavior.mode : 'last'}"]`);
  if (behaviorRadio) behaviorRadio.checked = true;
  if (els.setCustomFolderPath) els.setCustomFolderPath.value = behavior.customPath || '';

  if (els.setCacheDir) els.setCacheDir.value = s.cacheDir || '';
  if (els.setCacheLimitMb) {
    const val = s.cacheLimitMb !== undefined && s.cacheLimitMb !== null ? String(s.cacheLimitMb) : '1024';
    els.setCacheLimitMb.value = ['512', '1024', '2048', '5120', '0'].includes(val) ? val : '1024';
  }
  const proxy = s.proxy || {};
  if (els.setProxyEnabled) els.setProxyEnabled.checked = Boolean(proxy.enabled);
  if (els.setProxyUrl) els.setProxyUrl.value = proxy.url || '';
  if (els.setProxyUser) els.setProxyUser.value = proxy.username || '';
  if (els.setProxyPass) els.setProxyPass.value = proxy.password || '';
  if (els.cacheStatus) els.cacheStatus.textContent = '';
  updateConfigPathNote();
  updateFolderBehaviorFields();
}

function collectGeneralSettingsForm() {
  return {
    configPathMode: getCheckedRadioValue('configPathMode', 'userData') === 'portable' ? 'portable' : 'userData',
    folderBehavior: {
      mode: getCheckedRadioValue('folderBehaviorMode', 'last') || 'last',
      customPath: els.setCustomFolderPath?.value || '',
    },
    cacheDir: els.setCacheDir?.value || '',
    cacheLimitMb: Number(els.setCacheLimitMb?.value ?? 1024),
    proxy: {
      enabled: Boolean(els.setProxyEnabled?.checked),
      url: (els.setProxyUrl?.value || '').trim(),
      username: (els.setProxyUser?.value || '').trim(),
      password: els.setProxyPass?.value || '',
    },
  };
}

async function chooseDefaultFolder() {
  if (!api?.chooseFolder) return;
  const result = await api.chooseFolder();
  if (!result || result.canceled) return;
  if (els.setCustomFolderPath) els.setCustomFolderPath.value = result.path || '';
  captureSettingsTab('general');
}

async function chooseCacheDirectory() {
  if (!api?.chooseCacheDir) return;
  const result = await api.chooseCacheDir();
  if (!result || result.canceled) return;
  if (els.setCacheDir) els.setCacheDir.value = result.path || '';
  if (els.cacheStatus) els.cacheStatus.textContent = '修改后请点击保存';
  captureSettingsTab('general');
}

async function clearPreviewCache() {
  if (!api?.clearPreviewCache) return;
  if (els.clearCacheBtn) els.clearCacheBtn.disabled = true;
  try {
    const result = await api.clearPreviewCache();
    if (!result?.ok) {
      const errMsg = result?.error || '清理失败';
      if (els.cacheStatus) els.cacheStatus.textContent = errMsg;
      showToast(errMsg, 'warning', 3200);
      return;
    }
    const removed = Number(result.removed) || 0;
    refreshCacheStatsUI();
    showToast(`已清理 ${removed} 项预览缓存`, 'success', 2600);
  } catch (error) {
    if (els.cacheStatus) els.cacheStatus.textContent = `清理失败：${getErrorMessage(error)}`;
  } finally {
    if (els.clearCacheBtn) els.clearCacheBtn.disabled = false;
  }
}

async function openExifToolDownload(event) {
  event?.preventDefault();
  const url = 'https://exiftool.org/';
  if (api?.openExternal) {
    await api.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/** 读取 EXIF / 写入 GPS 前检查 bin 目录 ExifTool 及版本（要求 13.x+）；缺失或过旧时弹窗指引。 */
async function ensureExifToolReady({ allowMissing = false } = {}) {
  if (!api?.getExifToolStatus) return true;
  let status = null;
  try {
    status = await api.getExifToolStatus();
  } catch {
    return true;
  }
  if (status?.ok === false) {
    if (allowMissing) return false;
    try {
      await api.confirmExifToolSetup?.();
    } catch {
      // 忽略。
    }
    showToast('bin 目录缺少可用的 ExifTool，请补充后重试', 'warning', 3400);
    return false;
  }
  if (status?.versionOutdated && api?.confirmExifToolOutdated) {
    try {
      const res = await api.confirmExifToolOutdated();
      if (res?.proceed) return true;
      if (res?.action === 'download') {
        showToast('已打开 ExifTool 官方下载页，请更新至 13.x 及以上版本后重试', 'info', 4000);
      }
      return false;
    } catch {
      return false;
    }
  }
  return true;
}

function updateSettingsBadge(source = mapServices || DEFAULT_MAP_SERVICES) {
  if (!els.settingsCrsBadge) return;
  els.settingsCrsBadge.textContent =
    source?.autoGcjCorrection === false
      ? '当前：已关闭 GCJ-02 纠偏（国内源坐标可能偏移）'
      : '当前：国内源使用 GCJ-02 纠偏';
}

/** 设置面板中可选的接口：内置源 + 已填配置的扩展源（即使尚未启用）。 */
function getSettingsProviderOptions(services = mapServices || DEFAULT_MAP_SERVICES) {
  const providers = [...MAP_PROVIDERS];
  if (services.tianditu?.token || services.tianditu?.enabled) {
    providers.push(buildTiandituProvider(services.tianditu.token || ''));
  }
  if (services.mapbox?.token || services.mapbox?.enabled) {
    providers.push(buildMapboxProvider(services.mapbox.token || '', services.mapbox.style));
  }
  if ((services.customXyz?.name && services.customXyz?.url) || services.customXyz?.enabled) {
    providers.push(buildCustomProvider(services.customXyz));
  }
  return providers;
}

function fillProviderSelect(select, providers, value) {
  if (!select) return;
  select.replaceChildren();
  providers.forEach((provider) => {
    const option = document.createElement('option');
    option.value = provider.id;
    option.textContent = provider.name;
    select.append(option);
  });
  select.value = providers.some((provider) => provider.id === value)
    ? value
    : providers[0]?.id || '';
}

/** 自动切换关闭时，两个区域默认底图仍可见但不可编辑。 */
function updateRegionProviderFields() {
  const disabled = !els.setAutoSwitchRegion?.checked;
  if (els.setDomesticProvider) els.setDomesticProvider.disabled = disabled;
  if (els.setOverseasProvider) els.setOverseasProvider.disabled = disabled;
}

/** 坐标反查子选项与「非中文启用天地图反查中国中文地名」条件显隐联动。 */
function updateReverseGeoFields() {
  const enabled = Boolean(els.setReverseGeoEnabled?.checked);
  if (els.setReverseGeoUseLocal) els.setReverseGeoUseLocal.disabled = !enabled;
  if (els.setReverseGeoLang) els.setReverseGeoLang.disabled = !enabled;
  if (els.reverseGeoSubFields) els.reverseGeoSubFields.classList.toggle('is-disabled', !enabled);

  const hasTianditu = Boolean(els.setTiandituEnabled?.checked && (els.setTiandituToken?.value || '').trim());
  const effectiveLang =
    typeof getEffectiveReverseLanguage === 'function'
      ? getEffectiveReverseLanguage({ language: els.setReverseGeoLang?.value || 'system' })
      : 'en';
  const showTiandituNonZh = enabled && hasTianditu && effectiveLang !== 'zh';
  if (els.reverseGeoTiandituNonZhRow) els.reverseGeoTiandituNonZhRow.hidden = !showTiandituNonZh;
  if (els.setReverseGeoUseTiandituNonZh) els.setReverseGeoUseTiandituNonZh.disabled = !showTiandituNonZh;
}

/** 三个默认底图选中的内置源不允许在「内置免费底图」中关闭。 */
function updateLockedProviderToggles() {
  const locked = new Set(
    [els.setDefaultProvider?.value, els.setDomesticProvider?.value, els.setOverseasProvider?.value].filter(Boolean)
  );
  const inputs = [
    [els.setEnableEsri, 'esri'],
    [els.setEnableOsm, 'osm'],
    [els.setEnableAmap, 'amap'],
    [els.setEnableTencent, 'tencent'],
  ];
  inputs.forEach(([input, id]) => {
    if (!input) return;
    const row = input.closest('.settings-source-row');
    const available = MAP_PROVIDERS.some((provider) => provider.id === id);
    if (row) row.hidden = !available;
    if (!available) return;
    const isLocked = locked.has(id);
    if (isLocked) input.checked = true;
    input.disabled = isLocked;
    input.title = isLocked ? '已被设为默认底图，不能关闭' : '';
    row?.classList.toggle('is-locked', isLocked);
  });
}

/** 把指定草稿填入表单。 */
let tiandituVerifiedDraft = false;

function isTiandituSearchReady(services) {
  return Boolean(services?.tianditu?.enabled && services.tianditu.token && services.tianditu.verified);
}

function populateSearchEngineSelect(select, services, preferred, { shortLabel = false } = {}) {
  if (!select) return;
  const allowTianditu = isTiandituSearchReady(services);
  select.replaceChildren();
  const osmOpt = document.createElement('option');
  osmOpt.value = 'nominatim';
  osmOpt.textContent = shortLabel ? 'OSM' : 'OpenStreetMap（Nominatim）';
  select.append(osmOpt);
  if (allowTianditu) {
    const tdtOpt = document.createElement('option');
    tdtOpt.value = 'tianditu';
    tdtOpt.textContent = '天地图';
    select.append(tdtOpt);
  }
  const desired = preferred === 'tianditu' && allowTianditu ? 'tianditu' : 'nominatim';
  select.value = desired;
}

function syncMapSearchEngineUI() {
  populateSearchEngineSelect(
    els.mapSearchEngine,
    mapServices || DEFAULT_MAP_SERVICES,
    mapServices?.defaultSearchEngine || 'nominatim',
    { shortLabel: true }
  );
}

function fillSettingsForm(source = mapServices || DEFAULT_MAP_SERVICES) {
  const s = source || DEFAULT_MAP_SERVICES;
  const providers = getSettingsProviderOptions(s);
  tiandituVerifiedDraft = Boolean(s.tianditu?.verified && s.tianditu?.token);

  fillProviderSelect(els.setDefaultProvider, providers, s.defaultProvider || 'esri');
  fillProviderSelect(els.setDomesticProvider, providers, s.domesticProvider || 'amap');
  fillProviderSelect(els.setOverseasProvider, providers, s.overseasProvider || 'esri');
  if (els.setDefaultLayer) els.setDefaultLayer.value = s.defaultLayer || 'satellite';
  populateSearchEngineSelect(els.setDefaultSearchEngine, s, s.defaultSearchEngine || 'nominatim');
  if (els.setPreferLocalGazetteer) els.setPreferLocalGazetteer.checked = s.preferLocalGazetteer !== false;

  const startup = document.querySelector(`input[name="startupLocation"][value="${s.startupLocation || 'restore'}"]`);
  if (startup) startup.checked = true;
  if (els.setStartupScale) {
    const validScales = [
      'restore',
      'default',
      '50',
      '100',
      '200',
      '500',
      '1000',
      '2000',
      '5000',
      '10000',
      '20000',
      '50000',
      '100000',
      '500000',
    ];
    const scaleVal = String(s.startupScale || 'restore');
    els.setStartupScale.value = validScales.includes(scaleVal) ? scaleVal : 'restore';
  }

  const enabled = new Set(s.enabledProviders || []);
  if (els.setEnableEsri) els.setEnableEsri.checked = enabled.has('esri');
  if (els.setEnableOsm) els.setEnableOsm.checked = enabled.has('osm');
  if (els.setEnableAmap) els.setEnableAmap.checked = enabled.has('amap');
  if (els.setEnableTencent) els.setEnableTencent.checked = enabled.has('tencent');
  if (els.setAutoSwitchRegion) els.setAutoSwitchRegion.checked = s.autoSwitchRegion !== false;
  if (els.setAutoGcj) els.setAutoGcj.checked = s.autoGcjCorrection !== false;

  if (els.setTiandituEnabled) els.setTiandituEnabled.checked = Boolean(s.tianditu?.enabled);
  if (els.setTiandituToken) els.setTiandituToken.value = s.tianditu?.token || '';
  if (els.tiandituTestStatus) els.tiandituTestStatus.textContent = '';
  if (els.setMapboxEnabled) els.setMapboxEnabled.checked = Boolean(s.mapbox?.enabled);
  if (els.setMapboxToken) els.setMapboxToken.value = s.mapbox?.token || '';
  if (els.setMapboxStyle) els.setMapboxStyle.value = s.mapbox?.style || 'streets-v11';
  if (els.setCustomEnabled) els.setCustomEnabled.checked = Boolean(s.customXyz?.enabled);
  if (els.setCustomName) els.setCustomName.value = s.customXyz?.name || '';
  if (els.setCustomUrl) els.setCustomUrl.value = s.customXyz?.url || '';
  if (els.setCustomCrs) els.setCustomCrs.value = s.customXyz?.crs || 'wgs84';

  if (els.setElevationAuto) els.setElevationAuto.checked = s.elevation?.auto !== false;
  if (els.setElevationSource) els.setElevationSource.value = s.elevation?.source || 'auto';
  if (els.setElevationTimeout) els.setElevationTimeout.value = s.elevation?.timeoutMs || 3500;
  if (els.setReverseGeoEnabled) els.setReverseGeoEnabled.checked = Boolean(s.reverseGeocode?.enabled);
  if (els.setReverseGeoUseLocal) els.setReverseGeoUseLocal.checked = s.reverseGeocode?.useLocalDb !== false;
  if (els.setReverseGeoLang) {
    const langVal = ['system', 'zh', 'en', 'ja'].includes(s.reverseGeocode?.language)
      ? s.reverseGeocode.language
      : 'system';
    els.setReverseGeoLang.value = langVal;
  }
  if (els.setReverseGeoUseTiandituNonZh) {
    els.setReverseGeoUseTiandituNonZh.checked = Boolean(s.reverseGeocode?.useTiandituForNonZh);
  }
  updateRegionProviderFields();
  updateReverseGeoFields();
  updateLockedProviderToggles();
  updateSettingsBadge(s);
}

/** 从表单收集设置草稿，提交前由主进程再次校验。 */
function collectSettingsForm() {
  const startup = document.querySelector('input[name="startupLocation"]:checked');
  const enabledProviders = [];
  if (els.setEnableEsri?.checked) enabledProviders.push('esri');
  if (els.setEnableOsm?.checked) enabledProviders.push('osm');
  if (els.setEnableAmap?.checked) enabledProviders.push('amap');
  if (els.setEnableTencent?.checked) enabledProviders.push('tencent');

  return {
    defaultProvider: els.setDefaultProvider?.value || 'esri',
    domesticProvider: els.setDomesticProvider?.value || 'amap',
    overseasProvider: els.setOverseasProvider?.value || 'esri',
    defaultLayer: els.setDefaultLayer?.value === 'street' ? 'street' : 'satellite',
    defaultSearchEngine: els.setDefaultSearchEngine?.value === 'tianditu' ? 'tianditu' : 'nominatim',
    preferLocalGazetteer: Boolean(els.setPreferLocalGazetteer?.checked),
    startupLocation: startup?.value || 'restore',
    startupScale: els.setStartupScale?.value || 'restore',
    autoSwitchRegion: Boolean(els.setAutoSwitchRegion?.checked),
    autoGcjCorrection: Boolean(els.setAutoGcj?.checked),
    enabledProviders,
    tianditu: {
      enabled: Boolean(els.setTiandituEnabled?.checked),
      token: els.setTiandituToken?.value || '',
      verified: Boolean(tiandituVerifiedDraft && (els.setTiandituToken?.value || '').trim()),
    },
    mapbox: {
      enabled: Boolean(els.setMapboxEnabled?.checked),
      token: els.setMapboxToken?.value || '',
      style: els.setMapboxStyle?.value || 'streets-v11',
    },
    customXyz: {
      enabled: Boolean(els.setCustomEnabled?.checked),
      name: els.setCustomName?.value || '',
      url: els.setCustomUrl?.value || '',
      crs: els.setCustomCrs?.value === 'gcj02' ? 'gcj02' : 'wgs84',
    },
    elevation: {
      auto: Boolean(els.setElevationAuto?.checked),
      source: els.setElevationSource?.value || 'auto',
      timeoutMs: Number(els.setElevationTimeout?.value) || 3500,
    },
    reverseGeocode: {
      enabled: Boolean(els.setReverseGeoEnabled?.checked),
      useLocalDb: Boolean(els.setReverseGeoUseLocal?.checked),
      language: ['system', 'zh', 'en', 'ja'].includes(els.setReverseGeoLang?.value)
        ? els.setReverseGeoLang.value
        : 'system',
      useTiandituForNonZh: Boolean(els.setReverseGeoUseTiandituNonZh?.checked),
    },
  };
}

function stableSerializeSettings(value) {
  const ignoredKeys = new Set(['lastDialogDir', 'exifToolPath']);
  const normalizeNode = (node) => {
    if (Array.isArray(node)) return node.map(normalizeNode);
    if (node && typeof node === 'object') {
      const sorted = {};
      Object.keys(node)
        .filter((k) => !ignoredKeys.has(k))
        .sort()
        .forEach((k) => {
          sorted[k] = normalizeNode(node[k]);
        });
      return sorted;
    }
    return node;
  };
  return JSON.stringify(normalizeNode(value || {}));
}

/** 当前草稿与已保存基线是否不同。 */
function settingsIsDirty(tab) {
  if (!settingsDrafts || !settingsBaseline) return false;
  const differs = (name) =>
    stableSerializeSettings(settingsDrafts[name]) !== stableSerializeSettings(settingsBaseline[name]);
  if (tab === 'map') return differs('map');
  if (tab === 'general') return differs('general');
  return differs('map') || differs('general');
}

function updateSettingsDirtyUI() {
  const mapDirty = settingsIsDirty('map');
  const generalDirty = settingsIsDirty('general');
  const anyDirty = mapDirty || generalDirty;
  els.settingsTabMap?.classList.toggle('is-dirty', mapDirty);
  els.settingsTabGeneral?.classList.toggle('is-dirty', generalDirty);
  if (els.settingsHint) {
    els.settingsHint.textContent = anyDirty ? '有未保存的修改' : '设置保存在本机，不会上传';
    els.settingsHint.classList.toggle('is-dirty', anyDirty);
  }
}

/** 离开标签页前把表单写入对应草稿，保证切回来时修改仍在。 */
function captureSettingsTab(tab = activeSettingsTab) {
  if (!settingsDrafts) return;
  if (tab === 'map') {
    settingsDrafts.map = collectSettingsForm();
    const providers = getSettingsProviderOptions(settingsDrafts.map);
    fillProviderSelect(els.setDefaultProvider, providers, settingsDrafts.map.defaultProvider);
    fillProviderSelect(els.setDomesticProvider, providers, settingsDrafts.map.domesticProvider);
    fillProviderSelect(els.setOverseasProvider, providers, settingsDrafts.map.overseasProvider);
    populateSearchEngineSelect(els.setDefaultSearchEngine, settingsDrafts.map, settingsDrafts.map.defaultSearchEngine);
    updateReverseGeoFields();
    updateLockedProviderToggles();
    updateSettingsBadge(settingsDrafts.map);
  } else if (tab === 'general') {
    settingsDrafts.general = collectGeneralSettingsForm();
    updateConfigPathNote();
    updateFolderBehaviorFields();
  }
  updateSettingsDirtyUI();
}

function switchSettingsTab(name) {
  const next = name === 'general' ? 'general' : 'map';
  const previous = activeSettingsTab;
  if (previous && previous !== next) captureSettingsTab(previous);
  activeSettingsTab = next;

  const isMap = next === 'map';
  if (els.settingsPaneGeneral) els.settingsPaneGeneral.hidden = isMap;
  if (els.settingsPaneMap) els.settingsPaneMap.hidden = !isMap;
  if (els.settingsTabGeneral) {
    els.settingsTabGeneral.classList.toggle('is-active', !isMap);
    els.settingsTabGeneral.setAttribute('aria-selected', isMap ? 'false' : 'true');
  }
  if (els.settingsTabMap) {
    els.settingsTabMap.classList.toggle('is-active', isMap);
    els.settingsTabMap.setAttribute('aria-selected', isMap ? 'true' : 'false');
  }
  if (isMap) fillSettingsForm(settingsDrafts?.map || settingsBaseline?.map || DEFAULT_MAP_SERVICES);
  else fillGeneralSettingsForm(settingsDrafts?.general || settingsBaseline?.general || generalSettings);
  updateSettingsDirtyUI();
}

function openSettings(initialTab = 'general') {
  fillSettingsForm(cloneSettings(mapServices || DEFAULT_MAP_SERVICES));
  fillGeneralSettingsForm(cloneSettings(generalSettings || DEFAULT_GENERAL_SETTINGS));
  const collectedMap = collectSettingsForm();
  const collectedGeneral = collectGeneralSettingsForm();
  settingsBaseline = {
    map: cloneSettings(collectedMap),
    general: cloneSettings(collectedGeneral),
  };
  settingsDrafts = {
    map: cloneSettings(collectedMap),
    general: cloneSettings(collectedGeneral),
  };
  activeSettingsTab = '';
  switchSettingsTab(initialTab === 'map' ? 'map' : 'general');
  if (els.settingsOverlay) els.settingsOverlay.hidden = false;
  refreshCacheStatsUI();
}

function refreshCacheStatsUI() {
  if (!api?.getCacheStats || !els.cacheStatus) return;
  api.getCacheStats()
    .then((stats) => {
      if (!stats?.ok || !els.cacheStatus) return;
      els.cacheStatus.textContent = stats.count > 0
        ? `当前缓存：${formatBytes(stats.bytes)}（${stats.count} 张）`
        : '当前无缓存';
    })
    .catch(() => {});
}

/** 关闭设置面板；若有未保存修改则先让用户确认。 */
async function closeSettings({ force = false } = {}) {
  if (!force && settingsIsDirty()) {
    let confirmed = false;
    try {
      if (api?.confirmDiscardSettings) {
        const result = await api.confirmDiscardSettings();
        confirmed = Boolean(result?.confirmed);
      } else {
        confirmed = window.confirm('设置已修改但尚未保存，确定要放弃修改吗？');
      }
    } catch {
      confirmed = false;
    }
    if (!confirmed) return false;
  }
  if (els.settingsOverlay) els.settingsOverlay.hidden = true;
  settingsDrafts = null;
  settingsBaseline = null;
  activeSettingsTab = 'map';
  updateSettingsDirtyUI();
  return true;
}

/** 把当前标签页恢复为初始默认状态，不影响其他标签页。 */
async function resetCurrentSettingsTab() {
  const tab = activeSettingsTab === 'general' ? 'general' : 'map';
  const label = tab === 'map' ? '地图服务' : '通用';
  let confirmed = false;
  try {
    if (api?.confirmResetSettingsTab) {
      const result = await api.confirmResetSettingsTab(tab);
      confirmed = Boolean(result?.confirmed);
    } else {
      confirmed = window.confirm(`确定将「${label}」标签页恢复为初始默认状态吗？`);
    }
  } catch {
    confirmed = false;
  }
  if (!confirmed) return;

  if (!settingsDrafts) return;
  if (tab === 'map') {
    fillSettingsForm(cloneSettings(DEFAULT_MAP_SERVICES));
    settingsDrafts.map = collectSettingsForm();
  } else {
    fillGeneralSettingsForm(cloneSettings(DEFAULT_GENERAL_SETTINGS));
    settingsDrafts.general = collectGeneralSettingsForm();
  }
  updateSettingsDirtyUI();
  showToast(`「${label}」已恢复默认值（尚未保存）`, 'success', 2600);
}

/**
 * 保存后把新设置应用到正在运行的地图：过滤接口、重建瓦片、重算 Marker 与坐标系。
 * 仅当用户确实改动了默认底图 / 图层时才切换当前视图，避免改海拔设置也顺带重置地图。
 */
function applyMapServices(next, { applyDefaultProvider = false } = {}) {
  const previousProvider = mapProvider;
  mapServices = next || DEFAULT_MAP_SERVICES;

  const available = getAvailableProviders();
  const desired = applyDefaultProvider && !mapLockProvider
    ? available.find((provider) => provider.id === mapServices.defaultProvider) || available[0]
    : available.find((provider) => provider.id === mapProvider.id) || available[0];
  mapProvider = desired;
  if (applyDefaultProvider && !mapLockProvider) {
    mapLayerType = mapServices.defaultLayer === 'street' ? 'street' : 'satellite';
  }

  if (map) {
    const center = fromProviderLatLng(previousProvider, map.getCenter());
    map.setMinZoom(mapProvider.minZoom);
    map.setMaxZoom(mapProvider.maxZoom);
    setTileLayer(mapProvider, mapLayerType);
    map.setView(toProviderLatLng(mapProvider, center.latitude, center.longitude), map.getZoom(), { animate: false });

    const photo = state.photos[state.selectedIndex];
    const gps = getPhotoGps(photo);
    if (gps && activeMarker) activeMarker.setLatLng(toProviderLatLng(mapProvider, gps.latitude, gps.longitude));
    if (searchMarker && searchResultGps) {
      searchMarker.setLatLng(toProviderLatLng(mapProvider, searchResultGps.latitude, searchResultGps.longitude));
    }
    syncGroupMarkers();
    syncSelectionMarkers();
    updateZoomUI();
    scheduleSaveMapState(0);
  }
  populateProviderSelect();
  syncMapSearchEngineUI();
  updateSettingsBadge();
  if (typeof clearRendererReverseGeoCache === 'function') {
    clearRendererReverseGeoCache();
    if (state.photos.length > 0 && state.photos[state.selectedIndex]) {
      renderExif(state.photos[state.selectedIndex]);
      updateMapHeaderCoordChip();
      if (typeof refreshActivePhotoSpotlightPlace === 'function') {
        refreshActivePhotoSpotlightPlace();
      }
      if (typeof refreshActivePreviewLocation === 'function') {
        refreshActivePreviewLocation(state.photos[state.selectedIndex]);
      }
    }
    if (typeof updateSearchCoordChipUI === 'function' && searchResultGps) {
      updateSearchCoordChipUI();
    }
    if (typeof updateCopiedGpsUI === 'function' && copiedGps) {
      updateCopiedGpsUI();
    }
  }
}

async function saveSettings() {
  const generalDraft = collectGeneralSettingsForm();
  const mapDraft = collectSettingsForm();
  const previousMap = mapServices ? cloneSettings(mapServices) : null;
  const modeChanged = generalSettings.configPathMode !== generalDraft.configPathMode;
  try {
    let result = null;
    if (api?.saveAllSettings) {
      result = await api.saveAllSettings({ general: generalDraft, mapServices: mapDraft });
    } else {
      result = await api?.saveMapServices?.(mapDraft);
    }
    if (!result?.ok) {
      showToast(result?.error || '保存设置失败', 'error', 3200);
      return;
    }

    generalSettings = result.settings?.general || result.general || generalDraft;
    configPaths = result.paths || configPaths;
    fillGeneralSettingsForm(generalSettings);

    const savedMap = result.settings?.mapServices || result.mapServices || mapDraft;
    applyMapServices(savedMap, {
      applyDefaultProvider:
        !previousMap ||
        previousMap.defaultProvider !== savedMap.defaultProvider ||
        previousMap.defaultLayer !== savedMap.defaultLayer,
    });
    await closeSettings({ force: true });
    showToast(
      modeChanged ? '设置已保存，配置路径将在下次启动时生效' : '设置已保存并生效',
      'success',
      3200
    );
  } catch (error) {
    showToast(`保存设置失败：${getErrorMessage(error)}`, 'error', 3600);
  }
}

async function testTiandituConnection() {
  const token = els.setTiandituToken?.value.trim() || '';
  if (!token) {
    if (els.tiandituTestStatus) els.tiandituTestStatus.textContent = '请先填写 Token';
    return;
  }
  if (els.testTiandituBtn) els.testTiandituBtn.disabled = true;
  if (els.tiandituTestStatus) els.tiandituTestStatus.textContent = '正在测试…';
  try {
    const result = await api?.testTianditu?.(token);
    if (els.tiandituTestStatus) {
      els.tiandituTestStatus.textContent = result?.ok
        ? '连接成功，瓦片可访问'
        : `连接失败：${result?.error || '未知错误'}`;
    }
    tiandituVerifiedDraft = Boolean(result?.ok);
    captureSettingsTab('map');
  } catch (error) {
    if (els.tiandituTestStatus) els.tiandituTestStatus.textContent = `连接失败：${getErrorMessage(error)}`;
  } finally {
    if (els.testTiandituBtn) els.testTiandituBtn.disabled = false;
  }
}
