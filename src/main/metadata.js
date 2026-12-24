'use strict';

function pickText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function firstNumber(...values) {
  for (const value of values) {
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) return Math.round(num);
  }
  return null;
}

function trimNumber(value, digits = 2) {
  return String(Number(Number(value).toFixed(digits)));
}

function formatExifDate(value) {
  const text = pickText(value);
  if (!text) return null;
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(text);
  if (match) return `${match[1]}-${match[2]}-${match[3]} ${match[4]}`;
  return text;
}

function parseExifDateMs(value) {
  const text = pickText(value);
  if (!text) return null;
  const match = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?/.exec(text);
  if (match) {
    const [, y, mo, d, h, mi, s, frac, tz] = match;
    const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
    if (tz) {
      const isoTz = tz === 'Z' ? 'Z' : tz.includes(':') ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`;
      const parsed = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}.${String(ms).padStart(3, '0')}${isoTz}`);
      return Number.isFinite(parsed) ? parsed : null;
    }
    const localMs = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms).getTime();
    return Number.isFinite(localMs) ? localMs : null;
  }
  const fallback = Date.parse(text);
  return Number.isFinite(fallback) ? fallback : null;
}

function parseExifWallClockMs(value) {
  const text = pickText(value);
  if (!text) return null;
  const match = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/.exec(text);
  if (!match) return null;
  const ms = match[7] ? Number(match[7].slice(0, 3).padEnd(3, '0')) : 0;
  const wallMs = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
    ms
  );
  return Number.isFinite(wallMs) ? wallMs : null;
}

function parseExifOffsetMinutes(value) {
  const text = pickText(value);
  if (!text) return null;
  if (text.toUpperCase() === 'Z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(text);
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h > 14 || min > 59) return null;
  return sign * (h * 60 + min);
}

function formatCamera(make, model) {
  const brand = pickText(make);
  const name = pickText(model);
  if (!brand && !name) return null;
  if (!brand) return name;
  if (!name) return brand;

  const brandHead = brand.split(/\s+/)[0].toLowerCase();
  if (name.toLowerCase().includes(brandHead)) return name;
  return `${brand} ${name}`;
}

function formatAperture(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `f/${trimNumber(num, 2)}`;
}

function formatShutter(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds >= 1) return `${trimNumber(seconds, 1)} s`;
  const denominator = Math.round(1 / seconds);
  if (denominator <= 1) return `${trimNumber(seconds, 2)} s`;
  return `1/${denominator} s`;
}

function formatIso(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `ISO ${Math.round(num)}`;
}

function formatFocal(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `${trimNumber(num, 1)} mm`;
}

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function parseGps(meta) {
  const source = meta || {};
  const latitude = toFiniteNumberOrNull(source.GPSLatitude);
  const longitude = toFiniteNumberOrNull(source.GPSLongitude);
  if (latitude === null || longitude === null) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;

  let altitude = toFiniteNumberOrNull(source.GPSAltitude);
  if (altitude !== null && Number(source.GPSAltitudeRef) === 1) {
    altitude = -Math.abs(altitude);
  }

  return { latitude, longitude, altitude };
}

function buildExifSummary(meta, fallbackSize) {
  const source = meta || {};
  const width = firstNumber(source.ImageWidth, source.ExifImageWidth);
  const height = firstNumber(source.ImageHeight, source.ExifImageHeight);
  const rawDate = source.DateTimeOriginal || source.CreateDate || source.ModifyDate;
  const rawOffset = source.OffsetTimeOriginal || source.OffsetTimeDigitized || source.OffsetTime;

  return {
    takenAt: formatExifDate(rawDate),
    takenAtMs: parseExifDateMs(rawDate),
    takenWallMs: parseExifWallClockMs(rawDate),
    takenOffsetMin: parseExifOffsetMinutes(rawOffset),
    camera: formatCamera(source.Make, source.Model),
    lens: pickText(source.LensModel) || pickText(source.Lens),
    aperture: formatAperture(source.FNumber),
    shutter: formatShutter(source.ExposureTime),
    iso: formatIso(source.ISO),
    focal: formatFocal(source.FocalLength),
    width,
    height,
    dimensions: width && height ? `${width} × ${height}` : null,
    fileType: pickText(source.FileType),
    fileSizeBytes: Number.isFinite(Number(source.FileSize)) ? Number(source.FileSize) : fallbackSize ?? null,
  };
}

function validateImageMeta(meta) {
  if (!meta) return { ok: false, reason: '未能读取文件元数据' };
  if (meta.Error) return { ok: false, reason: String(meta.Error).slice(0, 120) };
  const fileType = typeof meta.FileType === 'string' ? meta.FileType.trim() : '';
  const mime = typeof meta.MIMEType === 'string' ? meta.MIMEType.trim().toLowerCase() : '';
  if (!fileType) return { ok: false, reason: '无法识别的图片格式' };
  if (mime && !mime.startsWith('image/')) {
    return { ok: false, reason: `不是有效的图片文件（检测到 ${mime}）` };
  }
  return { ok: true };
}

module.exports = {
  pickText,
  firstNumber,
  trimNumber,
  formatExifDate,
  parseExifDateMs,
  parseExifWallClockMs,
  parseExifOffsetMinutes,
  toFiniteNumberOrNull,
  parseGps,
  buildExifSummary,
  validateImageMeta,
};
