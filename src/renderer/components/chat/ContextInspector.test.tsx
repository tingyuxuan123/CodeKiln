import type { ContextOccupancy } from '@shared/types/agent';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ContextInspector } from './ContextInspector';

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params ? key.replace(/\{\{(\w+)\}\}/g, (_, token: string) => String(params[token])) : key,
  }),
}));

vi.mock('@/stores/sessions', () => {
  const useSessionsStore = Object.assign(
    (selector: (state: { conversations: Record<string, unknown> }) => unknown) =>
      selector({
        conversations: {
          migrating: { started: true, workspaceMigrating: true },
          busy: { started: true, status: 'running' },
        },
      }),
    { getState: () => ({ compact: vi.fn(), forkFromEntry: vi.fn() }) }
  );
  return { useSessionsStore };
});

const buckets = {
  system: 100,
  instructions: 0,
  skills: 0,
  tools: 0,
  conversation: 50,
  compaction: 0,
  projectMemory: 0,
  reminders: 0,
};

function occupancy(patch: Record<string, unknown> = {}): ContextOccupancy {
  return {
    buckets,
    used: 150,
    estimated: false,
    compactedMessageCount: 0,
    compactionModelMismatch: false,
    ...patch,
  } as unknown as ContextOccupancy;
}

describe('ContextInspector 手动压缩', () => {
  it('工作区迁移中禁用压缩按钮，普通忙碌时仍可点击排队', () => {
    const render = (conversationId: string) =>
      renderToStaticMarkup(
        createElement(ContextInspector, { occupancy: occupancy(), conversationId })
      );
    expect(render('migrating')).toMatch(/<button[^>]* disabled=""[^>]*>Compact context<\/button>/);
    const busy = render('busy');
    expect(busy).toContain('>Compact context</button>');
    expect(busy).not.toMatch(/<button[^>]* disabled=""[^>]*>Compact context<\/button>/);
  });
});

describe('ContextInspector microcompaction 统计', () => {
  it('展示当前分支已清除的结果数与字符数', () => {
    const html = renderToStaticMarkup(
      createElement(ContextInspector, {
        occupancy: occupancy({ microcompact: { results: 3, charsRemoved: 1500 } }),
      })
    );
    expect(html).toContain('Microcompaction: 3 results cleared · 1500 characters removed');
    // 只陈述已清除的量，不给 token / 成本节省结论
    expect(html).not.toMatch(/sav(e|ed|ing)/i);
    expect(html).not.toMatch(/cost/i);
  });

  it('缺少统计或没有清除时不编造 0', () => {
    const absent = renderToStaticMarkup(
      createElement(ContextInspector, { occupancy: occupancy() })
    );
    expect(absent).not.toContain('Microcompaction');
    const zero = renderToStaticMarkup(
      createElement(ContextInspector, {
        occupancy: occupancy({ microcompact: { results: 0, charsRemoved: 0 } }),
      })
    );
    expect(zero).not.toContain('Microcompaction');
  });

  it('展示分段进度条与会话速率遥测（不编造节省或费用结论）', () => {
    const html = renderToStaticMarkup(
      createElement(ContextInspector, {
        occupancy: occupancy({ contextWindow: 1000, percent: 15 }),
        stats: {
          turns: 2,
          steps: 4,
          llmMs: 5000,
          toolMs: 1000,
          inputTokens: 1000,
          outputTokens: 200,
          cacheHitPercent: 88,
          ttftAvgMs: 420,
          tokensPerSecond: 142.5,
        },
      })
    );
    expect(html).toContain('142.5 tok/s');
    expect(html).toContain('88%');
    expect(html).toContain('0.42s');
    expect(html).not.toMatch(/sav(e|ed|ing)/i);
    expect(html).not.toMatch(/cost/i);
  });

  it('自主引擎启用时分母与进度条对齐有效输入容量，并说明总窗口与输出预留差额', () => {
    const html = renderToStaticMarkup(
      createElement(ContextInspector, {
        occupancy: occupancy({
          used: 194_000,
          contextWindow: 512_000,
          percent: 45,
          buckets: { ...buckets, system: 44_000, conversation: 150_000 },
          autonomous: {
            blocks: [],
            working: { goal: '', revision: 0, notes: '', todos: [] },
            zone: 'normal',
            capacity: 479_232,
            calibrated: true,
            restricted: false,
            remaining: 250_000,
          },
        }),
      })
    );
    expect(html).toContain('194K / 479K');
    expect(html).toContain('45%');
    expect(html).toContain('Input capacity 479K of 512K window (32.8K reserved for output)');
  });
});
