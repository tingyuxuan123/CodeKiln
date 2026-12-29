// @vitest-environment happy-dom
import { computeStats } from '@shared/sessionStats';
import type { ProjectedMessage, TodoItem } from '@shared/types/agent';
import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { StatusBar } from '@/components/app/StatusBar';
import { type Conversation, useSessionsStore } from '@/stores/sessions';
import { applyAgentEvent, emptyProjection } from '@/stores/sessions/reducer';
import { useSettingsStore } from '@/stores/settings';
import { ChatView } from './ChatView';

const renders = vi.hoisted(() => {
  Object.assign(window, {
    electronAPI: {
      env: { platform: 'darwin' },
      providers: { onOauthLoginEvent: () => () => {} },
      settings: { read: async () => ({}), writeKey: async () => true, onChanged: () => () => {} },
      sourceAuthority: {
        read: async () => ({ projects: [], conversations: [] }),
        onChanged: () => () => {},
      },
      agent: { subagentProgress: async () => [] },
    },
  });
  return {
    chat: vi.fn(),
    composer: vi.fn(),
    task: vi.fn(),
    stats: vi.fn(),
    rail: vi.fn(),
    status: vi.fn(),
  };
});
vi.mock('@/stores/sessions', async () => {
  const { create } = await import('zustand');
  return {
    useSessionsStore: create(() => ({
      activeId: 'c',
      conversations: {},
      workspaceRevisionByConversation: {},
    })),
  };
});
// 非 memo 的直接子组件只接收父级 props，不自行订阅时间线。
vi.mock('./ChatSessionTimeline', () => ({
  ChatSessionTimeline: () => {
    renders.chat();
    return null;
  },
}));
vi.mock('./TaskBar', () => ({
  TaskBar: ({ todos }: { todos?: { todos: TodoItem[] } }) => {
    renders.task();
    return <div data-todos="">{todos?.todos.map((item) => item.content + item.status)}</div>;
  },
}));
vi.mock('./Composer', async (original) => {
  const { Composer } = await original<typeof import('./Composer')>();
  return {
    Composer: (props: React.ComponentProps<typeof Composer>) => (
      <Profiler id="composer" onRender={renders.composer}>
        <Composer {...props} />
      </Profiler>
    ),
  };
});
vi.mock('./StatsLine', async (original) => {
  const { StatsLine } = await original<typeof import('./StatsLine')>();
  return {
    StatsLine: (props: React.ComponentProps<typeof StatsLine>) => (
      <Profiler id="stats" onRender={renders.stats}>
        <StatsLine {...props} />
      </Profiler>
    ),
  };
});
vi.mock('@/components/sidepanel/SidePanelRail', async (original) => {
  const { SidePanelRail } = await original<typeof import('@/components/sidepanel/SidePanelRail')>();
  return {
    SidePanelRail: () => (
      <Profiler id="rail" onRender={renders.rail}>
        <SidePanelRail />
      </Profiler>
    ),
  };
});
vi.mock('./CoworkerTabs', () => ({ CoworkerTabs: () => null }));
vi.mock('./WorktreeMissingDialog', () => ({ WorktreeMissingDialog: () => null }));
vi.mock('./CollapsingToolbar', () => ({ CollapsingToolbar: () => null }));

it('50 帧独立文本更新不重绘聊天主体、输入框、待办、用量和角标，相关字段变化立即显示', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const todo: ProjectedMessage = {
    role: 'toolResult',
    toolName: 'todo',
    toolCallId: 't',
    todos: [{ content: 'plan', status: 'pending' }],
    content: [],
  };
  const reply = (text: string, output = 12): ProjectedMessage => ({
    role: 'assistant',
    stopReason: 'pending',
    content: [{ type: 'text', text }],
    usage: { input: 30, output, cacheRead: 20, cacheWrite: 0 },
  });
  const current = () => useSessionsStore.getState().conversations.c;
  const patch = (update: Partial<Conversation>) =>
    act(() => {
      useSessionsStore.setState({ conversations: { c: { ...current(), ...update } } });
    });
  const upsert = (index: number, message: ProjectedMessage) =>
    patch(
      applyAgentEvent(current(), 'c', {
        type: 'message-upsert',
        identity: { sessionId: 'c', generation: 'g' },
        seq: current().lastSeq + 1,
        index,
        message,
      })
    );
  try {
    useSettingsStore.setState({ pinUnfinishedTodos: true });
    patch({
      ...emptyProjection,
      id: 'c',
      projectId: 'p',
      title: 'chat',
      createdAt: 1,
      started: true,
      spawning: false,
      status: 'running',
      messages: [todo, reply('a')],
    });
    await act(async () =>
      root.render(
        <>
          <ChatView />
          <Profiler id="status" onRender={renders.status}>
            <StatusBar />
          </Profiler>
        </>
      )
    );
    const checkStats = () => {
      const stats = computeStats(current().messages);
      expect(container.querySelector('[data-status-line-segment="tokens"]')?.textContent).toBe(
        `↑ ${stats.inputTokens}↓ ${stats.outputTokens}`
      );
      expect(container.querySelector('[data-status-line-segment="cache"]')?.textContent).toBe(
        `${stats.cacheHitPercent}%`
      );
    };
    checkStats();
    for (const count of Object.values(renders)) {
      expect(count).toHaveBeenCalled();
      count.mockClear();
    }
    for (let n = 2; n <= 51; n++) upsert(1, reply('a'.repeat(n)));
    for (const [name, count] of Object.entries(renders))
      expect.soft(count, name).not.toHaveBeenCalled();
    checkStats();
    upsert(1, reply('finished', 42));
    checkStats();
    expect(renders.stats).toHaveBeenCalledOnce();
    upsert(0, structuredClone(todo));
    expect(renders.task).not.toHaveBeenCalled();
    upsert(0, {
      ...todo,
      toolName: 'working_state_update',
      todos: [{ content: 'plan', status: 'completed' }],
    });
    expect(container.querySelector('[data-todos]')?.textContent).toBe('plancompleted');
    expect(renders.task).toHaveBeenCalledOnce();
    upsert(2, { role: 'user', content: [] });
    expect(container.querySelector('[data-todos]')?.textContent).toBe('');
    expect(renders.chat).not.toHaveBeenCalled();
    expect(renders.composer).not.toHaveBeenCalled();
    patch({
      backgroundTasks: [
        { taskId: '1', status: 'running', tail: '', command: 'test', startedAt: 1 },
      ],
    });
    expect(container.querySelector('[data-rail-badge="info"]')?.textContent).toBe('1');
    expect(container.querySelector('[data-status="running"]')?.textContent).toBe('1');
    patch({
      pendingApprovals: [{ requestId: 'a', tool: 'write', kind: 'file-write', summary: 'file' }],
    });
    expect(container.querySelector('[data-status="waiting"]')?.textContent).toBe('1');
    patch({ pendingApprovals: [], status: 'idle' });
    expect(container.querySelector('[data-status]')).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
