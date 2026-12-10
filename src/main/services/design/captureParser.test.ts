import { expect, it } from 'vitest';
import { parseCapture } from './parsers';

const base = { op: 'offscreen', engineId: 'engine', path: '/', width: 390, height: 844 };
it('preserves optional finite pixel ratios and exact mode', () => {
  expect(parseCapture({ ...base, pixelRatio: 1, exactPixelRatio: true })).toEqual({
    ...base,
    pixelRatio: 1,
    exactPixelRatio: true,
  });
  expect(parseCapture({ ...base, pixelRatio: 4, exactPixelRatio: false })).toEqual({
    ...base,
    pixelRatio: 4,
    exactPixelRatio: false,
  });
});
it('rejects invalid dimensions, ratios, booleans and unknown keys without coercion', () => {
  for (const pixelRatio of [0, -1, 4.01, Infinity, NaN, '2', null])
    expect(parseCapture({ ...base, pixelRatio })).toBeNull();
  for (const exactPixelRatio of [1, 'true', null])
    expect(parseCapture({ ...base, exactPixelRatio })).toBeNull();
  for (const width of [0, 4097, 1.5, NaN]) expect(parseCapture({ ...base, width })).toBeNull();
  expect(parseCapture({ ...base, pixelRatio: 1, extra: true })).toBeNull();
  expect(parseCapture({ op: 'release', sessionKey: 'k', pixelRatio: 1 })).toBeNull();
});
