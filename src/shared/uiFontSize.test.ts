import { describe, expect, it } from 'vitest';
import {
  chatFontCompensation,
  clampLegacyUiFontSize,
  normalizeUiFontSize,
  parseUiFontSize,
  UI_FONT_SIZE_DEFAULT,
  UI_FONT_SIZE_MAX,
  UI_FONT_SIZE_MIN,
} from './uiFontSize';

describe('界面文字大小规范', () => {
  it('默认 14px，合法范围为 10 到 24 的整数', () => {
    expect(UI_FONT_SIZE_DEFAULT).toBe(14);
    expect(UI_FONT_SIZE_MIN).toBe(10);
    expect(UI_FONT_SIZE_MAX).toBe(24);
    for (const size of [10, 14, 18, 24]) {
      expect(normalizeUiFontSize(size)).toBe(size);
      expect(parseUiFontSize(size)).toBe(size);
    }
  });

  it('本机容错拒绝脏输入与越界值并回落默认，不转换字符串也不钳位', () => {
    for (const bad of [undefined, null, '16', 9, 25, 14.5, NaN, Infinity, -14, {}, []]) {
      expect(normalizeUiFontSize(bad)).toBe(UI_FONT_SIZE_DEFAULT);
      expect(parseUiFontSize(bad)).toBeNull();
    }
  });

  it('旧版本终端字号迁移只保留有限数值并夹回界面范围', () => {
    expect(clampLegacyUiFontSize(8)).toBe(UI_FONT_SIZE_MIN);
    expect(clampLegacyUiFontSize(16)).toBe(16);
    expect(clampLegacyUiFontSize(16.6)).toBe(17);
    expect(clampLegacyUiFontSize(32)).toBe(UI_FONT_SIZE_MAX);
    for (const bad of [undefined, null, '16', NaN, Infinity, -Infinity]) {
      expect(clampLegacyUiFontSize(bad)).toBeNull();
    }
  });

  it('聊天区补偿系数精确抵消根字号缩放，默认 14px 时为 1', () => {
    expect(chatFontCompensation(14)).toBe('1');
    expect(chatFontCompensation(28)).toBe('1'); // 非法输入回落 14px
    expect(Number(chatFontCompensation(20))).toBeCloseTo(14 / 20);
    expect(Number(chatFontCompensation(10))).toBeCloseTo(14 / 10);
  });
});
