import type {
  BackgroundTaskInfo,
  ProjectedMessage,
  SubagentActivity,
  SubagentInfo,
  TodoItem,
} from '@shared/types/agent';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SubagentDirectoryEntry } from '@/lib/subagentTargets';
import { AgentActivityView, AgentCards, BashList, DockPanel, TaskBar, TodoPanel } from './TaskBar';
import type { DockFilter } from './taskDock';

const directory = vi.hoisted(() => ({ entries: [] as SubagentDirectoryEntry[] }));
const sessionsState = vi.hoisted(() => ({
  conversations: {} as Record<string, { messages?: ProjectedMessage[] }>,
}));
vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values?.[name] ?? '')),
  }),
}));
vi.mock('./Markdown', () => ({ Markdown: ({ text }: { text: string }) => text }));
vi.mock('@/hooks/useSubagentDirectory', () => ({
  useSubagentDirectory: () => directory.entries,
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: Object.assign(
    (select: (state: typeof sessionsState) => unknown) => select(sessionsState),
    { getState: () => sessionsState }
  ),
}));
vi.mock('@/lib/sidePanelDock', () => ({
  addSidePanelSubagent: vi.fn(),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: { virtualModels: never[] }) => unknown) =>
    select({ virtualModels: [] }),
}));

const renderActivity = (activity: SubagentActivity): string =>
  renderToStaticMarkup(createElement(AgentActivityView, { activity }));

const task = (status: BackgroundTaskInfo['status']): BackgroundTaskInfo => ({
  taskId: 'task-1',
  command: 'pnpm dev',
  status,
  tail: '',
  startedAt: 0,
});

const agent = (status: SubagentInfo['status']): SubagentInfo => ({
  id: 'agent-1',
  description: 'scan repo',
  status,
  steps: 0,
  currentActivity: '',
  startedAt: 0,
});

const renderBar = (
  sessionId: string,
  tasks: BackgroundTaskInfo[],
  subagents: SubagentInfo[],
  readOnly?: boolean,
  todos?: { id: string; todos: TodoItem[] } | null
) => renderToStaticMarkup(createElement(TaskBar, { sessionId, tasks, subagents, readOnly, todos }));

const dirEntry = (overrides: Partial<SubagentDirectoryEntry> = {}): SubagentDirectoryEntry => ({
  childConversationId: 'child',
  agentId: 'agent',
  title: 'Reviewer',
  mode: 'task',
  origin: 'agent-tool',
  status: 'running',
  createdAt: 1,
  ended: false,
  closed: false,
  canOpenConversation: true,
  ...overrides,
});

describe('TaskBar 输入框上方的固定按钮条', () => {
  it('主会话使用顶部目录后只移除本地代理按钮，保留命令和旧节点的代理入口', () => {
    const render = () =>
      renderToStaticMarkup(
        <TaskBar
          agentsInTabs
          sessionId="parent"
          tasks={[task('running')]}
          subagents={[agent('running')]}
        />
      );
    directory.entries = [dirEntry()];
    expect(render()).not.toContain('data-task-dock-button="agent"');
    expect(render()).toContain('data-task-dock-button="bash"');
    directory.entries = [];
    expect(render()).toContain('data-task-dock-button="agent"');
  });
  it('没有任何后台命令和子代理时不渲染', () => {
    directory.entries = [];
    expect(renderBar('empty', [], [])).toBe('');
  });

  it('任务再多也只占一行按钮，不再逐任务铺开行', () => {
    directory.entries = [];
    const html = renderBar('many', [task('running'), { ...task('running'), taskId: 't2' }], []);
    expect(html).toContain('data-task-dock-button="bash"');
    expect(html).toContain('Background commands');
    expect(html).not.toContain('Background Bash');
    expect(html).not.toContain('pnpm dev');
  });

  it('按钮直接显示运行数，失败给红点', () => {
    directory.entries = [];
    const html = renderBar('state', [task('running'), { ...task('failed'), taskId: 't2' }], []);
    expect(html).toMatch(/data-task-dock-button="bash"[^>]*>.*Background commands.*·.*1/s);
    expect(html).toContain('data-task-dock-failed');
  });

  it('重启后恢复的已结束任务也保留入口，可回看', () => {
    directory.entries = [];
    expect(renderBar('restored', [task('done')], [])).toContain('data-task-dock-button="bash"');
  });

  it('子代理按钮来自持久目录：全部结束后仍保留（B 方案）', () => {
    directory.entries = [dirEntry({ status: 'succeeded', ended: true })];
    const html = renderBar('agents', [], [agent('done')]);
    expect(html).toContain('data-task-dock-button="agent"');
    expect(html).toContain('Background Agent');
    expect(html).not.toContain('data-task-dock-button="bash"');
  });

  it('任务清单也是同一排的按钮：显示 当前进度 已完成/总数，不再单独占一条', () => {
    directory.entries = [];
    const html = renderBar('todos', [task('running')], [], false, {
      id: 'list-1',
      todos: [
        { content: '写测试', status: 'completed' },
        { content: '实现', status: 'in_progress' },
        { content: '验收', status: 'pending' },
      ],
    });
    expect(html).toContain('data-task-dock-button="todo"');
    expect(html).toContain('aria-label="Current progress"');
    expect(html).toContain('data-segmented-ring');
    expect(html).toMatch(/data-task-dock-button="todo"[^>]*>.*实现.*1\/3/s);
    expect(html).not.toContain('写测试');
    expect(html.indexOf('data-task-dock-button="bash"')).toBeLessThan(
      html.indexOf('data-task-dock-button="todo"')
    );
  });

  it('命令、代理与长任务标题并排时保持单行，任务标题可收缩', () => {
    directory.entries = [];
    const title = '核对发布状态和版本号'.repeat(20);
    const html = renderBar('long-todo', [task('running')], [agent('running')], false, {
      id: 'long-list',
      todos: [{ content: title, status: 'in_progress' }],
    });
    const doc = parseHTML(html).document;
    const todo = doc.querySelector('[data-task-dock-button="todo"]');
    const strip = todo?.parentElement;
    expect(strip?.querySelectorAll('[data-task-dock-button]')).toHaveLength(3);
    expect(strip?.classList.contains('flex-nowrap')).toBe(true);
    expect(strip?.classList.contains('flex-wrap')).toBe(false);
    expect(strip?.classList.contains('overflow-x-auto')).toBe(true);
    expect(strip?.classList.contains('overflow-y-hidden')).toBe(true);
    expect(strip?.classList.contains('[scrollbar-width:none]')).toBe(true);
    expect(todo?.classList.contains('min-w-0')).toBe(true);
    expect(todo?.getAttribute('title')).toBe(title);
    const ring = todo?.querySelector('[data-segmented-ring]');
    expect(ring?.classList.contains('will-change-[opacity]')).toBe(true);
    expect(ring?.querySelector('circle')?.classList.contains('motion-reduce:animate-none')).toBe(
      true
    );
  });

  it('只有任务清单时也显示按钮条，且内联显示当前进行中步骤', () => {
    directory.entries = [];
    const html = renderBar('only-todos', [], [], false, {
      id: 'list-2',
      todos: [
        { content: '已完成项', status: 'completed' },
        { content: '验收核心流程', status: 'in_progress' },
      ],
    });
    expect(html).toContain('data-task-dock-button="todo"');
    expect(html).toContain('验收核心流程');
    expect(html).not.toContain('已完成项');
  });

  it('任务清单全部完成时显示完成状态与独立关闭按钮（无嵌套 button）', () => {
    directory.entries = [];
    const html = renderBar('done-todos', [], [], false, {
      id: 'list-done',
      todos: [
        { content: '步骤一', status: 'completed' },
        { content: '步骤二', status: 'completed' },
      ],
    });
    expect(html).toContain('data-task-dock-todo-completed');
    expect(html).toContain('data-task-dock-todo-dismiss');
    expect(html).toContain('data-segmented-ring');
    expect(html).toContain('rounded-full');
    expect(html).toContain('2/2');
    const doc = parseHTML(html).document;
    const nestedButtons = doc.querySelectorAll('button button');
    expect(nestedButtons.length).toBe(0);
  });

  it('空闲态与失败态软胶囊按钮渲染分段环与数字提示', () => {
    directory.entries = [
      dirEntry({ agentId: 'a1', childConversationId: 'c1', status: 'succeeded', ended: true }),
      dirEntry({ agentId: 'a2', childConversationId: 'c2', status: 'failed', ended: true }),
    ];
    const html = renderBar('idle-counts', [task('done')], []);
    expect(html).toMatch(
      /data-task-dock-button="bash"[^>]*rounded-full[^>]*>.*data-segmented-ring.*Background commands.*1/s
    );
    expect(html).toMatch(
      /data-task-dock-button="agent"[^>]*rounded-full[^>]*>.*data-segmented-ring.*Background Agent.*2.*data-task-dock-failed/s
    );
  });
});

describe('DockPanel / AgentCards / BashList / TodoPanel 优化细节', () => {
  it('DockPanel 使用 max-h 自适应高度，筛选 Tab 带计数且区分空态文案', () => {
    const html = renderToStaticMarkup(
      <DockPanel
        icon={() => null}
        title="Background commands"
        summary={{ total: 2, running: 0, failed: 0 }}
        counts={{ recent: 2, running: 0, done: 2, all: 2 }}
        onClose={() => {}}
      >
        {(filter: DockFilter) => <BashList sessionId="s1" tasks={[]} filter={filter} />}
      </DockPanel>
    );
    expect(html).toContain('max-h-[min(380px,55vh)]');
    expect(html).not.toContain('h-[min(360px,55vh)]');
    expect(html).toContain('data-task-dock-filter="done"');
    expect(html).toContain('2');
    expect(html).toContain('No items yet.');
  });

  it('TodoPanel 头部显示百分比且完成态使用绿色进度条', () => {
    const html = renderToStaticMarkup(
      createElement(TodoPanel, {
        summary: { done: 2, total: 2, active: false, completed: true },
        todos: [
          { content: 'A', status: 'completed' },
          { content: 'B', status: 'completed' },
        ],
        onClose: () => {},
      })
    );
    expect(html).toContain('100%');
    expect(html).toContain('bg-success');
    const scroller = parseHTML(html).document.querySelector('[data-enso="todo"]')?.parentElement;
    expect(scroller?.classList.contains('scroll-stable')).toBe(true);
    expect(scroller?.classList.contains('overflow-y-auto')).toBe(true);
    expect(scroller?.classList.contains('overflow-x-hidden')).toBe(true);
    expect(scroller?.classList.contains('overflow-auto')).toBe(false);
  });

  it('AgentCards 展示实时活动、失败原因、send 摘要及独立操控按钮（无嵌套 button）', () => {
    sessionsState.conversations = {
      s1: {
        messages: [
          {
            role: 'assistant',
            content: [
              {
                type: 'toolCall',
                id: 'tc-send',
                name: 'subagent',
                arguments: {
                  operation: 'send',
                  agentId: 'a-wait',
                  message: '继续核对 /Users/yfdl/repo/src/app.ts',
                },
              },
            ],
          },
        ],
      },
    };
    const entries: SubagentDirectoryEntry[] = [
      dirEntry({
        agentId: 'a-run',
        childConversationId: 'c-run',
        title: 'runner-1234abcd',
        status: 'running',
        activity: { phase: 'tool', tool: 'read', detail: '/Users/yfdl/repo/src/App.tsx' },
      }),
      dirEntry({
        agentId: 'a-fail',
        childConversationId: 'c-fail',
        title: 'android-remote',
        status: 'failed',
        ended: true,
        error: 'Gradle build failed with exit code 1',
      }),
      dirEntry({
        agentId: 'a-wait',
        childConversationId: 'c-wait',
        title: 'desktop-rpc',
        mode: 'coworker',
        status: 'waiting',
        canOpenConversation: true,
      }),
    ];
    const html = renderToStaticMarkup(
      createElement(AgentCards, {
        sessionId: 's1',
        entries,
        order: ['a-run', 'a-fail', 'a-wait'],
        onClose: () => {},
      })
    );
    expect(html).toContain('read: …/src/App.tsx');
    expect(html).toContain('Gradle build failed with exit code 1');
    expect(html).toContain('继续核对 …/src/app.ts');
    expect(html).toContain('Collaborator standing by');
    expect(html).toContain('aria-label="Stop subagent"');
    expect(html).toContain('aria-label="Open conversation"');
    const doc = parseHTML(html).document;
    expect(doc.querySelectorAll('button button').length).toBe(0);
  });

  it('BashList 单条默认折叠、折叠 cwd 前缀、保留彩色 exit 徽章与命令复制按钮', () => {
    const singleFail: BackgroundTaskInfo = {
      taskId: 't1',
      command: 'cd /Users/yfdl/githubproject/EnsoCode && pnpm test 2>&1 | tail -25',
      status: 'failed',
      tail: 'Assertion failed at line 10',
      startedAt: 0,
      exitCode: 1,
    };
    const html = renderToStaticMarkup(
      createElement(BashList, {
        sessionId: 's1',
        tasks: [singleFail],
        cwd: '/Users/yfdl/githubproject/EnsoCode',
        filter: 'recent',
      })
    );
    expect(html).toContain('pnpm test 2&gt;&amp;1 | tail -25');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Assertion failed at line 10');
    expect(html).toContain('exit 1');
    expect(html).toContain('text-destructive');
    expect(html).toContain('aria-label="Copy command"');
    expect(html).not.toContain('aria-label="Copy output"');
    const doc = parseHTML(html).document;
    expect(doc.querySelectorAll('button button').length).toBe(0);
  });

  it('BashList 筛选或任务变化不自动展开，仍可点击展开和收起输出', async () => {
    const dom = parseHTML('<html><body><div id="root"></div></body></html>');
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = dom.document.getElementById('root') as unknown as HTMLElement;
    const root = createRoot(container);
    const first = { ...task('failed'), tail: 'First command output', exitCode: 1 };
    const second = { ...task('done'), taskId: 'task-2', tail: 'Second command output' };
    const render = async (tasks: BackgroundTaskInfo[], filter: DockFilter) => {
      await act(async () => root.render(<BashList sessionId="s1" tasks={tasks} filter={filter} />));
    };
    const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-expanded]');
    try {
      await render([first, second], 'all');
      expect(container.querySelectorAll('[aria-expanded="true"]')).toHaveLength(0);
      await render([first], 'recent');
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('pre')).toBeNull();
      await render([second], 'done');
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('pre')).toBeNull();

      await act(async () => toggle()?.click());
      expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('pre')?.textContent).toBe('Second command output');
      expect(container.querySelector('[aria-label="Copy output"]')).not.toBeNull();

      await render([{ ...second, tail: 'Updated output' }], 'all');
      expect(container.querySelector('pre')?.textContent).toBe('Updated output');
      await act(async () => toggle()?.click());
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('pre')).toBeNull();
      await render([second], 'recent');
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});

describe('AgentActivityView', () => {
  it('工具默认折叠，只在紧凑行显示名称、路径摘要和可访问状态', () => {
    const html = renderActivity({
      id: 'read-1',
      type: 'tool',
      toolName: 'read',
      argumentsText: '{\n  "path": "src/renderer/App.tsx",\n  "offset": 10\n}',
      outputText: 'FULL_RESULT_ONLY_WHEN_EXPANDED',
      status: 'done',
    });

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="subagent-tool-read-1"');
    expect(html).toContain('aria-label="done"');
    expect(html).toContain('>read<');
    expect(html).toContain('src/renderer/App.tsx');
    expect(html).not.toContain('&quot;path&quot;');
    expect(html).not.toContain('FULL_RESULT_ONLY_WHEN_EXPANDED');
    expect(html).not.toContain('Arguments');
    expect(html).not.toContain('Result');
  });

  it('运行中的搜索工具显示 pattern 摘要和状态语义', () => {
    const html = renderActivity({
      id: 'grep-1',
      type: 'tool',
      toolName: 'grep',
      argumentsText: '{"path":"src","pattern":"AgentActivityView"}',
      status: 'running',
    });

    expect(html).toContain('AgentActivityView');
    expect(html).toContain('aria-label="running"');
    expect(html).toContain('title="AgentActivityView"');
  });

  it('MCP 工具折叠行只显示工具名，不带 mcp__server__ 前缀', () => {
    const html = renderActivity({
      id: 'mcp-1',
      type: 'tool',
      toolName: 'mcp__fast-context__fast_context_search',
      argumentsText: '{"query":"tool row"}',
      status: 'done',
    });

    expect(html).toContain('>fast_context_search<');
    expect(html).not.toContain('mcp__fast-context');
  });
});
