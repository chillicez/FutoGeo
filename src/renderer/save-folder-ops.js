'use strict';

/**
 * 关闭文件夹 / 刷新前的未保存数据确认：返回是否应继续执行后续动作。
 * 三选一：保存 GPS（先保存，成功才继续）/ 不保存并继续 / 取消。
 */
async function confirmBeforeFolderAction(verb) {
  if (!hasUnsavedGps()) return true;
  let action = 'cancel';
  try {
    const result = await api?.confirmFolderAction?.({ verb });
    action = result?.action || 'cancel';
  } catch {
    action = 'cancel';
  }
  if (action === 'cancel') return false;
  if (action === 'discard') return true;

  // 先保存：保存流程结束后仍有未写入的临时坐标，则说明未全部成功，中止后续动作。
  await handleSaveGps();
  if (hasUnsavedGps()) {
    showToast('仍有坐标未能写入，已取消本次操作', 'warning', 3600);
    return false;
  }
  return true;
}

/** 关闭当前文件夹：退出对其访问，清空预览 / EXIF / 胶片条，回到空状态。 */
async function handleCloseFolder() {
  if (busy.open || busy.save) return;
  if (state.mode === 'empty') {
    showToast('当前没有打开的文件夹', 'info', 2200);
    return;
  }
  if (!(await confirmBeforeFolderAction('关闭文件夹'))) return;

  setBusy('open', true);
  const closingFolder = currentFolderPathClient;
  try {
    clearGpsDraftNow(closingFolder);
    const result = await api?.closeFolder?.();
    if (result && result.ok === false) {
      showToast(result.error || '关闭文件夹失败', 'error', 3200);
      return;
    }
    setEmptyState();
    clearStripFailUI();
    showToast('已关闭文件夹', 'success', 2400);
  } catch (error) {
    showToast(`关闭文件夹失败：${getErrorMessage(error)}`, 'error');
  } finally {
    setBusy('open', false);
  }
}

/** 增量刷新当前文件夹：复用未变化图片的预览图，移除已删除的照片。 */
async function handleRefreshFolder() {
  if (busy.open || busy.save) return;
  if (state.mode === 'empty') {
    showToast('当前没有打开的文件夹', 'info', 2200);
    return;
  }
  if (!(await confirmBeforeFolderAction('刷新文件夹'))) return;

  setBusy('open', true);
  try {
    if (!(await ensureExifToolReady())) return;
    const result = await api?.refreshFolder?.();
    if (!result || result.canceled) {
      if (result?.error) showToast(result.error, 'warning', 3200);
      return;
    }
    if (result.error) {
      showToast(result.error, 'error', 4000);
      return;
    }

    const images = Array.isArray(result.images) ? result.images : [];
    if (images.length === 0) {
      setEmptyState();
      showToast('文件夹中没有可显示的照片，已清空胶片条', 'info', 3600);
      return;
    }

    const previousPath = state.photos[state.selectedIndex]?.filePath;
    loadLocalFolder(result);
    // 尽量保留刷新前选中的照片（按文件路径匹配）。
    if (previousPath) {
      const keptIndex = state.photos.findIndex((photo) => photo.filePath === previousPath);
      if (keptIndex >= 0) selectPhoto(keptIndex, { scrollThumb: true, animatePreview: false });
    }

    const stats = result.stats || {};
    if (result.progressive) {
      const detail = [
        `复用 ${stats.reused || 0} 张`,
        `正在后台重新读取 ${stats.refreshed || 0} 张`,
        stats.removed ? `移除 ${stats.removed} 张` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      showToast(`正在刷新「${result.folderName}」：${detail}`, 'info', 3400);
    } else {
      const detail = [
        `重新读取 ${stats.refreshed || 0} 张`,
        `移除 ${stats.removed || 0} 张`,
        `复用 ${stats.reused || 0} 张预览`,
      ].join(' · ');
      showToast(`已刷新「${result.folderName}」：${detail}`, 'success', 3800);
    }
  } catch (error) {
    showToast(`刷新文件夹失败：${getErrorMessage(error)}`, 'error');
  } finally {
    hideFolderLoading();
    setBusy('open', false);
  }
}

async function handleOpenFolder() {
  if (busy.open || busy.save) return;

  if (!api) {
    showToast('请在 Electron 中运行，以打开本地文件夹', 'info');
    return;
  }

  if (!(await ensureExifToolReady())) return;
  if (!(await confirmBeforeFolderAction('切换文件夹'))) return;

  setBusy('open', true);
  try {
    const result = await api.openFolder({ skipUnsavedCheck: true });
    if (!result || result.canceled) return;

    if (result.error) {
      showToast(result.error, 'error', 3600);
      return;
    }

    const images = Array.isArray(result.images) ? result.images : [];
    if (images.length === 0) {
      await api?.closeFolder?.().catch(() => {});
      setEmptyState();
      if (result.folderPath) void revealFolderInExplorer(result.folderPath);
      showToast(
        `「${result.folderName}」中没有可显示的照片（支持 JPG / JPEG / BMP / PNG / TIF / TIFF / DNG / CR2 / CR3 / NEF / ARW / RAF / ORF / RW2）`,
        'info',
        4600
      );
      return;
    }

    loadLocalFolder(result);
    if (result.progressive) {
      showToast(`已打开「${result.folderName}」，共 ${images.length} 张照片，正在后台读取信息…`, 'info', 2800);
    } else {
      const gpsCount = images.filter((image) => image.hasGps).length;
      showToast(
        `已载入「${result.folderName}」中的 ${images.length} 张照片 · ${gpsCount} 张含 GPS 信息`,
        'success',
        3600
      );
    }
  } catch (error) {
    showToast(`打开文件夹失败：${getErrorMessage(error)}`, 'error');
  } finally {
    hideFolderLoading();
    setBusy('open', false);
  }
}

/** 显示文件夹扫描的 Loading 遮罩（由主进程在开始解析前推送）。 */
function showFolderLoading({ folderName = '' } = {}) {
  if (!els.loadingOverlay) return;
  if (els.loadingTitle) {
    els.loadingTitle.textContent = folderName ? `正在载入「${folderName}」…` : '正在读取照片…';
  }
  if (els.loadingSub) els.loadingSub.textContent = '正在解析 EXIF 与预览图，文件较多时可能需要几秒';
  els.loadingOverlay.hidden = false;
}

/** 更新 Loading 遮罩中的分阶段进度文案。 */
function updateFolderLoadingProgress({ stage = '', current = 0, total = 0, detail = '' } = {}) {
  if (!els.loadingSub) return;
  const done = Math.max(0, Number(current) || 0);
  const all = Math.max(0, Number(total) || 0);
  const labels = {
    metadata: '正在读取元数据',
    sidecar: '正在读取 RAW 伴生文件',
    preview: '正在提取预览图',
  };
  const label = labels[stage] || '正在处理照片';
  const suffix = all > 0 ? `（${done} / ${all}）` : '';
  els.loadingSub.textContent = `${label}${suffix}${detail ? ` · ${detail}` : ''}…`;
}

/** 隐藏文件夹扫描的 Loading 遮罩。 */
function hideFolderLoading() {
  if (!els.loadingOverlay) return;
  els.loadingOverlay.hidden = true;
}

/** 显示批量保存 GPS 的进度提示。 */
function showSaveProgress({ current = 0, total = 0, fileName = '' } = {}) {
  if (!els.saveProgress) return;
  const totalCount = Math.max(0, Number(total) || 0);
  const done = Math.min(Math.max(0, Number(current) || 0), totalCount);
  const percent = totalCount > 0 ? Math.round((done / totalCount) * 100) : 0;
  els.saveProgress.hidden = false;
  els.saveProgressText.textContent =
    totalCount > 0
      ? `正在保存 GPS（${done} / ${totalCount}）${fileName ? ` · ${fileName}` : ''}`
      : '正在保存 GPS…';
  els.saveProgressBar.style.width = `${percent}%`;
  if (done === 0 && els.saveProgressCancel) {
    els.saveProgressCancel.disabled = false;
    els.saveProgressCancel.textContent = '取消保存';
  }
}

/** 隐藏批量保存 GPS 的进度提示。 */
function hideSaveProgress() {
  if (!els.saveProgress) return;
  els.saveProgress.hidden = true;
  els.saveProgressBar.style.width = '0%';
  if (els.saveProgressCancel) {
    els.saveProgressCancel.disabled = true;
    els.saveProgressCancel.textContent = '取消保存';
  }
}

/** 已写入磁盘的坐标不再是临时赋值：从撤销 / 重做历史中移除对应照片的条目。 */
function stripSavedFromHistory(savedIndices) {
  if (savedIndices.size === 0) return;
  const prune = (stack) =>
    stack
      .map((entry) => ({
        ...entry,
        items: entry.items.filter((item) => !savedIndices.has(item.index)),
      }))
      .filter((entry) => entry.items.length > 0);
  history.undoStack = prune(history.undoStack);
  history.redoStack = prune(history.redoStack);
}

/**
 * 把主进程返回的批量保存结果写回内存数据：
 * 成功项把临时坐标转为照片自身 GPS 并清除临时赋值；失败项保留临时赋值与地图 Marker。
 */
function applyGpsSaveResults(results) {
  const succeeded = [];
  const failed = [];
  const savedIndices = new Set();

  (Array.isArray(results) ? results : []).forEach((item) => {
    const index = Number(item?.index);
    const photo = Number.isInteger(index) ? state.photos[index] : null;
    const fileName = photo?.fileName || photo?.title || '未知文件';

    if (item?.ok && photo) {
      const latitude = Number(item.latitude);
      const longitude = Number(item.longitude);
      const altitude = item.altitude === null || item.altitude === undefined ? null : Number(item.altitude);
      if (hasValidGps({ latitude, longitude })) {
        photo.gps = { latitude, longitude, altitude: Number.isFinite(altitude) ? altitude : null };
        photo.gpsSource = item.kind === 'xmp-sidecar' ? 'xmp' : 'exif';
        photo.hasGps = true;
        photo.tempGps = null;
        savedIndices.add(index);
        succeeded.push({ ...item, index, fileName });
        return;
      }
    }

    failed.push({
      ...item,
      index: Number.isInteger(index) ? index : -1,
      fileName,
      error: item?.error || '写入失败',
    });
  });

  if (savedIndices.size > 0) {
    stripSavedFromHistory(savedIndices);
    refreshAllThumbPins();
    syncHistoryState();
    if (state.photos.length > 0) {
      updateSelection({ animatePreview: false, scrollThumb: false, focusMap: false });
    } else {
      syncGroupMarkers();
      updateActionState();
    }
  }

  return { succeeded, failed };
}

/** 根据成功 / 失败项构造保存结果对话框内容。 */
function buildSaveResultDialog({ succeeded, failed, canceled = false, timedOut = false }) {
  const total = succeeded.length + failed.length;
  const xmpCount = succeeded.filter((item) => item.kind === 'xmp-sidecar').length;
  const xmpReloadedCount = succeeded.filter((item) => item.xmpReloaded === true).length;
  const canceledCount = failed.filter((item) => item.canceled === true).length;
  const timeoutCount = failed.filter((item) => item.timedOut === true).length;
  const detailLines = [];

  if (failed.length > 0) {
    detailLines.push('以下照片未写入（仍保留临时坐标，可稍后重试）：');
    const shown = failed.slice(0, 20);
    shown.forEach((item) => {
      detailLines.push(`· ${item.fileName}：${item.error}`);
    });
    if (failed.length > shown.length) {
      detailLines.push(`· …… 另有 ${failed.length - shown.length} 张未列出`);
    }
  }
  if (canceledCount > 0 || timeoutCount > 0) {
    const notes = [];
    if (canceledCount > 0) notes.push(`${canceledCount} 张因取消保存而未写入`);
    if (timeoutCount > 0) notes.push(`${timeoutCount} 张因 ExifTool 超时而失败`);
    detailLines.push('', notes.join('；') + '（临时坐标均已保留）。');
  }
  if (xmpCount > 0) {
    if (detailLines.length > 0) detailLines.push('');
    detailLines.push(`${xmpCount} 张专有 RAW 照片已写入同目录同名 .xmp 伴生文件，原文件未作修改。`);
  }
  if (xmpReloadedCount > 0) {
    detailLines.push(`其中 ${xmpReloadedCount} 张因检测到 XMP 被外部程序改动，已重新载入最新文件后再写入 GPS。`);
  }

  if (canceled && failed.length > 0) {
    return {
      type: 'warning',
      title: '保存 GPS 已取消',
      message: `已取消保存：成功写入 ${succeeded.length} 张，${failed.length} 张未写入（临时坐标已保留）。`,
      detail: detailLines.join('\n'),
    };
  }
  if (failed.length === 0) {
    return {
      type: 'info',
      title: '保存 GPS 完成',
      message: `已成功将 ${succeeded.length} 张照片的坐标写入文件。`,
      detail: detailLines.join('\n'),
    };
  }
  if (succeeded.length === 0) {
    return {
      type: 'error',
      title: '保存 GPS 失败',
      message: `${total} 张照片均未能写入 GPS 坐标，临时坐标已保留。`,
      detail: detailLines.join('\n'),
    };
  }
  return {
    type: 'warning',
    title: '保存 GPS 部分完成',
    message: `成功写入 ${succeeded.length} 张，失败 ${failed.length} 张。失败的照片保留临时坐标，可修正后重试。`,
    detail: detailLines.join('\n'),
  };
}

async function showSaveResultDialog(payload) {
  if (!api?.showGpsSaveResult) return;
  try {
    await api.showGpsSaveResult(payload);
  } catch {
    // 对话框展示失败时忽略，界面已有 Toast 提示。
  }
}

async function handleSaveGps() {
  if (folderProgressiveLoading) {
    showToast('正在载入照片信息，请等待完成后再保存 GPS', 'warning', 2600);
    return;
  }
  if (busy.open || busy.save) return;

  const items = [];
  state.photos.forEach((photo, index) => {
    if (!hasValidGps(photo?.tempGps)) return;
    const temp = photo.tempGps;
    items.push({
      index,
      filePath: photo.filePath || '',
      fileName: photo.fileName || photo.title || '',
      latitude: Number(temp.latitude),
      longitude: Number(temp.longitude),
      altitude: Number.isFinite(temp.altitude) ? Number(temp.altitude) : null,
    });
  });

  if (items.length === 0) {
    showToast('没有需要保存的坐标赋值', 'info', 2200);
    return;
  }
  if (!api?.saveGpsToFiles) {
    showToast('请在 Electron 中运行，以保存 GPS 信息', 'info', 2400);
    return;
  }
  if (items.some((item) => item.filePath) && !(await ensureExifToolReady())) return;

  setBusy('save', true);

  // 保存前先弹出原生确认对话框，防止误触直接修改文件；取消后保持临时赋值不变。
  let confirmed = false;
  try {
    const confirmResult = api.confirmSaveGps ? await api.confirmSaveGps({ items }) : { confirmed: true };
    confirmed = Boolean(confirmResult?.confirmed);
  } catch {
    confirmed = false;
  }
  if (!confirmed) {
    setBusy('save', false);
    return;
  }

  hideMapContextMenu();
  showSaveProgress({ current: 0, total: items.length, fileName: items[0].fileName });

  let response = null;
  let requestError = '';
  try {
    response = await api.saveGpsToFiles({ items });
  } catch (error) {
    requestError = getErrorMessage(error);
  } finally {
    hideSaveProgress();
    setBusy('save', false);
  }

  if (requestError) {
    showToast(`保存 GPS 失败：${requestError}`, 'error', 3600);
    await showSaveResultDialog({
      type: 'error',
      title: '保存 GPS 失败',
      message: '保存 GPS 时发生错误，照片未写入坐标。',
      detail: requestError,
    });
    return;
  }

  const results = Array.isArray(response?.results) ? response.results : [];
  if (!response?.ok && results.length === 0) {
    const message = response?.error || '保存 GPS 失败';
    showToast(message, 'error', 3600);
    await showSaveResultDialog({
      type: 'error',
      title: '保存 GPS 失败',
      message: '保存 GPS 时发生错误，照片未写入坐标。',
      detail: message,
    });
    return;
  }

  const { succeeded, failed } = applyGpsSaveResults(results);
  const dialog = buildSaveResultDialog({
    succeeded,
    failed,
    canceled: Boolean(response?.canceled),
    timedOut: Boolean(response?.timedOut),
  });

  if (response?.canceled) {
    showToast(`保存已取消：已写入 ${succeeded.length} 张，其余保留临时坐标`, 'warning', 3600);
  } else if (failed.length === 0) {
    showToast(`已保存 ${succeeded.length} 张照片的 GPS 坐标`, 'success', 3200);
  } else if (succeeded.length === 0) {
    showToast(`${failed.length} 张照片写入失败，临时坐标已保留`, 'error', 3600);
  } else {
    showToast(`已保存 ${succeeded.length} 张，${failed.length} 张失败（保留临时坐标）`, 'warning', 3800);
  }

  await showSaveResultDialog(dialog);
}
