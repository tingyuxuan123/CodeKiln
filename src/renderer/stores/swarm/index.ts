import type { SwarmPostSnapshot, SwarmRendererEvent, SwarmViewSnapshot } from '@shared/swarm';
import { create } from 'zustand';

export interface SwarmWorkerReplyItem {
  readonly id: string;
  readonly swarmId: string;
  readonly worker: string;
  readonly text: string;
  readonly at: number;
}

export interface EarlierSwarmCache {
  readonly view: SwarmViewSnapshot;
  readonly posts: readonly SwarmPostSnapshot[];
}

interface SwarmStoreState {
  viewByConversation: Record<string, SwarmViewSnapshot | null>;
  postsByConversation: Record<string, readonly SwarmPostSnapshot[]>;
  pendingPostsByConversation: Record<
    string,
    { swarmId: string; posts: readonly SwarmPostSnapshot[] } | null
  >;
  hasMorePostsByConversation: Record<string, boolean>;
  workerRepliesByConversation: Record<string, readonly SwarmWorkerReplyItem[]>;
  earlierByConversation: Record<string, Record<string, EarlierSwarmCache>>;
  selectedEarlierIdByConversation: Record<string, string | null>;
  armedByConversation: Record<string, boolean>;
  lastSeqByConversation: Record<string, number>;
  loadedConversations: Record<string, boolean>;

  applyEvent: (event: SwarmRendererEvent) => void;
  setArmed: (conversationId: string, armed: boolean) => void;
  loadConversation: (conversationId: string, force?: boolean) => Promise<void>;
  loadMorePosts: (conversationId: string) => Promise<void>;
  selectEarlierSwarm: (conversationId: string, swarmId: string | null) => Promise<void>;
  clearConversation: (conversationId: string) => void;
  reset: () => void;
}

function mergePosts(
  existing: readonly SwarmPostSnapshot[],
  incoming: readonly SwarmPostSnapshot[]
): SwarmPostSnapshot[] {
  const bySeq = new Map<number, SwarmPostSnapshot>();
  for (const post of existing) bySeq.set(post.seq, post);
  for (const post of incoming) bySeq.set(post.seq, post);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

// Main 先推增量帖子，再推视图。切换时只接收本轮的待定帖子，不从上一轮继承分页状态。
// armed 是用户尚未发送的本地选择，parent-ready 的快照（包括空、已结束）并不消费它。
function applyView(state: SwarmStoreState, id: string, view: SwarmViewSnapshot | null) {
  const pending = state.pendingPostsByConversation[id];
  const switched = !view || view.swarmId !== state.viewByConversation[id]?.swarmId;
  return {
    viewByConversation: { ...state.viewByConversation, [id]: view },
    loadedConversations: { ...state.loadedConversations, [id]: true },
    ...(switched && {
      pendingPostsByConversation: { ...state.pendingPostsByConversation, [id]: null },
      postsByConversation: {
        ...state.postsByConversation,
        [id]: pending && pending.swarmId === view?.swarmId ? pending.posts : [],
      },
      hasMorePostsByConversation: { ...state.hasMorePostsByConversation, [id]: false },
      selectedEarlierIdByConversation: { ...state.selectedEarlierIdByConversation, [id]: null },
    }),
  };
}

const activeLoads = new Map<string, symbol>();

const INITIAL_DATA = {
  viewByConversation: {} as Record<string, SwarmViewSnapshot | null>,
  postsByConversation: {} as Record<string, readonly SwarmPostSnapshot[]>,
  pendingPostsByConversation: {} as SwarmStoreState['pendingPostsByConversation'],
  hasMorePostsByConversation: {} as Record<string, boolean>,
  workerRepliesByConversation: {} as Record<string, readonly SwarmWorkerReplyItem[]>,
  earlierByConversation: {} as Record<string, Record<string, EarlierSwarmCache>>,
  selectedEarlierIdByConversation: {} as Record<string, string | null>,
  armedByConversation: {} as Record<string, boolean>,
  lastSeqByConversation: {} as Record<string, number>,
  loadedConversations: {} as Record<string, boolean>,
};

export const useSwarmStore = create<SwarmStoreState>((set, get) => ({
  ...INITIAL_DATA,

  applyEvent: (event) => {
    if (event.type === 'swarm-worker-reply') {
      set((state) => {
        const list = state.workerRepliesByConversation[event.conversationId] ?? [];
        const id = `${event.swarmId}:${event.worker}:${event.at}:${list.length}`;
        return {
          workerRepliesByConversation: {
            ...state.workerRepliesByConversation,
            [event.conversationId]: [
              ...list,
              {
                id,
                swarmId: event.swarmId,
                worker: event.worker,
                text: event.text,
                at: event.at,
              },
            ],
          },
        };
      });
      return;
    }

    const { conversationId, seq } = event;
    const lastSeq = get().lastSeqByConversation[conversationId] ?? 0;
    if (event.seq < lastSeq) return;
    set((state) => {
      const lastSeqByConversation = { ...state.lastSeqByConversation, [conversationId]: seq };
      if (event.type === 'swarm-view') {
        return { lastSeqByConversation, ...applyView(state, conversationId, event.view) };
      }
      const view = state.viewByConversation[conversationId];
      const pending = state.pendingPostsByConversation[conversationId];
      const existing =
        view?.swarmId === event.swarmId
          ? state.postsByConversation[conversationId]
          : pending?.swarmId === event.swarmId
            ? pending.posts
            : [];
      const posts = mergePosts(existing ?? [], event.posts);
      return {
        lastSeqByConversation,
        ...(view?.swarmId !== event.swarmId && {
          pendingPostsByConversation: {
            ...state.pendingPostsByConversation,
            [conversationId]: { swarmId: event.swarmId, posts },
          },
        }),
        ...((!view || view.swarmId === event.swarmId) && {
          postsByConversation: { ...state.postsByConversation, [conversationId]: posts },
        }),
      };
    });
  },

  setArmed: (conversationId, armed) => {
    set((state) => ({
      armedByConversation: { ...state.armedByConversation, [conversationId]: armed },
    }));
  },

  loadConversation: async (conversationId, force = false) => {
    if (!conversationId || conversationId.includes('::cw-')) return;
    if (!force && get().loadedConversations[conversationId]) return;
    const api = typeof window !== 'undefined' ? window.electronAPI?.swarm : undefined;
    if (!api) return;
    const load = Symbol();
    activeLoads.set(conversationId, load);
    const seq = get().lastSeqByConversation[conversationId];
    try {
      const result = await api.getView(conversationId).catch(() => null);
      if (!result?.ok || activeLoads.get(conversationId) !== load) return;
      if (get().lastSeqByConversation[conversationId] === seq) {
        set((state) => applyView(state, conversationId, result.view));
      }
      // readPosts 回包没有 swarmId，先确定轮次再读取；同轮推送优先于历史补读。
      const swarmId = result.view?.swarmId;
      if (!swarmId || get().viewByConversation[conversationId]?.swarmId !== swarmId) return;
      const page = await api.readPosts({ conversationId, swarmId, limit: 50 }).catch(() => null);
      if (!page?.ok || activeLoads.get(conversationId) !== load) return;
      if (get().viewByConversation[conversationId]?.swarmId !== swarmId) return;
      set((state) => ({
        postsByConversation: {
          ...state.postsByConversation,
          [conversationId]: mergePosts(page.posts, state.postsByConversation[conversationId] ?? []),
        },
        hasMorePostsByConversation: {
          ...state.hasMorePostsByConversation,
          [conversationId]: page.hasMore,
        },
      }));
    } finally {
      if (activeLoads.get(conversationId) === load) activeLoads.delete(conversationId);
    }
  },

  loadMorePosts: async (conversationId) => {
    const api = typeof window !== 'undefined' ? window.electronAPI?.swarm : undefined;
    if (!api) return;
    const swarmId = get().viewByConversation[conversationId]?.swarmId;
    if (!swarmId) return;
    const existing = get().postsByConversation[conversationId] ?? [];
    const oldestSeq = existing[0]?.seq;
    if (oldestSeq === undefined || oldestSeq <= 1) return;
    const res = await api.readPosts({ conversationId, swarmId, beforeSeq: oldestSeq, limit: 50 });
    if (!res.ok || get().viewByConversation[conversationId]?.swarmId !== swarmId) return;
    if (get().postsByConversation[conversationId]?.[0]?.seq !== oldestSeq) return;
    set((state) => ({
      postsByConversation: {
        ...state.postsByConversation,
        [conversationId]: mergePosts(res.posts, state.postsByConversation[conversationId] ?? []),
      },
      hasMorePostsByConversation: {
        ...state.hasMorePostsByConversation,
        [conversationId]: res.hasMore,
      },
    }));
  },

  selectEarlierSwarm: async (conversationId, swarmId) => {
    set((state) => ({
      selectedEarlierIdByConversation: {
        ...state.selectedEarlierIdByConversation,
        [conversationId]: swarmId,
      },
    }));
    if (!swarmId) return;
    const cached = get().earlierByConversation[conversationId]?.[swarmId];
    if (cached) return;
    const api = typeof window !== 'undefined' ? window.electronAPI?.swarm : undefined;
    if (!api) return;
    const res = await api.readEarlier(conversationId, swarmId);
    const view = res.view;
    if (!res.ok || view?.swarmId !== swarmId) return;
    if (get().selectedEarlierIdByConversation[conversationId] !== swarmId) return;
    set((state) => ({
      earlierByConversation: {
        ...state.earlierByConversation,
        [conversationId]: {
          ...(state.earlierByConversation[conversationId] ?? {}),
          [swarmId]: { view, posts: res.posts },
        },
      },
    }));
  },

  clearConversation: (conversationId) => {
    activeLoads.delete(conversationId);
    set((state) => {
      const nextViews = { ...state.viewByConversation };
      const nextPosts = { ...state.postsByConversation };
      const nextPendingPosts = { ...state.pendingPostsByConversation };
      const nextHasMore = { ...state.hasMorePostsByConversation };
      const nextReplies = { ...state.workerRepliesByConversation };
      const nextEarlier = { ...state.earlierByConversation };
      const nextSelected = { ...state.selectedEarlierIdByConversation };
      const nextArmed = { ...state.armedByConversation };
      const nextSeq = { ...state.lastSeqByConversation };
      const nextLoaded = { ...state.loadedConversations };
      delete nextViews[conversationId];
      delete nextPosts[conversationId];
      delete nextPendingPosts[conversationId];
      delete nextHasMore[conversationId];
      delete nextReplies[conversationId];
      delete nextEarlier[conversationId];
      delete nextSelected[conversationId];
      delete nextArmed[conversationId];
      delete nextSeq[conversationId];
      delete nextLoaded[conversationId];
      return {
        viewByConversation: nextViews,
        postsByConversation: nextPosts,
        pendingPostsByConversation: nextPendingPosts,
        hasMorePostsByConversation: nextHasMore,
        workerRepliesByConversation: nextReplies,
        earlierByConversation: nextEarlier,
        selectedEarlierIdByConversation: nextSelected,
        armedByConversation: nextArmed,
        lastSeqByConversation: nextSeq,
        loadedConversations: nextLoaded,
      };
    });
  },

  reset: () => {
    activeLoads.clear();
    set({ ...INITIAL_DATA });
  },
}));

let unsubscribeSwarmEvents: (() => void) | null = null;

/** 在渲染进程幂等挂载一次主进程推送监听。 */
export function ensureSwarmEventSubscription(): void {
  if (unsubscribeSwarmEvents) return;
  const api = typeof window !== 'undefined' ? window.electronAPI?.swarm : undefined;
  if (!api?.onEvent) return;
  unsubscribeSwarmEvents = api.onEvent((event) => {
    useSwarmStore.getState().applyEvent(event);
  });
}
