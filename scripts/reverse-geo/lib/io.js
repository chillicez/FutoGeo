'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * 流式遍历大型 GeoJSON FeatureCollection 的顶层 feature，避免整文件 JSON.parse 占用过多内存。
 * 依赖 FeatureCollection 顶层为 { type, features: [ {...}, {...} ] }。
 */
function forEachFeature(file, onFeature) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  const decoder = new StringDecoder('utf8');
  let depth = 0;
  let inString = false;
  let escaped = false;
  let capturing = false;
  let capture = '';
  let count = 0;
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      const chunk = decoder.write(buf.subarray(0, bytesRead));
      for (let i = 0; i < chunk.length; i += 1) {
        const ch = chunk[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inString = false;
          if (capturing) capture += ch;
          continue;
        }
        if (ch === '"') {
          inString = true;
          if (capturing) capture += ch;
          continue;
        }
        if (ch === '{') {
          depth += 1;
          if (depth === 2) {
            capturing = true;
            capture = '{';
          } else if (capturing) {
            capture += ch;
          }
          continue;
        }
        if (ch === '}') {
          if (depth === 2 && capturing) {
            capture += '}';
            capturing = false;
            const feature = JSON.parse(capture);
            capture = '';
            count += 1;
            onFeature(feature, count);
          } else if (capturing) {
            capture += ch;
          }
          depth -= 1;
          continue;
        }
        if (capturing) capture += ch;
      }
    }
    const rest = decoder.end();
    if (rest) {
      // 文件末尾不应有未处理内容；若存在说明结构异常，交由调用方通过 count 判断。
    }
  } finally {
    fs.closeSync(fd);
  }
  return count;
}

async function downloadToFile(url, dest, { timeoutMs = 300000, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'FutoGeo-reverse-build/1.0', ...headers },
    });
    if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}: ${url}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buffer);
    return { bytes: buffer.length, sha256: crypto.createHash('sha256').update(buffer).digest('hex') };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  readJson,
  sha256File,
  forEachFeature,
  downloadToFile,
};
