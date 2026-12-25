'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const sorter = require('../src/shared/photo-sorter');
const virt = require('../src/shared/virtual-layout');

test('photo-sorter compares by takenAt, name, and hasGps stably', () => {
  const photos = [
    { fileName: 'IMG_10.jpg', takenAtMs: 2000, gps: null },
    { fileName: 'IMG_2.jpg', takenAtMs: 1000, gps: { latitude: 30, longitude: 120 } },
    { fileName: 'IMG_1.jpg', takenAtMs: 3000, gps: null },
  ];

  const byTimeAsc = [...photos].sort((a, b) => sorter.comparePhotosBySort(a, b, 'takenAt', 'asc'));
  assert.deepEqual(byTimeAsc.map((p) => p.fileName), ['IMG_2.jpg', 'IMG_10.jpg', 'IMG_1.jpg']);

  const byNameAsc = [...photos].sort((a, b) => sorter.comparePhotosBySort(a, b, 'name', 'asc'));
  assert.deepEqual(byNameAsc.map((p) => p.fileName), ['IMG_1.jpg', 'IMG_2.jpg', 'IMG_10.jpg']);

  const byGpsDesc = [...photos].sort((a, b) => sorter.comparePhotosBySort(a, b, 'hasGps', 'desc'));
  assert.equal(byGpsDesc[0].fileName, 'IMG_2.jpg');
});

test('remapStateAfterReorder keeps selection and undo history aligned by key', () => {
  const oldKeys = ['a.jpg', 'b.jpg', 'c.jpg'];
  const newIndexByKey = new Map([
    ['c.jpg', 0],
    ['a.jpg', 1],
    ['b.jpg', 2],
  ]);

  const remapped = sorter.remapStateAfterReorder({
    oldKeyByIndex: oldKeys,
    newIndexByKey,
    selectedIndices: new Set([0, 2]),
    selectedIndex: 2,
    selectionAnchor: 0,
    undoStack: [{ label: 'edit', items: [{ index: 1, before: null, after: { latitude: 1, longitude: 2 } }] }],
    redoStack: [],
  });

  assert.equal(remapped.selectedIndex, 0);
  assert.equal(remapped.selectionAnchor, 1);
  assert.deepEqual([...remapped.selectedIndices].sort(), [0, 1]);
  assert.equal(remapped.undoStack[0].items[0].index, 2);
});

test('computeHorizontalWindow handles empty, single, and 1500-item folders', () => {
  const empty = virt.computeHorizontalWindow({ count: 0, itemWidth: 150, viewportWidth: 1200 });
  assert.equal(empty.totalWidth, 0);
  assert.equal(empty.endIdx, -1);

  const single = virt.computeHorizontalWindow({ count: 1, itemWidth: 150, viewportWidth: 1200 });
  assert.equal(single.startIdx, 0);
  assert.equal(single.endIdx, 0);
  assert.equal(single.totalWidth, 150);

  const big = virt.computeHorizontalWindow({
    count: 1500,
    itemWidth: 150,
    gap: 8,
    scrollLeft: 158 * 800,
    viewportWidth: 1200,
    overscan: 6,
  });
  assert.ok(big.startIdx >= 790 && big.startIdx <= 795);
  assert.ok(big.endIdx - big.startIdx < 30);
});

test('computeGridWindow keeps bounded DOM node count for 1500 items', () => {
  const grid = virt.computeGridWindow({
    count: 1500,
    itemWidth: 150,
    itemHeight: 120,
    gap: 8,
    scrollTop: 128 * 40,
    viewportWidth: 1280,
    viewportHeight: 720,
    overscanRows: 2,
  });
  assert.equal(grid.cols, 8);
  assert.equal(grid.totalRows, Math.ceil(1500 / 8));
  assert.ok(grid.endIdx - grid.startIdx + 1 <= 11 * 8);
});

test('path boundary logic handles drive root and prevents prefix bypass (real security.js)', () => {
  const { isPathInsideFolder } = require('../src/main/security');
  const allowed = new Set(['.jpg', '.arw']);
  const rootDrive = process.platform === 'win32' ? 'C:\\' : '/';
  const otherDrive = process.platform === 'win32' ? 'D:\\photo.jpg' : '/etc/passwd';
  assert.equal(isPathInsideFolder(rootDrive, path.join(rootDrive, 'photo.jpg'), allowed), true);
  if (process.platform === 'win32') {
    assert.equal(isPathInsideFolder('C:\\', otherDrive, allowed), false);
    assert.equal(isPathInsideFolder('C:\\Photos', 'C:\\Photos2\\a.jpg', allowed), false);
    assert.equal(isPathInsideFolder('C:\\Photos', 'C:\\Photos\\sub\\a.jpg', allowed), true);
    assert.equal(isPathInsideFolder('C:\\Photos', 'C:\\Photos\\sub\\a.exe', allowed), false);
    assert.equal(isPathInsideFolder('C:\\Photos', 'C:\\Photos'), false);
  }
});
