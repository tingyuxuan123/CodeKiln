import type { BackgroundTaskInfo, ProjectedMessage } from '@shared/types/agent';
import { describe, expect, it } from 'vitest';
import type { SubagentDirectoryEntry } from '@/lib/subagentTargets';
import {
  agentCardTitle,
  agentDockSummary,
  agentDurationMs,
  agentRingSegments,
  bashDockSummary,
  bashRingSegments,
  defaultDockFilter,
  dockAgentFilterCounts,
  dockTaskFilterCounts,
  filterDockAgents,
  filterDockTasks,
  formatAgentActivity,
  formatCommandForDisplay,
  latestSendBriefs,
  legacyAgentRingSegments,
  shortenPaths,
  spawnBriefs,
  todoDockSummary,
  todoRingSegments,
} from './taskDock';

const task = (
  taskId: string,
  status: BackgroundTaskInfo['status'],
  startedAt = 0
): BackgroundTaskInfo => ({ taskId, command: `cmd ${taskId}`, status, tail: '', startedAt });

const entry = (
  id: string,
  overrides: Partial<SubagentDirectoryEntry> = {}
): SubagentDirectoryEntry => ({
  childConversationId: id,
  agentId: `agent-${id}`,
  title: id,
  mode: 'task',
  origin: 'agent-tool',
  status: 'running',
  createdAt: 0,
  ended: false,
  closed: false,
  canOpenConversation: true,
  ...overrides,
});

describe('后台 Bash 按钮状态', () => {
  it('没有任务时不显示按钮', () => {
    expect(bashDockSummary([])).toBeNull();
  });

  it('按钮直接给出运行数，失败单独标出，不用点开才知道', () => {
    expect(
      bashDockSummary([task('a', 'running'), task('b', 'running'), task('c', 'failed')])
    ).toEqual({ total: 3, running: 2, failed: 1 });
  });

  it('全部结束后按钮仍保留（B 方案），运行数为 0', () => {
    expect(bashDockSummary([task('a', 'done')])).toEqual({ total: 1, running: 0, failed: 0 });
  });
});

describe('后台 Agent 按钮状态', () => {
  it('会话从未派过子代理时不显示按钮', () => {
    expect(agentDockSummary([])).toBeNull();
  });

  it('运行数只算活跃 Run；待命协作者和已结束的不算，但按钮仍在', () => {
    expect(
      agentDockSummary([
        entry('run'),
        entry('validating', { status: 'validating' }),
        entry('idle', { mode: 'coworker', status: 'waiting' }),
        entry('done', { status: 'succeeded', ended: true }),
        entry('late', { status: 'running', closed: true, ended: true }),
        entry('bad', { status: 'failed', ended: true }),
      ])
    ).toEqual({ total: 6, running: 2, failed: 1 });
  });
});

describe('筛选', () => {
  it('有运行中时默认打开「进行中」，否则「最近」', () => {
    expect(defaultDockFilter(1)).toBe('running');
    expect(defaultDockFilter(0)).toBe('recent');
  });

  it('Bash：进行中 / 已完成 / 全部按开始时间倒序；最近只取前 6 条', () => {
    const tasks = [task('old', 'done', 1), task('live', 'running', 2), task('new', 'failed', 3)];
    expect(filterDockTasks(tasks, 'running').map((t) => t.taskId)).toEqual(['live']);
    expect(filterDockTasks(tasks, 'done').map((t) => t.taskId)).toEqual(['new', 'old']);
    expect(filterDockTasks(tasks, 'all').map((t) => t.taskId)).toEqual(['new', 'live', 'old']);
    const many = Array.from({ length: 8 }, (_, i) => task(`t${i}`, 'done', i));
    expect(filterDockTasks(many, 'recent').map((t) => t.taskId)).toEqual([
      't7',
      't6',
      't5',
      't4',
      't3',
      't2',
    ]);
  });

  it('Agent：进行中排除待命与已结束；已完成只含已结束；全部按创建时间倒序', () => {
    const entries = [
      entry('a', { createdAt: 1, status: 'succeeded', ended: true }),
      entry('b', { createdAt: 2 }),
      entry('c', { createdAt: 3, mode: 'coworker', status: 'waiting' }),
    ];
    expect(filterDockAgents(entries, 'running').map((e) => e.title)).toEqual(['b']);
    expect(filterDockAgents(entries, 'done').map((e) => e.title)).toEqual(['a']);
    expect(filterDockAgents(entries, 'all').map((e) => e.title)).toEqual(['c', 'b', 'a']);
    expect(filterDockAgents(entries, 'recent').map((e) => e.title)).toEqual(['c', 'b', 'a']);
  });
});

describe('子代理卡片', () => {
  it('标题去掉 Main 生成的 -<8 位 id> 后缀，其它连字符保留', () => {
    expect(agentCardTitle('核对浏览器标签路由-4afa7410')).toBe('核对浏览器标签路由');
    expect(agentCardTitle('fix-worker-capability-9cf78500')).toBe('fix-worker-capability');
    expect(agentCardTitle('run-e2e')).toBe('run-e2e');
  });

  it('已结束：用 Main 结算的 Run 起止时间，不用渲染层收到事件的时刻', () => {
    expect(
      agentDurationMs({ createdAt: 1_000_500, startedAt: 1_000, finishedAt: 319_000 }, 999_999)
    ).toBe(318_000);
    // 没有 Run 起点（旧数据）时不猜
    expect(agentDurationMs({ createdAt: 1_000, finishedAt: 319_000 }, 999_999)).toBeUndefined();
  });

  it('运行中：用 Main 推送的 elapsedMs；缺失时用创建时刻兜底', () => {
    expect(agentDurationMs({ createdAt: 1_000, running: true, elapsedMs: 4_200 }, 12_000)).toBe(
      4_200
    );
    expect(agentDurationMs({ createdAt: 1_000, running: true }, 12_000)).toBe(11_000);
    expect(agentDurationMs({ createdAt: 0, running: true }, 12_000)).toBeUndefined();
  });

  it('从父会话 spawn 调用取 prompt 作摘要，按回执 agentId 索引；非 spawn / 无回执忽略', () => {
    const messages: ProjectedMessage[] = [
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'c1',
            name: 'subagent',
            arguments: { operation: 'spawn', description: 'x', prompt: '只读排查最新截图\n第二行' },
          },
          {
            type: 'toolCall',
            id: 'c2',
            name: 'subagent',
            arguments: { operation: 'send', agentId: 'a1', message: 'steer' },
          },
          {
            type: 'toolCall',
            id: 'c3',
            name: 'subagent',
            arguments: { operation: 'spawn', prompt: 'no receipt' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolName: 'subagent',
        toolCallId: 'c1',
        content: [{ type: 'text', text: 'note\n{"agentId":"a1","runId":"r1"}' }],
      },
      {
        role: 'toolResult',
        toolName: 'subagent',
        toolCallId: 'c2',
        content: [{ type: 'text', text: '{"agentId":"a1","runId":"r2"}' }],
      },
    ];
    expect(spawnBriefs(messages)).toEqual(new Map([['a1', '只读排查最新截图 第二行']]));
  });
});

describe('当前进度按钮', () => {
  it('没有未完成清单时不显示', () => {
    expect(todoDockSummary(null)).toBeNull();
    expect(todoDockSummary({ id: 't', todos: [] })).toBeNull();
  });

  it('按钮给出 已完成/总数，并标出是否有进行中的项与当前任务', () => {
    expect(
      todoDockSummary({
        id: 't',
        todos: [
          { content: 'a', status: 'completed' },
          { content: 'b', status: 'in_progress' },
          { content: 'c', status: 'pending' },
        ],
      })
    ).toEqual({
      done: 1,
      total: 3,
      active: true,
      completed: false,
      currentTask: 'b',
      displayTask: 'b',
    });
    expect(todoDockSummary({ id: 't', todos: [{ content: 'a', status: 'pending' }] })).toEqual({
      done: 0,
      total: 1,
      active: false,
      completed: false,
      displayTask: 'a',
    });
    expect(
      todoDockSummary({
        id: 't',
        todos: [
          { content: 'a', status: 'completed' },
          { content: 'b', status: 'completed' },
        ],
      })
    ).toEqual({
      done: 2,
      total: 2,
      active: false,
      completed: true,
      displayTask: 'b',
    });
  });

  it('生成按视觉顺序排列的分段圆环状态数组', () => {
    expect(
      todoRingSegments([
        { content: '1', status: 'pending' },
        { content: '2', status: 'completed' },
        { content: '3', status: 'in_progress' },
        { content: '4', status: 'completed' },
      ])
    ).toEqual(['done', 'done', 'active', 'pending']);

    expect(
      agentRingSegments([
        entry('err', { status: 'failed', ended: true }),
        entry('run', { status: 'running' }),
        entry('wait', { mode: 'coworker', status: 'waiting' }),
        entry('ok', { status: 'succeeded', ended: true }),
      ])
    ).toEqual(['done', 'standby', 'active', 'error']);

    expect(
      legacyAgentRingSegments([
        {
          id: '1',
          description: 'a',
          status: 'failed',
          steps: 0,
          currentActivity: '',
          startedAt: 0,
        },
        {
          id: '2',
          description: 'b',
          status: 'running',
          steps: 0,
          currentActivity: '',
          startedAt: 0,
        },
        { id: '3', description: 'c', status: 'done', steps: 0, currentActivity: '', startedAt: 0 },
      ])
    ).toEqual(['done', 'active', 'error']);

    expect(
      bashRingSegments([task('a', 'failed'), task('b', 'running'), task('c', 'done')])
    ).toEqual(['done', 'active', 'error']);
  });
});

describe('筛选计数与展示辅助', () => {
  it('计算后台命令与后台 Agent 的各筛选计数', () => {
    const tasks = [task('t1', 'running', 1), task('t2', 'done', 2), task('t3', 'failed', 3)];
    expect(dockTaskFilterCounts(tasks)).toEqual({
      recent: 3,
      running: 1,
      done: 2,
      all: 3,
    });
    const manyTasks = Array.from({ length: 8 }, (_, i) => task(`m${i}`, 'done', i));
    expect(dockTaskFilterCounts(manyTasks)).toEqual({
      recent: 6,
      running: 0,
      done: 8,
      all: 8,
    });

    const agents = [
      entry('a', { createdAt: 1, status: 'succeeded', ended: true }),
      entry('b', { createdAt: 2 }),
      entry('c', { createdAt: 3, mode: 'coworker', status: 'waiting' }),
    ];
    expect(dockAgentFilterCounts(agents)).toEqual({
      recent: 3,
      running: 1,
      done: 1,
      all: 3,
    });
  });

  it('缩短长绝对路径并保留结尾两段', () => {
    expect(
      shortenPaths('用户要求完整完成 /Users/yfdl/.gemini/antigravity/brain/546e6c0b/plan.md 并核验')
    ).toBe('用户要求完整完成 …/546e6c0b/plan.md 并核验');
    expect(shortenPaths('src/renderer/TaskBar.tsx')).toBe('src/renderer/TaskBar.tsx');
  });

  it('提取每个 coworker 最近一次 send 消息', () => {
    const messages: ProjectedMessage[] = [
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 's1',
            name: 'subagent',
            arguments: { operation: 'send', agentId: 'a1', message: '第一条任务' },
          },
          {
            type: 'toolCall',
            id: 's2',
            name: 'subagent',
            arguments: { operation: 'send', agentId: 'a1', message: '第二条\n  更新' },
          },
          {
            type: 'toolCall',
            id: 's3',
            name: 'subagent',
            arguments: { operation: 'spawn', agentId: 'a2', prompt: 'ignore spawn' },
          },
        ],
      },
    ];
    expect(latestSendBriefs(messages)).toEqual(new Map([['a1', '第二条 更新']]));
  });

  it('格式化活跃运行状态与折叠 cd <cwd> && 命令前缀', () => {
    const labels = { thinking: 'Thinking…', writing: 'Writing reply…' };
    expect(formatAgentActivity({ phase: 'thinking' }, labels)).toBe('Thinking…');
    expect(formatAgentActivity({ phase: 'writing' }, labels)).toBe('Writing reply…');
    expect(
      formatAgentActivity(
        {
          phase: 'tool',
          tool: 'read',
          detail: '/Users/yfdl/githubproject/EnsoCode/src/App.tsx',
        },
        labels
      )
    ).toBe('read: …/src/App.tsx');

    expect(
      formatCommandForDisplay(
        'cd /Users/yfdl/githubproject/EnsoCode && pnpm test 2>&1 | tail -25',
        '/Users/yfdl/githubproject/EnsoCode'
      )
    ).toEqual({ display: 'pnpm test 2>&1 | tail -25', strippedCwd: true });
    expect(
      formatCommandForDisplay(
        'cd "/Users/yfdl/githubproject/EnsoCode/" && pnpm lint',
        '/Users/yfdl/githubproject/EnsoCode'
      )
    ).toEqual({ display: 'pnpm lint', strippedCwd: true });
    expect(
      formatCommandForDisplay('cd /other/repo && pnpm test', '/Users/yfdl/githubproject/EnsoCode')
    ).toEqual({ display: 'cd /other/repo && pnpm test', strippedCwd: false });
    expect(
      formatCommandForDisplay(
        'cd /Users/yfdl/githubproject/EnsoCode',
        '/Users/yfdl/githubproject/EnsoCode'
      )
    ).toEqual({
      display: 'cd /Users/yfdl/githubproject/EnsoCode',
      strippedCwd: false,
    });
  });
});
