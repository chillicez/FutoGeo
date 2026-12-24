'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PriorityLoadQueue } = require('../src/shared/priority-queue');
const { decodeTiffToPngAsync, stopImageWorker } = require('../src/main/image-worker');

test('PriorityLoadQueue prioritizes P0 active photo, then P1 viewport range, then P2 background scan', () => {
  const indices = Array.from({ length: 100 }, (_, i) => i);
  const queue = new PriorityLoadQueue(indices);
  assert.equal(queue.remaining, 100);

  // 用户拖动到第 60~65 张并点击 #62
  queue.setPriority({ activeIndex: 62, startIndex: 60, endIndex: 65 });

  // 第一批必须是 P0 单张 #62
  const first = queue.takeNextBatch(4);
  assert.deepEqual(first, { priority: 'P0', indices: [62] });

  // 接下来是 P1 视口内剩余照片（跳过已取出的 62）
  const second = queue.takeNextBatch(4);
  assert.deepEqual(second, { priority: 'P1', indices: [60, 61, 63, 64] });

  const third = queue.takeNextBatch(4);
  assert.deepEqual(third, { priority: 'P1', indices: [65] });

  // P1 排空后恢复 P2 顺序扫描
  const fourth = queue.takeNextBatch(4);
  assert.deepEqual(fourth, { priority: 'P2', indices: [0, 1, 2, 3] });

  // 全部取完后无重复、无遗漏
  const seen = new Set([...first.indices, ...second.indices, ...third.indices, ...fourth.indices]);
  while (queue.remaining > 0) {
    const batch = queue.takeNextBatch(10);
    assert.ok(batch && batch.indices.length > 0);
    for (const idx of batch.indices) {
      assert.equal(seen.has(idx), false, `duplicate index ${idx}`);
      seen.add(idx);
    }
  }
  assert.equal(seen.size, 100);
  assert.equal(queue.takeNextBatch(10), null);
});

test('PriorityLoadQueue ignores out-of-range or already completed P0 updates', () => {
  const queue = new PriorityLoadQueue([5, 10, 15, 10, -1, 2.5]);
  assert.equal(queue.remaining, 3);
  queue.setPriority({ activeIndex: 999, startIndex: 10, endIndex: 12 });
  const batch = queue.takeNextBatch(5);
  assert.deepEqual(batch, { priority: 'P1', indices: [10] });
  // 再次把已完成的 10 设为 P0 应被忽略
  queue.setPriority({ activeIndex: 10 });
  const rest = queue.takeNextBatch(5);
  assert.deepEqual(rest, { priority: 'P2', indices: [5, 15] });
});

test('image-worker decodeTiffToPngAsync rejects corrupt buffers cleanly without crashing', async () => {
  await assert.rejects(
    () => decodeTiffToPngAsync(Buffer.from('not-a-valid-tiff-buffer')),
    /TIFF|解析|解码|failed/i
  );
  stopImageWorker();
});

test('EXIF_READ_TAGS whitelist covers all tags used by metadata.js and preview extraction', () => {
  const exifPoolSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'exiftool-pool.js'), 'utf8');
  const requiredTags = [
    '-FileName',
    '-FileSize',
    '-FileType',
    '-MIMEType',
    '-Orientation',
    '-ImageWidth',
    '-ImageHeight',
    '-DateTimeOriginal',
    '-OffsetTimeOriginal',
    '-Make',
    '-Model',
    '-LensModel',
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
  for (const tag of requiredTags) {
    assert.ok(exifPoolSrc.includes(`'${tag}'`), `missing required ExifTool tag ${tag}`);
  }
});

test('XMP sidecar signature detects creation and modification for RAW files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'futogeo-xmp-sig-'));
  try {
    const rawPath = path.join(tmpDir, 'DSC0001.ARW');
    const jpgPath = path.join(tmpDir, 'IMG0001.JPG');
    const xmpPath = path.join(tmpDir, 'DSC0001.xmp');
    fs.writeFileSync(rawPath, 'raw');
    fs.writeFileSync(jpgPath, 'jpg');

    // 直接通过沙箱 mock electron 模块加载 preview-cache 的纯函数导出
    const Module = require('node:module');
    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { nativeImage: {} };
      return origLoad.call(this, request, parent, isMain);
    };
    let computeXmpSignatureSync;
    try {
      ({ computeXmpSignatureSync } = require('../src/main/preview-cache'));
    } finally {
      Module._load = origLoad;
    }

    assert.equal(computeXmpSignatureSync(jpgPath), '');
    assert.equal(computeXmpSignatureSync(rawPath), '');

    fs.writeFileSync(xmpPath, '<xmp>v1</xmp>');
    const sig1 = computeXmpSignatureSync(rawPath);
    assert.ok(sig1.length > 0);

    fs.writeFileSync(xmpPath, '<xmp>v2-longer-content</xmp>');
    const sig2 = computeXmpSignatureSync(rawPath);
    assert.notEqual(sig1, sig2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
