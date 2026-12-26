'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTrackContent } = require('../src/shared/track-parser');
const matcher = require('../src/shared/track-matcher');

test('GPX parsing filters invalid coords/times, sorts and deduplicates', () => {
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
  <gpx version="1.1">
    <!-- comment should be ignored -->
    <trk><trkseg>
      <trkpt lat="30.2500" lon="120.1500"><ele>25.5</ele><time>2026-05-01T02:00:00Z</time></trkpt>
      <trkpt lat="0" lon="0"><time>2026-05-01T02:01:00Z</time></trkpt>
      <trkpt lat="95" lon="120.1500"><time>2026-05-01T02:01:30Z</time></trkpt>
      <trkpt lat="30.2510" lon="120.1510"><time>invalid-time</time></trkpt>
      <trkpt lat="30.2520" lon="120.1520"><ele>30.0</ele><time>2026-05-01T02:02:00Z</time></trkpt>
      <trkpt lat="30.2500" lon="120.1500"><time>2026-05-01T02:00:00Z</time></trkpt>
    </trkseg></trk>
  </gpx>`;
  const res = parseTrackContent(gpx, '.gpx');
  assert.equal(res.ok, true);
  assert.equal(res.format, 'gpx');
  assert.equal(res.detectedOffsetMin, 0);
  assert.equal(res.pointCount, 2);
  assert.equal(res.points[0].ele, 25.5);
  assert.equal(res.points[1].lat, 30.252);
});

test('KML parsing supports gx:Track and Placemark TimeStamp and rejects timeless files', () => {
  const kmlGx = `<?xml version="1.0" encoding="UTF-8"?>
  <kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
    <Document><Placemark><gx:Track>
      <when>2026-05-01T10:00:00+08:00</when>
      <when>2026-05-01T10:05:00+08:00</when>
      <gx:coord>120.1500 30.2500 18.0</gx:coord>
      <gx:coord>120.1600 30.2600 22.0</gx:coord>
    </gx:Track></Placemark></Document>
  </kml>`;
  const res1 = parseTrackContent(kmlGx, '.kml');
  assert.equal(res1.ok, true);
  assert.equal(res1.format, 'kml');
  assert.equal(res1.detectedOffsetMin, 480);
  assert.equal(res1.pointCount, 2);

  const kmlPm = `<kml><Document>
    <Placemark><TimeStamp><when>2026-05-01T02:00:00Z</when></TimeStamp><Point><coordinates>139.70,35.68,40</coordinates></Point></Placemark>
  </Document></kml>`;
  const res2 = parseTrackContent(kmlPm, '.kml');
  assert.equal(res2.ok, true);
  assert.equal(res2.pointCount, 1);

  const emptyKml = `<kml><Document><Placemark><Point><coordinates>139.70,35.68</coordinates></Point></Placemark></Document></kml>`;
  assert.equal(parseTrackContent(emptyKml, '.kml').ok, false);
});

test('Independent photo & track timezone conversion + clock shift', () => {
  const gpx = `<gpx><trk><trkseg>
    <trkpt lat="35.6800" lon="139.7600"><ele>10</ele><time>2026-05-01T02:00:00Z</time></trkpt>
  </trkseg></trk></gpx>`;
  const parsed = parseTrackContent(gpx, '.gpx');

  const photo = { fileName: 'JP_001.JPG', takenWallMs: matcher.parseWallClockMs('2026-05-01 11:00:05') };
  const matched = matcher.matchPhotosToTrack([{ photoIndex: 0, photo }], parsed.points, {
    photoOffsetMin: 540,
    trackOffsetMin: 0,
    detectedOffsetMin: 0,
    clockShiftSec: -5,
  });
  assert.equal(matched.matches[0].status, 'exact');
  assert.equal(matched.matches[0].matchedLat, 35.68);
});

test('Stationary snap, high-speed gap skip, and low-speed interpolation', () => {
  const stayGpx = `<gpx><trk><trkseg>
    <trkpt lat="30.25000" lon="120.15000"><ele>20</ele><time>2026-05-01T02:00:00Z</time></trkpt>
    <trkpt lat="30.25003" lon="120.15002"><ele>20.2</ele><time>2026-05-01T02:02:00Z</time></trkpt>
  </trkseg></trk></gpx>`;
  const stay = matcher.matchPhotosToTrack(
    [{ photoIndex: 0, photo: { takenWallMs: matcher.parseWallClockMs('2026-05-01 10:00:50') } }],
    parseTrackContent(stayGpx, '.gpx').points,
    { photoOffsetMin: 480, trackOffsetMin: 0, detectedOffsetMin: 0 }
  );
  assert.equal(stay.matches[0].status, 'snap');

  const highwayGpx = `<gpx><trk><trkseg>
    <trkpt lat="30.0000" lon="120.0000"><ele>50</ele><time>2026-05-01T02:00:00Z</time></trkpt>
    <trkpt lat="30.0850" lon="120.0000"><ele>60</ele><time>2026-05-01T02:05:00Z</time></trkpt>
  </trkseg></trk></gpx>`;
  const highway = matcher.matchPhotosToTrack(
    [{ photoIndex: 0, photo: { takenWallMs: matcher.parseWallClockMs('2026-05-01 10:02:30') } }],
    parseTrackContent(highwayGpx, '.gpx').points,
    { photoOffsetMin: 480, trackOffsetMin: 0, detectedOffsetMin: 0 }
  );
  assert.equal(highway.matches[0].status, 'skipped');

  const hikeGpx = `<gpx><trk><trkseg>
    <trkpt lat="30.0000" lon="120.0000"><ele>100</ele><time>2026-05-01T02:00:00Z</time></trkpt>
    <trkpt lat="30.0054" lon="120.0000"><ele>140</ele><time>2026-05-01T02:10:00Z</time></trkpt>
  </trkseg></trk></gpx>`;
  const hike = matcher.matchPhotosToTrack(
    [{ photoIndex: 0, photo: { takenWallMs: matcher.parseWallClockMs('2026-05-01 10:05:00') } }],
    parseTrackContent(hikeGpx, '.gpx').points,
    { photoOffsetMin: 480, trackOffsetMin: 0, detectedOffsetMin: 0 }
  );
  assert.equal(hike.matches[0].status, 'interpolate');
  assert.ok(Math.abs(hike.matches[0].matchedLat - 30.0027) < 1e-6);
  assert.ok(Math.abs(hike.matches[0].matchedEle - 120) < 1e-6);
});

test('buildPreviewTrackPoints crops window with bounding anchors, falls back on 0 match, and downsamples smoothly', () => {
  const baseMs = Date.parse('2026-05-01T00:00:00Z');
  // 构造 2000 个间隔 10 秒的航点（总跨度约 5.5 小时）
  const trackPts = Array.from({ length: 2000 }, (_, i) => ({
    lat: 35 + i * 0.0001,
    lon: 139 + i * 0.0001,
    ele: 10,
    utcMs: baseMs + i * 10000,
  }));

  // 1. 照片集中在第 1 小时附近：应仅截取前后 padMs 区间（外加锚点），无需加载整条 5.5 小时轨迹
  const midMs = baseMs + 3600 * 1000;
  const cropped = matcher.buildPreviewTrackPoints(
    trackPts,
    [{ status: 'interpolate', photoUtcMs: midMs }],
    { padMs: 5 * 60 * 1000, maxPoints: 800 }
  );
  assert.ok(cropped.length >= 60 && cropped.length <= 70);
  assert.ok(cropped[0].utcMs <= midMs - 5 * 60 * 1000);
  assert.ok(cropped[cropped.length - 1].utcMs >= midMs + 5 * 60 * 1000);

  // 2. 0 张有时间（无时间）时回退整条轨迹并均匀抽稀到 <= 800 点，且保留首尾端点
  const fallback = matcher.buildPreviewTrackPoints(
    trackPts,
    [{ status: 'no-time', photoUtcMs: null }],
    { maxPoints: 800 }
  );
  assert.ok(fallback.length <= 800 && fallback.length >= 790);
  assert.equal(fallback[0], trackPts[0]);
  assert.equal(fallback[fallback.length - 1], trackPts[trackPts.length - 1]);
});

test('buildPreviewTrackPoints handles 200,000 photoTimes without call stack overflow', () => {
  const baseMs = Date.parse('2026-05-01T00:00:00Z');
  const trackPts = Array.from({ length: 100 }, (_, i) => ({
    lat: 35 + i * 0.001,
    lon: 139 + i * 0.001,
    ele: 10,
    utcMs: baseMs + i * 60000,
  }));
  const hugeMatches = new Array(200000);
  for (let i = 0; i < 200000; i += 1) {
    hugeMatches[i] = { status: 'interpolate', photoUtcMs: baseMs + 10 * 60000 + (i % 600000) };
  }
  const pts = matcher.buildPreviewTrackPoints(trackPts, hugeMatches, { padMs: 60000, maxPoints: 800 });
  assert.ok(Array.isArray(pts) && pts.length >= 2);
});
