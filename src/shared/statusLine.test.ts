import { describe, expect, it } from 'vitest';
import { DEFAULT_STATUS_LINE_SEGMENTS, normalizeStatusLineSegments } from './statusLine';

describe('旧版状态栏配置兼容', () => {
  it('保留旧设备的自定义顺序和显式全关', () => {
    expect(normalizeStatusLineSegments(['duration', 'model', 'context'])).toEqual([
      'duration',
      'model',
      'context',
    ]);
    expect(normalizeStatusLineSegments([])).toEqual([]);
  });

  it('非数组回落旧版默认值', () => {
    expect(DEFAULT_STATUS_LINE_SEGMENTS).toEqual(['tokens', 'cache', 'context']);
    for (const bad of [null, undefined, 'model', 42, {}, { 0: 'model' }, true]) {
      expect(normalizeStatusLineSegments(bad)).toEqual(DEFAULT_STATUS_LINE_SEGMENTS);
    }
  });

  it('忽略重复、非法和非字符串项，未知项不触发回落', () => {
    expect(
      normalizeStatusLineSegments(['model', null, 7, {}, 'model', 'usage', '__proto__'])
    ).toEqual(['model', 'usage']);
    expect(normalizeStatusLineSegments(['nope'])).toEqual([]);
  });
});
