(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FutoTrackMatcher = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * 基于移动速度的动态匹配算法配置常量（集中管理，便于调优与单测）。
   */
  const DEFAULT_MATCH_CONFIG = Object.freeze({
    exactToleranceMs: 500,          // <= 0.5 秒视为精确命中
    snapDeltaMs: 15_000,            // <= 15 秒直接吸附到最近航点
    lowSpeedMps: 1.5,               // < 1.5 m/s (~5.4 km/h) 视为静止/低速步行
    lowSpeedSnapDistM: 15,          // 低速且区间位移 <= 15 米时直接吸附，避免无意义插值
    mediumSpeedMps: 2.0,            // 低速与中速分界 (7.2 km/h)
    highSpeedMps: 10.0,             // 高速分界 (36 km/h，驾车/高铁)
    lowSpeedMaxGapMs: 15 * 60_000,  // 低速/静止最大允许间隔：15 分钟
    mediumSpeedMaxGapMs: 6 * 60_000,// 中速最大允许间隔：6 分钟
    highSpeedMaxGapMs: 3 * 60_000,  // 高速最大允许间隔：3 分钟（防弯道/隧道拉直线）
    boundaryToleranceMs: 5 * 60_000,// 超出首尾端点容差：5 分钟内吸附到端点
    minSpeedGapSec: 3,              // 瞬时速度防抖最小间隔（秒）
    minSpeedDistM: 5,               // 极短间隔下小于 5 米视为静止漂移
    maxSampleTrackPoints: 100,      // 时间轴采样模式下最多补充的背景航点数
  });

  const EARTH_RADIUS_M = 6_371_000;

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const toRad = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRad;
    const dLon = (lon2 - lon1) * toRad;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
    return EARTH_RADIUS_M * c;
  }

  /** 处理跨越 ±180° 国际日期变更线的最短经度线性插值。 */
  function interpolateLon(lon1, lon2, ratio) {
    let delta = lon2 - lon1;
    if (delta > 180) delta -= 360;
    else if (delta < -180) delta += 360;
    let lon = lon1 + delta * ratio;
    if (lon > 180) lon -= 360;
    else if (lon < -180) lon += 360;
    return lon;
  }

  /**
   * 将 EXIF 墙上时间文本（如 "2026-05-01 14:30:00" 或 "2026:05:01 14:30:00"）
   * 解析为不带时区影响的墙上时间毫秒（按 UTC 分量计算）。
   */
  function parseWallClockMs(text) {
    if (typeof text !== 'string') return null;
    const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/.exec(text.trim());
    if (!m) return null;
    const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0;
    const wallMs = Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6]),
      ms
    );
    return Number.isFinite(wallMs) ? wallMs : null;
  }

  /** 将 UTC 毫秒格式化为指定时区偏移（分钟）下的 "YYYY-MM-DD HH:mm:ss"。 */
  function formatUtcInOffset(utcMs, offsetMin) {
    if (!Number.isFinite(utcMs)) return '—';
    const d = new Date(utcMs + (Number(offsetMin) || 0) * 60_000);
    const pad = (n) => String(n).padStart(2, '0');
    return (
      `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
      `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
    );
  }

  function formatOffsetLabel(offsetMin) {
    const mins = Math.round(Number(offsetMin) || 0);
    const sign = mins >= 0 ? '+' : '-';
    const abs = Math.abs(mins);
    const hh = String(Math.floor(abs / 60)).padStart(2, '0');
    const mm = String(abs % 60).padStart(2, '0');
    return `UTC${sign}${hh}:${mm}`;
  }

  /** 计算轨迹点在指定「轨迹文件时区」下的真实 UTC 毫秒。 */
  function computeTrackPointUtcMs(point, trackOffsetMin, detectedOffsetMin) {
    if (!point) return null;
    if (Number.isFinite(point.origUtcMs) && trackOffsetMin === detectedOffsetMin) {
      return point.origUtcMs;
    }
    if (Number.isFinite(point.wallMs)) {
      return point.wallMs - (Number(trackOffsetMin) || 0) * 60_000;
    }
    return Number.isFinite(point.origUtcMs) ? point.origUtcMs : null;
  }

  /** 计算照片在指定「照片时区 + 时钟微调（秒）」下的真实 UTC 毫秒。 */
  function computePhotoUtcMs(photo, photoOffsetMin, clockShiftSec = 0) {
    const wallMs = Number.isFinite(photo?.takenWallMs)
      ? photo.takenWallMs
      : parseWallClockMs(photo?.takenAt);
    if (!Number.isFinite(wallMs)) return null;
    return wallMs - (Number(photoOffsetMin) || 0) * 60_000 + (Number(clockShiftSec) || 0) * 1000;
  }

  /** 计算每段航点的局部瞬时速度（m/s），对极短间隔静止漂移做温和防抖。 */
  function enrichTrackPoints(rawPoints, trackOffsetMin, detectedOffsetMin, cfg) {
    const pts = (Array.isArray(rawPoints) ? rawPoints : [])
      .map((p, idx) => {
        const utcMs = computeTrackPointUtcMs(p, trackOffsetMin, detectedOffsetMin);
        return {
          idx,
          lat: p.lat,
          lon: p.lon,
          ele: Number.isFinite(p.ele) ? p.ele : null,
          segId: Number.isFinite(p.segId) ? p.segId : 0,
          utcMs,
          wallMs: p.wallMs,
          speedMps: null,
        };
      })
      .filter((p) => Number.isFinite(p.utcMs))
      .sort((a, b) => a.utcMs - b.utcMs);

    for (let i = 0; i < pts.length; i += 1) {
      pts[i].idx = i;
      const prev = i > 0 ? pts[i - 1] : null;
      const next = i + 1 < pts.length ? pts[i + 1] : null;
      let speed = null;
      if (prev && prev.segId === pts[i].segId && pts[i].utcMs > prev.utcMs) {
        const dt = (pts[i].utcMs - prev.utcMs) / 1000;
        const dist = haversineMeters(prev.lat, prev.lon, pts[i].lat, pts[i].lon);
        speed = dt < cfg.minSpeedGapSec && dist < cfg.minSpeedDistM ? 0 : dist / dt;
      } else if (next && next.segId === pts[i].segId && next.utcMs > pts[i].utcMs) {
        const dt = (next.utcMs - pts[i].utcMs) / 1000;
        const dist = haversineMeters(pts[i].lat, pts[i].lon, next.lat, next.lon);
        speed = dt < cfg.minSpeedGapSec && dist < cfg.minSpeedDistM ? 0 : dist / dt;
      }
      pts[i].speedMps = speed;
    }

    return pts;
  }

  /** 根据局部移动速度返回动态最大允许插值间隔（ms）。 */
  function getDynamicMaxGapMs(speedMps, cfg) {
    if (!Number.isFinite(speedMps) || speedMps < cfg.mediumSpeedMps) {
      return cfg.lowSpeedMaxGapMs;
    }
    if (speedMps >= cfg.highSpeedMps) {
      return cfg.highSpeedMaxGapMs;
    }
    return cfg.mediumSpeedMaxGapMs;
  }

  /** 二分查找第一个 utcMs >= targetMs 的索引。 */
  function lowerBound(points, targetMs) {
    let lo = 0;
    let hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (points[mid].utcMs < targetMs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function matchSinglePhoto(photo, photoIndex, points, photoOffsetMin, clockShiftSec, cfg) {
    const photoUtcMs = computePhotoUtcMs(photo, photoOffsetMin, clockShiftSec);
    if (!Number.isFinite(photoUtcMs)) {
      return {
        photoIndex,
        photo,
        status: 'no-time',
        photoUtcMs: null,
        matchedLat: null,
        matchedLon: null,
        matchedEle: null,
        nearestDeltaMs: null,
        gapMs: null,
        speedMps: null,
        matchedPointIndices: [],
      };
    }

    if (points.length === 0) {
      return {
        photoIndex,
        photo,
        status: 'skipped',
        photoUtcMs,
        matchedLat: null,
        matchedLon: null,
        matchedEle: null,
        nearestDeltaMs: null,
        gapMs: null,
        speedMps: null,
        matchedPointIndices: [],
      };
    }

    const pos = lowerBound(points, photoUtcMs);

    // 落在首端点之前或恰好等于首端点
    if (pos === 0) {
      const first = points[0];
      const delta = Math.abs(first.utcMs - photoUtcMs);
      if (delta <= cfg.exactToleranceMs) {
        return {
          photoIndex,
          photo,
          status: 'exact',
          photoUtcMs,
          matchedLat: first.lat,
          matchedLon: first.lon,
          matchedEle: first.ele,
          nearestDeltaMs: delta,
          gapMs: 0,
          speedMps: first.speedMps,
          matchedPointIndices: [0],
        };
      }
      if (delta <= cfg.boundaryToleranceMs) {
        return {
          photoIndex,
          photo,
          status: 'boundary',
          photoUtcMs,
          matchedLat: first.lat,
          matchedLon: first.lon,
          matchedEle: first.ele,
          nearestDeltaMs: delta,
          gapMs: delta,
          speedMps: first.speedMps,
          matchedPointIndices: [0],
        };
      }
      return {
        photoIndex,
        photo,
        status: 'skipped',
        photoUtcMs,
        matchedLat: null,
        matchedLon: null,
        matchedEle: null,
        nearestDeltaMs: delta,
        gapMs: delta,
        speedMps: first.speedMps,
        matchedPointIndices: [0],
      };
    }

    // 落在尾端点之后
    if (pos >= points.length) {
      const last = points[points.length - 1];
      const delta = Math.abs(photoUtcMs - last.utcMs);
      if (delta <= cfg.exactToleranceMs) {
        return {
          photoIndex,
          photo,
          status: 'exact',
          photoUtcMs,
          matchedLat: last.lat,
          matchedLon: last.lon,
          matchedEle: last.ele,
          nearestDeltaMs: delta,
          gapMs: 0,
          speedMps: last.speedMps,
          matchedPointIndices: [points.length - 1],
        };
      }
      if (delta <= cfg.boundaryToleranceMs) {
        return {
          photoIndex,
          photo,
          status: 'boundary',
          photoUtcMs,
          matchedLat: last.lat,
          matchedLon: last.lon,
          matchedEle: last.ele,
          nearestDeltaMs: delta,
          gapMs: delta,
          speedMps: last.speedMps,
          matchedPointIndices: [points.length - 1],
        };
      }
      return {
        photoIndex,
        photo,
        status: 'skipped',
        photoUtcMs,
        matchedLat: null,
        matchedLon: null,
        matchedEle: null,
        nearestDeltaMs: delta,
        gapMs: delta,
        speedMps: last.speedMps,
        matchedPointIndices: [points.length - 1],
      };
    }

    // 落在区间 [p1, p2] 内
    const p1 = points[pos - 1];
    const p2 = points[pos];
    const gap = p2.utcMs - p1.utcMs;
    const d1 = photoUtcMs - p1.utcMs;
    const d2 = p2.utcMs - photoUtcMs;
    const nearest = d1 <= d2 ? p1 : p2;
    const nearestIdx = d1 <= d2 ? pos - 1 : pos;
    const minDelta = Math.min(d1, d2);

    const distM = haversineMeters(p1.lat, p1.lon, p2.lat, p2.lon);
    const gapSec = gap > 0 ? gap / 1000 : 0;
    const speedMps =
      gapSec > 0 ? (gapSec < cfg.minSpeedGapSec && distM < cfg.minSpeedDistM ? 0 : distM / gapSec) : 0;

    if (minDelta <= cfg.exactToleranceMs) {
      return {
        photoIndex,
        photo,
        status: 'exact',
        photoUtcMs,
        matchedLat: nearest.lat,
        matchedLon: nearest.lon,
        matchedEle: nearest.ele,
        nearestDeltaMs: minDelta,
        gapMs: gap,
        speedMps,
        matchedPointIndices: [nearestIdx],
      };
    }

    // 吸附判定：时间差足够小，或低速且位移可忽略
    const maxGapMs = getDynamicMaxGapMs(speedMps, cfg);
    if (
      minDelta <= cfg.snapDeltaMs ||
      (speedMps < cfg.lowSpeedMps && distM <= cfg.lowSpeedSnapDistM && gap <= maxGapMs)
    ) {
      return {
        photoIndex,
        photo,
        status: 'snap',
        photoUtcMs,
        matchedLat: nearest.lat,
        matchedLon: nearest.lon,
        matchedEle: nearest.ele,
        nearestDeltaMs: minDelta,
        gapMs: gap,
        speedMps,
        matchedPointIndices: [nearestIdx],
      };
    }

    // 超窗断档检查（高速收紧、低速放宽）
    if (gap > maxGapMs) {
      return {
        photoIndex,
        photo,
        status: 'skipped',
        photoUtcMs,
        matchedLat: null,
        matchedLon: null,
        matchedEle: null,
        nearestDeltaMs: minDelta,
        gapMs: gap,
        speedMps,
        matchedPointIndices: [pos - 1, pos],
      };
    }

    // 线性插值
    const r = gap > 0 ? d1 / gap : 0;
    const lat = p1.lat + (p2.lat - p1.lat) * r;
    const lon = interpolateLon(p1.lon, p2.lon, r);
    const ele = p1.ele !== null && p2.ele !== null ? p1.ele + (p2.ele - p1.ele) * r : null;

    return {
      photoIndex,
      photo,
      status: 'interpolate',
      photoUtcMs,
      matchedLat: lat,
      matchedLon: lon,
      matchedEle: ele,
      nearestDeltaMs: minDelta,
      gapMs: gap,
      speedMps,
      matchedPointIndices: [pos - 1, pos],
    };
  }

  /**
   * 采样模式生成三列时间轴行：
   * 1. 必显所有选中照片行；
   * 2. 必显所有参与匹配/插值的关键航点；
   * 3. 在选中照片的时间跨度内按均匀时间间隔采样补充适量背景航点，避免万级航点卡死 UI。
   */
  function buildSampledTimeline(matches, points, cfg) {
    const keepPointIndices = new Set();
    let minPhotoUtc = Infinity;
    let maxPhotoUtc = -Infinity;

    for (const m of matches) {
      if (Number.isFinite(m.photoUtcMs)) {
        if (m.photoUtcMs < minPhotoUtc) minPhotoUtc = m.photoUtcMs;
        if (m.photoUtcMs > maxPhotoUtc) maxPhotoUtc = m.photoUtcMs;
      }
      for (const idx of m.matchedPointIndices || []) {
        if (idx >= 0 && idx < points.length) keepPointIndices.add(idx);
      }
    }

    if (points.length > 0) {
      // 始终包含轨迹首尾概览点
      keepPointIndices.add(0);
      keepPointIndices.add(points.length - 1);

      const hasPhotoSpan = Number.isFinite(minPhotoUtc) && Number.isFinite(maxPhotoUtc);
      const spanMs = hasPhotoSpan ? Math.max(maxPhotoUtc - minPhotoUtc, 60_000) : points[points.length - 1].utcMs - points[0].utcMs;
      const padMs = Math.min(Math.max(spanMs * 0.15, 5 * 60_000), 30 * 60_000);
      const windowStart = hasPhotoSpan ? minPhotoUtc - padMs : points[0].utcMs;
      const windowEnd = hasPhotoSpan ? maxPhotoUtc + padMs : points[points.length - 1].utcMs;

      const inWindow = [];
      for (let i = 0; i < points.length; i += 1) {
        if (points[i].utcMs >= windowStart && points[i].utcMs <= windowEnd) {
          inWindow.push(i);
        }
      }

      const maxSample = Math.max(10, cfg.maxSampleTrackPoints || 100);
      if (inWindow.length <= maxSample) {
        for (const idx of inWindow) keepPointIndices.add(idx);
      } else {
        // 按时间步长等距采样，避免轨迹局部密集导致采样不均
        const winStartMs = points[inWindow[0]].utcMs;
        const winEndMs = points[inWindow[inWindow.length - 1]].utcMs;
        const stepMs = Math.max(1000, (winEndMs - winStartMs) / maxSample);
        let nextBucketMs = winStartMs;
        for (const idx of inWindow) {
          if (points[idx].utcMs >= nextBucketMs) {
            keepPointIndices.add(idx);
            nextBucketMs = points[idx].utcMs + stepMs;
          }
        }
      }
    }

    const timedRows = [];
    const noTimeRows = [];

    for (const m of matches) {
      if (m.status === 'no-time') {
        noTimeRows.push({
          kind: 'photo',
          utcMs: null,
          match: m,
          point: null,
        });
      } else {
        timedRows.push({
          kind: 'photo',
          utcMs: m.photoUtcMs,
          sortTie: 1,
          match: m,
          point: null,
        });
      }
    }

    for (const idx of keepPointIndices) {
      const pt = points[idx];
      timedRows.push({
        kind: 'track',
        utcMs: pt.utcMs,
        sortTie: 0,
        match: null,
        point: pt,
      });
    }

    timedRows.sort((a, b) => {
      if (a.utcMs !== b.utcMs) return a.utcMs - b.utcMs;
      return a.sortTie - b.sortTie;
    });

    return [...timedRows, ...noTimeRows];
  }

  /**
   * 批量匹配照片与轨迹点（纯函数，无副作用）。
   * @param {Array<{ photoIndex: number, photo: object }>} selectedPhotos
   * @param {Array<object>} rawTrackPoints
   * @param {object} options
   */
  function matchPhotosToTrack(selectedPhotos, rawTrackPoints, options = {}) {
    const cfg = { ...DEFAULT_MATCH_CONFIG, ...(options.config || {}) };
    const photoOffsetMin = Number.isFinite(options.photoOffsetMin) ? options.photoOffsetMin : 0;
    const trackOffsetMin = Number.isFinite(options.trackOffsetMin) ? options.trackOffsetMin : 0;
    const detectedOffsetMin = Number.isFinite(options.detectedOffsetMin) ? options.detectedOffsetMin : 0;
    const clockShiftSec = Number.isFinite(options.clockShiftSec) ? options.clockShiftSec : 0;

    const points = enrichTrackPoints(rawTrackPoints, trackOffsetMin, detectedOffsetMin, cfg);
    const matches = (Array.isArray(selectedPhotos) ? selectedPhotos : []).map((item) =>
      matchSinglePhoto(item.photo, item.photoIndex, points, photoOffsetMin, clockShiftSec, cfg)
    );

    const stats = {
      total: matches.length,
      matched: 0,
      exact: 0,
      snap: 0,
      interpolate: 0,
      boundary: 0,
      skipped: 0,
      noTime: 0,
    };
    for (const m of matches) {
      if (m.status === 'exact') {
        stats.exact += 1;
        stats.matched += 1;
      } else if (m.status === 'snap') {
        stats.snap += 1;
        stats.matched += 1;
      } else if (m.status === 'interpolate') {
        stats.interpolate += 1;
        stats.matched += 1;
      } else if (m.status === 'boundary') {
        stats.boundary += 1;
        stats.matched += 1;
      } else if (m.status === 'no-time') {
        stats.noTime += 1;
      } else {
        stats.skipped += 1;
      }
    }

    const timelineRows = buildSampledTimeline(matches, points, cfg);
    return {
      matches,
      stats,
      timelineRows,
      effectiveTrackPoints: points,
    };
  }

  /**
   * 为「地图上预览轨迹」截取并平滑抽稀航点序列（纯函数）：
   * - 优先截取匹配照片时间跨度前后 padMs（默认 10 分钟）内的原始航点（含首尾外侧各 1 个锚点防插值悬空）；
   * - 若无有效照片时间窗口或区间航点不足 2 个，则回退展示整条轨迹以便排查时区；
   * - 当区间航点超过 maxPoints（默认 800）时均匀抽稀并保留首尾端点，兼顾弯道平滑与渲染性能。
   */
  function buildPreviewTrackPoints(effectiveTrackPoints, matches, options = {}) {
    if (!Array.isArray(effectiveTrackPoints) || effectiveTrackPoints.length === 0) return [];
    const padMs = Number.isFinite(options.padMs) ? Math.max(0, options.padMs) : 10 * 60 * 1000;
    const maxPoints = Math.max(10, Number(options.maxPoints) || 800);

    const list = Array.isArray(matches) ? matches : [];
    const matchedStatuses = new Set(['exact', 'snap', 'interpolate', 'boundary', 'manual']);
    let photoTimes = list
      .filter((m) => m && matchedStatuses.has(m.status) && Number.isFinite(m.photoUtcMs))
      .map((m) => m.photoUtcMs);
    if (photoTimes.length === 0) {
      photoTimes = list.filter((m) => m && Number.isFinite(m.photoUtcMs)).map((m) => m.photoUtcMs);
    }

    let candidate = effectiveTrackPoints;
    if (photoTimes.length > 0 && effectiveTrackPoints.length > 2) {
      let minPhotoTime = photoTimes[0];
      let maxPhotoTime = photoTimes[0];
      for (let i = 1; i < photoTimes.length; i += 1) {
        const t = photoTimes[i];
        if (t < minPhotoTime) minPhotoTime = t;
        if (t > maxPhotoTime) maxPhotoTime = t;
      }
      const minT = minPhotoTime - padMs;
      const maxT = maxPhotoTime + padMs;
      let startIdx = 0;
      while (startIdx < effectiveTrackPoints.length - 1 && effectiveTrackPoints[startIdx + 1].utcMs < minT) {
        startIdx += 1;
      }
      let endIdx = effectiveTrackPoints.length - 1;
      while (endIdx > startIdx && effectiveTrackPoints[endIdx - 1].utcMs > maxT) {
        endIdx -= 1;
      }
      const sliced = effectiveTrackPoints.slice(startIdx, endIdx + 1);
      if (sliced.length >= 2) {
        candidate = sliced;
      }
    }

    if (candidate.length <= maxPoints) return candidate;

    const sampled = [];
    const last = candidate.length - 1;
    let prevIdx = -1;
    for (let i = 0; i < maxPoints; i += 1) {
      const idx = Math.min(last, Math.round((i * last) / (maxPoints - 1)));
      if (idx !== prevIdx) {
        sampled.push(candidate[idx]);
        prevIdx = idx;
      }
    }
    return sampled;
  }

  return {
    DEFAULT_MATCH_CONFIG,
    haversineMeters,
    interpolateLon,
    parseWallClockMs,
    formatUtcInOffset,
    formatOffsetLabel,
    computeTrackPointUtcMs,
    computePhotoUtcMs,
    matchPhotosToTrack,
    buildPreviewTrackPoints,
  };
});
