'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  inspectJpeg,
  buildOrientationApp1Segment,
  applyJpegOrientation,
} = require('../src/main/jpeg-orientation');

/** 构造一个最小合法 JPEG 头部（SOI + SOF0 宽高 + SOS + EOI），不含 APP1。 */
function makeMinimalJpeg(width, height, extraSegments = []) {
  const sof0 = Buffer.from([
    0xff, 0xc0,
    0x00, 0x0b, // length = 11
    0x08, // precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...extraSegments,
    sof0,
    sos,
    Buffer.from([0xff, 0xd9]),
  ]);
}

test('applyJpegOrientation injects APP1 Orientation into bare RAW embedded JPEG', () => {
  const bare = makeMinimalJpeg(6048, 4032);
  const before = inspectJpeg(bare);
  assert.equal(before.isJpeg, true);
  assert.equal(before.width, 6048);
  assert.equal(before.height, 4032);
  assert.equal(before.orientation, 0);

  const patched = applyJpegOrientation(bare, 6, { rawWidth: 6064, rawHeight: 4040 });
  const after = inspectJpeg(patched);
  assert.equal(after.isJpeg, true);
  assert.equal(after.width, 6048);
  assert.equal(after.height, 4032);
  assert.equal(after.orientation, 6);
});

test('applyJpegOrientation patches existing Orientation=1 in-place without duplicating APP1', () => {
  const app1Ori1 = buildOrientationApp1Segment(1);
  const withOri1 = makeMinimalJpeg(1600, 1066, [app1Ori1]);
  assert.equal(inspectJpeg(withOri1).orientation, 1);

  const patched = applyJpegOrientation(withOri1, 8, { rawWidth: 6000, rawHeight: 4000 });
  assert.equal(patched.length, withOri1.length, 'should patch in-place without growing buffer');
  assert.equal(inspectJpeg(patched).orientation, 8);
});

test('applyJpegOrientation does not overwrite existing non-default Orientation (2..8)', () => {
  const app1Ori8 = buildOrientationApp1Segment(8);
  const withOri8 = makeMinimalJpeg(1600, 1066, [app1Ori8]);
  const res = applyJpegOrientation(withOri8, 6, { rawWidth: 6000, rawHeight: 4000 });
  assert.equal(res, withOri8);
  assert.equal(inspectJpeg(res).orientation, 8);
});

test('applyJpegOrientation avoids double-rotating embedded JPEG that is already physically portrait', () => {
  const alreadyPortrait = makeMinimalJpeg(1066, 1600);
  const res = applyJpegOrientation(alreadyPortrait, 6, { rawWidth: 6000, rawHeight: 4000 });
  assert.equal(res, alreadyPortrait);
  assert.equal(inspectJpeg(res).orientation, 0);
});

test('applyJpegOrientation leaves non-JPEG buffers and orientation <= 1 untouched', () => {
  const pngLike = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(applyJpegOrientation(pngLike, 6), pngLike);
  const bare = makeMinimalJpeg(640, 424);
  assert.equal(applyJpegOrientation(bare, 1), bare);
  assert.equal(applyJpegOrientation(bare, 0), bare);
});
