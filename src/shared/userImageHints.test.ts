import { describe, expect, it } from 'vitest';
import { stripUserImageProcessingHints } from './userImageHints';

const RESIZE_X =
  '[Image: original 2098x778, displayed at 2000x742. Multiply coordinates by 1.05 to map to original image.]';
const RESIZE_TIMES =
  '[Image: original 2098×778, displayed at 2000×742. Multiply coordinates by 1.05 to map to original image.]';
const CONVERTED = '[Image converted from image/webp to image/png.]';
const OMITTED = '[Image omitted: could not be resized below the inline image size limit.]';

describe('stripUserImageProcessingHints', () => {
  it('剥离尾部单条或组合的图片缩放与格式转换提示', () => {
    expect(stripUserImageProcessingHints(`这个几个分别是怎么使用的\n\n${RESIZE_X}`)).toBe(
      '这个几个分别是怎么使用的'
    );
    expect(stripUserImageProcessingHints(`这个几个分别是怎么使用的\n\n${RESIZE_TIMES}`)).toBe(
      '这个几个分别是怎么使用的'
    );
    expect(stripUserImageProcessingHints(`加个按钮\n\n${CONVERTED}\n${RESIZE_X}`)).toBe('加个按钮');
    expect(stripUserImageProcessingHints(`对比两张\n\n${RESIZE_X}\n${RESIZE_TIMES}`)).toBe(
      '对比两张'
    );
  });

  it('纯图片无正文时剥离为空串', () => {
    expect(stripUserImageProcessingHints(`\n\n${RESIZE_X}`)).toBe('');
    expect(stripUserImageProcessingHints(RESIZE_X)).toBe('');
    expect(stripUserImageProcessingHints(`\n\n${CONVERTED}\n${RESIZE_X}`)).toBe('');
  });

  it('保留图片被丢弃（omitted）的告警，只剔除其中的处理元信息', () => {
    expect(stripUserImageProcessingHints(`看图\n\n${OMITTED}`)).toBe(`看图\n\n${OMITTED}`);
    expect(stripUserImageProcessingHints(`看图\n\n${RESIZE_X}\n${OMITTED}`)).toBe(
      `看图\n\n${OMITTED}`
    );
    expect(stripUserImageProcessingHints(`看图\n\n${OMITTED}\n${RESIZE_X}`)).toBe(
      `看图\n\n${OMITTED}`
    );
    expect(stripUserImageProcessingHints(`\n\n${RESIZE_X}\n${OMITTED}`)).toBe(OMITTED);
  });

  it('不误伤正文中间出现、单换行跟随或非 pi 提示的方括号文本', () => {
    const mid = `为什么会显示\n\n${RESIZE_X}\n请帮我查一下`;
    expect(stripUserImageProcessingHints(mid)).toBe(mid);

    const singleNewline = `问题\n${RESIZE_X}`;
    expect(stripUserImageProcessingHints(singleNewline)).toBe(singleNewline);

    const otherBracket = '说明\n\n[Image: custom user caption]';
    expect(stripUserImageProcessingHints(otherBracket)).toBe(otherBracket);
  });

  it('保留原正文尾部的换行符与 CRLF 兼容', () => {
    expect(stripUserImageProcessingHints(`第一行\n\n\n${RESIZE_X}`)).toBe('第一行\n');
    expect(stripUserImageProcessingHints(`正文\r\n\r\n${RESIZE_X}`)).toBe('正文');
  });
});
