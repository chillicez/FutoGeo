'use strict';

const { nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const os = require('node:os');
const { EXIFTOOL_TIMEOUT_MS, METADATA_BATCH_SIZE, MIN_PREVIEW_WIDTH } = require('./constants');
const { decodeTiffToPngSync, decodeTiffToPngAsync, stopImageWorker } = require('./image-worker');

/**
 * 元数据读取白名单标签：配合 -fast 参数可跳过无关标签序列化，将千张级 RAW 扫描提速 3~5 倍。
 * 覆盖 metadata.js 中 buildExifSummary / parseGps / validateImageMeta 与 preview 提取所需的全部字段。
 */
const EXIF_READ_TAGS = [
  '-FileName',
  '-FileSize',
  '-FileType',
  '-MIMEType',
  '-Orientation',
  '-ImageWidth',
  '-ImageHeight',
  '-ExifImageWidth',
  '-ExifImageHeight',
  '-DateTimeOriginal',
  '-CreateDate',
  '-ModifyDate',
  '-OffsetTimeOriginal',
  '-OffsetTimeDigitized',
  '-OffsetTime',
  '-Make',
  '-Model',
  '-LensModel',
  '-Lens',
  '-FNumber',
  '-ExposureTime',
  '-ISO',
  '-FocalLength',
  '-GPSLatitude',
  '-GPSLongitude',
  '-GPSAltitude',
  '-GPSAltitudeRef',
  '-PreviewImage',
  '-JpgFromRaw',
  '-ThumbnailImage',
];

const SIDECAR_GPS_TAGS = [
  '-GPSLatitude',
  '-GPSLongitude',
  '-GPSAltitude',
  '-GPSAltitudeRef',
];

const MIN_FAST_THUMBNAIL_BYTES = 2048;
const MIN_FAST_THUMBNAIL_WIDTH = 160;

function killChild(child) {
  try {
    child.kill();
  } catch {
    return;
  }
  const fallback = setTimeout(() => {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    } catch {
      // 忽略。
    }
  }, 1500);
  if (typeof fallback.unref === 'function') fallback.unref();
}

function detectImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2a && buffer[3] === 0x00) return 'tif';
  if (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0x00 && buffer[3] === 0x2a) return 'tif';
  return null;
}

function getImageWidth(buffer) {
  try {
    const image = nativeImage.createFromBuffer(buffer);
    if (!image.isEmpty()) {
      const width = image.getSize().width;
      if (width > 0) return width;
    }
  } catch {
    // 解码尺寸失败时退回按字节数估算。
  }
  return buffer.length;
}

function parseBinaryDataSize(value) {
  if (typeof value !== 'string') return null;
  const match = /\(Binary data (\d+) bytes/i.exec(value);
  return match ? Number(match[1]) : null;
}

function describeExifToolError(error) {
  const timedOut = Boolean(error && error.code === 'EXIFTOOL_TIMEOUT');
  const canceled = Boolean(error && error.code === 'EXIFTOOL_CANCELLED');
  return {
    error: error instanceof Error ? error.message : String(error),
    timedOut,
    canceled,
  };
}

function extractExifToolError(stderr, stdout, code) {
  const lines = `${stderr || ''}\n${stdout || ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^perl: warning:/i.test(line) && !/^are supported and installed/i.test(line));
  const errorLine = lines.find((line) => /^(Error|Warning):/i.test(line)) || lines[lines.length - 1];
  return errorLine || `ExifTool 退出码 ${code}`;
}

function createExifToolService({ getBinExifToolInfo }) {
  const activeChildren = new Set();

  function assertExifToolAvailable() {
    const info = getBinExifToolInfo();
    if (!info.ok) {
      const detail = info.missing
        ? `请在 ${info.binDir} 目录放入 ${info.missing}`
        : `请检查 ${info.binDir} 目录中的 ExifTool`;
      const error = new Error(`未检测到可用的 ExifTool：${detail}`);
      error.code = 'EXIFTOOL_NOT_CONFIGURED';
      throw error;
    }
    return info.path;
  }

  class ExifToolDaemon {
    constructor() {
      this.child = null;
      this.executable = '';
      this.stdoutChunks = [];
      this.stdoutTail = Buffer.alloc(0);
      this.stderrChunks = [];
      this.seq = 0;
      this.current = null;
      this.queue = Promise.resolve();
      this.pendingCount = 0;
    }

    ensureStarted() {
      const executable = assertExifToolAvailable();
      if (this.child && this.executable === executable && this.child.exitCode === null && !this.child.killed) {
        return this.child;
      }
      this.forceKill();
      const child = spawn(executable, ['-stay_open', 'True', '-@', '-'], {
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
        windowsHide: true,
      });
      this.child = child;
      this.executable = executable;
      this.stdoutChunks = [];
      this.stdoutTail = Buffer.alloc(0);
      this.stderrChunks = [];
      activeChildren.add(child);

      child.stdout.on('data', (chunk) => {
        if (this.child !== child) return;
        this.stdoutChunks.push(chunk);
        const mergedTail = this.stdoutTail.length > 0 ? Buffer.concat([this.stdoutTail, chunk]) : chunk;
        const windowLimit = 128;
        this.stdoutTail = mergedTail.length > windowLimit ? mergedTail.subarray(mergedTail.length - windowLimit) : mergedTail;
        this.tryResolveCurrent(mergedTail);
      });
      child.stderr.on('data', (chunk) => {
        if (this.child !== child) return;
        this.stderrChunks.push(chunk);
      });
      child.stdin.on('error', () => {});
      child.on('error', (error) => {
        if (this.child !== child) return;
        this.handleCrash(error);
      });
      child.on('close', (code) => {
        activeChildren.delete(child);
        if (this.child !== child) return;
        this.handleCrash(new Error(`ExifTool 进程意外退出（退出码 ${code}）`));
      });
      return child;
    }

    tryResolveCurrent(tailWindow) {
      const job = this.current;
      if (!job) return;
      const marker = Buffer.from(`{ready${job.id}}`, 'ascii');
      if (tailWindow.indexOf(marker) === -1) return;

      const full = Buffer.concat(this.stdoutChunks);
      const idx = full.lastIndexOf(marker);
      if (idx === -1) return;
      const stdout = full.subarray(0, idx);
      this.stdoutChunks = [];
      this.stdoutTail = Buffer.alloc(0);
      const stderr = Buffer.concat(this.stderrChunks).toString('utf8');
      this.stderrChunks = [];

      const hasError = stderr
        .split(/\r?\n/)
        .some((line) => /^Error:/i.test(line.trim()));

      this.current = null;
      clearTimeout(job.timer);
      job.resolve({ code: hasError ? 1 : 0, stdout, stderr });
    }

    handleCrash(error) {
      const job = this.current;
      this.current = null;
      this.child = null;
      this.stdoutChunks = [];
      this.stdoutTail = Buffer.alloc(0);
      this.stderrChunks = [];
      if (job) {
        clearTimeout(job.timer);
        job.reject(error);
      }
    }

    forceKill() {
      const child = this.child;
      this.child = null;
      this.stdoutChunks = [];
      this.stdoutTail = Buffer.alloc(0);
      this.stderrChunks = [];
      if (child) {
        activeChildren.delete(child);
        killChild(child);
      }
      if (this.current) {
        const job = this.current;
        this.current = null;
        clearTimeout(job.timer);
        const err = new Error('ExifTool 执行已取消');
        err.code = 'EXIFTOOL_CANCELLED';
        job.reject(err);
      }
    }

    stop() {
      const child = this.child;
      this.child = null;
      if (!child) return;
      activeChildren.delete(child);
      try {
        child.stdin.write('-stay_open\nFalse\n', 'utf8');
        child.stdin.end();
      } catch {
        // 忽略。
      }
      const timer = setTimeout(() => killChild(child), 500);
      if (typeof timer.unref === 'function') timer.unref();
    }

    run(args, { input = '', timeoutMs = EXIFTOOL_TIMEOUT_MS } = {}) {
      this.pendingCount += 1;
      const execute = () =>
        new Promise((resolve, reject) => {
          let child;
          try {
            child = this.ensureStarted();
          } catch (error) {
            reject(error);
            return;
          }
          const id = ++this.seq;
          const flatArgs = [];
          for (let i = 0; i < args.length; i += 1) {
            if (args[i] === '-@' && args[i + 1] === '-') {
              i += 1;
              continue;
            }
            flatArgs.push(args[i]);
          }
          if (input) {
            input.split(/\r?\n/).forEach((line) => {
              if (line.length > 0) flatArgs.push(line);
            });
          }
          flatArgs.push(`-execute${id}`);
          this.stdoutChunks = [];
          this.stdoutTail = Buffer.alloc(0);
          this.stderrChunks = [];

          const timer = setTimeout(() => {
            if (this.current?.id !== id) return;
            const error = new Error(`ExifTool 执行超时（${Math.round(timeoutMs / 1000)} 秒）`);
            error.code = 'EXIFTOOL_TIMEOUT';
            error.timeoutMs = timeoutMs;
            this.current = null;
            this.forceKill();
            reject(error);
          }, timeoutMs);

          this.current = { id, resolve, reject, timer };
          try {
            child.stdin.write(`${flatArgs.join('\n')}\n`, 'utf8');
          } catch (error) {
            this.handleCrash(error);
          }
        });

      const next = this.queue.then(execute, execute).finally(() => {
        this.pendingCount = Math.max(0, this.pendingCount - 1);
      });
      this.queue = next.catch(() => {});
      return next;
    }
  }

  // 读写分离：2~3 个按需懒启动只读进程并发分担元数据与预览提取（封顶 3 防打满机械盘/SMB IOPS），
  // 独占写进程专门负责保存/清除 GPS，避免写入与只读任务争抢。
  const readPoolSize = Math.min(3, Math.max(2, (os.cpus()?.length || 2) - 1));
  const readPool = Array.from({ length: readPoolSize }, () => new ExifToolDaemon());
  const writeDaemon = new ExifToolDaemon();

  function pickReadDaemon() {
    let best = readPool[0];
    for (let i = 1; i < readPool.length; i += 1) {
      if (readPool[i].pendingCount < best.pendingCount) {
        best = readPool[i];
      }
    }
    return best;
  }

  function stopAll() {
    writeDaemon.stop();
    for (const daemon of readPool) daemon.stop();
    stopImageWorker();
  }

  function killActiveExifTool() {
    writeDaemon.forceKill();
    for (const daemon of readPool) daemon.forceKill();
    for (const child of activeChildren) {
      try {
        child.kill();
      } catch {
        // 已退出的进程忽略。
      }
    }
  }

  function runExifTool(args, options = {}) {
    return pickReadDaemon().run(args, options);
  }

  async function runExifToolArgs(args) {
    const { code, stdout, stderr } = await writeDaemon.run(['-charset', 'filename=UTF8', '-@', '-'], {
      input: `${args.join('\n')}\n`,
    });
    return { code, error: extractExifToolError(stderr, stdout.toString('utf8'), code) };
  }

  async function readExifBatchOnce(filePaths, { tags = EXIF_READ_TAGS, fast = true } = {}) {
    const input = `${filePaths.join('\n')}\n`;
    const baseArgs = ['-j', '-n'];
    if (fast) baseArgs.push('-fast');
    if (Array.isArray(tags) && tags.length > 0) baseArgs.push(...tags);
    baseArgs.push('-charset', 'filename=UTF8', '-@', '-');
    const { stdout, stderr } = await runExifTool(baseArgs, { input });
    const text = stdout.toString('utf8').trim();
    if (!text) {
      throw new Error(stderr.trim() || 'ExifTool 未返回元数据');
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`ExifTool 输出无法解析：${stderr.trim() || text.slice(0, 120)}`);
    }
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  async function readSidecarGpsBatch(sidecarPaths, { batchSize = METADATA_BATCH_SIZE, onProgress } = {}) {
    if (sidecarPaths.length === 0) return [];
    const size = Math.max(1, Number(batchSize) || METADATA_BATCH_SIZE);
    const entries = [];
    for (let start = 0; start < sidecarPaths.length; start += size) {
      const batch = sidecarPaths.slice(start, start + size);
      entries.push(...(await readExifBatchOnce(batch, { tags: SIDECAR_GPS_TAGS, fast: true })));
      if (typeof onProgress === 'function') {
        onProgress({ current: Math.min(start + size, sidecarPaths.length), total: sidecarPaths.length });
      }
    }
    return entries;
  }

  async function readExifBatch(filePaths, { batchSize = METADATA_BATCH_SIZE, onProgress } = {}) {
    if (filePaths.length === 0) return [];
    const size = Math.max(1, Number(batchSize) || METADATA_BATCH_SIZE);
    const entries = [];
    for (let start = 0; start < filePaths.length; start += size) {
      const batch = filePaths.slice(start, start + size);
      entries.push(...(await readExifBatchOnce(batch)));
      if (typeof onProgress === 'function') {
        onProgress({ current: Math.min(start + size, filePaths.length), total: filePaths.length });
      }
    }
    return entries;
  }

  /**
   * 仅提取轻量内嵌缩略图（ThumbnailImage），用于千张级 RAW 胶片条极速点亮。
   * 若 ThumbnailImage 不存在或分辨率过低，返回 null 由调用方回退到完整预览图提取。
   */
  async function extractFastThumbnail(filePath, meta = null) {
    if (meta && typeof meta === 'object') {
      const bytes = parseBinaryDataSize(meta.ThumbnailImage);
      if (!Number.isFinite(bytes) || bytes < MIN_FAST_THUMBNAIL_BYTES) return null;
    }
    const input = `${filePath}\n`;
    let stdout;
    try {
      ({ stdout } = await runExifTool(['-b', '-ThumbnailImage', '-charset', 'filename=UTF8', '-@', '-'], { input }));
    } catch {
      return null;
    }
    if (!stdout || stdout.length < MIN_FAST_THUMBNAIL_BYTES) return null;
    let kind = detectImageType(stdout);
    let buffer = stdout;
    if (kind === 'tif') {
      try {
        buffer = await decodeTiffToPngAsync(stdout);
        kind = 'png';
      } catch {
        return null;
      }
    }
    if (kind !== 'jpg' && kind !== 'png') return null;
    const width = getImageWidth(buffer);
    if (width < MIN_FAST_THUMBNAIL_WIDTH) return null;
    return { buffer, ext: kind === 'jpg' ? 'jpg' : 'png', width };
  }

  async function extractEmbeddedPreview(filePath, meta = null) {
    const input = `${filePath}\n`;
    const defaultTags = ['PreviewImage', 'JpgFromRaw', 'ThumbnailImage'];
    let tags = defaultTags;

    let sortedBySize = false;
    if (meta && typeof meta === 'object') {
      const sized = defaultTags
        .map((tag) => ({ tag, bytes: parseBinaryDataSize(meta[tag]) }))
        .filter((entry) => Number.isFinite(entry.bytes) && entry.bytes >= 256)
        .sort((a, b) => b.bytes - a.bytes);
      if (sized.length > 0) {
        tags = sized.map((entry) => entry.tag);
        sortedBySize = true;
      } else if (defaultTags.every((tag) => meta[tag] === undefined)) {
        return null;
      }
    }

    let best = null;
    let bestWidth = 0;

    for (const tag of tags) {
      let stdout;
      try {
        ({ stdout } = await runExifTool(['-b', `-${tag}`, '-charset', 'filename=UTF8', '-@', '-'], { input }));
      } catch {
        continue;
      }
      if (stdout.length < 256) continue;
      let kind = detectImageType(stdout);
      let buffer = stdout;
      if (kind === 'tif') {
        try {
          buffer = await decodeTiffToPngAsync(stdout);
          kind = 'png';
        } catch {
          continue;
        }
      }
      if (kind !== 'jpg' && kind !== 'png') continue;
      const width = getImageWidth(buffer);
      if (width > bestWidth) {
        best = { buffer, ext: kind === 'jpg' ? 'jpg' : 'png' };
        bestWidth = width;
      }
      if (bestWidth >= MIN_PREVIEW_WIDTH || sortedBySize) break;
    }

    return best;
  }

  return {
    readPoolSize,
    stop: stopAll,
    killActiveExifTool,
    runExifTool,
    runExifToolArgs,
    readExifBatchOnce,
    readSidecarGpsBatch,
    readExifBatch,
    extractFastThumbnail,
    extractEmbeddedPreview,
    decodeTiffToPng: decodeTiffToPngSync,
    decodeTiffToPngAsync,
    detectImageType,
    describeExifToolError,
    extractExifToolError,
  };
}

module.exports = {
  EXIF_READ_TAGS,
  SIDECAR_GPS_TAGS,
  detectImageType,
  decodeTiffToPng: decodeTiffToPngSync,
  decodeTiffToPngAsync,
  parseBinaryDataSize,
  describeExifToolError,
  extractExifToolError,
  createExifToolService,
};
