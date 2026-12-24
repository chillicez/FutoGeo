'use strict';

const fsSync = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function normalizePathKey(filePath) {
  const normalized = path.resolve(filePath).replace(/\\/g, '/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function safeRealpathSync(p) {
  try {
    return fsSync.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * 校验 targetPath 是否位于 folderRoot 内部（兼容磁盘根目录 C:\ / /，并通过 realpath 防符号链接越界）。
 */
function isPathInsideFolder(folderRoot, targetPath, allowedExtensions = null) {
  if (!folderRoot || typeof targetPath !== 'string' || !targetPath) return false;
  const root = safeRealpathSync(folderRoot);
  const resolved = safeRealpathSync(targetPath);
  if (allowedExtensions) {
    const ext = path.extname(resolved).toLowerCase();
    if (!allowedExtensions.has(ext)) return false;
  }
  const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const normTarget = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const rel = path.relative(normRoot, normTarget);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 安全解析缓存文件名，防止路径遍历攻击。 */
function safeResolveCacheFile(itemsDir, fileName) {
  if (typeof fileName !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(fileName) || fileName === '.' || fileName === '..') {
    return null;
  }
  const resolvedDir = path.resolve(itemsDir);
  const resolvedTarget = path.resolve(resolvedDir, fileName);
  const rel = path.relative(resolvedDir, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolvedTarget;
}

/** 构造 IPC senderFrame 来源校验函数。 */
function createTrustedIpcChecker(indexHtmlPath) {
  const expectedUrl = pathToFileURL(path.resolve(indexHtmlPath)).href.toLowerCase();
  return function isTrustedIpcEvent(event) {
    const frameUrl = event?.senderFrame?.url;
    if (typeof frameUrl !== 'string' || !frameUrl) return false;
    const clean = frameUrl.split(/[?#]/)[0].toLowerCase();
    return clean === expectedUrl;
  };
}

/** 为 ipcMain.handle / on 统一注入 senderFrame 来源校验。 */
function createGuardedIpcMain(ipcMain, isTrustedIpcEvent) {
  return {
    handle(channel, listener) {
      return ipcMain.handle(channel, (event, ...args) => {
        if (!isTrustedIpcEvent(event)) {
          throw new Error('拒绝来自非本应用页面的 IPC 调用');
        }
        return listener(event, ...args);
      });
    },
    on(channel, listener) {
      return ipcMain.on(channel, (event, ...args) => {
        if (!isTrustedIpcEvent(event)) return;
        return listener(event, ...args);
      });
    },
  };
}

module.exports = {
  normalizePathKey,
  safeRealpathSync,
  isPathInsideFolder,
  safeResolveCacheFile,
  createTrustedIpcChecker,
  createGuardedIpcMain,
};
