import { inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { encodeOpaqueBgraToPng } from './pngEncode';

it('encodes nonempty opaque BGRA pixels with correct RGB channels and dimensions', () => {
  const png = encodeOpaqueBgraToPng(Uint8Array.of(0, 0, 255, 255, 255, 0, 0, 255), 2, 1);
  expect(png.readUInt32BE(16)).toBe(2);
  expect(png.readUInt32BE(20)).toBe(1);
  const idatSize = png.readUInt32BE(33);
  expect([...inflateSync(png.subarray(41, 41 + idatSize))]).toEqual([1, 255, 0, 0, 1, 0, 255]);
});
it('rejects malformed, nonopaque or oversized bitmap inputs', () => {
  for (const [pixels, w, h] of [
    [new Uint8Array(4), 1, 1],
    [new Uint8Array(0), 0, 1],
    [new Uint8Array(4), 2, 1],
    [new Uint8Array(4), 20000, 1],
  ] as const)
    expect(() => encodeOpaqueBgraToPng(pixels, w, h)).toThrow();
});
