'use strict';

/**
 * 图像重解码工作线程模块（worker_threads）。
 * 将 CPU 密集的 UTIF + PNG 编解码移出 Electron 主线程，防止千张 RAW/TIFF 加载时界面掉帧。
 */

const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const UTIF = require('utif');
const { PNG } = require('pngjs');

function decodeTiffToPngSync(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const isLeTiff = buf.length >= 8 && buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00;
  const isBeTiff = buf.length >= 8 && buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a;
  if (!isLeTiff && !isBeTiff) {
    throw new Error('不是有效的 TIFF 图像数据');
  }
  const ifds = UTIF.decode(buf);
  if (!ifds || ifds.length === 0) throw new Error('未能解析 TIFF 图层');
  const mainIfd = ifds.reduce((best, item) => {
    const bestArea = (best.width || 0) * (best.height || 0);
    const itemArea = (item.width || 0) * (item.height || 0);
    return itemArea > bestArea ? item : best;
  }, ifds[0]);
  UTIF.decodeImage(buf, mainIfd);
  if (!mainIfd.width || !mainIfd.height || mainIfd.width <= 0 || mainIfd.height <= 0) {
    throw new Error('未能解析有效 TIFF 图像尺寸');
  }
  const rgba = UTIF.toRGBA8(mainIfd);
  const png = new PNG({ width: mainIfd.width, height: mainIfd.height });
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  return PNG.sync.write(png);
}

if (!isMainThread && parentPort) {
  parentPort.on('message', (msg) => {
    const id = msg?.id;
    try {
      if (msg?.type === 'decode-tiff') {
        const pngBuf = decodeTiffToPngSync(msg.buffer);
        const out = new Uint8Array(pngBuf.buffer, pngBuf.byteOffset, pngBuf.byteLength);
        parentPort.postMessage({ id, ok: true, buffer: out });
      } else {
        parentPort.postMessage({ id, ok: false, error: '未知的图像任务类型' });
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
        if (msg.ok && msg.buffer) {
          entry.resolve(Buffer.from(msg.buffer));
        } else {
          entry.reject(new Error(msg?.error || '工作线程解码失败'));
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
          failAllPending(new Error(`图像工作线程异常退出（退出码 ${code}）`));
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

  async function decodeTiffToPngAsync(buffer, { timeoutMs = 30000 } = {}) {
    const instance = ensureWorker();
    if (!instance) {
      return decodeTiffToPngSync(buffer);
    }
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('TIFF 解码超时'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        instance.postMessage({ id, type: 'decode-tiff', buffer });
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  function stopImageWorker() {
    if (!worker) return;
    const target = worker;
    worker = null;
    failAllPending(new Error('图像工作线程已停止'));
    try {
      target.terminate();
    } catch {
      // 忽略终止异常。
    }
  }

  module.exports = {
    decodeTiffToPngSync,
    decodeTiffToPngAsync,
    stopImageWorker,
  };
}
