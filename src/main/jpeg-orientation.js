'use strict';

/**
 * 零重编码 JPEG EXIF Orientation 注入与检测工具。
 *
 * 许多相机 RAW（如 Nikon NEF、Sony ARW、Panasonic RW2 等）仅在外层 IFD0 记录 Orientation（如 6 = 顺时针 90°），
 * 而内嵌的 ThumbnailImage / PreviewImage / JpgFromRaw JPEG 流本身不含 Orientation 标签且像素仍为横向。
 * 本模块直接以纯 Buffer 操作向提取出的 JPEG 注入或原地更新 EXIF Orientation 标签（耗时 <0.1ms，无画质损失），
 * 使 Chromium / Electron 原生按正确方向渲染竖拍/倒拍照片。
 */

function inspectJpeg(buffer) {
  const empty = {
    isJpeg: false,
    width: 0,
    height: 0,
    orientation: 0,
    orientationValueOffset: -1,
    littleEndian: false,
  };
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return empty;
  }

  let width = 0;
  let height = 0;
  let orientation = 0;
  let orientationValueOffset = -1;
  let littleEndian = false;
  let foundExif = false;

  let offset = 2;
  const len = buffer.length;

  while (offset + 3 < len) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < len && buffer[offset] === 0xff) offset += 1;
    if (offset >= len) break;
    const marker = buffer[offset];
    offset += 1;

    // SOS (0xDA) 或 EOI (0xD9) 后进入熵编码图像数据，停止扫描头部段。
    if (marker === 0xda || marker === 0xd9) break;
    // 无长度字段的独立标记（RST0..RST7 / TEM）。
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;

    if (offset + 2 > len) break;
    const segLen = buffer.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > len) break;
    const segStart = offset + 2;

    // SOF0 / SOF1 / SOF2：读取 JPEG 实际像素宽高。
    if (!width && (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && segLen >= 7) {
      height = buffer.readUInt16BE(segStart + 1);
      width = buffer.readUInt16BE(segStart + 3);
    }

    // APP1 (0xE1) 且以 "Exif\0\0" 开头：解析 IFD0 中的 Orientation (0x0112)。
    if (
      !foundExif &&
      marker === 0xe1 &&
      segLen >= 16 &&
      buffer[segStart] === 0x45 &&
      buffer[segStart + 1] === 0x78 &&
      buffer[segStart + 2] === 0x69 &&
      buffer[segStart + 3] === 0x66 &&
      buffer[segStart + 4] === 0x00 &&
      buffer[segStart + 5] === 0x00
    ) {
      foundExif = true;
      const tiffStart = segStart + 6;
      const segEnd = offset + segLen;
      if (tiffStart + 8 <= segEnd) {
        const byteOrder = buffer.toString('ascii', tiffStart, tiffStart + 2);
        const isLe = byteOrder === 'II';
        const isBe = byteOrder === 'MM';
        if (isLe || isBe) {
          const read16 = (pos) => (isLe ? buffer.readUInt16LE(pos) : buffer.readUInt16BE(pos));
          const read32 = (pos) => (isLe ? buffer.readUInt32LE(pos) : buffer.readUInt32BE(pos));
          if (read16(tiffStart + 2) === 0x002a) {
            const ifd0Rel = read32(tiffStart + 4);
            const ifd0Start = tiffStart + ifd0Rel;
            if (ifd0Start + 2 <= segEnd) {
              const entryCount = read16(ifd0Start);
              for (let i = 0; i < entryCount; i += 1) {
                const entryPos = ifd0Start + 2 + i * 12;
                if (entryPos + 12 > segEnd) break;
                const tag = read16(entryPos);
                if (tag === 0x0112) {
                  const type = read16(entryPos + 2);
                  const count = read32(entryPos + 4);
                  if (type === 3 && count === 1) {
                    orientation = read16(entryPos + 8);
                    orientationValueOffset = entryPos + 8;
                    littleEndian = isLe;
                  }
                  break;
                }
              }
            }
          }
        }
      }
    }

    offset += segLen;
  }

  return {
    isJpeg: true,
    width,
    height,
    orientation,
    orientationValueOffset,
    littleEndian,
  };
}

/**
 * 构造仅含 IFD0 Orientation 标签的最小合规 EXIF APP1 段（36 字节）。
 */
function buildOrientationApp1Segment(orientation) {
  const ori = Math.min(8, Math.max(1, Math.round(Number(orientation) || 1)));
  return Buffer.from([
    0xff, 0xe1, // APP1
    0x00, 0x22, // 段长度 = 34 字节
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, // Big-Endian ("MM")
    0x00, 0x2a, // TIFF magic 42
    0x00, 0x00, 0x00, 0x08, // IFD0 offset = 8
    0x00, 0x01, // 1 个目录项
    0x01, 0x12, // Tag: Orientation (0x0112)
    0x00, 0x03, // Type: SHORT (3)
    0x00, 0x00, 0x00, 0x01, // Count: 1
    0x00, ori, 0x00, 0x00, // Value: orientation
    0x00, 0x00, 0x00, 0x00, // Next IFD offset: 0
  ]);
}

/**
 * 若外层文件存在非默认 Orientation（2..8），且目标 JPEG 尚未自带非默认 Orientation（也未被物理旋正），
 * 则无损写入对应 EXIF Orientation 标签。
 */
function applyJpegOrientation(buffer, orientation, { rawWidth = 0, rawHeight = 0 } = {}) {
  const ori = Math.round(Number(orientation) || 0);
  if (ori < 2 || ori > 8 || !Buffer.isBuffer(buffer)) return buffer;

  const info = inspectJpeg(buffer);
  if (!info.isJpeg) return buffer;

  // 若内嵌 JPEG 已自带有效旋转方向（2..8），直接保留，避免重复旋转。
  if (info.orientation >= 2 && info.orientation <= 8) {
    return buffer;
  }

  // 90° / 270° 旋转（5..8）：若外层传感器为横幅但内嵌 JPEG 像素本身已是竖幅（width < height），
  // 说明相机固件已物理旋正预览图，不再重复注入旋转标签。
  if (
    ori >= 5 &&
    ori <= 8 &&
    info.width > 0 &&
    info.height > 0 &&
    info.width < info.height &&
    !(rawWidth > 0 && rawHeight > 0 && rawWidth < rawHeight)
  ) {
    return buffer;
  }

  // 若已有 APP1 且存在 Orientation=1/0 占位项，直接原地修改 2 字节值。
  if (info.orientationValueOffset >= 0 && info.orientationValueOffset + 2 <= buffer.length) {
    const patched = Buffer.from(buffer);
    if (info.littleEndian) {
      patched.writeUInt16LE(ori, info.orientationValueOffset);
    } else {
      patched.writeUInt16BE(ori, info.orientationValueOffset);
    }
    return patched;
  }

  // 无 Orientation 标签时，在 SOI (FF D8) 后插入最小 EXIF APP1 段。
  const app1 = buildOrientationApp1Segment(ori);
  return Buffer.concat([buffer.subarray(0, 2), app1, buffer.subarray(2)]);
}

module.exports = {
  inspectJpeg,
  buildOrientationApp1Segment,
  applyJpegOrientation,
};
