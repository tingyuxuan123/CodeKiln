import type { RendererAgentEvent } from '@shared/types/agent';
import { describe, expect, it, vi } from 'vitest';
import { resolveContextSegmentUsage } from '@/components/chat/usageSegments';
import { evictColdMessages } from './messageCache';
import { SESSIONS_VERSION } from './migrate';
import { cachedPartializeSessions } from './persistSnapshot';

const conv = (id: string, extra: { title?: string; text?: string } = {}) => ({
  id,
  projectId: 'p',
  title: extra.title ?? id,
  started: true,
  spawning: false,
  createdAt: 1,
  sessionFile: '/tmp/a.jsonl',
  historyLoading: true,
  status: 'running' as const,
  messages: [
    { timestamp: 10, role: 'assistant', content: [{ type: 'text', text: extra.text ?? 'x' }] },
  ],
  commands: [{ name: 'x' }],
  customEntries: [1],
  lastSeq: 99,
  lastOutputAt: 8,
});

describe('cachedPartializeSessions', () => {
  it('仅切换活跃会话复用已过滤目录和条目，子会话仍归到根会话', () => {
    const source = {
      conversations: { a: conv('a'), b: conv('b'), child: { ...conv('child'), parentId: 'b' } },
      order: ['a', 'b', 'child'],
    };
    const first = cachedPartializeSessions({ ...source, activeId: 'a' });
    const next = cachedPartializeSessions({ ...source, activeId: 'child' });
    expect(next.activeId).toBe('b');
    expect(next.order).toBe(first.order);
    expect(next.conversations).toBe(first.conversations);
    expect(cachedPartializeSessions({ ...source, activeId: 'b' })).toBe(next);
  });

  it('设计帧活动只在内存中，不保存为下次启动的动画状态', () => {
    const persisted = cachedPartializeSessions({
      conversations: {
        a: {
          ...conv('a'),
          designToolActivity: {
            'code/1': { id: 'code/1', toolName: 'read', path: 'd.vetd/frames/a.tsx' },
          },
        },
      },
      order: ['a'],
      activeId: 'a',
    });
    expect(persisted.conversations.a.designToolActivity).toBeUndefined();
  });

  it('spawn 拒绝记录是运行态，不能跨重启阻止新代恢复', () => {
    const persisted = cachedPartializeSessions({
      conversations: {
        a: { ...conv('a'), spawnRejection: { generation: 'g1', reason: 'bad model' } },
      },
      order: ['a'],
      activeId: 'a',
    });
    expect(persisted.conversations.a.spawnRejection).toBeUndefined();
  });

  it('隐藏协作者标签只活在内存，不改变成员持久化', () => {
    const persisted = cachedPartializeSessions({
      conversations: { a: { ...conv('a'), coworkerIds: ['child'], hiddenCoworkerIds: ['child'] } },
      order: ['a'],
      activeId: 'a',
    });
    expect(persisted.conversations.a.hiddenCoworkerIds).toBeUndefined();
    expect(persisted.conversations.a.coworkerIds).toEqual(['child']);
  });

  it('静音标记随会话元数据保留，取消后不再留下', () => {
    const muted = cachedPartializeSessions({
      conversations: { a: { ...conv('a'), muted: true } },
      order: ['a'],
      activeId: 'a',
    });
    expect(muted.conversations.a.muted).toBe(true);
    expect(muted.conversations.a.messages).toEqual([]);
    const cleared = cachedPartializeSessions({
      conversations: { a: { ...conv('a') } },
      order: ['a'],
      activeId: 'a',
    });
    expect(cleared.conversations.a.muted).toBeUndefined();
  });

  it('preserves empty worktree drafts and their names across serialization', () => {
    const worktree = {
      conversationId: 'a',
      projectId: 'p',
      repoPath: '/repo',
      path: '/managed/a',
      branch: 'enso/a',
      baseBranch: 'main',
      baseCommit: 'abc',
      createdAt: 1,
      name: 'Feature',
    };
    const persisted = cachedPartializeSessions({
      conversations: {
        a: {
          ...conv('a'),
          title: '',
          started: false,
          sessionFile: undefined,
          messages: [],
          worktree,
        },
      },
      order: ['a'],
      activeId: 'a',
    });
    const restored = JSON.parse(JSON.stringify(persisted));
    expect(restored.conversations.a.worktree).toEqual(worktree);
    expect(restored.conversations.a.messages).toEqual([]);
    expect(restored.order).toEqual(['a']);
    expect(restored.activeId).toBe('a');
  });
  it('strips messages and returns the same object when only transcript changes', () => {
    const first = cachedPartializeSessions({
      conversations: { a: conv('a', { text: 'one' }) },
      order: ['a'],
      activeId: 'a',
    });
    const second = cachedPartializeSessions({
      conversations: { a: conv('a', { text: 'two' }) },
      order: ['a'],
      activeId: 'a',
    });
    expect(first).toBe(second);
    expect(first.conversations.a.messages).toEqual([]);
    expect(first.conversations.a.lastActiveAt).toBe(10);
    expect(first.conversations.a.status).toBe('idle');
    expect(first.conversations.a.toolOutputs).toEqual({});
    expect(first.conversations.a.toolStartedAt).toEqual({});
    expect(first.conversations.a.historyLoading).toBeUndefined();
  });

  it('rebuilds when a persisted field changes', () => {
    const first = cachedPartializeSessions({
      conversations: { a: conv('a') },
      order: ['a'],
      activeId: 'a',
    });
    const next = cachedPartializeSessions({
      conversations: { a: conv('a', { title: 'renamed' }) },
      order: ['a'],
      activeId: 'a',
    });
    expect(next).not.toBe(first);
    expect(next.conversations.a.title).toBe('renamed');
  });

  it('reuses untouched conversations when another one changes', () => {
    const b = conv('b');
    const first = cachedPartializeSessions({
      conversations: { a: conv('a'), b },
      order: ['a', 'b'],
      activeId: 'a',
    });
    const next = cachedPartializeSessions({
      conversations: { a: conv('a', { title: 'renamed' }), b },
      order: ['a', 'b'],
      activeId: 'a',
    });
    expect(next).not.toBe(first);
    expect(next.conversations.b).toBe(first.conversations.b);
  });

  it('rebuilds when order or active conversation changes', () => {
    const a = conv('a');
    const b = conv('b');
    const first = cachedPartializeSessions({
      conversations: { a, b },
      order: ['a', 'b'],
      activeId: 'a',
    });
    const reordered = cachedPartializeSessions({
      conversations: { a, b },
      order: ['b', 'a'],
      activeId: 'a',
    });
    expect(reordered).not.toBe(first);
    expect(reordered.order).toEqual(['b', 'a']);
    const switched = cachedPartializeSessions({
      conversations: { a, b },
      order: ['b', 'a'],
      activeId: 'b',
    });
    expect(switched).not.toBe(reordered);
    expect(switched.activeId).toBe('b');
  });

  it('omits btw conversations from persistence', () => {
    const persisted = cachedPartializeSessions({
      conversations: {
        a: conv('a'),
        btw: { ...conv('btw'), btwParentId: 'a', btwRolePrompt: 'secret' },
      },
      order: ['a', 'btw'],
      activeId: 'btw',
    });
    expect(persisted.conversations.btw).toBeUndefined();
    expect(persisted.conversations.a).toBeDefined();
    expect(persisted.order).toEqual(['a']);
    expect(persisted.activeId).toBe('a');
  });

  it('preserves child records and parent links but lists only roots and selects the parent', () => {
    const persisted = cachedPartializeSessions({
      conversations: {
        first: conv('first'),
        parent: { ...conv('parent'), coworkerIds: ['child'] },
        child: { ...conv('child'), parentId: 'parent' },
      },
      order: ['child', 'first', 'parent', 'missing'],
      activeId: 'child',
    });
    const restored = JSON.parse(JSON.stringify(persisted));
    expect(restored.conversations.child.parentId).toBe('parent');
    expect(restored.conversations.parent.coworkerIds).toEqual(['child']);
    expect(restored.order).toEqual(['first', 'parent']);
    expect(restored.activeId).toBe('parent');
  });

  it.each(['orphan', 'missing', 'btw', 'nested', null])(
    'falls back to the first root for invalid active id %s',
    (activeId) => {
      const persisted = cachedPartializeSessions({
        conversations: {
          root: conv('root'),
          orphan: { ...conv('orphan'), parentId: 'missing' },
          btw: { ...conv('btw'), btwParentId: 'root' },
          nested: { ...conv('nested'), parentId: 'orphan' },
        },
        order: ['orphan', 'btw', 'missing', 'nested', 'root'],
        activeId,
      });
      expect(persisted.order).toEqual(['root']);
      expect(persisted.activeId).toBe('root');
      expect(persisted.conversations.orphan.parentId).toBe('missing');
    }
  );

  it('快照脱节标记只属于当前 worker 投影，不能落盘', () => {
    const persisted = cachedPartializeSessions({
      conversations: { a: { ...conv('a'), snapshotOutOfSync: true } },
      order: ['a'],
      activeId: 'a',
    });
    expect(persisted.conversations.a).not.toHaveProperty('snapshotOutOfSync');
  });

  it('uses null when no listed root remains', () => {
    const persisted = cachedPartializeSessions({
      conversations: { child: { ...conv('child'), parentId: 'missing' } },
      order: ['child', 'missing'],
      activeId: 'child',
    });
    expect(persisted.order).toEqual([]);
    expect(persisted.activeId).toBeNull();
    expect(persisted.conversations.child.parentId).toBe('missing');
  });
});

describe('会话落盘与冷启动', () => {
  it('运行中用量与时钟变化不改变 JSON，冷启动不保留运行态', () => {
    const snapshot = (n: number) =>
      cachedPartializeSessions({
        conversations: {
          a: {
            ...conv('a'),
            lastActiveAt: 5,
            messages: [{ timestamp: 5 }, { timestamp: n }],
            occupancy: { used: n },
            usageTotals: { input: n },
            contextWindow: n,
            contextWindowEstimated: true,
            activeMs: n,
            runStartedAt: n,
            compaction: { startedAt: n },
          },
        },
        order: ['a'],
        activeId: 'a',
      });
    const first = snapshot(10);
    const second = snapshot(20);
    const cold = JSON.parse(JSON.stringify(second)).conversations.a;
    for (const key of [
      'occupancy',
      'usageTotals',
      'contextWindow',
      'contextWindowEstimated',
      'activeMs',
      'compaction',
      'runStartedAt',
      'lastOutputAt',
    ]) {
      expect(cold).not.toHaveProperty(key);
    }
    expect(cold).toMatchObject({
      status: 'idle',
      lastActiveAt: 5,
      pendingApprovals: [],
      toolOutputs: {},
    });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(second).toBe(first);
  });

  it('流式中途驱逐正文不推进活跃时间', () => {
    const a = { ...conv('a'), lastActiveAt: 5, messages: [{ timestamp: 5 }, { timestamp: 40 }] };
    const cold = evictColdMessages({ a }, null, {}, Date.now());
    expect(cold.a.messages).toEqual([]);
    expect(cold.a.lastActiveAt).toBe(5);
  });

  it('水合补零，首条消息和轮末更新活跃时间，中途 assistant upsert 复用快照', {
    timeout: 15000,
  }, async () => {
    let emit!: (event: RendererAgentEvent) => void;
    const draft = { ...conv('a'), messages: [], started: false, lastSeq: 0, status: 'idle' };
    const state = {
      conversations: { a: draft, b: { ...draft, id: 'b' } },
      order: ['a', 'b'],
      activeId: 'a',
    };
    vi.stubGlobal('navigator', { language: 'en-US' });
    vi.stubGlobal('document', {
      documentElement: {
        dataset: {},
        classList: { toggle: vi.fn() },
        style: { setProperty: vi.fn(), removeProperty: vi.fn() },
      },
    });
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn() }),
      electronAPI: {
        settings: {
          read: async () => ({ 'enso-conversations': { state, version: SESSIONS_VERSION } }),
          writeKey: async () => true,
          onChanged: vi.fn(),
        },
        agent: {
          onFocusSession: vi.fn(),
          onEvent: (cb: typeof emit) => {
            emit = cb;
          },
          requestSnapshot: vi.fn(),
        },
        capabilities: { onAsk: vi.fn() },
        agentDispatch: { onEvent: vi.fn() },
        sourceAuthority: {
          read: async () => ({ projects: [], conversations: [] }),
          onChanged: vi.fn(),
        },
        worktree: { list: async () => [] },
      },
    });
    try {
      const { useSessionsStore: store } = await import('./index');
      await store.persist.rehydrate();
      const read = () => store.getState().conversations.a;
      const snapshot = () => cachedPartializeSessions(store.getState());
      expect.soft(read().activeMs).toBe(0);
      expect(resolveContextSegmentUsage(read().occupancy, read().contextWindow)).toBeUndefined();
      const identity = { sessionId: 'a', generation: 'g' };
      emit({ type: 'status', identity, seq: 1, status: 'running' });
      emit({
        type: 'message-upsert',
        identity,
        seq: 2,
        index: 0,
        message: { role: 'user', content: [], timestamp: 10 },
      });
      expect(snapshot().conversations.a.lastActiveAt).toBe(10);
      const stream = (seq: number, text: string) => {
        for (const sessionId of ['a', 'b']) {
          emit({
            type: 'message-upsert',
            identity: { ...identity, sessionId },
            seq,
            index: 1,
            message: { role: 'assistant', timestamp: seq * 10, content: [{ type: 'text', text }] },
          });
        }
        return snapshot();
      };
      const first = stream(3, 'x');
      const second = stream(4, 'xy');
      expect.soft(JSON.stringify(second)).toBe(JSON.stringify(first));
      expect.soft(second).toBe(first);
      const coldSnapshot = (timestamp: number, status: 'running' | 'idle') => {
        emit({
          type: 'snapshot',
          partial: true,
          sessions: [
            {
              identity: { sessionId: 'b', generation: 'g' },
              status,
              commands: [],
              messages: [
                { role: 'user', timestamp: 10, content: [] },
                { role: 'assistant', timestamp, content: [] },
              ],
            },
          ],
        });
        return snapshot().conversations.b.lastActiveAt;
      };
      expect.soft(coldSnapshot(40, 'running')).toBe(10);
      expect.soft(coldSnapshot(50, 'running')).toBe(10);
      expect(coldSnapshot(60, 'idle')).toBe(60);
      const started = read().runStartedAt!;
      vi.spyOn(Date, 'now').mockReturnValue(started + 100);
      emit({ type: 'turn-completed', identity, seq: 5, turnId: 'turn' });
      expect(read().activeMs).toBe(100);
      expect(read().runStartedAt).toBeUndefined();
      expect(snapshot().conversations.a.lastActiveAt).toBe(40);
    } finally {
      await (await import('../settings/storage')).flushElectronPersist();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
