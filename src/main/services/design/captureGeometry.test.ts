import { expect, it } from 'vitest';
import { captureGeometry, captureNativeScale } from './captureGeometry';

it('derives native scale from page DPR at the current zoom without coercing bad measurements', () => {
  expect(captureNativeScale(0.5, 0.5)).toBe(1);
  expect(captureNativeScale(1, 0.5)).toBe(2);
  expect(captureNativeScale(0.625, 0.5)).toBe(1.25);
  expect(captureNativeScale(1200, 600)).toBe(2);
  expect(captureNativeScale(600, 300)).toBe(2);
  for (const dpr of [undefined, null, true, '.5', 0, -1, NaN, Infinity])
    expect(captureNativeScale(dpr, 0.5)).toBeUndefined();
  for (const zoom of [0, -1, NaN, Infinity]) expect(captureNativeScale(1, zoom)).toBeUndefined();
});

it('exact 1x on Retina keeps requested logical width despite window rounding', () => {
  const result = captureGeometry(391, 844, 2, 1, true);
  expect(result.width / result.zoom).toBe(391);
  expect(result.width).toBe(196);
  expect(result.height).toBe(Math.round(844 * result.zoom));
});
it('uses native fractional display scale and only enlarges by default', () => {
  expect(captureGeometry(390, 844, 1.25, 1, true).zoom).toBe(1);
  expect(captureGeometry(390, 844, 2, 1).zoom).toBe(1);
  expect(captureGeometry(1000, 1000, 1, 4).width).toBe(4000);
  expect(captureGeometry(4096, 4096, 1, 4).width).toBe(4096);
});
