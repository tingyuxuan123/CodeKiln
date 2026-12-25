// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TimelineItem } from '@/stores/sessions/timeline';
import { TimelineRow } from './TimelineRow';

const settings = vi.hoisted(() => ({ compactReadOnlyTools: false, expandLiveEdits: false }));

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: object) => unknown) => select(settings),
}));
vi.mock('@/stores/sessions', () => ({ useSessionsStore: () => null }));
vi.mock('./Markdown', () => ({ Markdown: () => null }));
vi.mock('./EditDiff', () => ({ EditDiff: () => null }));
vi.mock('./ReadFileView', () => ({ ReadFileView: () => null }));

describe('命令工具行', () => {
  it('收起的命令显示简短失败状态而非已转后台', () => {
    const item: Extract<TimelineItem, { kind: 'tool' }> = {
      kind: 'tool',
      key: 'failed',
      name: 'bash',
      summary: 'npm run dev',
      output: 'quota full',
      state: 'error',
      shellFailure: { kind: 'yield_failed' },
      edits: null,
      writeContent: null,
      todos: null,
      agentMeta: null,
      startedAt: null,
      durationMs: 10_000,
    };
    const html = renderToStaticMarkup(createElement(TimelineRow, { item }));
    expect(html).toContain('Background unavailable');
    expect(html).toContain('npm run dev');
    expect(html).not.toContain('Moved to background');
  });

  it.each([false, true])('精简模式 %s：命令行保留原工具头和输出，不显示旧统计', async (compact) => {
    settings.compactReadOnlyTools = compact;
    const item: Extract<TimelineItem, { kind: 'tool' }> = {
      kind: 'tool',
      key: 'command',
      name: 'bash',
      summary: 'git log -n 30',
      output: 'abc1234 Fix command output',
      state: 'ok',
      edits: null,
      writeContent: null,
      todos: null,
      agentMeta: null,
      startedAt: null,
      durationMs: 100,
    };
    const html = renderToStaticMarkup(createElement(TimelineRow, { item }));

    expect(html).toContain('Terminal');
    expect(html).toContain('git log -n 30');
    expect(html).toContain('data-tool-style="full"');
    expect(html).not.toContain('abc1234 Fix command output');
    const readHtml = renderToStaticMarkup(
      createElement(TimelineRow, { item: { ...item, name: 'read' } })
    );
    expect(readHtml).toContain(`data-tool-style="${compact ? 'compact' : 'full'}"`);

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    const root = createRoot(container);
    const legacy = { ...item, rtk: { status: 'compressed', originalCommand: item.summary } };
    try {
      await act(async () => root.render(<TimelineRow item={legacy} />));
      await act(async () => container.querySelector('button')!.click());
      expect(container.textContent).toContain(item.output);
      expect(container.textContent).not.toContain('RTK');
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
