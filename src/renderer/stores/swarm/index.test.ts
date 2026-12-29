import type { SwarmPostSnapshot, SwarmReadPostsResult, SwarmViewSnapshot } from '@shared/swarm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSwarmStore } from './index';

function sampleView(overrides?: Partial<SwarmViewSnapshot>): SwarmViewSnapshot {
  return {
    swarmId: 'swarm-1',
    phase: 'running',
    pauseReason: null,
    paused: false,
    ended: false,
    startedAt: 1_000,
    endedAt: null,
    workspace: 'copy',
    originToolCallId: null,
    goal: 'Ship Swarm',
    coordinatorState: 'idle',
    tasks: [],
    workers: [
      {
        id: 'alice',
        name: 'alice',
        kind: 'general',
        agentType: 'worker',
        title: 'API',
        brief: 'Build API',
        model: null,
        dispatchIndex: 0,
        colorIndex: 0,
        hiveSlot: 0,
        state: { kind: 'working', retry: null },
        retired: false,
        hasSession: true,
        childConversationId: 'conv-1::cw-swarm-1',
        unlandedFiles: 0,
        awaitsLanding: false,
        verified: false,
        verdictOutdated: false,
        sharedPaths: null,
        todo: null,
        todos: [],
        costUsd: 0.01,
      },
    ],
    callouts: [],
    landings: [],
    unlandedFileCount: 0,
    unlandedMembers: [],
    totalCostUsd: 0.01,
    mayExcludeExternalCost: false,
    lastPostSeq: 0,
    earlierSwarms: [],
    ...overrides,
  };
}

function samplePost(seq: number, text = `post-${seq}`): SwarmPostSnapshot {
  return {
    kind: 'message',
    seq,
    at: 1_000 + seq,
    from: 'alice',
    to: ['coordinator'],
    intent: 'inform',
    text,
  };
}

describe('useSwarmStore', () => {
  beforeEach(() => {
    useSwarmStore.getState().reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const conversationId = 'conv-1';
  const pushView = (seq: number, view: SwarmViewSnapshot | null) =>
    useSwarmStore.getState().applyEvent({ type: 'swarm-view', conversationId, seq, view });
  const pushPosts = (seq: number, swarmId: string, ...posts: SwarmPostSnapshot[]) =>
    useSwarmStore
      .getState()
      .applyEvent({ type: 'swarm-posts', conversationId, swarmId, seq, posts });
  const ended = sampleView({ phase: 'ended', ended: true });
  const next = sampleView({ swarmId: 'swarm-2' });

  it('刚恢复时首次发送与时间线共用视图读取，等到真实阶段但无需等历史帖子', async () => {
    const view = Promise.withResolvers<{ ok: true; view: SwarmViewSnapshot }>();
    const page = Promise.withResolvers<SwarmReadPostsResult>();
    const getView = vi.fn(() => view.promise);
    const readPosts = vi.fn(() => page.promise);
    vi.stubGlobal('window', { electronAPI: { swarm: { getView, readPosts } } });
    const store = useSwarmStore.getState();
    const timeline = store.loadConversation(conversationId);
    const firstSend = store
      .loadConversation(conversationId)
      .then(() => useSwarmStore.getState().viewByConversation[conversationId]?.phase);
    try {
      expect(getView).toHaveBeenCalledOnce();
      view.resolve({ ok: true, view: next });
      expect(await firstSend).toBe('running');
      expect(readPosts).toHaveBeenCalledOnce();
    } finally {
      view.resolve({ ok: true, view: next });
      page.resolve({ ok: true, posts: [], hasMore: false });
      await timeline;
    }
  });

  it('新轮首帖先到，视图切换前不串帖，切换后保留首帖并按本轮序号去重', () => {
    pushView(1, ended);
    pushPosts(2, ended.swarmId, samplePost(1, 'old'), samplePost(3));
    pushPosts(3, next.swarmId, samplePost(1, 'new'));
    pushPosts(4, next.swarmId, samplePost(2), samplePost(2));
    expect(useSwarmStore.getState().postsByConversation[conversationId]).toEqual([
      samplePost(1, 'old'),
      samplePost(3),
    ]);
    pushView(5, next);
    pushPosts(6, ended.swarmId, samplePost(1, 'late'));
    pushView(7, next);
    expect(useSwarmStore.getState().postsByConversation[conversationId]).toEqual([
      samplePost(1, 'new'),
      samplePost(2),
    ]);
  });

  it('空视图与无视图期间先到的帖子都不能污染下一轮', () => {
    pushView(1, ended);
    pushPosts(2, ended.swarmId, samplePost(4));
    pushView(3, null);
    pushPosts(4, ended.swarmId, samplePost(5));
    pushView(5, next);
    expect(useSwarmStore.getState().postsByConversation[conversationId]).toEqual([]);
  });

  it('两次推送之间回读旧轮，不能消费等待新视图的首帖', async () => {
    pushView(1, ended);
    pushPosts(2, next.swarmId, samplePost(1, 'next'));
    vi.stubGlobal('window', {
      electronAPI: {
        swarm: {
          getView: async () => ({ ok: true, view: ended }),
          readPosts: async () => ({ ok: true, posts: [samplePost(2)], hasMore: false }),
        },
      },
    });
    await useSwarmStore.getState().loadConversation(conversationId, true);
    pushView(3, next);
    expect(useSwarmStore.getState().postsByConversation[conversationId]).toEqual([
      samplePost(1, 'next'),
    ]);
  });

  it('清理会话后迟到的历史读取不能恢复已清空的帖子', async () => {
    const readEarlier = async () => ({ ok: true, view: ended, posts: [samplePost(1)] });
    vi.stubGlobal('window', { electronAPI: { swarm: { readEarlier } } });
    const store = useSwarmStore.getState();
    const pending = store.selectEarlierSwarm(conversationId, ended.swarmId);
    store.clearConversation(conversationId);
    await pending;
    expect(useSwarmStore.getState().earlierByConversation[conversationId]).toBeUndefined();
  });

  it('旧轮首屏回包不能覆盖新轮推送，首次读取也必须指定轮次', async () => {
    const pending = Promise.withResolvers<SwarmReadPostsResult>();
    const readPosts = vi.fn(() => pending.promise);
    vi.stubGlobal('window', {
      electronAPI: { swarm: { getView: async () => ({ ok: true, view: ended }), readPosts } },
    });
    const loading = useSwarmStore.getState().loadConversation(conversationId);
    await vi.waitFor(() => expect(readPosts).toHaveBeenCalledOnce());
    pushPosts(1, next.swarmId, samplePost(1, 'live'));
    pushView(2, next);
    pending.resolve({ ok: true, posts: [samplePost(1, 'old')], hasMore: true });
    await loading;
    const state = useSwarmStore.getState();
    expect(state.viewByConversation[conversationId]).toEqual(next);
    expect(state.postsByConversation[conversationId]).toEqual([samplePost(1, 'live')]);
    expect(state.hasMorePostsByConversation[conversationId]).toBeFalsy();
    expect(readPosts).toHaveBeenCalledWith({ conversationId, swarmId: ended.swarmId, limit: 50 });
  });

  it('翻页绑定发起时的轮次，切换后忽略旧页及它的 hasMore', async () => {
    const pending = Promise.withResolvers<SwarmReadPostsResult>();
    const readPosts = vi.fn(() => pending.promise);
    vi.stubGlobal('window', { electronAPI: { swarm: { readPosts } } });
    pushView(1, ended);
    pushPosts(2, ended.swarmId, samplePost(51));
    const loading = useSwarmStore.getState().loadMorePosts(conversationId);
    pushView(3, next);
    pushPosts(4, next.swarmId, samplePost(1, 'live'));
    pending.resolve({ ok: true, posts: [samplePost(50)], hasMore: true });
    await loading;
    expect(useSwarmStore.getState().postsByConversation[conversationId]).toEqual([
      samplePost(1, 'live'),
    ]);
    expect(useSwarmStore.getState().hasMorePostsByConversation[conversationId]).toBe(false);
    expect(readPosts).toHaveBeenCalledWith({
      conversationId,
      swarmId: ended.swarmId,
      beforeSeq: 51,
      limit: 50,
    });
  });

  it('同轮补读保留推送更新的视图和帖子，补齐更早的历史', async () => {
    const pending = Promise.withResolvers<SwarmReadPostsResult>();
    const readPosts = vi.fn(() => pending.promise);
    vi.stubGlobal('window', {
      electronAPI: { swarm: { getView: async () => ({ ok: true, view: next }), readPosts } },
    });
    const loading = useSwarmStore.getState().loadConversation(conversationId);
    await vi.waitFor(() => expect(readPosts).toHaveBeenCalledOnce());
    pushPosts(1, next.swarmId, samplePost(2, 'live'));
    pushView(2, { ...next, goal: 'live' });
    pending.resolve({ ok: true, posts: [samplePost(1), samplePost(2, 'old')], hasMore: false });
    await loading;
    expect(useSwarmStore.getState().viewByConversation[conversationId]?.goal).toBe('live');
    expect(useSwarmStore.getState().postsByConversation[conversationId]).toEqual([
      samplePost(1),
      samplePost(2, 'live'),
    ]);
  });

  it('清理会话或并发强制刷新使旧视图读取失效', async () => {
    const pending = Promise.withResolvers<{ ok: true; view: SwarmViewSnapshot }>();
    const getView = vi.fn().mockReturnValue(pending.promise);
    const readPosts = vi.fn().mockResolvedValue({ ok: true, posts: [], hasMore: false });
    vi.stubGlobal('window', { electronAPI: { swarm: { getView, readPosts } } });
    const store = useSwarmStore.getState();
    const first = store.loadConversation(conversationId);
    const other = store.loadConversation('cleared');
    store.clearConversation('cleared');
    getView.mockResolvedValueOnce({ ok: true, view: next });
    await store.loadConversation(conversationId, true);
    pending.resolve({ ok: true, view: ended });
    await Promise.all([first, other]);
    expect(useSwarmStore.getState().viewByConversation).toEqual({ [conversationId]: next });
  });

  it('ignores out-of-order stale events using monotonic seq per conversation', () => {
    const store = useSwarmStore.getState();
    store.applyEvent({
      type: 'swarm-view',
      conversationId: 'conv-1',
      seq: 5,
      view: sampleView({ goal: 'Fresh goal' }),
    });
    store.applyEvent({
      type: 'swarm-view',
      conversationId: 'conv-1',
      seq: 3,
      view: sampleView({ goal: 'Stale goal' }),
    });
    expect(useSwarmStore.getState().viewByConversation['conv-1']?.goal).toBe('Fresh goal');
  });

  it('merges incremental posts deduplicated by seq and keeps sorted order', () => {
    const store = useSwarmStore.getState();
    store.applyEvent({
      type: 'swarm-posts',
      conversationId: 'conv-1',
      swarmId: 'swarm-1',
      seq: 1,
      posts: [samplePost(2), samplePost(1)],
    });
    store.applyEvent({
      type: 'swarm-posts',
      conversationId: 'conv-1',
      swarmId: 'swarm-1',
      seq: 2,
      posts: [samplePost(2, 'updated'), samplePost(3)],
    });
    const posts = useSwarmStore.getState().postsByConversation['conv-1'] ?? [];
    expect(posts.map((p) => p.seq)).toEqual([1, 2, 3]);
    expect(posts[1]?.kind === 'message' ? posts[1].text : '').toBe('updated');
  });

  it('records direct worker reply cards and loads initial view/posts from IPC', async () => {
    const getView = vi.fn().mockResolvedValue({ ok: true, view: sampleView() });
    const readPosts = vi
      .fn()
      .mockResolvedValue({ ok: true, posts: [samplePost(1)], hasMore: true });
    vi.stubGlobal('window', {
      electronAPI: {
        swarm: {
          getView,
          readPosts,
          readEarlier: vi.fn(),
        },
      },
    });

    await useSwarmStore.getState().loadConversation('conv-1');
    expect(useSwarmStore.getState().viewByConversation['conv-1']?.swarmId).toBe('swarm-1');
    expect(useSwarmStore.getState().postsByConversation['conv-1']).toHaveLength(1);
    expect(useSwarmStore.getState().hasMorePostsByConversation['conv-1']).toBe(true);

    useSwarmStore.getState().applyEvent({
      type: 'swarm-worker-reply',
      conversationId: 'conv-1',
      swarmId: 'swarm-1',
      worker: 'alice',
      text: 'Direct answer here',
      at: 2_000,
    });
    expect(useSwarmStore.getState().workerRepliesByConversation['conv-1']).toHaveLength(1);
    expect(useSwarmStore.getState().workerRepliesByConversation['conv-1']?.[0]?.text).toBe(
      'Direct answer here'
    );
  });
});
