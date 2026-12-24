'use strict';

/**
 * 轻量级无依赖 GPX / KML 轨迹解析器（供主进程与单元测试共用）。
 * 支持：
 * - GPX 1.0 / 1.1：<trkseg>/<trkpt>（无 <trkpt> 时回退 <rtept>）
 * - KML：<gx:Track>（平行 <when> + <gx:coord>）、<gx:MultiTrack>、
 *        以及 <Placemark> + <TimeStamp><when> + <Point><coordinates>
 */

const MAX_TRACK_FILE_BYTES = 20 * 1024 * 1024; // 20 MB 安全上限

/** 解析 ISO-8601 时间字符串，返回 UTC 毫秒、墙上时间毫秒及自带时区偏移（分钟）。 */
function parseIsoTimestamp(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  const m =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/i.exec(text);
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0;
  const tzRaw = m[8] || '';

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (!Number.isFinite(wallMs)) return null;

  let offsetMin = 0;
  let hasExplicitTz = false;
  if (tzRaw) {
    hasExplicitTz = true;
    if (tzRaw.toUpperCase() === 'Z') {
      offsetMin = 0;
    } else {
      const sign = tzRaw[0] === '-' ? -1 : 1;
      const digits = tzRaw.slice(1).replace(':', '');
      const oh = Number(digits.slice(0, 2));
      const om = Number(digits.slice(2, 4));
      if (!Number.isFinite(oh) || !Number.isFinite(om) || oh > 14 || om > 59) return null;
      offsetMin = sign * (oh * 60 + om);
    }
  }

  const origUtcMs = wallMs - offsetMin * 60_000;
  return { origUtcMs, wallMs, offsetMin, hasExplicitTz, rawTime: text };
}

function isValidCoord(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return false;
  if (lat === 0 && lon === 0) return false;
  return true;
}

function stripXmlComments(xml) {
  let out = '';
  let pos = 0;
  while (pos < xml.length) {
    const start = xml.indexOf('<!--', pos);
    if (start === -1) {
      out += xml.slice(pos);
      break;
    }
    out += xml.slice(pos, start);
    const end = xml.indexOf('-->', start + 4);
    if (end === -1) break;
    pos = end + 3;
  }
  return out;
}

function decodeXmlText(text) {
  if (!text) return '';
  let s = text.trim();
  if (s.startsWith('<![CDATA[') && s.endsWith(']]>')) {
    s = s.slice(9, -3).trim();
  }
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** 提取某标签片段内首个指定子标签的文本内容（兼容可选命名空间前缀）。 */
function extractFirstChildText(block, localTagName) {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localTagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${localTagName}>`, 'i');
  const m = re.exec(block);
  return m ? decodeXmlText(m[1]) : '';
}

/** 提取属性字符串中的指定属性值。 */
function extractAttr(attrs, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrs);
  return m ? (m[1] ?? m[2] ?? '') : '';
}

/** 无回溯顺序扫描成对标签块：<tag ...>...</tag>（复用预转小写的字符串避免大文件反复拷贝）。 */
function scanTagBlocks(xml, localTagName, onBlock, preLower) {
  const lower = typeof preLower === 'string' && preLower.length === xml.length ? preLower : xml.toLowerCase();
  const target = localTagName.toLowerCase();
  let pos = 0;

  while (pos < xml.length) {
    const openIdx = xml.indexOf('<', pos);
    if (openIdx === -1) break;
    if (xml[openIdx + 1] === '/' || xml[openIdx + 1] === '?' || xml[openIdx + 1] === '!') {
      pos = openIdx + 2;
      continue;
    }

    const gtIdx = xml.indexOf('>', openIdx + 1);
    if (gtIdx === -1) break;

    const head = xml.slice(openIdx + 1, gtIdx);
    const spaceIdx = head.search(/[\s/]/);
    const fullName = (spaceIdx === -1 ? head : head.slice(0, spaceIdx)).toLowerCase();
    const colonIdx = fullName.indexOf(':');
    const local = colonIdx === -1 ? fullName : fullName.slice(colonIdx + 1);

    if (local !== target) {
      pos = gtIdx + 1;
      continue;
    }

    const selfClosing = head.trimEnd().endsWith('/');
    const attrs = spaceIdx === -1 ? '' : head.slice(spaceIdx);
    if (selfClosing) {
      onBlock(attrs, '');
      pos = gtIdx + 1;
      continue;
    }

    // 寻找匹配的闭合标签（按同名深度计数以防嵌套）。
    let depth = 1;
    let scan = gtIdx + 1;
    let closeStart = -1;
    let closeEnd = -1;
    while (scan < xml.length) {
      const nextLt = xml.indexOf('<', scan);
      if (nextLt === -1) break;
      const nextGt = xml.indexOf('>', nextLt + 1);
      if (nextGt === -1) break;

      const token = lower.slice(nextLt + 1, nextGt).trim();
      if (token.startsWith('/')) {
        const cFull = token.slice(1).trim().split(/\s/)[0];
        const cColon = cFull.indexOf(':');
        const cLocal = cColon === -1 ? cFull : cFull.slice(cColon + 1);
        if (cLocal === target) {
          depth -= 1;
          if (depth === 0) {
            closeStart = nextLt;
            closeEnd = nextGt + 1;
            break;
          }
        }
      } else if (!token.startsWith('!') && !token.startsWith('?') && !token.endsWith('/')) {
        const oFull = token.split(/[\s/]/)[0];
        const oColon = oFull.indexOf(':');
        const oLocal = oColon === -1 ? oFull : oFull.slice(oColon + 1);
        if (oLocal === target) depth += 1;
      }
      scan = nextGt + 1;
    }

    if (closeStart === -1) {
      pos = gtIdx + 1;
      continue;
    }

    onBlock(attrs, xml.slice(gtIdx + 1, closeStart), lower.slice(gtIdx + 1, closeStart));
    pos = closeEnd;
  }
}

function parseGpxPoints(xml) {
  const points = [];
  let segIndex = 0;
  const xmlLower = xml.toLowerCase();

  const parsePointList = (containerXml, containerLower, tagName, segId) => {
    scanTagBlocks(containerXml, tagName, (attrs, body) => {
      const lat = Number(extractAttr(attrs, 'lat'));
      const lon = Number(extractAttr(attrs, 'lon'));
      if (!isValidCoord(lat, lon)) return;

      const timeText = extractFirstChildText(body, 'time');
      const parsedTime = parseIsoTimestamp(timeText);
      if (!parsedTime) return;

      const eleText = extractFirstChildText(body, 'ele');
      const eleNum = eleText !== '' ? Number(eleText) : NaN;
      const ele = Number.isFinite(eleNum) ? eleNum : null;

      points.push({
        lat,
        lon,
        ele,
        segId,
        ...parsedTime,
      });
    }, containerLower);
  };

  let hasTrkSeg = false;
  scanTagBlocks(xml, 'trkseg', (_attrs, segBody, segLower) => {
    hasTrkSeg = true;
    parsePointList(segBody, segLower, 'trkpt', segIndex);
    segIndex += 1;
  }, xmlLower);

  if (!hasTrkSeg) {
    parsePointList(xml, xmlLower, 'trkpt', 0);
  }
  if (points.length === 0) {
    parsePointList(xml, xmlLower, 'rtept', 0);
  }
  return points;
}

function parseKmlPoints(xml) {
  const points = [];
  let segIndex = 0;
  const xmlLower = xml.toLowerCase();

  // 1. 解析 <gx:Track>（平行 <when> 与 <gx:coord>）
  scanTagBlocks(xml, 'Track', (_attrs, trackBody, trackLower) => {
    const whenList = [];
    const coordList = [];
    scanTagBlocks(trackBody, 'when', (_a, text) => {
      whenList.push(decodeXmlText(text));
    }, trackLower);
    scanTagBlocks(trackBody, 'coord', (_a, text) => {
      coordList.push(decodeXmlText(text));
    }, trackLower);

    const count = Math.min(whenList.length, coordList.length);
    for (let i = 0; i < count; i += 1) {
      const parsedTime = parseIsoTimestamp(whenList[i]);
      if (!parsedTime) continue;
      const parts = coordList[i].trim().split(/\s+/).map(Number);
      if (parts.length < 2) continue;
      const lon = parts[0];
      const lat = parts[1];
      if (!isValidCoord(lat, lon)) continue;
      const ele = parts.length >= 3 && Number.isFinite(parts[2]) ? parts[2] : null;
      points.push({
        lat,
        lon,
        ele,
        segId: segIndex,
        ...parsedTime,
      });
    }
    if (count > 0) segIndex += 1;
  });

  // 2. 若无 gx:Track 有效点，解析带 <TimeStamp><when> + <Point><coordinates> 的 <Placemark>
  if (points.length === 0) {
    scanTagBlocks(xml, 'Placemark', (_attrs, pmBody) => {
      const whenText = extractFirstChildText(pmBody, 'when');
      const parsedTime = parseIsoTimestamp(whenText);
      if (!parsedTime) return;
      const coordsText = extractFirstChildText(pmBody, 'coordinates');
      if (!coordsText) return;
      const firstTuple = coordsText.trim().split(/\s+/)[0] || '';
      const parts = firstTuple.split(',').map(Number);
      if (parts.length < 2) return;
      const lon = parts[0];
      const lat = parts[1];
      if (!isValidCoord(lat, lon)) return;
      const ele = parts.length >= 3 && Number.isFinite(parts[2]) ? parts[2] : null;
      points.push({
        lat,
        lon,
        ele,
        segId: 0,
        ...parsedTime,
      });
    });
  }

  return points;
}

/**
 * 解析 GPX / KML 文本，返回按时间升序去重后的航点数组与摘要信息。
 * @param {string} xmlText
 * @param {string} extHint '.gpx' | '.kml'
 */
function parseTrackContent(xmlText, extHint = '') {
  if (typeof xmlText !== 'string' || !xmlText.trim()) {
    return { ok: false, error: '轨迹文件内容为空' };
  }
  const cleanXml = stripXmlComments(xmlText);
  const ext = String(extHint || '').toLowerCase();

  let format = ext === '.kml' ? 'kml' : ext === '.gpx' ? 'gpx' : '';
  if (!format) {
    if (/<gpx\b/i.test(cleanXml)) format = 'gpx';
    else if (/<kml\b/i.test(cleanXml)) format = 'kml';
  }

  let rawPoints = [];
  if (format === 'kml') {
    rawPoints = parseKmlPoints(cleanXml);
  } else if (format === 'gpx') {
    rawPoints = parseGpxPoints(cleanXml);
  } else {
    rawPoints = parseGpxPoints(cleanXml);
    if (rawPoints.length > 0) {
      format = 'gpx';
    } else {
      rawPoints = parseKmlPoints(cleanXml);
      if (rawPoints.length > 0) format = 'kml';
    }
  }

  if (rawPoints.length === 0) {
    return {
      ok: false,
      error: '轨迹文件中未找到包含有效时间戳与经纬度的航点（请确认文件为带时间的 GPX 或 KML 轨迹）',
    };
  }

  // 按原始 UTC 时间升序排列并去重（同时间戳优先保留含海拔的点）。
  rawPoints.sort((a, b) => a.origUtcMs - b.origUtcMs);
  const deduped = [];
  for (const pt of rawPoints) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.origUtcMs === pt.origUtcMs) {
      if (prev.ele === null && pt.ele !== null) {
        deduped[deduped.length - 1] = pt;
      }
      continue;
    }
    deduped.push(pt);
  }

  // 统计文件内时间戳最常出现的时区偏移作为右列默认值。
  const offsetCounts = new Map();
  for (const pt of deduped) {
    const key = pt.hasExplicitTz ? pt.offsetMin : 0;
    offsetCounts.set(key, (offsetCounts.get(key) || 0) + 1);
  }
  let detectedOffsetMin = 0;
  let bestCount = -1;
  for (const [offsetMin, count] of offsetCounts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      detectedOffsetMin = offsetMin;
    }
  }

  return {
    ok: true,
    format: format || 'gpx',
    detectedOffsetMin,
    pointCount: deduped.length,
    points: deduped,
  };
}

module.exports = {
  MAX_TRACK_FILE_BYTES,
  parseIsoTimestamp,
  parseTrackContent,
};
