'use strict';

/**
 * 轨迹文件解析工作线程模块（worker_threads）。
 * 将最高 20 MB 的 GPX / KML 文件读取与正则解析移出 Electron 主线程，防止阻塞窗口事件循环。
 */

const fs = require('node:fs/promises');
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const { parseTrackContent } = require('../shared/track-parser');

if (!isMainThread && parentPort) {
  parentPort.on('message', async (msg) => {
    const id = msg?.id;
    try {
      if (msg?.type === 'parse-track') {
        const content = await fs.readFile(msg.filePath, 'utf8');
        const parsed = parseTrackContent(content, msg.ext);
        parentPort.postMessage({ id, ok: true, parsed });
      } else {
        parentPort.postMessage({ id, ok: false, error: '未知的轨迹解析任务类型' });
      }
    } catch (error) {
      parentPort.postMessage({
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
} else {
  let worker = null;
  let workerBroken = false;
  let seq = 0;
  const pending = new Map();

  function failAllPending(error) {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(error);
      pending.delete(id);
    }
  }

  function ensureWorker() {
    if (workerBroken) return null;
    if (worker) return worker;
    try {
      const instance = new Worker(__filename);
      instance.on('message', (msg) => {
        const entry = pending.get(msg?.id);
        if (!entry) return;
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.ok && msg.parsed) {
          entry.resolve(msg.parsed);
        } else {
          entry.reject(new Error(msg?.error || '轨迹工作线程解析失败'));
        }
      });
      instance.on('error', (err) => {
        if (worker === instance) worker = null;
        workerBroken = true;
        failAllPending(err);
      });
      instance.on('exit', (code) => {
        if (worker === instance) worker = null;
        if (code !== 0) {
          failAllPending(new Error(`轨迹工作线程异常退出（退出码 ${code}）`));
        }
      });
      if (typeof instance.unref === 'function') instance.unref();
      worker = instance;
      return worker;
    } catch {
      workerBroken = true;
      return null;
    }
  }

  async function parseTrackFileAsync(filePath, ext, { timeoutMs = 20000 } = {}) {
    const instance = ensureWorker();
    if (!instance) {
      const content = await fs.readFile(filePath, 'utf8');
      return parseTrackContent(content, ext);
    }
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('轨迹文件解析超时'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        instance.postMessage({ id, type: 'parse-track', filePath, ext });
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  function stopTrackWorker() {
    if (!worker) return;
    const target = worker;
    worker = null;
    failAllPending(new Error('轨迹工作线程已停止'));
    try {
      target.terminate();
    } catch {
      // 忽略终止异常。
    }
  }

  module.exports = {
    parseTrackFileAsync,
    stopTrackWorker,
  };
}
