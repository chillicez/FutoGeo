'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const coords = require('../src/shared/coords');
const gazetteer = require('../src/shared/gazetteer-core');

const ROOT = path.resolve(__dirname, '..');

test('isOutOfChina identifies China border & overseas points accurately', () => {
  assert.equal(coords.isOutOfChina(39.9042, 116.4074), false); // Beijing
  assert.equal(coords.isOutOfChina(30.2741, 120.1551), false); // Hangzhou
  assert.equal(coords.isOutOfChina(48.7, 87.0), false);        // Kanas, Xinjiang
  assert.equal(coords.isOutOfChina(49.5, 117.4), false);       // Manzhouli
  assert.equal(coords.isOutOfChina(53.4, 122.4), false);       // Mohe
  assert.equal(coords.isOutOfChina(20.0, 110.3), false);       // Hainan
  assert.equal(coords.isOutOfChina(25.03, 121.56), false);     // Taiwan
  assert.equal(coords.isOutOfChina(35.6762, 139.6503), true);  // Tokyo
  assert.equal(coords.isOutOfChina(48.8566, 2.3522), true);    // Paris
  assert.equal(coords.isOutOfChina(40.7128, -74.006), true);   // New York
});

test('WGS-84 <-> GCJ-02 round-trip stays within sub-meter precision', () => {
  const samples = [
    [39.9042, 116.4074],
    [30.2512, 120.1498],
    [22.5431, 114.0579],
  ];
  for (const [lat, lng] of samples) {
    const [gLat, gLng] = coords.wgs84ToGcj02(lat, lng);
    assert.ok(coords.haversineMeters(lat, lng, gLat, gLng) > 100);
    const [rLat, rLng] = coords.gcj02ToWgs84(gLat, gLng);
    assert.ok(coords.haversineMeters(lat, lng, rLat, rLng) < 0.5);
  }
  // Overseas point should not shift by default, but ignoreBoundary=true forces round-trip conversion
  const [oLat, oLng] = coords.wgs84ToGcj02(35.68, 139.76);
  assert.equal(oLat, 35.68);
  assert.equal(oLng, 139.76);
  const [fgLat, fgLng] = coords.wgs84ToGcj02(35.68, 139.76, { ignoreBoundary: true });
  assert.ok(coords.haversineMeters(35.68, 139.76, fgLat, fgLng) > 100);
  const [frLat, frLng] = coords.gcj02ToWgs84(fgLat, fgLng, { ignoreBoundary: true });
  assert.ok(coords.haversineMeters(35.68, 139.76, frLat, frLng) < 0.5);
});

test('interpolateLon takes shortest path across antimeridian', () => {
  const mid = coords.interpolateLon(179, -179, 0.5);
  assert.ok(Math.abs(Math.abs(mid) - 180) < 1e-6);
  const q = coords.interpolateLon(178, -178, 0.25);
  assert.ok(Math.abs(q - 179) < 1e-6);
});

test('gazetteer exact matching supports CN / JP / EN & compact aliases', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'gazetteer.json'), 'utf8'));
  const index = gazetteer.buildGazetteerIndex(raw);
  assert.ok(index.entries.length > 2000);

  const bj = gazetteer.searchGazetteerExact(index, '北京');
  assert.ok(bj.some((item) => item.name.includes('北京')));

  const bjEn = gazetteer.searchGazetteerExact(index, 'Beijing');
  assert.ok(bjEn.some((item) => item.name.includes('北京')));

  const tokyoHira = gazetteer.searchGazetteerExact(index, 'とうきょう');
  assert.ok(tokyoHira.some((item) => item.name.includes('东京')));

  const xian = gazetteer.searchGazetteerExact(index, "Xi'an");
  assert.ok(xian.some((item) => item.name === '西安'));

  // Partial string must NOT trigger exact match
  assert.equal(gazetteer.searchGazetteerExact(index, '北京故宫').length, 0);
});

test('gazetteer approx matching respects strict > 0.8 threshold', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'gazetteer.json'), 'utf8'));
  const index = gazetteer.buildGazetteerIndex(raw);

  // One typo in English city name "Shanhai" -> "Shanghai" (score = 7/8 = 0.875 > 0.8)
  const approx = gazetteer.searchGazetteerApprox(index, 'Shanhai', { minScore: 0.8, limit: 2 });
  assert.ok(approx.some((item) => item.name.includes('上海')));

  // Unrelated string should return empty
  const none = gazetteer.searchGazetteerApprox(index, 'xyzzyqwert123', { minScore: 0.8, limit: 2 });
  assert.equal(none.length, 0);
});
