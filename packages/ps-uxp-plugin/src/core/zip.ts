export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** Pure-JS UTF-8 encoder fallback for Photoshop 2022 (UXP 6.x) where TextEncoder may be absent. */
export function encodeUtf8(value: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value);
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Standard ZIP32 STORE packer (method 0, UTF-8 filenames flag 0x0800).
 * PNGs are already deflate-compressed; STORE keeps UXP export fast and
 * 100% compatible with CodeKiln's decodeDesignArchive validator.
 */
export function createZip(entries: readonly ZipEntry[]): Uint8Array {
  const prepared = entries.map((entry) => {
    const nameBytes = encodeUtf8(entry.name);
    const data = entry.data;
    return {
      nameBytes,
      data,
      crc: crc32(data),
      size: data.byteLength,
      offset: 0,
    };
  });

  let localTotal = 0;
  let centralTotal = 0;
  for (const item of prepared) {
    item.offset = localTotal;
    localTotal += 30 + item.nameBytes.byteLength + item.size;
    centralTotal += 46 + item.nameBytes.byteLength;
  }

  const totalSize = localTotal + centralTotal + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);
  const UTF8_FLAG = 0x0800;

  let pos = 0;
  for (const item of prepared) {
    view.setUint32(pos, 0x04034b50, true); // Local file header signature
    view.setUint16(pos + 4, 20, true); // Version needed (2.0)
    view.setUint16(pos + 6, UTF8_FLAG, true); // General purpose flags (UTF-8)
    view.setUint16(pos + 8, 0, true); // Method: STORE
    view.setUint16(pos + 10, 0, true); // Mod time
    view.setUint16(pos + 12, 0, true); // Mod date
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.size, true);
    view.setUint32(pos + 22, item.size, true);
    view.setUint16(pos + 26, item.nameBytes.byteLength, true);
    view.setUint16(pos + 28, 0, true); // Extra field length
    pos += 30;
    output.set(item.nameBytes, pos);
    pos += item.nameBytes.byteLength;
    output.set(item.data, pos);
    pos += item.size;
  }

  const centralStart = pos;
  for (const item of prepared) {
    view.setUint32(pos, 0x02014b50, true); // Central directory header signature
    view.setUint16(pos + 4, 20, true); // Version made by
    view.setUint16(pos + 6, 20, true); // Version needed
    view.setUint16(pos + 8, UTF8_FLAG, true);
    view.setUint16(pos + 10, 0, true); // Method: STORE
    view.setUint16(pos + 12, 0, true);
    view.setUint16(pos + 14, 0, true);
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.size, true);
    view.setUint32(pos + 24, item.size, true);
    view.setUint16(pos + 28, item.nameBytes.byteLength, true);
    view.setUint16(pos + 30, 0, true); // Extra length
    view.setUint16(pos + 32, 0, true); // Comment length
    view.setUint16(pos + 34, 0, true); // Disk number start
    view.setUint16(pos + 36, 0, true); // Internal attrs
    view.setUint32(pos + 38, 0, true); // External attrs
    view.setUint32(pos + 42, item.offset, true);
    pos += 46;
    output.set(item.nameBytes, pos);
    pos += item.nameBytes.byteLength;
  }

  view.setUint32(pos, 0x06054b50, true); // End of central directory signature
  view.setUint16(pos + 4, 0, true); // Disk number
  view.setUint16(pos + 6, 0, true); // Start disk
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralTotal, true);
  view.setUint32(pos + 16, centralStart, true);
  view.setUint16(pos + 20, 0, true); // Comment length

  return output;
}
