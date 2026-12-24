'use strict';

const { app, dialog } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { IMAGE_EXTENSIONS, SIDECAR_RAW_EXTENSIONS, BACKUP_DIRNAME, getErrorMessage } = require('./constants');
const { normalizePathKey, isPathInsideFolder } = require('./security');
const { parseGps } = require('./metadata');

function findSidecarPath(filePath) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  const lower = path.join(dir, `${base}.xmp`);
  if (fsSync.existsSync(lower)) return lower;
  const upper = path.join(dir, `${base}.XMP`);
  if (fsSync.existsSync(upper)) return upper;
  return null;
}

function captureXmpSnapshotSync(filePath) {
  if (!filePath || !SIDECAR_RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    return null;
  }
  const sidecarPath = findSidecarPath(filePath);
  if (!sidecarPath) {
    return { exists: false, path: '', size: 0, mtimeMs: 0, sha1: '' };
  }
  try {
    const stat = fsSync.statSync(sidecarPath);
    const buf = fsSync.readFileSync(sidecarPath);
    const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
    return { exists: true, path: sidecarPath, size: stat.size, mtimeMs: Math.round(stat.mtimeMs), sha1 };
  } catch {
    return { exists: false, path: sidecarPath, size: 0, mtimeMs: 0, sha1: '' };
  }
}

async function captureXmpSnapshotAsync(filePath) {
  if (!filePath || !SIDECAR_RAW_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    return null;
  }
  const sidecarPath = findSidecarPath(filePath);
  if (!sidecarPath) {
    return { exists: false, path: '', size: 0, mtimeMs: 0, sha1: '' };
  }
  try {
    const [stat, buf] = await Promise.all([fs.stat(sidecarPath), fs.readFile(sidecarPath)]);
    const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
    return { exists: true, path: sidecarPath, size: stat.size, mtimeMs: Math.round(stat.mtimeMs), sha1 };
  } catch {
    return { exists: false, path: sidecarPath, size: 0, mtimeMs: 0, sha1: '' };
  }
}

function buildExifGpsArgs(latitude, longitude, altitude) {
  const args = [
    `-GPSLatitude=${Math.abs(latitude).toFixed(8)}`,
    `-GPSLatitudeRef=${latitude >= 0 ? 'N' : 'S'}`,
    `-GPSLongitude=${Math.abs(longitude).toFixed(8)}`,
    `-GPSLongitudeRef=${longitude >= 0 ? 'E' : 'W'}`,
  ];
  if (Number.isFinite(altitude)) {
    args.push(`-GPSAltitude=${Math.abs(altitude).toFixed(2)}`);
    args.push(`-GPSAltitudeRef#=${altitude >= 0 ? 0 : 1}`);
  } else {
    args.push('-GPSAltitude=');
    args.push('-GPSAltitudeRef=');
  }
  args.push('-GPSMapDatum=WGS-84');
  return args;
}

function buildXmpGpsArgs(latitude, longitude, altitude) {
  const args = [
    `-GPSLatitude=${latitude.toFixed(8)}`,
    `-GPSLongitude=${longitude.toFixed(8)}`,
  ];
  if (Number.isFinite(altitude)) {
    args.push(`-GPSAltitude=${Math.abs(altitude).toFixed(2)}`);
    args.push(`-GPSAltitudeRef#=${altitude >= 0 ? 0 : 1}`);
  } else {
    args.push('-GPSAltitude=');
    args.push('-GPSAltitudeRef=');
  }
  args.push('-GPSMapDatum=WGS-84');
  return args;
}

async function removeDirIfEmpty(dirPath) {
  try {
    const entries = await fs.readdir(dirPath);
    if (entries.length === 0) await fs.rmdir(dirPath);
  } catch {
    // 忽略。
  }
}

async function withFileBackup(filePath, fn) {
  const backupDir = path.join(path.dirname(filePath), BACKUP_DIRNAME);
  const backupPath = path.join(backupDir, `${path.basename(filePath)}.${process.pid}.${Date.now()}.bak`);
  let backupCreated = false;
  try {
    await fs.mkdir(backupDir, { recursive: true });
    await fs.copyFile(filePath, backupPath);
    backupCreated = true;
    const result = await fn();
    if (result && result.ok) {
      await fs.rm(backupPath, { force: true }).catch(() => {});
      await removeDirIfEmpty(backupDir);
      return result;
    }
    await fs.copyFile(backupPath, filePath);
    await fs.rm(backupPath, { force: true }).catch(() => {});
    await removeDirIfEmpty(backupDir);
    return result;
  } catch (error) {
    if (backupCreated) {
      let restored = false;
      try {
        await fs.copyFile(backupPath, filePath);
        restored = true;
      } catch {
        restored = false;
      }
      if (restored) {
        await fs.rm(backupPath, { force: true }).catch(() => {});
        await removeDirIfEmpty(backupDir);
      } else {
        const backupErr = new Error(`${getErrorMessage(error)}（自动还原失败，已保留备份文件：${backupPath}）`);
        backupErr.code = error?.code;
        throw backupErr;
      }
    }
    throw error;
  }
}

function getGpsDraftPath(folderPath) {
  const key = normalizePathKey(folderPath || '');
  if (!key) return '';
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  return path.join(app.getPath('userData'), `unsaved-gps-${hash}.json`);
}

function createGpsWriter({ runtime, exiftool, buildImageSignature }) {
  function isPathInsideCurrentFolder(targetPath) {
    return isPathInsideFolder(runtime.currentFolderPath, targetPath, IMAGE_EXTENSIONS);
  }

  async function verifyAndReloadExternalXmp(filePath, opLabel, batchState) {
    const curr = await captureXmpSnapshotAsync(filePath);
    const itemKey = normalizePathKey(filePath);
    const snapEntry = runtime.folderSnapshot?.images?.find((entry) => normalizePathKey(entry.path) === itemKey) || null;
    const prev = snapEntry?.xmpSnapshot || null;

    if (!prev || !curr) {
      return { action: 'proceed', reloaded: false, currentXmp: curr };
    }

    let changeDesc = '';
    if (!prev.exists && curr.exists) {
      changeDesc = '外部程序新建了同名 .xmp 伴生文件';
    } else if (prev.exists && !curr.exists) {
      changeDesc = '外部程序删除了同名 .xmp 伴生文件';
    } else if (prev.exists && curr.exists && (prev.size !== curr.size || prev.sha1 !== curr.sha1)) {
      changeDesc = '外部程序修改了同名 .xmp 伴生文件的内容';
    }

    if (!changeDesc) {
      return { action: 'proceed', reloaded: false, currentXmp: curr };
    }

    const mainWindow = runtime.mainWindow;
    if (!batchState.autoReloadAll && mainWindow && !mainWindow.isDestroyed()) {
      const fileName = path.basename(curr.path || prev.path || filePath);
      const { response, checkboxChecked } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '检测到 XMP 已被外部修改',
        message: `文件「${fileName}」在载入后已被外部程序改动`,
        detail: `检测结果：${changeDesc}。\n\n选择「重新载入并继续」将先读取磁盘最新 XMP（保留外部程序写入的其他标签），再执行本次${opLabel}操作。`,
        buttons: ['重新载入并继续', '跳过此张', '取消本次操作'],
        defaultId: 0,
        cancelId: 1,
        checkboxLabel: '不再询问（仅限本次操作，后续改动文件自动重新载入并写入）',
        checkboxChecked: false,
        noLink: true,
      });
      if (response === 2) {
        batchState.canceled = true;
        return { action: 'cancel', reloaded: false, reason: changeDesc, currentXmp: curr };
      }
      if (response === 1) {
        return { action: 'skip', reloaded: false, reason: changeDesc, currentXmp: curr };
      }
      if (checkboxChecked) {
        batchState.autoReloadAll = true;
      }
    }

    if (curr.exists && curr.path) {
      try {
        const reloadedMeta = await exiftool.readExifBatchOnce([curr.path]);
        const latestEntry = Array.isArray(reloadedMeta) ? reloadedMeta[0] : null;
        const latestGps = parseGps(latestEntry);
        if (snapEntry) {
          snapEntry.xmpSnapshot = curr;
          if (snapEntry.result) {
            snapEntry.result = {
              ...snapEntry.result,
              gps: latestGps || snapEntry.result.gps,
              gpsSource: latestGps ? 'xmp' : snapEntry.result.gpsSource,
              hasGps: Boolean(latestGps || snapEntry.result.gps),
            };
            snapEntry.signature = buildImageSignature(snapEntry.result);
          }
        }
      } catch {
        if (snapEntry) snapEntry.xmpSnapshot = curr;
      }
    } else if (snapEntry) {
      snapEntry.xmpSnapshot = curr;
    }

    return { action: 'proceed', reloaded: true, reason: changeDesc, currentXmp: curr };
  }

  async function saveRegularFileGps(filePath, latitude, longitude, altitude) {
    const args = ['-overwrite_original', ...buildExifGpsArgs(latitude, longitude, altitude), filePath];
    try {
      return await withFileBackup(filePath, async () => {
        const { code, stdout, stderr } = await exiftool.runExifTool(['-charset', 'filename=UTF8', '-@', '-'], {
          input: `${args.join('\n')}\n`,
        });
        if (code !== 0) {
          return {
            ok: false,
            kind: 'original',
            targetPath: filePath,
            error: exiftool.extractExifToolError(stderr, stdout.toString('utf8'), code),
          };
        }
        return { ok: true, kind: 'original', targetPath: filePath };
      });
    } catch (error) {
      return { ok: false, kind: 'original', targetPath: filePath, ...exiftool.describeExifToolError(error) };
    }
  }

  async function saveRawSidecarGps(filePath, latitude, longitude, altitude, batchState = { autoReloadAll: false, canceled: false }) {
    const check = await verifyAndReloadExternalXmp(filePath, '写入 GPS', batchState);
    if (check.action === 'cancel') {
      return { ok: false, kind: 'xmp-sidecar', canceled: true, error: '检测到 XMP 被外部修改，已取消本次保存' };
    }
    if (check.action === 'skip') {
      return { ok: false, kind: 'xmp-sidecar', skipped: true, error: `检测到${check.reason}，已跳过写入` };
    }

    const sidecarPath =
      findSidecarPath(filePath) ||
      path.join(path.dirname(filePath), `${path.basename(filePath, path.extname(filePath))}.xmp`);
    const gpsArgs = buildXmpGpsArgs(latitude, longitude, altitude);
    const isNew = !fsSync.existsSync(sidecarPath);

    try {
      if (isNew) {
        const created = await exiftool.runExifToolArgs(['-o', sidecarPath, '-tagsFromFile', filePath, '-xmp:all', filePath]);
        if (created.code !== 0 || !fsSync.existsSync(sidecarPath)) {
          const emptyXmp =
            '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' +
            '<x:xmpmeta xmlns:x="adobe:ns:meta/">\n' +
            ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n' +
            '  <rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/"/>\n' +
            ' </rdf:RDF>\n' +
            '</x:xmpmeta>\n' +
            '<?xpacket end="w"?>\n';
          try {
            await fs.writeFile(sidecarPath, emptyXmp, 'utf8');
          } catch (writeError) {
            return {
              ok: false,
              kind: 'xmp-sidecar',
              targetPath: sidecarPath,
              error: created.error || `未能创建 XMP 伴生文件：${getErrorMessage(writeError)}`,
            };
          }
        }

        const written = await exiftool.runExifToolArgs(['-overwrite_original', ...gpsArgs, sidecarPath]);
        if (written.code !== 0) {
          await fs.rm(sidecarPath, { force: true }).catch(() => {});
          return {
            ok: false,
            kind: 'xmp-sidecar',
            targetPath: sidecarPath,
            error: written.error || '写入 GPS 失败，已清理未完成的伴生文件',
          };
        }
        return { ok: true, kind: 'xmp-sidecar', targetPath: sidecarPath, xmpReloaded: Boolean(check.reloaded) };
      }

      return await withFileBackup(sidecarPath, async () => {
        const written = await exiftool.runExifToolArgs(['-overwrite_original', ...gpsArgs, sidecarPath]);
        if (written.code !== 0) {
          return { ok: false, kind: 'xmp-sidecar', targetPath: sidecarPath, error: written.error };
        }
        return { ok: true, kind: 'xmp-sidecar', targetPath: sidecarPath, xmpReloaded: Boolean(check.reloaded) };
      });
    } catch (error) {
      if (isNew) await fs.rm(sidecarPath, { force: true }).catch(() => {});
      return {
        ok: false,
        kind: 'xmp-sidecar',
        targetPath: sidecarPath,
        ...exiftool.describeExifToolError(error),
      };
    }
  }

  async function saveItemGps(item, batchState) {
    const latitude = Number(item?.latitude);
    const longitude = Number(item?.longitude);
    const altitude = item?.altitude === null || item?.altitude === undefined ? null : Number(item.altitude);

    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      return { ok: false, error: '纬度数据无效' };
    }
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      return { ok: false, error: '经度数据无效' };
    }
    if (altitude !== null && !Number.isFinite(altitude)) {
      return { ok: false, error: '海拔数据无效' };
    }

    const filePath = typeof item?.filePath === 'string' ? item.filePath : '';
    if (!filePath) {
      return { ok: false, error: '演示数据没有对应的磁盘文件，未写入' };
    }
    if (!isPathInsideCurrentFolder(filePath)) {
      return { ok: false, error: '文件路径不在当前打开的文件夹内或格式不支持' };
    }

    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) return { ok: false, error: '目标不是文件' };
    } catch {
      return { ok: false, error: '找不到原始文件' };
    }

    const ext = path.extname(filePath).toLowerCase();
    if (SIDECAR_RAW_EXTENSIONS.has(ext)) {
      return saveRawSidecarGps(filePath, latitude, longitude, altitude, batchState);
    }
    return saveRegularFileGps(filePath, latitude, longitude, altitude);
  }

  return {
    findSidecarPath,
    captureXmpSnapshotSync,
    captureXmpSnapshotAsync,
    verifyAndReloadExternalXmp,
    getGpsDraftPath,
    isPathInsideCurrentFolder,
    withFileBackup,
    saveItemGps,
  };
}

module.exports = {
  findSidecarPath,
  captureXmpSnapshotSync,
  captureXmpSnapshotAsync,
  withFileBackup,
  getGpsDraftPath,
  createGpsWriter,
};
