import type { ProjectedMessage } from '@shared/types/agent';
import { describe, expect, it } from 'vitest';
import { runUsage } from './runUsage';

function step(timestamp: number, output: number, duration?: number): ProjectedMessage {
  return {
    role: 'assistant',
    content: [],
    timestamp,
    duration,
    usage: { input: 0, output, cacheRead: 0, cacheWrite: 0 },
  };
}

describe('运行行只汇总本轮模型已返回的用量', () => {
  it('不带入上一轮、工具等待或未回报的输出，按请求总时长加权', () => {
    const messages = [
      step(10, 900, 1000),
      { role: 'user', content: [] },
      step(100, 80, 1000),
      step(6000, 120, 3000),
      step(10000, 0),
    ];
    expect(runUsage(messages, 90)).toEqual({ outputTokens: 200, tokensPerSecond: 50 });
    expect(runUsage(messages, 5000)).toEqual({ outputTokens: 120, tokensPerSecond: 40 });
    expect(runUsage([...messages, { role: 'user', content: [] }], 90)).toBeUndefined();
  });

  it('无本轮起点或输出时不显示；有输出但缺时长不编造速度', () => {
    expect(runUsage([step(100, 20)], undefined)).toBeUndefined();
    expect(runUsage([step(100, 20)], 101)).toBeUndefined();
    expect(runUsage([step(100, 20)], 100)).toEqual({ outputTokens: 20, tokensPerSecond: null });
  });
});
