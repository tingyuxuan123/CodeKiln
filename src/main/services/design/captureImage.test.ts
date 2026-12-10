import { expect, it, vi } from 'vitest';
import {
  encodeCapturedImage,
  encodeCapturedPng,
  jpegWidth,
  prefersNativeCapture,
} from './captureImage';

function fakeImage(scaleFactors: number[], empty = false) {
  const calls: unknown[] = [];
  return {
    calls,
    isEmpty: () => empty,
    getScaleFactors: () => scaleFactors,
    getSize: () => ({ width: 100, height: 100 }),
    toBitmap: () => Buffer.alloc(40000, 255),
    toPNG: (options?: { scaleFactor?: number }) => {
      calls.push(['png', options?.scaleFactor]);
      return Buffer.from(`png@${options?.scaleFactor}`);
    },
    toJPEG: (quality: number) => {
      calls.push(['jpeg', quality]);
      return Buffer.from(`jpeg@${quality}`);
    },
  };
}

it('Windows 隐藏窗口截图走 capturePage，其余平台保留 CDP 截图', () => {
  expect(prefersNativeCapture('win32')).toBe(true);
  expect(prefersNativeCapture('darwin')).toBe(false);
  expect(prefersNativeCapture('linux')).toBe(false);
});

it('PNG 取最高倍率表示，高 DPI 不被降采样', () => {
  const image = fakeImage([1, 1.25]);
  expect(encodeCapturedImage(image, 'png')).toBe(Buffer.from('png@1.25').toString('base64'));
  expect(image.calls).toEqual([['png', 1.25]]);
});

it('JPEG 质量按 0–1 换算成 1–100，缺省 0.92', () => {
  const image = fakeImage([1]);
  encodeCapturedImage(image, 'jpeg');
  encodeCapturedImage(image, 'jpeg', 0);
  encodeCapturedImage(image, 'jpeg', 0.5);
  expect(image.calls).toEqual([
    ['jpeg', 92],
    ['jpeg', 1],
    ['jpeg', 50],
  ]);
});

it('空图视为截图失败，不返回空 dataUrl', () => {
  expect(() => encodeCapturedImage(fakeImage([1], true), 'png')).toThrow(
    expect.objectContaining({ code: 'FAILED' })
  );
});

it('PNG sends native pixels and representation size to worker without toPNG', async () => {
  const image = fakeImage([1, 2]);
  const encode = vi.fn(async () => 'worker-png');
  expect(await encodeCapturedPng(image, { encode }, () => true)).toEqual({
    data: 'worker-png',
    width: 100,
  });
  expect(encode).toHaveBeenCalledWith(expect.any(Buffer), 100, 100);
  expect(image.calls).toEqual([]);
});

it('PNG worker failure or unsupported channel order falls back to highest-DPR native image', async () => {
  const image = fakeImage([1, 1.5]);
  const encode = vi.fn(async (): Promise<string> => {
    throw new Error('worker gone');
  });
  await encodeCapturedPng(image, { encode }, () => true);
  await encodeCapturedPng(image, { encode }, () => false);
  expect(encode).toHaveBeenCalledOnce();
  expect(image.calls).toEqual([
    ['png', 1.5],
    ['png', 1.5],
  ]);
});

it('JPEG dimensions come from bounded marker parsing, not a full image decoder', () => {
  const sof = Buffer.from([255, 216, 255, 192, 0, 7, 8, 0, 100, 0, 200]);
  expect(jpegWidth(sof)).toBe(200);
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.from('not jpeg'),
    sof.subarray(0, 8),
    Buffer.from([255, 216, 255, 224, 0, 0]),
  ])
    expect(() => jpegWidth(bytes)).toThrow();
});
