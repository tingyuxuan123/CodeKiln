/**
 * pi-coding-agent 在处理用户附图（格式转换 / 自动缩放）后，会在 user 正文末尾以
 * `\n\n` 追加面向模型的内部提示行，例如：
 * - `[Image converted from image/webp to image/png.]`
 * - `[Image: original 2098x778, displayed at 2000x742. Multiply coordinates by 1.05 to map to original image.]`
 *
 * 模型上下文需要保留这些提示以换算坐标；但面向用户的展示、复制、回退草稿和标题提取不应露出它们。
 * `[Image omitted: ...]` 表示图片未能发送给模型，属于有效告警，必须保留。
 */

const IMAGE_CONVERTED_HINT = /^\[Image converted from [^\s\]]+ to [^\s\]]+\.\]$/;
const IMAGE_RESIZE_HINT =
  /^\[Image: original \d+[x×]\d+, displayed at \d+[x×]\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.\]$/;
const IMAGE_OMITTED_HINT = /^\[Image omitted: [^\n\]]+\]$/;

const trimTrailingCr = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line);

function isImageProcessingHint(line: string): boolean {
  const plain = trimTrailingCr(line);
  return IMAGE_CONVERTED_HINT.test(plain) || IMAGE_RESIZE_HINT.test(plain);
}

function isPiImageHintLine(line: string): boolean {
  return isImageProcessingHint(line) || IMAGE_OMITTED_HINT.test(trimTrailingCr(line));
}

/** 剥离 user 正文末尾由 pi 追加的图片转换/缩放元信息行；保留 `[Image omitted: ...]` 告警。 */
export function stripUserImageProcessingHints(text: string): string {
  if (!text.includes('[Image')) return text;
  const lines = text.split('\n');
  let blockStart = lines.length;
  while (blockStart > 0 && isPiImageHintLine(lines[blockStart - 1])) {
    blockStart -= 1;
  }
  if (blockStart === lines.length) return text;
  // pi 总是用 `\n\n` 拼接提示块；纯图消息被 trim 后提示块从第 0 行开始。
  if (blockStart !== 0 && !(blockStart >= 2 && trimTrailingCr(lines[blockStart - 1]) === '')) {
    return text;
  }
  const hintLines = lines.slice(blockStart);
  const kept = hintLines.filter((line) => !isImageProcessingHint(line));
  if (kept.length === hintLines.length) return text;
  if (blockStart === 0) return kept.join('\n');
  const separator = lines[blockStart - 1] === '\r' ? '\r\n\r\n' : '\n\n';
  const prefixLines = lines.slice(0, blockStart - 1);
  if (separator === '\r\n\r\n' && prefixLines.length > 0) {
    prefixLines[prefixLines.length - 1] = trimTrailingCr(prefixLines[prefixLines.length - 1]);
  }
  const prefix = prefixLines.join('\n');
  if (kept.length === 0) return prefix;
  return prefix ? `${prefix}${separator}${kept.join('\n')}` : kept.join('\n');
}
