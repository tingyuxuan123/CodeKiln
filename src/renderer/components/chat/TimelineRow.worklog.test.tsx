import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TimelineItem } from '@/stores/sessions/timeline';
import { TimelineRow } from './TimelineRow';

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? '')),
  }),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: object) => unknown) =>
    select({ compactReadOnlyTools: true, expandLiveEdits: true, expandLiveReasoning: true }),
}));
vi.mock('@/stores/sessions', () => ({ useSessionsStore: () => null }));
vi.mock('./Markdown', () => ({ Markdown: () => null }));
vi.mock('./EditDiff', () => ({ EditDiff: () => null }));
vi.mock('./ReadFileView', () => ({ ReadFileView: () => null }));

type Worklog = NonNullable<Extract<TimelineItem, { kind: 'tool-group' }>['worklog']>;

const worklog = (
  log: Partial<Worklog> = {},
  overrides: Partial<Extract<TimelineItem, { kind: 'tool-group' }>> = {}
): Extract<TimelineItem, { kind: 'tool-group' }> => ({
  kind: 'tool-group',
  key: 'worklog-3',
  expanded: false,
  count: 4,
  stats: { commands: 1, reads: 2, searches: 1, others: 0 },
  exploring: false,
  worklog: {
    status: 'completed',
    forced: false,
    thinking: 2,
    failed: 0,
    durationMs: 12300,
    ...log,
  },
  children: [],
  ...overrides,
});

const render = (item: TimelineItem) => renderToStaticMarkup(createElement(TimelineRow, { item }));

describe('回合工作日志头', () => {
  it('已完成：可点击的「已工作」文字头，收起时附动作与思考时长汇总', () => {
    const html = render(
      worklog({}, { stats: { commands: 1, reads: 2, searches: 1, others: 0, thinkingMs: 5000 } })
    );
    expect(html).toContain('Worked for 12.3s');
    expect(html).toContain('Read');
    expect(html).toContain('Searched');
    expect(html).toContain('Ran');
    expect(html).toContain('Thinking 5s');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('lucide-chevron-right');
  });

  it('展开后不再重复计数', () => {
    const html = render(worklog({}, { expanded: true }));
    expect(html).not.toContain('Ran');
    expect(html).not.toContain('4 tool calls');
    expect(html).toContain('aria-expanded="true"');
  });

  it('精简过程组头统一使用 Layers 图标区分单条终端，清晰展示动作汇总、思考时长与独立失败胶囊', () => {
    const html = render({
      kind: 'tool-group',
      key: 'group-1',
      expanded: false,
      count: 14,
      stats: {
        reads: 5,
        searches: 4,
        lists: 1,
        commands: 4,
        others: 0,
        thinkingMs: 24_000,
      },
      exploring: false,
      children: [
        {
          kind: 'tool',
          key: 'err-1',
          name: 'bash',
          summary: 'pnpm test',
          output: 'boom',
          state: 'error',
          edits: null,
          writeContent: null,
          todos: null,
          durationMs: 100,
          agentMeta: null,
        },
      ],
    });
    expect(html).toContain('lucide-layers');
    expect(html).toContain('Read');
    expect(html).toContain('>5<');
    expect(html).toContain('Searched');
    expect(html).toContain('Listed');
    expect(html).toContain('Ran');
    expect(html).toContain('Thinking 24s');
    expect(html).toContain('1 failed');
    expect(html).toContain('bg-destructive/10');

    // 纯命令过程组同样使用 Layers 图标，避免与单条终端的 Terminal 图标混淆
    const commandsOnlyHtml = render({
      kind: 'tool-group',
      key: 'group-cmd',
      expanded: false,
      count: 3,
      stats: { reads: 0, searches: 0, commands: 3, others: 0, thinkingMs: 3600 },
      exploring: false,
      children: [],
    });
    expect(commandsOnlyHtml).toContain('lucide-layers');
    expect(commandsOnlyHtml).not.toContain('lucide-terminal');
  });

  it('时长未知时不编造 0 秒', () => {
    const html = render(worklog({ durationMs: undefined }));
    expect(html).toContain('>Worked<');
  });

  it('运行中：实时「工作中」，强制展开不可点击', () => {
    const html = render(
      worklog({ status: 'running', forced: true, startedAt: Date.now() - 3000 }, { expanded: true })
    );
    expect(html).toContain('Working for');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('lucide-chevron-right');
  });

  it('中断与失败带终态和用时', () => {
    expect(render(worklog({ status: 'aborted', forced: true, durationMs: 2000 }))).toContain(
      'Stopped after 2s'
    );
    const failed = render(worklog({ status: 'failed', forced: true, durationMs: undefined }));
    expect(failed).toContain('Failed run');
    expect(failed).toContain('text-destructive');
  });

  it('过程里有失败调用时，收起态也显示失败数', () => {
    expect(render(worklog({ failed: 1 }))).toContain('1 calls failed');
  });

  it('检查单独提示，复查通过不掩盖真正失败', () => {
    const pending = render(worklog({ checkFailures: 2 }));
    expect(pending).toContain('2 checks failed');
    expect(pending).not.toContain('calls failed');
    const done = render(worklog({ failed: 1, rechecked: true }));
    expect(done).toContain('1 calls failed');
    expect(done).not.toContain('checks failed');
    expect(render(worklog({ rechecked: true }))).toContain('Recheck passed');
  });

  it('检查的单行和普通工具组也不显示工具失败', () => {
    const check: Extract<TimelineItem, { kind: 'tool' }> = {
      kind: 'tool',
      key: 't1',
      name: 'bash',
      summary: 'pnpm test',
      output: 'Tests  1 failed',
      state: 'error',
      shellFailure: { kind: 'exit_nonzero', exitCode: 1 },
      edits: null,
      writeContent: null,
      todos: null,
      durationMs: 4,
      agentMeta: null,
    };
    const row = render(check);
    expect(row).toContain('Tests did not pass');
    expect(row).not.toContain('Command failed');
    expect(row).not.toContain('text-destructive');
    expect(
      render({ ...check, summary: 'pnpm typecheck', output: 'a.ts(1,2): error TS2322: bad type' })
    ).toContain('Check failed');
    const group = render(worklog({}, { worklog: undefined, children: [check] }));
    expect(group).toContain('1 check failed');
    expect(group).not.toContain('bg-destructive');
  });
});
