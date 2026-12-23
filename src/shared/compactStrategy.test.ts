import { describe, expect, it } from 'vitest';
import {
  migrateCompactStrategyDefault,
  parseCompactStrategy,
  resolveCompactStrategy,
} from './compactStrategy';

describe('compact strategy compatibility', () => {
  it('显式策略优先于 legacy smart bool', () => {
    expect(resolveCompactStrategy('standard', true)).toBe('standard');
    expect(resolveCompactStrategy('continuous-memory', true)).toBe('continuous-memory');
    expect(resolveCompactStrategy('smart', false)).toBe('smart');
  });

  it('缺少或非法显式策略时兼容旧 bool', () => {
    expect(resolveCompactStrategy(undefined, true)).toBe('smart');
    expect(resolveCompactStrategy(undefined, false)).toBe('autonomous-range');
    expect(resolveCompactStrategy('invalid', true)).toBe('smart');
  });

  it('默认自主区间压缩，但保留显式标准策略', () => {
    expect(parseCompactStrategy('autonomous-range')).toBe('autonomous-range');
    expect(resolveCompactStrategy(undefined, undefined)).toBe('autonomous-range');
    expect(resolveCompactStrategy('bad', 1)).toBe('autonomous-range');
    expect(resolveCompactStrategy('standard', false)).toBe('standard');
  });

  it('只迁移旧标准策略，不修改原对象或缺省字段，重复执行无副作用', () => {
    const old = { compactStrategy: 'standard', theme: 'dark' };
    const migrated = migrateCompactStrategyDefault(old);
    expect(migrated).toEqual({ compactStrategy: 'autonomous-range', theme: 'dark' });
    expect(old.compactStrategy).toBe('standard');
    for (const state of [{}, migrated, { compactStrategy: 'future' }]) {
      expect(migrateCompactStrategyDefault(state)).toBe(state);
    }
  });

  it('只解析已登记的互斥值', () => {
    expect(parseCompactStrategy('continuous-memory')).toBe('continuous-memory');
    expect(parseCompactStrategy('plugin')).toBeNull();
  });
});
