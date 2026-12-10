import { crc32, deflateSync } from 'node:zlib';

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Open Vetta's Sub-filtered RGB encoder. Hidden windows have an opaque white background. */
export function encodeOpaqueBgraToPng(bgra: Uint8Array, width: number, height: number): Buffer {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > 16384 ||
    height > 16384 ||
    bgra.length !== width * height * 4
  )
    throw new Error('Invalid PNG bitmap size');
  const stride = width * 3 + 1;
  const filtered = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y++) {
    let out = y * stride;
    filtered[out++] = 1;
    let r = 0,
      g = 0,
      b = 0;
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      if (bgra[src + 3] !== 255) throw new Error('Nonopaque bitmap');
      const red = bgra[src + 2],
        green = bgra[src + 1],
        blue = bgra[src];
      filtered[out++] = (red - r) & 255;
      filtered[out++] = (green - g) & 255;
      filtered[out++] = (blue - b) & 255;
      r = red;
      g = green;
      b = blue;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(filtered, { level: 6 })),
    chunk('IEND', new Uint8Array(0)),
  ]);
}
