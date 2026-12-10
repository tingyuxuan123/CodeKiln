import { DesignServiceError } from './errors';
import type { PngEncodeClient } from './pngEncodeClient';

/** The subset of Electron's NativeImage that encoding needs; kept structural for tests. */
export interface CapturedImage {
  isEmpty(): boolean;
  getScaleFactors(): number[];
  toPNG(options?: { scaleFactor?: number }): Buffer;
  toJPEG(quality: number): Buffer;
  getSize(scaleFactor?: number): { width: number; height: number };
  toBitmap(options?: { scaleFactor?: number }): Buffer;
}

export async function encodeCapturedPng(
  image: CapturedImage,
  encoder: Pick<PngEncodeClient, 'encode'>,
  verifyBgra: () => boolean
): Promise<{ data: string; width: number }> {
  if (image.isEmpty()) throw new DesignServiceError('FAILED', 'Capture returned no image');
  const scale = Math.max(1, ...image.getScaleFactors());
  const size = image.getSize(scale);
  if (size.width <= 0 || size.height <= 0)
    throw new DesignServiceError('FAILED', 'Capture returned invalid image size');
  try {
    if (!verifyBgra()) throw new Error('Native bitmap channel order is not BGRA');
    const data = await encoder.encode(
      image.toBitmap({ scaleFactor: scale }),
      size.width,
      size.height
    );
    return { data, width: size.width };
  } catch {
    // Missing/crashed worker, unexpected channel order or alpha: retain reliable native output.
    const data = encodeCapturedImage(image, 'png');
    return { data, width: size.width };
  }
}

/** Read JPEG SOF markers only: no full-frame NativeImage decode on Main's UI thread. */
export function jpegWidth(bytes: Buffer): number {
  if (bytes[0] !== 255 || bytes[1] !== 216) throw new Error('Invalid JPEG');
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset++] !== 255) throw new Error('Invalid JPEG marker');
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 217 || marker === 218) break;
    if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (
      [192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) &&
      length >= 7
    ) {
      const width = bytes.readUInt16BE(offset + 5);
      if (width > 0 && bytes.readUInt16BE(offset + 3) > 0) return width;
      break;
    }
    offset += length;
  }
  throw new DesignServiceError('FAILED', 'Capture returned invalid JPEG dimensions');
}

/**
 * Windows 上 `show:false` 的窗口不向合成器出帧，CDP `Page.captureScreenshot`
 * (fromSurface) 会一直挂起直到超时；`webContents.capturePage()` 走 Viz 直接拷贝，
 * 隐藏窗口也能拿到真实画面。JPEG 在 macOS/Linux 保持已验证的 CDP 路径；
 * PNG 在所有平台使用原生 bitmap，再交给编码 worker。
 */
export function prefersNativeCapture(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32';
}

export function encodeCapturedImage(
  image: CapturedImage,
  format: 'png' | 'jpeg',
  quality?: number
): string {
  if (image.isEmpty()) throw new DesignServiceError('FAILED', 'Capture returned no image');
  const bytes =
    format === 'png'
      ? image.toPNG({ scaleFactor: Math.max(1, ...image.getScaleFactors()) })
      : image.toJPEG(Math.max(1, Math.round((quality ?? 0.92) * 100)));
  if (!bytes.length) throw new DesignServiceError('FAILED', 'Capture returned no image');
  return bytes.toString('base64');
}
