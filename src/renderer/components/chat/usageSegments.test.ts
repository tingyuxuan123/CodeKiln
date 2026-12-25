import { describe, expect, it } from 'vitest';
import {
  buildUsageSegmentValues,
  effectiveContextLimit,
  resolveContextSegmentUsage,
  resolveContextUsage,
  toSessionUsageStats,
} from './usageSegments';

const t = (key: string, params?: Record<string, string | number>) =>
  key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? ''));

describe('resolveContextUsage', () => {
  it('无占用时不产值', () => {
    expect(resolveContextUsage(undefined, 128_000)).toBeUndefined();
  });

  it('占用窗口优先；占用无窗口时回落会话窗口；两者都未知时只给已用量', () => {
    expect(resolveContextUsage({ used: 5000, contextWindow: 200_000 }, 128_000)).toEqual({
      used: 5000,
      window: 200_000,
    });
    expect(resolveContextUsage({ used: 10 }, 128_000)).toEqual({ used: 10, window: 128_000 });
    expect(resolveContextUsage({ used: 0, contextWindow: 0 }, 0)).toEqual({ used: 0 });
  });

  it('自主引擎启用时以有效输入容量 autonomous.capacity 为分母，与预算门禁保持同口径', () => {
    const occupancy = {
      used: 194_000,
      contextWindow: 512_000,
      percent: 100,
      autonomous: {
        blocks: [],
        working: { goal: '', revision: 0, notes: '', todos: [] },
        zone: 'high' as const,
        capacity: 128_000,
        calibrated: false,
        restricted: true,
        remaining: -70_000,
      },
    };
    expect(effectiveContextLimit(occupancy, 512_000)).toBe(128_000);
    // pairCatalog 消费的 resolveContextUsage 只含 used/window，不附带额外字段
    expect(resolveContextUsage(occupancy, 512_000)).toEqual({
      used: 194_000,
      window: 128_000,
    });
    const values = buildUsageSegmentValues(
      t,
      toSessionUsageStats(undefined, resolveContextSegmentUsage(occupancy, 512_000))
    );
    expect(values.context).toEqual({
      compact: '100%',
      full: '128K · 100%',
      percent: 100,
      critical: true,
    });
  });

  it('自主引擎受限或高占用区时沿用预算引擎百分比并标红，不因未含误差余量而漏警', () => {
    const occupancy = {
      used: 100_000,
      contextWindow: 512_000,
      percent: 94,
      autonomous: {
        blocks: [],
        working: { goal: '', revision: 0, notes: '', todos: [] },
        zone: 'high' as const,
        capacity: 128_000,
        calibrated: false,
        restricted: true,
        remaining: -1_000,
      },
    };
    const values = buildUsageSegmentValues(
      t,
      toSessionUsageStats(undefined, resolveContextSegmentUsage(occupancy, 512_000))
    );
    expect(values.context).toEqual({
      compact: '94%',
      full: '128K · 94%',
      percent: 94,
      critical: true,
    });
  });
});

describe('toSessionUsageStats', () => {
  it('无用量、无速度、无占用时不产值', () => {
    expect(toSessionUsageStats(undefined)).toBeUndefined();
    expect(toSessionUsageStats({ inputTokens: 0, outputTokens: 0 })).toBeUndefined();
  });

  it('合入上下文占用', () => {
    expect(
      toSessionUsageStats(
        { inputTokens: 1200, outputTokens: 30, cacheHitPercent: 80, tokensPerSecond: 42.5 },
        { used: 5000, window: 200_000 }
      )
    ).toEqual({
      inputTokens: 1200,
      outputTokens: 30,
      cacheHitPercent: 80,
      tokensPerSecond: 42.5,
      contextUsed: 5000,
      contextWindow: 200_000,
    });
  });

  it('只有占用时仍产值（worker 尚未产出统计）', () => {
    expect(toSessionUsageStats(undefined, { used: 0 })).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      contextUsed: 0,
    });
  });
});

describe('buildUsageSegmentValues', () => {
  it('无数据时摘要为空', () => {
    expect(buildUsageSegmentValues(t, undefined)).toEqual({
      tokens: undefined,
      cache: undefined,
      context: undefined,
    });
  });

  it('格式化会话用量和上下文，不把会话平均速度混入运行行', () => {
    const values = buildUsageSegmentValues(t, {
      inputTokens: 12_345,
      outputTokens: 678,
      cacheHitPercent: 87,
      ttftAvgMs: 1234,
      tokensPerSecond: 45.3,
      contextUsed: 185_000,
      contextWindow: 200_000,
    });
    expect(values.tokens).toEqual({
      input: '12.3K',
      output: '678',
      full: 'Input 12.3K tok · Output 678 tok',
    });
    expect(values.cache).toEqual({ compact: '87%', full: 'Cache hit 87%' });
    expect(values.context).toEqual({
      compact: '93%',
      full: '200K · 93%',
      percent: 93,
      critical: true,
    });
    expect(values).not.toHaveProperty('speed');
  });

  it('窗口未知时上下文不编造百分比', () => {
    expect(
      buildUsageSegmentValues(t, { inputTokens: 0, outputTokens: 0, contextUsed: 4200 }).context
    ).toEqual({ compact: '4.2K·?', full: '4.2K · ?' });
  });

  it('占用超过窗口时百分比封顶 100', () => {
    expect(
      buildUsageSegmentValues(t, {
        inputTokens: 0,
        outputTokens: 0,
        contextUsed: 300,
        contextWindow: 200,
      }).context?.percent
    ).toBe(100);
  });
});
