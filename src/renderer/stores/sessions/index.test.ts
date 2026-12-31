import type { ChildSessionIdentity } from '@shared/builtinAgents';
import type { CapabilityAskRequest } from '@shared/capabilities/types';
import type {
  AgentActionResult,
  AuthorityMutationResult,
  ChildHistoryResult,
  ConversationAuthorityProjection,
  ConversationReloadResult,
  DispatchMainEvent,
  ParentHistoryTailResult,
  RendererAgentEvent,
  SourceAuthorityProjection,
} from '@shared/types/agent';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { summarizeWorkbench } from '@/components/app/statusBarSummary';
import { bindComposerDraftCleanup } from '@/components/chat/composerDraftCleanup';
import { createSubagentDirectorySelector } from '@/lib/subagentTargets';
import { bindWindowActivity } from '@/lib/windowActivity';
import type * as SettingsModule from '../settings';
import { useSubagentRunsStore } from '../subagentRuns';
import { useSwarmStore } from '../swarm';
import { selectChatChrome } from './chatChrome';
import type * as SessionsModule from './index';
import { chatSurfaceBusy, chatTimelineActivity, MESSAGE_CACHE_TTL_MS } from './messageCache';
import { cachedPartializeSessions } from './persistSnapshot';
import {
  selectChatCandidateConversations,
  selectCoworkerTabConversations,
  selectSidebarConversations,
} from './sidebarDirectory';

let onCapabilityAsk: ((request: CapabilityAskRequest) => void) | undefined;
const addToast = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/toast', () => ({ addToast }));
let onAgentEvent: ((event: RendererAgentEvent) => void) | undefined;
let onDispatchEvent: ((event: DispatchMainEvent) => void) | undefined;
let sourceProjection: SourceAuthorityProjection = { projects: [], conversations: [] };
let nextConversationId = 'parent';
const agentPrompt = vi.fn(async () => ({ ok: true }));
const agentSpawn = vi.fn(async () => ({ ok: true }));
const agentSetModel = vi.fn(async () => ({ ok: true }));
const agentSetReasoning = vi.fn(async () => ({ ok: true }));
const agentSetThinking = vi.fn(async () => ({ ok: true }));
const agentSetFastMode = vi.fn(async () => ({ ok: true }));
const reloadConversation = vi.fn(
  async (_conversationId: string): Promise<ConversationReloadResult> => ({
    ok: false,
    error: 'no',
  })
);
const readParentHistoryTail = vi.fn(
  async (_conversationId?: string, _beforeIndex?: number): Promise<ParentHistoryTailResult> => ({
    ok: false,
    code: 'not-found',
    error: 'no',
  })
);
const dispatch = vi.fn();
const registerModelSelection = vi.fn(async () => ({
  accepted: true as const,
  binding: {
    selectionBindingId: 'selection-binding-1',
    parentBindingId: 'parent-binding-1',
    providerId: 'parent-provider',
    modelId: 'parent-model',
    mainRevision: 1,
    source: 'draft-selection' as const,
    issuedAt: Date.now(),
  },
}));
const bindSource = vi.fn(async () => ({
  accepted: true as const,
  requestId: '123e4567-e89b-42d3-a456-426614174011',
  parentBindingId: 'parent-binding-1',
  expiresAt: Date.now() + 60_000,
}));
const sourceRead = vi.fn(async () => sourceProjection);
const selectProject = vi.fn(async (request: { projectId: string }) => ({
  accepted: true as const,
  value: sourceProjection.projects.find((project) => project.projectId === request.projectId)!,
}));
const selectConversation = vi.fn(async (request: { conversationId: string }) => ({
  accepted: true as const,
  value: sourceProjection.conversations.find(
    (conversation) => conversation.conversationId === request.conversationId
  )!,
}));
const createConversation = vi.fn(
  async (request?: {
    projectId?: string;
    conversationId?: string;
  }): Promise<AuthorityMutationResult<ConversationAuthorityProjection>> => {
    const value = {
      conversationId: request?.conversationId ?? nextConversationId,
      projectId: request?.projectId ?? 'project',
      kind: 'root' as const,
      lifecycle: 'draft' as const,
      version: 1,
    };
    if (
      !sourceProjection.conversations.some(
        (conversation) => conversation.conversationId === value.conversationId
      )
    ) {
      sourceProjection = {
        ...sourceProjection,
        conversations: [...sourceProjection.conversations, value],
      };
    }
    return { accepted: true as const, value };
  }
);
const updateConversationSelection = vi.fn(
  async (request: {
    conversationId: string;
    selection: { providerId: string; modelId: string };
  }) => {
    const current = sourceProjection.conversations.find(
      (conversation) => conversation.conversationId === request.conversationId
    )!;
    const value = {
      ...current,
      version: current.version + 1,
      selection: { ...request.selection, revision: 1 },
    };
    sourceProjection = {
      ...sourceProjection,
      conversations: sourceProjection.conversations.map((conversation) =>
        conversation.conversationId === value.conversationId ? value : conversation
      ),
    };
    return { accepted: true as const, value };
  }
);

const readChildHistory = vi.fn(
  async (_conversationId: string, _beforeIndex?: number): Promise<ChildHistoryResult> => ({
    ok: false,
    code: 'not-found',
    error: 'none',
  })
);
const dismissCoworker = vi.fn(
  async (): Promise<{ ok: boolean; error?: string }> => ({
    ok: true,
  })
);
const summarizeTitle = vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true }));
const agentAbort = vi.fn(async (_id: string) => ({ ok: true }));
const agentCompact = vi.fn(async (): Promise<AgentActionResult> => ({ ok: true }));
const agentRelease = vi.fn(async (_id: string) => ({ ok: true }));
const agentSetSessionMuted = vi.fn((_id: string, _muted: boolean) => undefined);
const btwSpawn = vi.fn(async () => ({ ok: true }));
const btwDispose = vi.fn(async () => ({ ok: true }));
const agentRewind = vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true }));
const agentFork = vi.fn(async (_sourceId: string, _targetId: string, _anchor: unknown) => ({
  ok: true,
}));
const requestSnapshot = vi.fn(async () => ({ ok: true }));
const agentSetPlanMode = vi.fn(
  async (_id: string, _active: boolean) =>
    ({ ok: true }) as {
      ok: boolean;
      error?: string;
    }
);

vi.stubGlobal('navigator', { language: 'en-US' });
vi.stubGlobal('document', {
  documentElement: {
    dataset: {},
    lang: 'en',
    classList: { toggle: vi.fn() },
    style: { setProperty: vi.fn(), removeProperty: vi.fn() },
  },
});
vi.stubGlobal('window', {
  matchMedia: () => ({ matches: false, addEventListener: vi.fn() }),
  electronAPI: {
    settings: {
      read: vi.fn(async () => null),
      writeKey: vi.fn(async () => true),
      onChanged: vi.fn(),
    },
    instructions: { delete: vi.fn(async () => ({ ok: true })) },
    capabilities: {
      onAsk: vi.fn((callback: (request: CapabilityAskRequest) => void) => {
        onCapabilityAsk = callback;
        return vi.fn();
      }),
      respond: vi.fn(async () => ({ ok: true, accepted: true })),
    },
    agent: {
      onFocusSession: vi.fn(),
      onEvent: vi.fn((callback: (event: RendererAgentEvent) => void) => {
        onAgentEvent = callback;
        return vi.fn();
      }),
      requestSnapshot,
      readParentHistoryTail,
      readChildHistory,
      reloadConversation,
      prompt: agentPrompt,
      setModel: agentSetModel,
      setReasoning: agentSetReasoning,
      setThinking: agentSetThinking,
      setFastMode: agentSetFastMode,
      summarizeTitle,
      spawn: agentSpawn,
      dismissCoworker,
      abort: agentAbort,
      compact: agentCompact,
      release: agentRelease,
      rewind: agentRewind,
      fork: agentFork,
      steer: vi.fn(async () => ({ ok: true })),
      setPlanMode: agentSetPlanMode,
      setSessionMuted: agentSetSessionMuted,
    },
    btw: {
      spawn: btwSpawn,
      dispose: btwDispose,
      prompt: vi.fn(),
      abort: vi.fn(),
    },
    agentDispatch: {
      bindSource,
      registerModelSelection,
      dispatch,
      onEvent: vi.fn((callback: (event: DispatchMainEvent) => void) => {
        onDispatchEvent = callback;
        return vi.fn();
      }),
    },
    sourceAuthority: {
      read: sourceRead,
      onChanged: vi.fn(() => vi.fn()),
      createProject: vi.fn(),
      selectProject,
      removeProject: vi.fn(),
      createConversation,
      selectConversation,
      endConversation: vi.fn(async () => ({ accepted: false })),
      removeConversation: vi.fn(),
      updateConversationSelection,
    },
  },
});

let sessionsModule: typeof SessionsModule;
let settingsModule: typeof SettingsModule;

const childIdentity = (
  index: number,
  generation = `11111111-1111-4111-8111-11111111110${index}`
): ChildSessionIdentity => ({
  sessionId: `parent::cw-child-${index}`,
  generation,
  parent: {
    sessionId: 'parent',
    generation: '22222222-2222-4222-8222-222222222222',
  },
  instanceId: `123e4567-e89b-42d3-a456-42661417400${index}`,
  instanceName: `Scout · a${index}`,
  typeKey: 'builtin:scout',
});

const reserve = (index: number): RendererAgentEvent => {
  const child = childIdentity(index);
  return {
    type: 'child-reserved',
    identity: child,
    seq: 1,
    requestId: `123e4567-e89b-42d3-a456-42661417401${index}`,
    metadata: {
      parentId: 'parent',
      childGeneration: child.generation,
      agentTypeKey: child.typeKey,
      agentInstanceId: child.instanceId,
      agentInstanceName: child.instanceName,
      dispatchOrigin: 'typed-mention',
    },
  };
};

async function seedParent() {
  const draftId = await sessionsModule.useSessionsStore.getState().newConversation('project');
  if (!draftId) throw new Error('parent authority was not created');
  sessionsModule.useSessionsStore.setState((state) => ({
    conversations: {
      ...state.conversations,
      [draftId]: { ...state.conversations[draftId], title: 'Parent' },
    },
    order: [draftId],
    activeId: draftId,
    pendingAgentPrefill: undefined,
  }));
}

describe('typed Agent child projection', () => {
  it('无普通项目时 scratch 复用新建 authority 流程，发送 cwd 限定本会话', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    nextConversationId = id;
    sourceProjection = {
      projects: [
        {
          projectId: 'scratch-project',
          canonicalPath: '/data/scratch',
          kind: 'scratch',
          state: 'active',
          version: 1,
        },
      ],
      conversations: [],
    };
    settingsModule.useSettingsStore.setState({
      projects: [
        { id: 'scratch-project', name: 'Temporary chats', path: '/data/scratch', kind: 'scratch' },
      ],
    });
    const store = sessionsModule.useSessionsStore;
    store.setState({ conversations: {}, order: [], activeId: null });
    expect(await store.getState().newConversation('scratch-project')).toBe(id);
    expect(createConversation).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'scratch-project', projectVersion: 1 })
    );
    expect(
      await store.getState().send('hello', { providerId: 'p', modelId: 'm', cwd: '/data/scratch' })
    ).toBeNull();
    expect(agentSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: id, cwd: `/data/scratch/${id}` })
    );
  });

  it('scratch 无效 id 在乐观回显前拒绝，不向共享根发送', async () => {
    const store = sessionsModule.useSessionsStore;
    settingsModule.useSettingsStore.setState({
      projects: [
        { id: 'project', name: 'Temporary chats', path: '/data/scratch', kind: 'scratch' },
      ],
    });
    const before = store.getState().conversations.parent.messages;
    const result = await store
      .getState()
      .send('never send', { providerId: 'p', modelId: 'm', cwd: '/data/scratch' });
    expect(result).not.toBeNull();
    expect(store.getState().conversations.parent.messages).toEqual(before);
    expect(agentSpawn).not.toHaveBeenCalled();
  });

  it('scratch Main 创建失败不创建本地草稿或改变选中项', async () => {
    const store = sessionsModule.useSessionsStore;
    sourceProjection = {
      projects: [
        {
          projectId: 'scratch',
          canonicalPath: '/data/scratch',
          kind: 'scratch',
          state: 'active',
          version: 1,
        },
      ],
      conversations: [],
    };
    const before = store.getState().conversations;
    createConversation.mockResolvedValueOnce({
      accepted: false,
      error: 'Scratch workspace unavailable.',
    });
    expect(await store.getState().newConversation('scratch')).toBeNull();
    expect(store.getState().conversations).toBe(before);
    expect(store.getState().activeId).toBe('parent');
    expect(agentSpawn).not.toHaveBeenCalled();
  });

  it('scratch 重启后 resume 保持原会话目录，不采用本地遗留worktree', async () => {
    enableRewindResumeModel();
    const store = sessionsModule.useSessionsStore;
    const id = '11111111-1111-4111-8111-111111111111';
    const previous = store.getState().conversations.parent;
    settingsModule.useSettingsStore.setState({
      projects: [
        { id: 'project', path: '/data/scratch', name: 'Temporary chats', kind: 'scratch' },
      ],
    });
    store.setState({
      conversations: {
        [id]: {
          ...previous,
          id,
          sessionFile: '/history.jsonl',
          worktree: {
            conversationId: id,
            projectId: 'project',
            repoPath: '/data/scratch',
            path: '/wrong',
            branch: 'wrong',
            baseBranch: 'main',
            baseCommit: 'abc',
            createdAt: 1,
          },
          lastProviderId: 'p1',
          lastModelId: 'm1',
        },
      },
      order: [id],
      activeId: id,
    });
    await store.getState().resumeConversation(id);
    expect(agentSpawn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: id,
        cwd: `/data/scratch/${id}`,
        resumeFile: '/history.jsonl',
      })
    );
  });
  beforeAll(async () => {
    // Store modules bind browser/Electron globals at module load, so this boundary is intentionally delayed.
    settingsModule = await import('../settings');
    sessionsModule = await import('./index');
  });

  beforeEach(async () => {
    agentPrompt.mockClear();
    dispatch.mockReset();
    registerModelSelection.mockClear();
    bindSource.mockClear();
    selectProject.mockClear();
    selectConversation.mockClear();
    createConversation.mockClear();
    updateConversationSelection.mockClear();
    readChildHistory.mockReset();
    readChildHistory.mockResolvedValue({ ok: false, code: 'not-found', error: 'none' });
    readParentHistoryTail.mockReset();
    readParentHistoryTail.mockResolvedValue({
      ok: false,
      code: 'not-found',
      error: 'no',
    });
    agentSpawn.mockClear();
    agentRewind.mockClear();
    requestSnapshot.mockClear();
    nextConversationId = 'parent';
    sourceProjection = {
      projects: [
        {
          projectId: 'project',
          canonicalPath: '/workspace',
          state: 'active',
          version: 1,
        },
      ],
      conversations: [],
    };
    sessionsModule.useSessionsStore.setState({
      conversations: {},
      order: [],
      activeId: null,
      pendingAgentPrefill: undefined,
      workspaceRevisionByConversation: {},
    });
    settingsModule.useSettingsStore.setState({
      projects: [{ id: 'project', name: 'Project', path: '/workspace' }],
    });
    await seedParent();
  });

  describe('发送失败的草稿归属', () => {
    const target = { providerId: 'provider', modelId: 'model', cwd: '/workspace' };
    const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' };
    it.each([
      { stage: 'spawn', text: '改字号', images: undefined },
      { stage: 'spawn', text: '', images: [image] },
      { stage: 'prompt', text: '改字号', images: undefined },
      { stage: 'prompt', text: '依图修改', images: [image] },
    ])(
      '独立窗 $stage 失败，文本「$text」及图片只由原输入框保留，重试后不再自动补发',
      async ({ stage, text, images }) => {
        const store = sessionsModule.useSessionsStore;
        const parent = () => store.getState().conversations.parent;
        const existing = [{ id: 'prior', text: 'existing queue' }];
        store.setState({
          conversations: {
            parent: {
              ...parent(),
              generation: 'pg1',
              started: stage === 'prompt',
              draftText: 'main draft',
              queuedMessages: existing,
            },
          },
        });
        const send = () =>
          store.getState().send(text, target, images, 'parent', undefined, 'caller');
        const failure = { ok: false, error: 'offline' };
        (stage === 'spawn' ? agentSpawn : agentPrompt).mockResolvedValueOnce(failure);
        await expect(send()).resolves.toBe('offline');
        expect(parent()).toMatchObject({
          messages: [],
          started: false,
          error: 'offline',
          status: 'failed',
          draftText: 'main draft',
        });
        expect(parent().queuedMessages).toEqual(existing);
        agentPrompt.mockClear();
        await expect(send()).resolves.toBeNull();
        expect(agentPrompt).toHaveBeenCalledExactlyOnceWith(
          'parent',
          text,
          images,
          expect.any(String)
        );
        const identity = { sessionId: 'parent', generation: 'pg1' };
        onAgentEvent?.({ type: 'status', identity, seq: 1, status: 'idle' });
        onAgentEvent?.({ type: 'turn-completed', identity, seq: 2, turnId: 'retry' });
        await vi.waitFor(() => expect(agentPrompt).toHaveBeenCalledTimes(2));
        expect(agentPrompt).toHaveBeenLastCalledWith(
          'parent',
          'existing queue',
          undefined,
          expect.any(String)
        );
        expect(parent().queuedMessages).toEqual([]);
      }
    );

    it.each([false, true])('默认主窗恢复保留文本草稿或图文队首（started=%s）', async (started) => {
      const store = sessionsModule.useSessionsStore;
      const parent = () => store.getState().conversations.parent;
      const failure = { ok: false, error: 'offline' };
      for (const images of [undefined, [image]]) {
        store.setState({
          conversations: {
            parent: {
              ...parent(),
              started,
              spawning: false,
              draftText: undefined,
              queuedMessages: [],
            },
          },
        });
        (started ? agentPrompt : agentSpawn).mockResolvedValueOnce(failure);
        await expect(store.getState().send('keep', target, images, 'parent')).resolves.toBe(
          'offline'
        );
        expect(parent().messages).toEqual([]);
        expect(parent().draftText).toBe(images ? undefined : 'keep');
        expect(parent().queuedMessages).toEqual(
          images ? [{ id: expect.any(String), text: 'keep', images }] : []
        );
      }
    });
  });

  describe('会话 Fast 模式', () => {
    const modelId = 'gonshi/gpt-6.3-astra';
    const ref = { providerId: 'gateway', modelId };
    let previous: ReturnType<typeof SettingsModule.useSettingsStore.getState>;

    beforeEach(() => {
      agentSetFastMode.mockClear();
      previous = settingsModule.useSettingsStore.getState();
      settingsModule.useSettingsStore.setState({
        defaultModel: ref,
        defaultModelFollowLast: false,
        providers: ['gateway', 'other'].map((id) => ({
          id,
          name: id,
          api: 'openai-responses',
          apiKey: 'test',
          baseUrl: 'http://127.0.0.1:3425/v1',
          enabled: true,
          models: [{ id: modelId }],
        })),
      });
    });

    afterEach(() => settingsModule.useSettingsStore.setState(previous));

    it('首条请求前才同步 Fast，不影响推理档位，热切换可立即关闭', async () => {
      const store = sessionsModule.useSessionsStore;
      const { setFastMode, setThinking, setReasoning, send } = store.getState();
      setReasoning('parent', true);
      setThinking('parent', 'max');
      setFastMode('parent', true);
      expect(selectChatChrome(store.getState())?.fastModeModel).toEqual(ref);
      expect(agentSetFastMode).not.toHaveBeenCalled();
      expect(await send('hello', { ...ref, cwd: '/workspace' })).toBeNull();
      expect(agentSpawn).toHaveBeenCalledWith(
        expect.objectContaining({ reasoningEnabled: true, thinkingLevel: 'max' })
      );
      expect(agentSetFastMode).toHaveBeenCalledExactlyOnceWith('parent', ref);
      expect(agentSetFastMode.mock.invocationCallOrder[0]).toBeLessThan(
        agentPrompt.mock.invocationCallOrder[0]
      );
      setFastMode('parent', false);
      expect(agentSetFastMode).toHaveBeenLastCalledWith('parent', null);
      expect(selectChatChrome(store.getState())?.fastModeModel).toBeUndefined();
    });

    it('冷恢复重放当前会话的 Fast，不向另一个同名模型或新会话传递', async () => {
      const store = sessionsModule.useSessionsStore;
      const { setModel, setFastMode, resumeConversation, newConversation } = store.getState();
      setModel('parent', ref.providerId, modelId);
      setFastMode('parent', true);
      expect(cachedPartializeSessions(store.getState()).conversations.parent.fastModeModel).toEqual(
        ref
      );
      await resumeConversation('parent', { allowBlank: true });
      expect(agentSetFastMode).toHaveBeenCalledExactlyOnceWith('parent', ref);
      setModel('parent', 'other', modelId);
      expect(store.getState().conversations.parent.fastModeModel).toBeUndefined();
      nextConversationId = 'new-standard';
      await newConversation('project', { forceNew: true });
      expect(store.getState().conversations[nextConversationId].fastModeModel).toBeUndefined();
    });

    it('网关刷新后明确撤回 Fast 时，已启动的会话也要停发优先请求', async () => {
      const store = sessionsModule.useSessionsStore;
      const settings = settingsModule.useSettingsStore;
      store.getState().setFastMode('parent', true);
      await store.getState().resumeConversation('parent', { allowBlank: true });
      settings.setState({
        providers: settings.getState().providers.map((provider) => ({
          ...provider,
          models: [{ id: modelId, supportsFast: false }],
        })),
      });
      expect(store.getState().conversations.parent.fastModeModel).toBeUndefined();
      await vi.waitFor(() => expect(agentSetFastMode).toHaveBeenLastCalledWith('parent', null));
    });

    it('热切换投递失败会撤回闪电，并在消息回显前阻止发送', async () => {
      const store = sessionsModule.useSessionsStore;
      await store.getState().resumeConversation('parent', { allowBlank: true });
      agentSetFastMode.mockRejectedValueOnce(new Error('not available'));
      store.getState().setFastMode('parent', true);
      expect(await store.getState().send('hello', { ...ref, cwd: '/workspace' })).toBe(
        'not available'
      );
      expect(store.getState().conversations.parent.fastModeModel).toBeUndefined();
      expect(store.getState().conversations.parent.messages).toEqual([]);
      expect(agentPrompt).not.toHaveBeenCalled();
    });
  });

  describe('按模型记住推理设置', () => {
    const primary = { providerId: 'reasoning-a', modelId: 'sol' };
    // 网关可以暴露同名模型，不同条目的推理偏好不能互串。
    const secondary = { providerId: 'reasoning-b', modelId: 'sol' };
    let previousSettings: ReturnType<typeof SettingsModule.useSettingsStore.getState>;

    beforeEach(() => {
      const settings = settingsModule.useSettingsStore;
      previousSettings = settings.getState();
      settings.setState({
        providers: [primary, secondary].map(({ providerId, modelId }) => ({
          id: providerId,
          name: providerId,
          api: 'openai-completions',
          baseUrl: 'http://127.0.0.1:8899/v1',
          apiKey: 'test',
          enabled: true,
          models: [{ id: modelId }],
        })),
        defaultModel: primary,
        defaultModelFollowLast: false,
        defaultReasoningEnabled: true,
        defaultThinkingLevel: 'medium',
      });
    });

    afterEach(() => settingsModule.useSettingsStore.setState(previousSettings));

    it.each([true, false])(
      '切回各自的开关和深度，默认模型跟随上次=%s 时同名模型也不互串',
      (defaultModelFollowLast) => {
        settingsModule.useSettingsStore.setState({ defaultModelFollowLast });
        const { setModel, setReasoning, setThinking } = sessionsModule.useSessionsStore.getState();
        const current = () => sessionsModule.useSessionsStore.getState().conversations.parent;
        // 用户可以先在默认模型上调深度，不需要主动选一次该模型。
        setThinking('parent', 'max');
        setModel('parent', secondary.providerId, secondary.modelId);
        expect(current().thinkingLevel).toBe('medium');
        setThinking('parent', 'low');
        setReasoning('parent', false);

        setModel('parent', primary.providerId, primary.modelId);
        expect(current()).toMatchObject({ reasoningEnabled: true, thinkingLevel: 'max' });
        setModel('parent', secondary.providerId, secondary.modelId);
        expect(current()).toMatchObject({ reasoningEnabled: false, thinkingLevel: 'low' });
      }
    );

    it('新会话即使沿用默认模型也恢复记忆，不被自动能力归一化改写', async () => {
      const { newConversation, setReasoning, setThinking } =
        sessionsModule.useSessionsStore.getState();
      setThinking('parent', 'max');
      setThinking('parent', 'high', 'normalize');
      setReasoning('parent', false, 'normalize');
      expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
        reasoningEnabled: false,
        thinkingLevel: 'high',
      });

      nextConversationId = 'new-with-remembered-thinking';
      const created = await newConversation('project', { forceNew: true });
      expect(created).toBe(nextConversationId);
      expect(sessionsModule.useSessionsStore.getState().conversations[created!]).toMatchObject({
        reasoningEnabled: true,
        thinkingLevel: 'max',
      });
    });

    it('已启动会话把恢复的档位随换模交给 worker', async () => {
      const store = sessionsModule.useSessionsStore;
      const { setModel, setThinking } = store.getState();
      setThinking('parent', 'max');
      setModel('parent', secondary.providerId, secondary.modelId);
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, started: true },
        },
      }));
      agentSetModel.mockClear();
      setModel('parent', primary.providerId, primary.modelId);

      await vi.waitFor(() =>
        expect(agentSetModel).toHaveBeenCalledWith(
          'parent',
          primary.providerId,
          primary.modelId,
          undefined,
          { reasoningEnabled: true, thinkingLevel: 'max' }
        )
      );
    });

    it('快速换回模型再改档，后发选择不会被慢的前一个换模覆盖', async () => {
      const store = sessionsModule.useSessionsStore;
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, started: true },
        },
      }));
      const first = Promise.withResolvers<{ ok: boolean }>();
      agentSetModel.mockClear().mockImplementationOnce(() => first.promise);
      agentSetThinking.mockClear();
      const { setModel, setThinking } = store.getState();
      setModel('parent', secondary.providerId, secondary.modelId);
      setModel('parent', primary.providerId, primary.modelId);
      setThinking('parent', 'max');
      try {
        expect(agentSetModel).toHaveBeenCalledTimes(1);
        expect(agentSetThinking).not.toHaveBeenCalled();
      } finally {
        first.resolve({ ok: true });
      }
      await vi.waitFor(() => expect(agentSetThinking).toHaveBeenCalledWith('parent', 'max'));
      expect(agentSetModel).toHaveBeenCalledTimes(2);
      expect(agentSetModel.mock.invocationCallOrder[1]).toBeLessThan(
        agentSetThinking.mock.invocationCallOrder[0]
      );
    });
  });

  it('切到已读会话只切换 activeId；未读和待预填仍写回当前会话', () => {
    const store = sessionsModule.useSessionsStore;
    const parent = { ...store.getState().conversations.parent, unread: false };
    const conversations = { parent, other: { ...parent, id: 'other', unread: true } };
    store.setState({ conversations, activeId: 'other' });
    store.getState().selectConversation('parent');
    expect(store.getState().activeId).toBe('parent');
    expect(store.getState().conversations).toBe(conversations);
    store.getState().selectConversation('other');
    expect(store.getState().conversations.other.unread).toBe(false);
    store.setState({ pendingAgentPrefill: 'builtin:scout' });
    store.getState().selectConversation('parent');
    expect(store.getState().conversations.parent.prefillAgentTypeKey).toBe('builtin:scout');
    expect(store.getState().pendingAgentPrefill).toBeUndefined();
  });

  it('已归档的空会话不会被新建会话复用', async () => {
    nextConversationId = 'archived-empty';
    const archivedId = await sessionsModule.useSessionsStore.getState().newConversation('project');
    expect(archivedId).toBe('archived-empty');

    sessionsModule.useSessionsStore.getState().toggleArchiveConversation(archivedId!);
    sessionsModule.useSessionsStore.getState().selectConversation('parent');
    nextConversationId = 'fresh-empty';

    const createdId = await sessionsModule.useSessionsStore.getState().newConversation('project');
    expect(createdId).toBe('fresh-empty');
    const conversations = sessionsModule.useSessionsStore.getState().conversations;
    expect(conversations[createdId!].archived).not.toBe(true);
    expect(conversations[archivedId!].archived).toBe(true);
  });

  it('未归档的空会话仍会被新建会话复用', async () => {
    nextConversationId = 'reusable-empty';
    const emptyId = await sessionsModule.useSessionsStore.getState().newConversation('project');
    sessionsModule.useSessionsStore.getState().selectConversation('parent');
    createConversation.mockClear();

    const reusedId = await sessionsModule.useSessionsStore.getState().newConversation('project');
    expect(reusedId).toBe(emptyId);
    expect(createConversation).not.toHaveBeenCalled();
  });

  it('手选蜂群仅属于当前会话，空白蜂群草稿保留，新建仍为标准', async () => {
    const store = sessionsModule.useSessionsStore;
    nextConversationId = 'swarm-draft';
    const id = (await store.getState().newConversation('project'))!;
    store.getState().setExecutionMode(id, 'swarm');
    expect(selectChatChrome(store.getState())?.swarmMode).toBe(true);
    const saved = cachedPartializeSessions(store.getState());
    expect(saved.conversations[id].swarmMode).toBe(true);
    expect(saved.conversations.parent.swarmMode).toBeUndefined();

    nextConversationId = 'standard-draft';
    expect(await store.getState().newConversation('project')).toBe('standard-draft');
    expect(selectChatChrome(store.getState())?.swarmMode).toBe(false);
    store.getState().selectConversation(id);
    expect(selectChatChrome(store.getState())?.swarmMode).toBe(true);
    store.getState().setExecutionMode(id, 'standard');
    expect(selectChatChrome(store.getState())?.swarmMode).toBe(false);
    expect(cachedPartializeSessions(store.getState()).conversations[id].swarmMode).toBeUndefined();
    expect(agentPrompt).not.toHaveBeenCalled();
  });

  it('蜂群运行、结束及回读不改变手选偏好；临时 /skill:swarm 不记为手选', async () => {
    const store = sessionsModule.useSessionsStore;
    const swarm = useSwarmStore.getState();
    const target = { providerId: 'provider-1', modelId: 'model-1', cwd: '/workspace' };
    const projectView = (seq: number, phase: 'running' | 'paused' | 'ending' | 'ended') => {
      const view = { swarmId: 'swarm-1', phase } as NonNullable<
        (typeof swarm.viewByConversation)[string]
      >;
      swarm.applyEvent({ type: 'swarm-view', conversationId: 'parent', seq, view });
    };
    try {
      await store.getState().send('/skill:swarm inspect', target);
      projectView(1, 'running');
      projectView(2, 'ended');
      expect(selectChatChrome(store.getState())?.swarmMode).toBe(false);
      store.getState().setExecutionMode('parent', 'swarm');
      projectView(3, 'running');
      projectView(4, 'paused');
      projectView(5, 'ending');
      projectView(6, 'ended');
      expect(selectChatChrome(store.getState())?.swarmMode).toBe(true);
      expect(agentPrompt).toHaveBeenCalledTimes(1);
      expect(agentSetPlanMode).not.toHaveBeenCalled();
    } finally {
      swarm.reset();
    }
  });

  it('插件强制创建新会话不能复用用户已有草稿', async () => {
    nextConversationId = 'user-draft';
    const original = await sessionsModule.useSessionsStore.getState().newConversation('project');
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        [original!]: { ...state.conversations[original!], draftText: 'keep user draft' },
      },
    }));
    nextConversationId = 'plugin-new';
    const created = await sessionsModule.useSessionsStore
      .getState()
      .newConversation('project', { forceNew: true });
    expect(created).toBe('plugin-new');
    expect(sessionsModule.useSessionsStore.getState().conversations[original!].draftText).toBe(
      'keep user draft'
    );
  });

  it('升级前保存的默认预设不再被新建普通会话继承', async () => {
    settingsModule.useSettingsStore.setState({
      presets: [{ id: 'legacy-preset', name: 'Legacy', skillIds: [], mcpServerIds: [] }],
      defaultPresetId: 'legacy-preset',
    });
    nextConversationId = 'fresh-after-upgrade';

    const createdId = await sessionsModule.useSessionsStore.getState().newConversation('project');
    expect(createdId).toBe('fresh-after-upgrade');
    expect(
      sessionsModule.useSessionsStore.getState().conversations[createdId!].presetId
    ).toBeUndefined();
  });

  it('已绑定非默认预设的空白草稿不会被普通新建隐式复用', async () => {
    nextConversationId = 'legacy-preset-draft';
    const draftId = await sessionsModule.useSessionsStore.getState().newConversation('project');
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        [draftId!]: { ...state.conversations[draftId!], presetId: 'legacy-preset' },
      },
    }));
    sessionsModule.useSessionsStore.getState().selectConversation('parent');
    nextConversationId = 'plain-new';

    const createdId = await sessionsModule.useSessionsStore.getState().newConversation('project');
    expect(createdId).toBe('plain-new');
    const conversations = sessionsModule.useSessionsStore.getState().conversations;
    // 旧草稿保留原绑定，仍可主动打开
    expect(conversations[draftId!].presetId).toBe('legacy-preset');
    expect(conversations[createdId!].presetId).toBeUndefined();
  });

  it('点击系统通知按正常选中流程打开会话：激活权威选择并清未读', async () => {
    const onFocusSession = vi.mocked(window.electronAPI.agent.onFocusSession);
    const focus = onFocusSession.mock.calls[0]?.[0] as (sessionId: string) => void;
    sessionsModule.useSessionsStore.setState((state) => ({
      activeId: null,
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, unread: true },
      },
    }));
    selectConversation.mockClear();

    focus('parent');

    const state = sessionsModule.useSessionsStore.getState();
    expect(state.activeId).toBe('parent');
    expect(state.conversations.parent.unread).toBe(false);
    await vi.waitFor(() =>
      expect(selectConversation).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'parent' })
      )
    );
  });

  it('worker snapshot 恢复命令但会话持久化不保存命令列表', async () => {
    const commands = [{ name: 'review', description: '检查当前改动' }];
    onAgentEvent?.({
      type: 'snapshot',
      partial: true,
      sessions: [
        {
          identity: { sessionId: 'parent', generation: 'command-generation' },
          status: 'idle',
          messages: [],
          commands,
        },
      ],
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.commands).toEqual(
      commands
    );
    const storage = sessionsModule.useSessionsStore.persist.getOptions().storage!;
    await storage.getItem('enso-conversations');
    const calls = vi.mocked(window.electronAPI.settings.writeKey).mock.calls;
    const saved = calls.filter(([name]) => name === 'enso-conversations').at(-1)?.[1];
    expect(saved).toMatchObject({ state: { conversations: { parent: { commands: [] } } } });
  });

  it('连续流式正文和工具输出不再读取无关会话，排序时间和实际状态变化仍刷新目录', () => {
    const store = sessionsModule.useSessionsStore;
    const parent = store.getState().conversations.parent;
    let reads = 0;
    const other = new Proxy(
      { ...parent, id: 'other' },
      {
        get(target, key, receiver) {
          reads++;
          return Reflect.get(target, key, receiver);
        },
      }
    );
    store.setState({
      conversations: { parent: { ...parent, status: 'running', unread: false }, other },
      order: ['parent', 'other'],
      activeId: 'parent',
    });
    const identity = { sessionId: 'parent', generation: 'stream' };
    const emit = (seq: number, timestamp: number) =>
      onAgentEvent?.({
        type: 'message-upsert',
        identity,
        seq,
        index: 0,
        message: { role: 'assistant', timestamp, content: [{ type: 'text', text: String(seq) }] },
      });
    const selectDirectory = createSubagentDirectorySelector('parent', []);
    const project = () => {
      const { conversations } = store.getState();
      selectChatCandidateConversations(conversations);
      selectCoworkerTabConversations(conversations, 'other');
      selectDirectory(store.getState());
      return {
        sidebar: selectSidebarConversations(conversations),
        summary: summarizeWorkbench(conversations),
        persisted: cachedPartializeSessions(store.getState()),
      };
    };
    emit(1, 10);
    emit(2, 10);
    const initial = project();
    reads = 0;
    emit(3, 10);
    onAgentEvent?.({ type: 'tool-output', identity, seq: 4, toolCallId: 'bash', output: 'ok' });
    const updated = project();
    expect(store.getState().conversations.parent).toMatchObject({
      lastSeq: 4,
      messages: [{ content: [{ text: '3' }] }],
      toolOutputs: { bash: 'ok' },
    });
    expect(updated.sidebar).toBe(initial.sidebar);
    expect(reads).toBe(0);
    expect(updated.persisted).toBe(initial.persisted);
    emit(5, 20);
    expect(project().sidebar.parent.lastActiveAt).toBe(20);
    store.getState().renameConversation('parent', 'Renamed');
    expect(project().persisted.conversations.parent.title).toBe('Renamed');
    expect(project().sidebar.parent.title).toBe('Renamed');
  });

  it('父会话流式替换对象时两种协作者标签都不重读子会话，标签变化立即生效', () => {
    const store = sessionsModule.useSessionsStore;
    onAgentEvent?.(reserve(1));
    onAgentEvent?.(reserve(2));
    const { sessionId: childId, parent: identity } = childIdentity(1);
    const hiddenId = childIdentity(2).sessionId;
    store.getState().closeCoworkerTab('parent', hiddenId);
    const child = store.getState().conversations[childId];
    let reads = 0;
    store.setState(({ conversations }) => ({
      conversations: {
        ...conversations,
        parent: { ...conversations.parent, status: 'running', unread: false },
        [childId]: {
          ...child,
          get title() {
            reads++;
            return child.title;
          },
        },
      },
    }));
    const tabs = (all = false) =>
      selectCoworkerTabConversations(store.getState().conversations, 'parent', all);
    const emit = (seq: number) =>
      onAgentEvent?.({
        type: 'message-upsert',
        identity,
        seq,
        index: 0,
        message: {
          role: 'assistant',
          timestamp: 10,
          content: [{ type: 'text', text: String(seq) }],
        },
      });
    emit(1);
    const parent = store.getState().conversations.parent;
    const visible = tabs();
    const all = tabs(true);
    expect(visible.map((item) => item.id)).toEqual([childId]);
    expect(all.map((item) => item.id)).toEqual([childId, hiddenId]);
    reads = 0;
    emit(2);
    expect(store.getState().conversations.parent).not.toBe(parent);
    expect(store.getState().conversations.parent.lastSeq).toBe(2);
    expect(tabs()).toBe(visible);
    expect(tabs(true)).toBe(all);
    expect(reads).toBe(0);

    store.getState().renameConversation('parent', 'Renamed');
    expect(tabs()).toBe(visible);
    expect(tabs(true)).toBe(all);
    store.getState().renameConversation(childId, 'Scout');
    expect(tabs()[0].title).toBe('Scout');
    expect(tabs(true)[0].title).toBe('Scout');
  });

  it('缺少 lastActiveAt 时首条时间变化刷新持久化回退值，侧栏仍按尾条排序', () => {
    const store = sessionsModule.useSessionsStore;
    store.setState(({ conversations }) => ({
      conversations: {
        parent: {
          ...conversations.parent,
          status: 'running',
          generation: 'stream',
          unread: false,
          lastActiveAt: undefined,
          messages: [
            { role: 'assistant', timestamp: 10, content: [] },
            { role: 'assistant', timestamp: 30, content: [] },
          ],
        },
      },
    }));
    const persisted = () => cachedPartializeSessions(store.getState()).conversations.parent;
    expect(persisted().lastActiveAt).toBe(10);
    const sidebar = selectSidebarConversations(store.getState().conversations);
    onAgentEvent?.({
      type: 'message-upsert',
      identity: { sessionId: 'parent', generation: 'stream' },
      seq: 1,
      index: 0,
      message: { role: 'assistant', timestamp: 20, content: [] },
    });
    expect(store.getState().conversations.parent.lastActiveAt).toBeUndefined();
    expect(persisted().lastActiveAt).toBe(20);
    expect(selectSidebarConversations(store.getState().conversations)).toBe(sidebar);
    expect(sidebar.parent.lastActiveAt).toBe(30);
  });

  it('正文更新保留草稿，删除父会话后只清理对应的父子草稿', () => {
    const store = sessionsModule.useSessionsStore;
    const { parent } = store.getState().conversations;
    store.setState({
      conversations: { parent, other: { ...parent, id: 'other' } },
      order: ['parent', 'other'],
    });
    onAgentEvent?.(reserve(1));
    const { sessionId, parent: identity } = childIdentity(1);
    const drafts = new Set(['parent', sessionId, 'other']);
    const stop = bindComposerDraftCleanup(store.subscribe, (id) => drafts.delete(id));
    try {
      onAgentEvent?.({ type: 'tool-output', identity, seq: 1, toolCallId: 'bash', output: 'ok' });
      expect(store.getState().conversations.parent.toolOutputs).toEqual({ bash: 'ok' });
      expect(drafts.size).toBe(3);
      store.getState().removeConversation('parent');
      expect(Object.keys(store.getState().conversations)).toEqual(['other']);
      expect(drafts).toEqual(new Set(['other']));
    } finally {
      stop();
    }
  });

  it('冷会话已有标题时连续后台消息不触发持久化', async () => {
    const store = sessionsModule.useSessionsStore;
    store.setState((state) => ({
      conversations: {
        ...state.conversations,
        cold: { ...state.conversations.parent, id: 'cold', title: '后台会话' },
      },
    }));
    const storage = store.persist.getOptions().storage!;
    await storage.getItem('enso-conversations');
    const write = vi.spyOn(storage, 'setItem');
    const before = store.getState().conversations.cold;
    for (let seq = 1; seq <= 100; seq++) {
      onAgentEvent?.({
        type: 'message-upsert',
        identity: { sessionId: 'cold', generation: 'g1' },
        seq,
        index: 0,
        message: { role: 'assistant', content: [{ type: 'text', text: `片段 ${seq}` }] },
      });
    }
    expect(store.getState().conversations.cold).toBe(before);
    expect(write.mock.calls.length).toBe(0);
    write.mockRestore();
  });

  it('冷会话无标题时助手消息与空用户消息也不触发持久化', async () => {
    const store = sessionsModule.useSessionsStore;
    store.setState((state) => ({
      conversations: {
        ...state.conversations,
        untitled: { ...state.conversations.parent, id: 'untitled', title: '' },
      },
    }));
    const storage = store.persist.getOptions().storage!;
    await storage.getItem('enso-conversations');
    const write = vi.spyOn(storage, 'setItem');
    for (const role of ['assistant', 'user'] as const) {
      onAgentEvent?.({
        type: 'message-upsert',
        identity: { sessionId: 'untitled', generation: 'g1' },
        seq: 1,
        index: 0,
        message: { role, content: [{ type: 'text', text: '' }] },
      });
    }
    expect(write.mock.calls.length).toBe(0);
    write.mockRestore();
  });

  it('会话 store 连续更新合并在 IPC 之前，并保存最终元数据', async () => {
    const store = sessionsModule.useSessionsStore;
    const storage = store.persist.getOptions().storage!;
    await storage.getItem('enso-conversations');
    const writeKey = vi.mocked(window.electronAPI.settings.writeKey);
    writeKey.mockClear();
    let finish!: (value: boolean) => void;
    writeKey.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      })
    );
    for (let index = 0; index <= 600; index++) {
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, title: `标题 ${index}` },
        },
      }));
    }
    expect(writeKey.mock.calls.length).toBe(1);
    finish(true);
    await storage.getItem('enso-conversations');
    expect(writeKey.mock.calls.length).toBe(2);
    expect(writeKey.mock.calls.at(-1)?.[1]).toMatchObject({
      state: { conversations: { parent: { title: '标题 600' } } },
    });
  });

  it('parent-rejected clears started and lands failed so retry can spawn again', () => {
    // spawn IPC ack 后 store 乐观置 started:true；若 rejected 到达时不清回 false，
    // 重发会走 prompt 分支打到 worker 里不存在的会话，重试彻底无声。
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          generation: 'pg1',
        },
      },
    }));
    onAgentEvent?.({
      type: 'parent-rejected',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 0,
      reason: 'no api key',
    });
    const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
    expect(conversation.started).toBe(false);
    expect(conversation.status).toBe('failed');
    expect(conversation.error).toBe('no api key');
    expect(conversation.generation).toBeUndefined();
  });

  it('worker 已不持有会话时拒绝的消息自动 resume 后重投，不要求手动重新恢复', async () => {
    enableRewindResumeModel();
    agentSpawn.mockResolvedValue({ ok: true });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'pg1',
          sessionFile: '/tmp/evicted.jsonl',
          lastProviderId: 'p1',
          lastModelId: 'm1',
          messages: [
            {
              role: 'user' as const,
              content: [{ type: 'text' as const, text: 'hello again' }],
              optimistic: true,
              deliveryId: 'd1',
            },
          ],
        },
      },
    }));
    onAgentEvent?.({
      type: 'parent-rejected',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 0,
      reason: 'unknown or stale session generation: parent',
    });
    await vi.waitFor(() =>
      expect(agentPrompt).toHaveBeenCalledWith(
        'parent',
        'hello again',
        undefined,
        expect.any(String)
      )
    );
    expect(agentSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'parent', resumeFile: '/tmp/evicted.jsonl' })
    );
    const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
    expect(conversation.started).toBe(true);
    expect(conversation.error).toBeUndefined();
    expect(conversation.queuedMessages ?? []).toEqual([]);
    expect(
      conversation.messages.filter((message) => message.role === 'user').map((m) => m.content)
    ).toEqual([[{ type: 'text', text: 'hello again' }]]);

    // 恢复后仍被同因拒绝：不再无限重试，落 failed 交给手动恢复
    agentSpawn.mockClear();
    onAgentEvent?.({
      type: 'parent-rejected',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 0,
      reason: 'unknown or stale session generation: parent',
    });
    await Promise.resolve();
    const after = sessionsModule.useSessionsStore.getState().conversations.parent;
    expect(agentSpawn).not.toHaveBeenCalled();
    expect(after.started).toBe(false);
    expect(after.status).toBe('failed');
    expect(after.error).toBe('unknown or stale session generation: parent');
    expect(after.messages).toEqual([
      expect.objectContaining({ optimistic: true, deliveryRejected: true }),
    ]);
  });

  it('同代真实 spawn 拒绝不被 STALE 掩盖或误触发自动恢复', async () => {
    enableRewindResumeModel();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000);
    try {
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            generation: 'pg1',
            started: true,
            sessionFile: '/tmp/evicted.jsonl',
            lastProviderId: 'p1',
            lastModelId: 'm1',
            messages: [
              {
                role: 'user' as const,
                content: [{ type: 'text' as const, text: 'retry' }],
                optimistic: true,
                deliveryId: 'rejected',
              },
            ],
          },
        },
      }));
      onAgentEvent?.({
        type: 'parent-rejected',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 0,
        reason: 'oauth model not found',
      });
      onAgentEvent?.({
        type: 'parent-rejected',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 0,
        reason: 'unknown or stale session generation: parent',
      });
      await Promise.resolve();
      const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
      expect(agentSpawn).not.toHaveBeenCalled();
      expect(conversation.error).toBe('oauth model not found');
      expect(conversation.status).toBe('failed');
      expect(conversation.messages).toEqual([
        expect.objectContaining({ deliveryId: 'rejected', deliveryRejected: true }),
      ]);
    } finally {
      now.mockRestore();
    }
  });

  it('旧代 STALE 不会把新代尚未确认的回显误标成未发送', async () => {
    const echo = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'new generation' }],
      optimistic: true,
      deliveryId: 'new-delivery',
    };
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          generation: 'pg2',
          messages: [echo],
        },
      },
    }));
    onAgentEvent?.({
      type: 'parent-rejected',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 0,
      reason: 'unknown or stale session generation: parent',
    });
    await Promise.resolve();
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual([
      echo,
    ]);
    expect(agentSpawn).not.toHaveBeenCalled();
  });

  it('无法恢复的 STALE 回显应变成未发送而非永久送达待确认', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          generation: 'pg1',
          sessionFile: undefined,
          messages: [
            {
              role: 'user' as const,
              content: [{ type: 'text' as const, text: 'unsent' }],
              optimistic: true,
              deliveryId: 'no-history',
            },
          ],
        },
      },
    }));
    onAgentEvent?.({
      type: 'parent-rejected',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 0,
      reason: 'unknown or stale session generation: parent',
    });
    await Promise.resolve();
    expect(agentSpawn).not.toHaveBeenCalled();
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual([
      expect.objectContaining({ deliveryId: 'no-history', deliveryRejected: true }),
    ]);
  });

  it('partialize never persists started and resets stale running status to idle', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'running' as const,
          sessionFile: '/tmp/parent.jsonl',
        },
        orphan: {
          ...state.conversations.parent,
          id: 'orphan',
          started: true,
          status: 'running' as const,
          sessionFile: undefined,
        },
      },
    }));
    const partialize = sessionsModule.useSessionsStore.persist.getOptions().partialize;
    const persisted = partialize?.(sessionsModule.useSessionsStore.getState()) as {
      conversations: Record<
        string,
        { started: boolean; status: string; error?: string; sessionFile?: string }
      >;
    };
    // started 是运行态，永不落盘；有 sessionFile 的降为 idle 等回放，
    // 无 sessionFile 的无从回放，直接落终态带错误文案。
    expect(persisted.conversations.parent).toMatchObject({ started: false, status: 'idle' });
    expect(persisted.conversations.orphan).toMatchObject({
      started: false,
      status: 'failed',
      error: 'Session ended — history not restored',
    });
  });

  it('creates and selects a fresh placeholder for every reservation without adding the task to parent messages', () => {
    onAgentEvent?.(reserve(1));
    onAgentEvent?.(reserve(2));
    const state = sessionsModule.useSessionsStore.getState();
    expect(state.conversations.parent.coworkerIds).toEqual([
      'parent::cw-child-1',
      'parent::cw-child-2',
    ]);
    expect(state.activeId).toBe('parent');
    expect(state.conversations.parent.activeTabId).toBeUndefined();
    expect(state.conversations['parent::cw-child-1']).toMatchObject({
      spawning: true,
      child: { agentTypeKey: 'builtin:scout', agentInstanceName: 'Scout · a1' },
    });
    expect(state.conversations.parent.messages).toEqual([]);
  });

  it('本窗口手动派发才聚焦新 child；正在看别的会话或别的 child 时不抢', async () => {
    let requestId = '';
    dispatch.mockImplementation(async (request: { requestId: string }) => {
      requestId = request.requestId;
      return {
        accepted: true,
        requestId,
        dispatchId: '123e4567-e89b-42d3-a456-426614174021',
        child: childIdentity(1),
      };
    });
    const accepted = await sessionsModule.useSessionsStore
      .getState()
      .dispatchAgent(
        'builtin:scout',
        { text: 'inspect the project', images: [], fileMentions: [] },
        { providerId: 'parent-provider', modelId: 'parent-model' }
      );
    expect(accepted.accepted).toBe(true);
    const first = reserve(1);
    if (first.type !== 'child-reserved') throw new Error('expected reservation');
    onAgentEvent?.({ ...first, requestId });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.activeTabId).toBe(
      'parent::cw-child-1'
    );

    sessionsModule.useSessionsStore.setState((state) => ({
      activeId: 'other',
      conversations: {
        ...state.conversations,
        other: {
          ...state.conversations.parent,
          id: 'other',
          parentId: undefined,
          activeTabId: undefined,
        },
        parent: { ...state.conversations.parent, activeTabId: 'parent::cw-child-1' },
      },
    }));
    dispatch.mockImplementation(async (request: { requestId: string }) => {
      requestId = request.requestId;
      return {
        accepted: true,
        requestId,
        dispatchId: '123e4567-e89b-42d3-a456-426614174022',
        child: childIdentity(2),
      };
    });
    sessionsModule.useSessionsStore.setState({ activeId: 'parent' });
    await sessionsModule.useSessionsStore
      .getState()
      .dispatchAgent(
        'builtin:scout',
        { text: 'second', images: [], fileMentions: [] },
        { providerId: 'parent-provider', modelId: 'parent-model' }
      );
    sessionsModule.useSessionsStore.setState({ activeId: 'other' });
    const second = reserve(2);
    if (second.type !== 'child-reserved') throw new Error('expected reservation');
    onAgentEvent?.({ ...second, requestId });
    expect(sessionsModule.useSessionsStore.getState().activeId).toBe('other');
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.activeTabId).toBe(
      'parent::cw-child-1'
    );
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.coworkerIds).toContain(
      'parent::cw-child-2'
    );
  });

  it('后到的旧 select 不再写回 fork 来源', async () => {
    const original = selectConversation.getMockImplementation();
    let releaseOld: () => void = () => {};
    sourceProjection = {
      ...sourceProjection,
      conversations: [
        ...sourceProjection.conversations,
        {
          conversationId: 'old',
          projectId: 'project',
          kind: 'root' as const,
          lifecycle: 'ready' as const,
          version: 1,
        },
      ],
    };
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        old: { ...state.conversations.parent, id: 'old' },
      },
    }));
    selectConversation.mockImplementation(async (request: { conversationId: string }) => {
      if (request.conversationId === 'old') {
        return new Promise((resolve) => {
          releaseOld = () =>
            resolve({
              accepted: true,
              value: {
                conversationId: 'old',
                projectId: 'project',
                kind: 'root',
                lifecycle: 'ready',
                version: 1,
                forkedFrom: { conversationId: 'origin-conversation', entryId: 'entry-1' },
              },
            });
        });
      }
      return {
        accepted: true as const,
        value: sourceProjection.conversations.find(
          (conversation) => conversation.conversationId === request.conversationId
        )!,
      };
    });
    try {
      sessionsModule.useSessionsStore.getState().selectConversation('old');
      sessionsModule.useSessionsStore.getState().selectConversation('parent');
      await vi.waitFor(() =>
        expect(selectConversation).toHaveBeenCalledWith(
          expect.objectContaining({ conversationId: 'parent', selectionEpoch: expect.any(Number) })
        )
      );
      releaseOld();
      await Promise.resolve();
      expect(
        sessionsModule.useSessionsStore.getState().conversations.old.forkedFromConversationId
      ).toBeUndefined();
    } finally {
      if (original) selectConversation.mockImplementation(original);
    }
  });

  it('keeps child task, ASK, receipt history, and stale generation handling in the child TAB', () => {
    onAgentEvent?.(reserve(1));
    const child = childIdentity(1);
    onAgentEvent?.({
      type: 'child-ready',
      identity: child,
      seq: 2,
      sessionFile: '/tmp/child.jsonl',
    });
    onAgentEvent?.({
      type: 'message-upsert',
      identity: child,
      seq: 3,
      index: 0,
      message: { role: 'user', content: [{ type: 'text', text: 'child task' }], timestamp: 10 },
    });
    onAgentEvent?.({
      type: 'ask-request',
      identity: child,
      seq: 4,
      ask: { requestId: 'ask-1', question: 'Continue?' },
    });
    onAgentEvent?.({
      type: 'session-custom-entry',
      identity: child,
      seq: 5,
      entry: {
        kind: 'capability-receipt',
        receipt: {
          receiptId: '123e4567-e89b-42d3-a456-426614174050',
          operationId: '123e4567-e89b-42d3-a456-426614174051',
          child,
          turnId: 'turn-1',
          requestId: '123e4567-e89b-42d3-a456-426614174052',
          capabilityId: 'appearance.theme',
          risk: 'reversible',
          subject: { kind: 'setting', id: 'theme', label: 'Theme' },
          outcome: 'succeeded',
          summary: 'Theme changed to dark',
          changes: [{ field: 'theme', previous: 'light', value: 'dark' }],
          occurredAt: 20,
          sequence: 1,
        },
      },
    });
    onAgentEvent?.({
      type: 'message-upsert',
      identity: { ...child, generation: 'stale-generation' },
      seq: 99,
      index: 0,
      message: { role: 'user', content: [{ type: 'text', text: 'stale task' }] },
    });
    const state = sessionsModule.useSessionsStore.getState();
    const projected = state.conversations[child.sessionId];
    expect(projected).toMatchObject({
      started: true,
      spawning: false,
      sessionFile: '/tmp/child.jsonl',
    });
    expect(projected.messages[0].content).toEqual([{ type: 'text', text: 'child task' }]);
    expect(projected.pendingAsks).toEqual([{ requestId: 'ask-1', question: 'Continue?' }]);
    expect(projected.customEntries).toHaveLength(1);
    expect(state.conversations.parent.messages).toEqual([]);
  });

  it('切换协作者模型只改当前 child，在 worker 确认后生效并保存', async () => {
    onAgentEvent?.(reserve(1));
    const child = childIdentity(1);
    const previous = { providerId: 'child-provider', modelId: 'child-model' };
    const selected = { providerId: 'other-provider', modelId: 'other-model' };
    onAgentEvent?.({
      type: 'child-ready',
      identity: child,
      seq: 2,
      sessionFile: '/tmp/child.jsonl',
      model: previous,
    });
    const store = sessionsModule.useSessionsStore;
    const parent = store.getState().conversations.parent;
    const defaultModel = settingsModule.useSettingsStore.getState().defaultModel;
    const readChild = () => store.getState().conversations[child.sessionId];

    agentSetModel.mockClear();
    await store.getState().setCoworkerModel(child.sessionId, selected.providerId, selected.modelId);
    expect(agentSetModel).toHaveBeenCalledExactlyOnceWith(
      child.sessionId,
      selected.providerId,
      selected.modelId,
      child.generation
    );
    expect(readChild()).toMatchObject({ lastModelId: previous.modelId, modelSwitchPending: true });

    onAgentEvent?.({
      type: 'model-changed',
      identity: { ...child, generation: 'stale' },
      seq: 50,
      model: selected,
    });
    expect(readChild().lastModelId).toBe(previous.modelId);

    expect(
      await store
        .getState()
        .send('blocked', { ...selected, cwd: '/workspace' }, undefined, child.sessionId)
    ).toBe('coworker model change in progress');
    expect(readChild().messages).toEqual([]);

    onAgentEvent?.({ type: 'model-changed', identity: child, seq: 3, model: selected });
    expect(readChild()).toMatchObject({
      lastProviderId: selected.providerId,
      lastModelId: selected.modelId,
      coworkerModelOverride: selected,
    });
    expect(readChild().modelSwitchPending).toBeFalsy();
    const saved = cachedPartializeSessions(store.getState()).conversations[child.sessionId];
    expect(saved).toMatchObject({ coworkerModelOverride: selected });
    expect(saved.modelSwitchPending).toBeUndefined();
    expect(store.getState().conversations.parent).toBe(parent);
    expect(settingsModule.useSettingsStore.getState().defaultModel).toBe(defaultModel);
    expect(updateConversationSelection).not.toHaveBeenCalled();

    onAgentEvent?.({ type: 'status', identity: child, seq: 4, status: 'running' });
    await store.getState().setCoworkerModel(child.sessionId, previous.providerId, previous.modelId);
    expect(agentSetModel).toHaveBeenCalledTimes(1);
  });

  it('dispatches through Main binding only and waits for child-reserved before creating a TAB', async () => {
    dispatch.mockResolvedValue({
      accepted: true,
      requestId: '123e4567-e89b-42d3-a456-426614174020',
      dispatchId: '123e4567-e89b-42d3-a456-426614174021',
      child: childIdentity(1),
    });
    const result = await sessionsModule.useSessionsStore.getState().dispatchAgent(
      'builtin:scout',
      {
        text: 'inspect the project',
        images: [],
        fileMentions: [],
      },
      { providerId: 'parent-provider', modelId: 'parent-model' }
    );
    expect(result.accepted).toBe(true);
    expect(registerModelSelection).toHaveBeenCalledWith({
      parentBindingId: 'parent-binding-1',
      selection: { providerId: 'parent-provider', modelId: 'parent-model' },
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        selectionBindingId: 'selection-binding-1',
        typeKey: 'builtin:scout',
        task: { text: 'inspect the project', images: [], fileMentions: [] },
      })
    );
    expect(dispatch.mock.calls[0]?.[0]).not.toHaveProperty('selectedModel');
    expect(
      sessionsModule.useSessionsStore.getState().conversations.parent.coworkerIds
    ).toBeUndefined();
    expect(agentPrompt).not.toHaveBeenCalled();
  });

  it('persists the draft model before dispatching an Agent from a new conversation', async () => {
    dispatch.mockResolvedValue({
      accepted: true,
      requestId: '123e4567-e89b-42d3-a456-426614174080',
      dispatchId: '123e4567-e89b-42d3-a456-426614174081',
      child: childIdentity(1),
    });
    const task = { text: 'inspect from a new chat', images: [], fileMentions: [] };
    const result = await sessionsModule.useSessionsStore
      .getState()
      .dispatchAgent('builtin:scout', task, {
        providerId: 'project-provider',
        modelId: 'project-model',
      });
    expect(result.accepted).toBe(true);
    expect(updateConversationSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'parent',
        selection: { providerId: 'project-provider', modelId: 'project-model' },
      })
    );
    expect(registerModelSelection).toHaveBeenCalledWith({
      parentBindingId: 'parent-binding-1',
      selection: { providerId: 'project-provider', modelId: 'project-model' },
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      lastProviderId: 'project-provider',
      lastModelId: 'project-model',
    });
  });

  it('keeps the settings provider id after parent-ready exposes a different runtime provider', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          lastProviderId: 'settings-provider-entry',
          lastModelId: 'logical-model',
        },
      },
    }));
    onAgentEvent?.({
      type: 'parent-ready',
      identity: {
        sessionId: 'parent',
        generation: '33333333-3333-4333-8333-333333333333',
      },
      seq: 1,
      sessionFile: '/tmp/parent.jsonl',
      model: { providerId: 'anthropic#oauth-account', modelId: 'logical-model' },
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      lastProviderId: 'settings-provider-entry',
      lastModelId: 'logical-model',
    });

    dispatch.mockResolvedValue({
      accepted: true,
      requestId: '123e4567-e89b-42d3-a456-426614174070',
      dispatchId: '123e4567-e89b-42d3-a456-426614174071',
      child: childIdentity(1),
    });
    const task = { text: 'use the selected settings entry', images: [], fileMentions: [] };
    const result = await sessionsModule.useSessionsStore
      .getState()
      .dispatchAgent('builtin:scout', task, {
        providerId: 'settings-provider-entry',
        modelId: 'logical-model',
      });

    expect(result.accepted).toBe(true);
    expect(registerModelSelection).toHaveBeenLastCalledWith({
      parentBindingId: 'parent-binding-1',
      selection: { providerId: 'settings-provider-entry', modelId: 'logical-model' },
    });
    expect(dispatch).toHaveBeenLastCalledWith({
      requestId: expect.any(String),
      selectionBindingId: 'selection-binding-1',
      typeKey: 'builtin:scout',
      task,
    });
  });

  it('rejects a forged persisted conversation that Main source authority does not project', async () => {
    sourceProjection = { ...sourceProjection, conversations: [] };
    bindSource.mockClear();
    const result = await sessionsModule.useSessionsStore
      .getState()
      .dispatchAgent(
        'builtin:scout',
        { text: 'must not run', images: [], fileMentions: [] },
        { providerId: 'parent-provider', modelId: 'parent-model' }
      );
    expect(result).toMatchObject({ accepted: false, code: 'invalid-binding' });
    expect(bindSource).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('buffers the independent Main stream and rejects cross-child, stale generation, and post-terminal events', () => {
    const childA = childIdentity(1);
    const childB = childIdentity(2);
    const dispatchId = '123e4567-e89b-42d3-a456-426614174060';
    onDispatchEvent?.({
      dispatchId,
      child: childA,
      mainSeq: 1,
      phase: 'running',
    });
    onAgentEvent?.(reserve(1));
    onAgentEvent?.(reserve(2));
    onDispatchEvent?.({
      dispatchId,
      child: childA,
      mainSeq: 2,
      phase: 'terminal',
      terminal: 'failed',
      receiptSummary: 'Capability failed',
    });
    onDispatchEvent?.({
      dispatchId,
      child: childA,
      mainSeq: 3,
      phase: 'running',
    });
    onDispatchEvent?.({
      dispatchId,
      child: { ...childA, generation: 'stale-generation' },
      mainSeq: 4,
      phase: 'terminal',
      terminal: 'completed',
    });
    const state = sessionsModule.useSessionsStore.getState();
    expect(state.conversations[childA.sessionId]).toMatchObject({
      status: 'failed',
      error: 'Capability failed',
      dispatchMainEvents: {
        [dispatchId]: { mainSeq: 2, phase: 'terminal', terminal: 'failed' },
      },
    });
    expect(state.conversations[childB.sessionId].dispatchMainEvents).toEqual({});
  });

  it('binds dangerous ASK and OAuth host to the exact child generation', async () => {
    onAgentEvent?.(reserve(1));
    const child = childIdentity(1);
    const request: CapabilityAskRequest = {
      child,
      turnId: 'turn-1',
      requestId: '123e4567-e89b-42d3-a456-426614174030',
      capabilityId: 'providers.oauth.login',
      summary: 'Open browser authorization for Anthropic',
      host: {
        kind: 'oauth-login',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
      },
    };
    onCapabilityAsk?.({ ...request, child: { ...child, generation: 'stale-generation' } });
    expect(
      sessionsModule.useSessionsStore.getState().conversations[child.sessionId]
        .pendingCapabilityAsks
    ).toBeUndefined();

    onCapabilityAsk?.(request);
    expect(
      sessionsModule.useSessionsStore.getState().conversations[child.sessionId]
        .pendingCapabilityAsks
    ).toEqual([request]);
    await sessionsModule.useSessionsStore
      .getState()
      .respondCapabilityAsk(child.sessionId, request.requestId, 'allow');
    expect(
      sessionsModule.useSessionsStore.getState().conversations[child.sessionId].activeOauthAsk
    ).toEqual(request);
  });

  it('persists child metadata only, then restores child history and a new generation from snapshot', () => {
    onAgentEvent?.(reserve(1));
    const child = childIdentity(1);
    const before = sessionsModule.useSessionsStore.getState().conversations[child.sessionId];
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        [child.sessionId]: {
          ...before,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'ephemeral' }] }],
          customEntries: [
            {
              kind: 'agent-dispatch',
              child: {
                sessionId: child.sessionId,
                generation: child.generation,
                instanceId: child.instanceId,
                instanceName: child.instanceName,
                typeKey: child.typeKey,
              },
              at: 1,
            },
          ],
        },
      },
    }));
    const partialize = sessionsModule.useSessionsStore.persist.getOptions().partialize;
    const persisted = partialize?.(sessionsModule.useSessionsStore.getState()) as {
      conversations: Record<
        string,
        {
          child?: { agentTypeKey: string };
          generation?: string;
          messages: unknown[];
          customEntries: unknown[];
        }
      >;
    };
    expect(persisted.conversations[child.sessionId]).toMatchObject({
      child: { agentTypeKey: 'builtin:scout' },
      generation: undefined,
      messages: [],
      customEntries: [],
    });

    const restored = childIdentity(1, 'child-g2');
    onAgentEvent?.({
      type: 'snapshot',
      partial: true,
      sessions: [
        {
          identity: restored,
          status: 'idle',
          messages: [{ role: 'assistant', content: [{ type: 'text', text: 'restored history' }] }],
          commands: [],
          child: {
            parentId: 'parent',
            childGeneration: restored.generation,
            agentTypeKey: restored.typeKey,
            agentInstanceId: restored.instanceId,
            agentInstanceName: restored.instanceName,
            dispatchOrigin: 'typed-mention',
          },
          customEntries: [
            {
              kind: 'agent-completed',
              child: {
                sessionId: restored.sessionId,
                generation: restored.generation,
                instanceId: restored.instanceId,
                instanceName: restored.instanceName,
                typeKey: restored.typeKey,
              },
              receiptSummary: 'Restored safe summary',
              at: 20,
            },
          ],
        },
      ],
    });
    const conversation =
      sessionsModule.useSessionsStore.getState().conversations[restored.sessionId];
    expect(conversation).toMatchObject({
      generation: 'child-g2',
      child: { childGeneration: 'child-g2', agentTypeKey: 'builtin:scout' },
    });
    expect(conversation.messages[0].content).toEqual([{ type: 'text', text: 'restored history' }]);
    expect(conversation.customEntries).toHaveLength(1);
  });

  it('独立设计窗口可保热并补齐后台根会话，不选中它也不启动 worker', async () => {
    const store = sessionsModule.useSessionsStore;
    const id = 'design-window-root';
    const conversation = {
      ...store.getState().conversations.parent,
      id,
      started: false,
      sessionFile: '/managed/design.jsonl',
    };
    store.setState((state) => ({ conversations: { ...state.conversations, [id]: conversation } }));
    const text = { role: 'assistant', content: [{ type: 'text' as const, text: '上次的设计' }] };
    readParentHistoryTail.mockResolvedValueOnce({ ok: true, messages: [text], baseIndex: 0 });
    const release = store.getState().acquireObservation(id, { root: true });
    try {
      expect(readParentHistoryTail).toHaveBeenCalledWith(id);
      await vi.waitFor(() => expect(store.getState().conversations[id].messages).toEqual([text]));
      expect(store.getState().activeId).toBe('parent');
      expect(agentSpawn).not.toHaveBeenCalled();
    } finally {
      release();
      release();
    }
  });

  describe('子代理只读观察', () => {
    function seedObserved(started = true) {
      const identity = childIdentity(1);
      onAgentEvent?.(reserve(1));
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          [identity.sessionId]: {
            ...state.conversations[identity.sessionId],
            started,
            spawning: false,
            status: started ? 'running' : 'idle',
            sessionFile: '/managed/child.jsonl',
            child: {
              ...state.conversations[identity.sessionId].child!,
              mode: 'task',
              dispatchOrigin: 'agent-tool',
            },
          },
        },
      }));
      return identity;
    }

    it('typed task 回收只移除活成员，保留可读历史且发送前拒绝', async () => {
      const identity = seedObserved();
      onAgentEvent?.({
        type: 'coworker-update',
        identity: identity.parent,
        seq: 2,
        coworker: {
          id: identity.sessionId,
          name: identity.instanceName,
          status: 'dismissed',
          createdAt: 0,
        },
      });
      const store = sessionsModule.useSessionsStore;
      expect(store.getState().conversations[identity.sessionId]).toMatchObject({
        ended: true,
        started: false,
        spawning: false,
        historyOnly: true,
        sessionFile: '/managed/child.jsonl',
      });
      expect(store.getState().conversations.parent.coworkerIds).not.toContain(identity.sessionId);
      const before = store.getState().conversations[identity.sessionId].messages;
      expect(
        await store
          .getState()
          .send(
            '不应发送',
            { providerId: 'p', modelId: 'm', cwd: '/workspace' },
            undefined,
            identity.sessionId
          )
      ).toContain('read-only');
      expect(store.getState().conversations[identity.sessionId].messages).toBe(before);
    });

    it('观察保热但不切主会话，多个观察释放最后一个前仍接收正文', async () => {
      const identity = seedObserved();
      const store = sessionsModule.useSessionsStore;
      reloadConversation.mockResolvedValue({ ok: false, error: 'not available' });
      expect(typeof store.getState().acquireObservation).toBe('function');
      const releaseA = store.getState().acquireObservation(identity.sessionId);
      const releaseB = store.getState().acquireObservation(identity.sessionId);
      await Promise.resolve();
      expect(store.getState().activeId).toBe('parent');
      expect(store.getState().conversations.parent.activeTabId).toBeUndefined();
      expect(reloadConversation).toHaveBeenCalledWith(identity.sessionId);
      releaseA();
      releaseA();
      const aborts = agentAbort.mock.calls.length;
      const releases = agentRelease.mock.calls.length;
      try {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + MESSAGE_CACHE_TTL_MS + 1);
        onAgentEvent?.({
          type: 'message-upsert',
          identity,
          seq: 2,
          index: 0,
          message: { role: 'assistant', content: [{ type: 'text', text: '仍在直播' }] },
        });
        expect(store.getState().conversations[identity.sessionId].messages[0]?.content).toEqual([
          { type: 'text', text: '仍在直播' },
        ]);
      } finally {
        releaseB();
        vi.useRealTimers();
      }
      expect(agentAbort.mock.calls.length).toBe(aborts);
      expect(agentRelease.mock.calls.length).toBe(releases);
    });

    it('热切换不反复枚举会话表，旁路和观察保热，释放最后一个观察后可驱逐', async () => {
      const { sessionId } = seedObserved();
      const store = sessionsModule.useSessionsStore;
      reloadConversation.mockResolvedValue({ ok: false, error: 'not available' });
      const release = store.getState().acquireObservation(sessionId);
      try {
        await vi.waitFor(() =>
          expect(store.getState().conversations[sessionId].reloading).toBeFalsy()
        );
        vi.useFakeTimers({ toFake: ['Date'] });
        const current = store.getState().conversations;
        const body = [
          { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'hot' }] },
        ];
        const parent = { ...current.parent, messages: body, activeTabId: undefined };
        let scans = 0;
        const conversations = new Proxy(
          {
            parent,
            other: { ...parent, id: 'other' },
            btw: { ...parent, id: 'btw', btwParentId: 'parent' },
            [sessionId]: { ...current[sessionId], messages: body },
          },
          {
            ownKeys(target) {
              scans++;
              return Reflect.ownKeys(target);
            },
          }
        );
        store.setState({ conversations, activeId: sessionId });
        store.setState({ activeId: 'btw' });
        store.setState({ activeId: 'parent' });
        // 只统计切换订阅中的 sweep 和定时器重排，不计 setState 返回前的持久化。
        let switchScans = 0;
        const unsubscribe = store.subscribe(() => {
          switchScans = scans;
        });
        try {
          scans = 0;
          store.setState({ activeId: 'other' });
          expect(switchScans).toBe(0);
        } finally {
          unsubscribe();
        }
        vi.setSystemTime(Date.now() + MESSAGE_CACHE_TTL_MS + 1);
        store.setState({ activeId: 'parent' });
        expect(store.getState().conversations[sessionId].messages).toBe(body);
        expect(store.getState().conversations.btw.messages).toBe(body);
        release();
        vi.setSystemTime(Date.now() + MESSAGE_CACHE_TTL_MS + 1);
        store.setState({ activeId: 'other' });
        expect(store.getState().conversations[sessionId].messages).toEqual([]);
        expect(store.getState().conversations[sessionId].fileMutationRev).toBe(
          (current[sessionId].fileMutationRev ?? 0) + 1
        );
        expect(store.getState().conversations.btw.messages).toBe(body);
      } finally {
        release();
        vi.useRealTimers();
      }
    });

    it('已结束普通 child 从尾窗回放，分页仍走 child 安全入口', async () => {
      const identity = seedObserved(false);
      const store = sessionsModule.useSessionsStore;
      readChildHistory.mockResolvedValueOnce({
        ok: true,
        source: 'tail',
        baseIndex: 1,
        messages: [{ role: 'assistant', content: [{ type: 'text', text: '结果' }] }],
      });
      expect(typeof store.getState().acquireObservation).toBe('function');
      const release = store.getState().acquireObservation(identity.sessionId);
      try {
        await vi.waitFor(() =>
          expect(store.getState().conversations[identity.sessionId].messages).toHaveLength(1)
        );
        expect(store.getState().conversations[identity.sessionId].historyBaseIndex).toBe(1);
        readChildHistory.mockResolvedValueOnce({
          ok: true,
          source: 'tail',
          baseIndex: 0,
          messages: [{ role: 'user', content: [{ type: 'text', text: '任务' }] }],
        });
        await store.getState().loadOlderHistory(identity.sessionId);
        expect(readChildHistory).toHaveBeenLastCalledWith(identity.sessionId, 1);
        expect(
          store.getState().conversations[identity.sessionId].messages.map((m) => m.role)
        ).toEqual(['user', 'assistant']);
      } finally {
        release();
      }
    });

    it('冷读在途 child 已换代时丢弃旧历史', async () => {
      const identity = seedObserved(false);
      const store = sessionsModule.useSessionsStore;
      let finish!: (result: ChildHistoryResult) => void;
      readChildHistory.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      const release = store.getState().acquireObservation(identity.sessionId);
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          [identity.sessionId]: {
            ...state.conversations[identity.sessionId],
            generation: 'new-generation',
            started: true,
            messages: [{ role: 'assistant', content: [{ type: 'text', text: '新代' }] }],
          },
        },
      }));
      finish({
        ok: true,
        source: 'history',
        projection: {
          records: [{ type: 'safe-assistant-text', text: '旧代', at: 1 }],
          partial: false,
        },
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(store.getState().conversations[identity.sessionId].messages[0].content).toEqual([
        { type: 'text', text: '新代' },
      ]);
      expect(store.getState().conversations[identity.sessionId].historyOnly).not.toBe(true);
      release();
    });

    it('历史读取失败收口加载并保留原因', async () => {
      const identity = seedObserved(false);
      const store = sessionsModule.useSessionsStore;
      readChildHistory.mockResolvedValueOnce({
        ok: false,
        code: 'not-found',
        error: 'History file is missing.',
      });
      const release = store.getState().acquireObservation(identity.sessionId);
      await vi.waitFor(() =>
        expect(store.getState().conversations[identity.sessionId].historyError).toBe(
          'History file is missing.'
        )
      );
      expect(store.getState().conversations[identity.sessionId].historyLoading).not.toBe(true);
      release();
    });

    it('手动重读失败保留正文并展示历史错误，再成功时清除', async () => {
      const identity = seedObserved(false);
      const store = sessionsModule.useSessionsStore;
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          [identity.sessionId]: {
            ...state.conversations[identity.sessionId],
            messages: [{ role: 'assistant', content: [{ type: 'text', text: '已有正文' }] }],
          },
        },
      }));
      reloadConversation.mockResolvedValueOnce({ ok: false, error: '无法读盘' });
      await store.getState().reloadConversation(identity.sessionId);
      expect(store.getState().conversations[identity.sessionId].historyError).toBe('无法读盘');
      expect(store.getState().conversations[identity.sessionId].messages[0].content).toEqual([
        { type: 'text', text: '已有正文' },
      ]);
      reloadConversation.mockResolvedValueOnce({
        ok: true,
        source: 'tail',
        messages: [],
        baseIndex: 0,
      });
      await store.getState().reloadConversation(identity.sessionId);
      expect(store.getState().conversations[identity.sessionId].historyError).toBeUndefined();
    });

    it('新代 child 恢复时清除上次只读历史标志', () => {
      const identity = seedObserved(false);
      const store = sessionsModule.useSessionsStore;
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          [identity.sessionId]: {
            ...state.conversations[identity.sessionId],
            historyOnly: true,
            ended: true,
          },
        },
      }));
      onAgentEvent?.({
        type: 'snapshot',
        partial: true,
        sessions: [
          {
            identity: { ...identity, generation: 'new' },
            status: 'idle',
            messages: [],
            commands: [],
            child: {
              ...store.getState().conversations[identity.sessionId].child!,
              childGeneration: 'new',
            },
          },
        ],
      });
      expect(store.getState().conversations[identity.sessionId].historyOnly).not.toBe(true);
    });

    it('Main 最终验收失败摘要随历史保留，过期 child 代际不能写入', () => {
      const identity = seedObserved();
      const store = sessionsModule.useSessionsStore;
      const run = {
        runId: 'validated-run',
        status: 'failed' as const,
        startedAt: 40,
        finishedAt: 100,
        error: '验收命令失败',
      };
      onAgentEvent?.({ type: 'subagent-run-settled', identity, run });
      expect(store.getState().conversations[identity.sessionId].lastSubagentRun).toEqual(run);
      const partialize = store.persist.getOptions().partialize!;
      expect(
        (partialize(store.getState()) as { conversations: Record<string, unknown> }).conversations[
          identity.sessionId
        ]
      ).toMatchObject({ lastSubagentRun: run });
      onAgentEvent?.({
        type: 'subagent-run-settled',
        identity: { ...identity, generation: 'stale' },
        run: { ...run, runId: 'old-run', finishedAt: 999 },
      });
      expect(store.getState().conversations[identity.sessionId].lastSubagentRun).toEqual(run);
    });

    it('首次观察补快照期间 task 回收后自动转读冷历史，不停在空窗', async () => {
      const identity = seedObserved();
      const store = sessionsModule.useSessionsStore;
      let finish!: (result: ConversationReloadResult) => void;
      reloadConversation.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      reloadConversation.mockResolvedValueOnce({
        ok: true,
        source: 'tail',
        baseIndex: 0,
        messages: [{ role: 'assistant', content: [{ type: 'text', text: '完整冷历史' }] }],
      });
      const release = store.getState().acquireObservation(identity.sessionId);
      try {
        onAgentEvent?.({
          type: 'coworker-update',
          identity: identity.parent,
          seq: 2,
          coworker: {
            id: identity.sessionId,
            name: identity.instanceName,
            status: 'dismissed',
            createdAt: 0,
          },
        });
        finish({
          ok: true,
          source: 'live',
          seq: 1,
          snapshot: { identity, status: 'running', messages: [], commands: [] },
        });
        await vi.waitFor(() =>
          expect(store.getState().conversations[identity.sessionId].messages[0]?.content).toEqual([
            { type: 'text', text: '完整冷历史' },
          ])
        );
        expect(store.getState().conversations[identity.sessionId].started).toBe(false);
        expect(store.getState().conversations[identity.sessionId].ended).toBe(true);
      } finally {
        release();
      }
    });

    it('冷读在途仅收到 child-ended 水位推进时仍落地历史', async () => {
      const identity = seedObserved(false);
      const store = sessionsModule.useSessionsStore;
      let finish!: (value: ChildHistoryResult) => void;
      readChildHistory.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      const release = store.getState().acquireObservation(identity.sessionId);
      try {
        onAgentEvent?.({ type: 'child-ended', identity, seq: 2, reason: 'dismissed' });
        finish({
          ok: true,
          source: 'tail',
          baseIndex: 0,
          messages: [{ role: 'assistant', content: [{ type: 'text', text: '已结束的完整记录' }] }],
        });
        await vi.waitFor(() =>
          expect(store.getState().conversations[identity.sessionId].messages).toHaveLength(1)
        );
        expect(store.getState().conversations[identity.sessionId].ended).toBe(true);
      } finally {
        release();
      }
    });

    it('删除父会话同时清理不再在活成员集合内的历史 child', async () => {
      const identity = seedObserved(false);
      const store = sessionsModule.useSessionsStore;
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, coworkerIds: [] },
          [identity.sessionId]: { ...state.conversations[identity.sessionId], ended: true },
        },
      }));
      store.getState().removeConversation('parent');
      expect(store.getState().conversations[identity.sessionId]).toBeUndefined();
    });
  });

  describe('协作者标签关闭与恢复', () => {
    function seedTabs() {
      onAgentEvent?.(reserve(1));
      const id = childIdentity(1).sessionId;
      const store = sessionsModule.useSessionsStore;
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, activeTabId: id },
          [id]: {
            ...state.conversations[id],
            spawning: false,
            started: true,
            status: 'running',
            child: { ...state.conversations[id].child!, mode: 'coworker' },
          },
        },
      }));
      return { store, id };
    }

    it('关闭选中标签只回到父会话，不停止、不解雇、不删实例或正文', () => {
      const { store, id } = seedTabs();
      const before = store.getState().conversations[id];
      const dismissed = dismissCoworker.mock.calls.length;
      const aborted = agentAbort.mock.calls.length;
      expect(typeof store.getState().closeCoworkerTab).toBe('function');
      store.getState().closeCoworkerTab('parent', id);
      expect(store.getState().conversations.parent.activeTabId).toBeUndefined();
      expect(store.getState().conversations.parent.hiddenCoworkerIds).toContain(id);
      expect(store.getState().conversations.parent.coworkerIds).toContain(id);
      expect(store.getState().conversations[id]).toBe(before);
      expect(dismissCoworker.mock.calls.length).toBe(dismissed);
      expect(agentAbort.mock.calls.length).toBe(aborted);
    });

    it('从目录重新打开同一 coworker，只恢复标签且不重新雇佣', () => {
      const { store, id } = seedTabs();
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            hiddenCoworkerIds: [id],
            activeTabId: undefined,
          },
        },
      }));
      store.getState().selectTab('parent', id);
      expect(store.getState().conversations.parent.activeTabId).toBe(id);
      expect(store.getState().conversations.parent.hiddenCoworkerIds ?? []).not.toContain(id);
    });

    it('task 和跨父目标不能通过标签选择进入可交互会话', () => {
      const { store, id } = seedTabs();
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, activeTabId: undefined },
          [id]: {
            ...state.conversations[id],
            child: { ...state.conversations[id].child!, mode: 'task' },
          },
          other: { ...state.conversations.parent, id: 'other', activeTabId: undefined },
        },
      }));
      store.getState().selectTab('parent', id);
      expect(store.getState().conversations.parent.activeTabId).toBeUndefined();
      store.getState().selectTab('other', id);
      expect(store.getState().conversations.other.activeTabId).toBeUndefined();
    });

    it('旧选中项或通知指向 task 时回到父对话，不留下无标签的交互视图', () => {
      const { store, id } = seedTabs();
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          [id]: {
            ...state.conversations[id],
            child: { ...state.conversations[id].child!, mode: 'task' },
          },
        },
      }));
      store.getState().selectTab('parent', id);
      expect(store.getState().conversations.parent.activeTabId).toBeUndefined();
      expect(store.getState().conversations[id].started).toBe(true);
    });
  });

  describe('已结束 child 的只读回放', () => {
    const receipt = { receiptId: 'r1', summary: 'theme: system → dark' } as never;

    function endedChild() {
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          ended: {
            ...state.conversations.parent,
            id: 'ended',
            parentId: 'parent',
            started: false,
            messages: [],
            customEntries: [],
            historyOnly: undefined,
            historyLoadAttempted: undefined,
          },
        },
      }));
    }

    it('切到已结束 child 时拉取历史并标记只读', async () => {
      endedChild();
      readChildHistory.mockResolvedValueOnce({
        ok: true,
        projection: {
          records: [
            { type: 'safe-user-text', text: '把主题改成暗色', at: 1 },
            { type: 'capability-receipt', receipt, at: 2 },
            { type: 'safe-assistant-text', text: '已完成', at: 3 },
          ],
          partial: false,
        },
      } as never);

      sessionsModule.useSessionsStore.getState().selectTab('parent', 'ended');
      await vi.waitFor(() =>
        expect(sessionsModule.useSessionsStore.getState().conversations.ended.historyOnly).toBe(
          true
        )
      );

      const conversation = sessionsModule.useSessionsStore.getState().conversations.ended;
      expect(conversation.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
      expect(conversation.customEntries).toEqual([{ kind: 'capability-receipt', receipt }]);
      expect(readChildHistory).toHaveBeenCalledTimes(1);
    });

    it('只读会话发不出消息，且文案说明实例已结束', async () => {
      endedChild();
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          ended: { ...state.conversations.ended, historyOnly: true },
          parent: { ...state.conversations.parent, activeTabId: 'ended' },
        },
        activeId: 'parent',
      }));

      const before = sessionsModule.useSessionsStore.getState().conversations.ended.messages.length;
      const error = await sessionsModule.useSessionsStore
        .getState()
        .send('再来一次', { providerId: 'p', modelId: 'm', cwd: '/workspace' });

      expect(error).toContain('read-only');
      expect(agentPrompt).not.toHaveBeenCalled();
      // 关键：拦截要发生在乐观回显之前。只断言错误文案会放过“消息已入只读历史”这个 bug。
      expect(sessionsModule.useSessionsStore.getState().conversations.ended.messages).toHaveLength(
        before
      );
    });

    it('失败不重试，活会话不走这条路径', async () => {
      endedChild();
      sessionsModule.useSessionsStore.getState().selectTab('parent', 'ended');
      await vi.waitFor(() => expect(readChildHistory).toHaveBeenCalledTimes(1));
      sessionsModule.useSessionsStore.getState().selectTab('parent', 'ended');
      await Promise.resolve();
      expect(readChildHistory).toHaveBeenCalledTimes(1);

      readChildHistory.mockClear();
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          live: { ...state.conversations.ended, id: 'live', started: true },
        },
      }));
      sessionsModule.useSessionsStore.getState().selectTab('parent', 'live');
      await Promise.resolve();
      expect(readChildHistory).not.toHaveBeenCalled();
    });

    it('冷缓存清掉正文后清掉已尝试标记，再打开会重读', async () => {
      try {
        endedChild();
        readChildHistory.mockResolvedValue({
          ok: true,
          projection: {
            records: [{ type: 'safe-user-text', text: '把主题改成暗色', at: 1 }],
            partial: false,
          },
        } as never);
        sessionsModule.useSessionsStore.getState().selectTab('parent', 'ended');
        await vi.waitFor(() =>
          expect(
            sessionsModule.useSessionsStore.getState().conversations.ended.messages
          ).toHaveLength(1)
        );
        sessionsModule.useSessionsStore.getState().selectTab('parent', undefined);
        const leftAt = Date.now();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(leftAt + MESSAGE_CACHE_TTL_MS + 1);
        sessionsModule.useSessionsStore.setState((state) => ({
          conversations: {
            ...state.conversations,
            other: {
              ...state.conversations.parent,
              id: 'other',
              parentId: undefined,
              activeTabId: undefined,
            },
          },
        }));
        sessionsModule.useSessionsStore.getState().selectConversation('other');
        expect(sessionsModule.useSessionsStore.getState().conversations.ended.messages).toEqual([]);
        expect(
          sessionsModule.useSessionsStore.getState().conversations.ended.historyLoadAttempted
        ).toBeUndefined();
        readChildHistory.mockClear();
        sessionsModule.useSessionsStore.getState().selectTab('parent', 'ended');
        await vi.waitFor(() => expect(readChildHistory).toHaveBeenCalledTimes(1));
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('coworker dismiss 兑底与 ended 标记', () => {
    /** 在父会话下挂一个 coworker 会话（模拟重启后的持久化形状） */
    function seedCoworker(overrides: Record<string, unknown> = {}) {
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            coworkerIds: ['parent::cw-dead'],
            activeTabId: 'parent::cw-dead',
          },
          'parent::cw-dead': {
            ...state.conversations.parent,
            id: 'parent::cw-dead',
            parentId: 'parent',
            coworkerName: 'bob',
            coworkerIds: undefined,
            activeTabId: undefined,
            started: false,
            spawning: false,
            ...overrides,
          },
        },
      }));
    }

    it('死 tab（未 started）dismiss 失败时本地移除：删会话、收缩 coworkerIds、tab 回落', async () => {
      // 重启后 worker/Main 侧无实体，IPC 必然拒绝；不兑底就是永远关不掉的僵尸 tab。
      seedCoworker();
      dismissCoworker.mockResolvedValueOnce({ ok: false, error: 'not-found' });
      await sessionsModule.useSessionsStore
        .getState()
        .dismissCoworkerFromUI('parent', 'parent::cw-dead');
      const state = sessionsModule.useSessionsStore.getState();
      expect(state.conversations['parent::cw-dead']).toBeUndefined();
      expect(state.conversations.parent.coworkerIds).toEqual([]);
      expect(state.conversations.parent.activeTabId).toBeUndefined();
    });

    it('活 coworker（started）dismiss 失败时状态不动（不能静默吞掉活会话的 tab）', async () => {
      seedCoworker({ started: true });
      dismissCoworker.mockResolvedValueOnce({ ok: false, error: 'transient' });
      await sessionsModule.useSessionsStore
        .getState()
        .dismissCoworkerFromUI('parent', 'parent::cw-dead');
      const state = sessionsModule.useSessionsStore.getState();
      expect(state.conversations['parent::cw-dead']).toBeDefined();
      expect(state.conversations.parent.coworkerIds).toEqual(['parent::cw-dead']);
    });

    it('dismiss 成功时本地不动，tab 删除由 coworker-update 回流驱动（单一数据流）', async () => {
      seedCoworker({ started: true });
      dismissCoworker.mockResolvedValueOnce({ ok: true });
      await sessionsModule.useSessionsStore
        .getState()
        .dismissCoworkerFromUI('parent', 'parent::cw-dead');
      const state = sessionsModule.useSessionsStore.getState();
      expect(state.conversations['parent::cw-dead']).toBeDefined();
      expect(state.conversations.parent.coworkerIds).toEqual(['parent::cw-dead']);
    });

    it('coworker-update 复活清除 ended 标记，且 ended 随 partialize 落盘', () => {
      seedCoworker({ ended: true, generation: undefined });
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, generation: 'pg1' },
        },
      }));
      // 落盘验证：ended 必须进 partialize，否则重启后级联恢复无从筛选
      const partialize = sessionsModule.useSessionsStore.persist.getOptions().partialize;
      const persisted = partialize?.(sessionsModule.useSessionsStore.getState()) as {
        conversations: Record<string, { ended?: boolean }>;
      };
      expect(persisted.conversations['parent::cw-dead'].ended).toBe(true);

      onAgentEvent?.({
        type: 'coworker-update',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 1,
        coworker: {
          id: 'parent::cw-dead',
          name: 'bob',
          status: 'idle',
          modelId: 'm',
          sessionFile: '/tmp/coworker.jsonl',
          createdAt: 1,
        },
      });
      const conversation =
        sessionsModule.useSessionsStore.getState().conversations['parent::cw-dead'];
      expect(conversation.started).toBe(true);
      expect(conversation.ended).toBeUndefined();
    });

    it('已预约的 coworker 收到模型后写入 lastModelId，输入栏能显示当前模型', () => {
      onAgentEvent?.(reserve(1));
      const child = childIdentity(1);
      onAgentEvent?.({
        type: 'coworker-update',
        identity: child.parent,
        seq: 2,
        coworker: {
          id: child.sessionId,
          child: {
            parentId: 'parent',
            childGeneration: child.generation,
            agentTypeKey: child.typeKey,
            agentInstanceId: child.instanceId,
            agentInstanceName: child.instanceName,
            dispatchOrigin: 'typed-mention',
          },
          name: child.instanceName,
          agentType: child.typeKey,
          status: 'running',
          modelId: 'claude-opus-5',
          createdAt: 1,
        },
      });
      expect(
        sessionsModule.useSessionsStore.getState().conversations[child.sessionId].lastModelId
      ).toBe('claude-opus-5');
    });

    it('worker 回流的 coworker-update 不带 mode 时保留 Main 预约的 task / coworker 模式', () => {
      const reserved = reserve(1);
      if (reserved.type !== 'child-reserved') throw new Error('expected reservation');
      onAgentEvent?.({ ...reserved, metadata: { ...reserved.metadata, mode: 'task' } });
      const child = childIdentity(1);
      onAgentEvent?.({
        type: 'coworker-update',
        identity: child.parent,
        seq: 2,
        coworker: {
          id: child.sessionId,
          child: { ...reserved.metadata },
          name: child.instanceName,
          agentType: child.typeKey,
          status: 'running',
          createdAt: 1,
        },
      });
      expect(
        sessionsModule.useSessionsStore.getState().conversations[child.sessionId].child?.mode
      ).toBe('task');
    });

    it('预约选模随会话持久化，跨换代与 ready 保留，手动换模后由新选择覆盖', () => {
      const reserved = reserve(1);
      if (reserved.type !== 'child-reserved') throw new Error('expected reservation');
      const child = reserved.identity;
      const picked = { providerId: 'picked-provider', modelId: 'picked-model' };
      const manual = { providerId: 'manual-provider', modelId: 'manual-model' };
      const store = sessionsModule.useSessionsStore;
      const saved = () => cachedPartializeSessions(store.getState()).conversations[child.sessionId];
      onAgentEvent?.({
        ...reserved,
        metadata: { ...reserved.metadata, dispatchOrigin: 'agent-tool', mode: 'coworker' },
        modelOverride: picked,
      });
      expect(store.getState().conversations[child.sessionId].coworkerModelOverride).toEqual(picked);
      expect(saved().coworkerModelOverride).toEqual(picked);

      const resumed = childIdentity(1, '33333333-3333-4333-8333-333333333333');
      for (const [i, identity] of [child, resumed].entries()) {
        onAgentEvent?.({
          type: 'coworker-update',
          identity: child.parent,
          seq: 2 + i,
          coworker: {
            id: child.sessionId,
            child: { ...reserved.metadata, childGeneration: identity.generation },
            name: child.instanceName,
            agentType: child.typeKey,
            status: 'idle',
            createdAt: 1,
          },
        });
        onAgentEvent?.({
          type: 'child-ready',
          identity,
          seq: 2,
          sessionFile: '/tmp/child.jsonl',
          model: { providerId: 'fallback-provider', modelId: 'fallback-model' },
        });
        expect(saved()).toMatchObject({
          child: { childGeneration: identity.generation },
          lastModelId: 'fallback-model',
          coworkerModelOverride: picked,
        });
      }
      onAgentEvent?.({ type: 'model-changed', identity: resumed, seq: 3, model: manual });
      expect(saved().coworkerModelOverride).toEqual(manual);
    });

    it('worker 回流的 metadata 来源恒为 typed-mention、不带 mode：落盘仍是 Main 预约的 agent-tool coworker，重启换代后也是', () => {
      const reserved = reserve(1);
      if (reserved.type !== 'child-reserved') throw new Error('expected reservation');
      onAgentEvent?.({
        ...reserved,
        metadata: { ...reserved.metadata, dispatchOrigin: 'agent-tool', mode: 'coworker' },
      });
      const child = childIdentity(1);
      const fromWorker = { ...reserved.metadata, dispatchOrigin: 'typed-mention' as const };
      const persistedChild = () => {
        const partialize = sessionsModule.useSessionsStore.persist.getOptions().partialize;
        const persisted = partialize?.(sessionsModule.useSessionsStore.getState()) as {
          conversations: Record<string, { child?: { dispatchOrigin?: string; mode?: string } }>;
        };
        return persisted.conversations[child.sessionId].child;
      };

      onAgentEvent?.({
        type: 'coworker-update',
        identity: child.parent,
        seq: 2,
        coworker: {
          id: child.sessionId,
          child: fromWorker,
          name: child.instanceName,
          agentType: child.typeKey,
          status: 'running',
          createdAt: 1,
        },
      });
      expect(persistedChild()).toMatchObject({ dispatchOrigin: 'agent-tool', mode: 'coworker' });

      onAgentEvent?.({
        type: 'snapshot',
        partial: true,
        sessions: [
          { identity: child, status: 'idle', messages: [], commands: [], child: fromWorker },
        ],
      });
      expect(persistedChild()).toMatchObject({ dispatchOrigin: 'agent-tool', mode: 'coworker' });

      // Main 重启后按落盘 metadata 恢复，worker 带着新 generation 回流
      const resumed = { ...fromWorker, childGeneration: '33333333-3333-4333-8333-333333333333' };
      onAgentEvent?.({
        type: 'coworker-update',
        identity: child.parent,
        seq: 3,
        coworker: {
          id: child.sessionId,
          child: resumed,
          name: child.instanceName,
          agentType: child.typeKey,
          status: 'idle',
          createdAt: 2,
        },
      });
      expect(persistedChild()).toMatchObject({
        childGeneration: resumed.childGeneration,
        dispatchOrigin: 'agent-tool',
        mode: 'coworker',
      });
    });
  });

  describe('手机新建会话的 Source Authority', () => {
    const phoneSessionId = '77777777-7777-4777-8777-777777777777';
    const pairSession = {
      sessionId: phoneSessionId,
      projectId: 'project',
      providerId: 'p',
      modelId: 'm',
      reasoningEnabled: true,
      thinkingLevel: 'medium',
    } as const;
    const pairSessionFile = '/tmp/pair-session.jsonl';

    it('已登记且就绪的手机会话只补充桌面投影，回滚只撤掉该投影', () => {
      createConversation.mockClear();
      sessionsModule.useSessionsStore.getState().adoptPairSession(pairSession, pairSessionFile);
      expect(
        sessionsModule.useSessionsStore.getState().conversations[phoneSessionId]
      ).toMatchObject({
        id: phoneSessionId,
        started: true,
        sessionFile: pairSessionFile,
      });
      sessionsModule.useSessionsStore.getState().discardUnpublishedPairSession(phoneSessionId);
      expect(
        sessionsModule.useSessionsStore.getState().conversations[phoneSessionId]
      ).toBeUndefined();
      expect(sessionsModule.useSessionsStore.getState().order).not.toContain(phoneSessionId);
      expect(createConversation).not.toHaveBeenCalled();
    });

    it('点开未登记权威的手机会话会补登记，不标 history-only', async () => {
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          [phoneSessionId]: {
            ...state.conversations.parent,
            id: phoneSessionId,
            title: 'from phone',
            started: true,
            parentId: undefined,
            error: undefined,
          },
        },
        order: [phoneSessionId, ...state.order],
      }));
      createConversation.mockClear();
      sessionsModule.useSessionsStore.getState().selectConversation(phoneSessionId);
      await vi.waitFor(() =>
        expect(createConversation).toHaveBeenCalledWith(
          expect.objectContaining({ conversationId: phoneSessionId, projectId: 'project' })
        )
      );
      expect(
        sessionsModule.useSessionsStore.getState().conversations[phoneSessionId]?.error
      ).toBeUndefined();
      expect(selectConversation).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: phoneSessionId })
      );
    });

    it('权威版本被抬高后重试激活，不把对话分支标成 history-only', async () => {
      const branchId = '33333333-3333-4333-8333-333333333333';
      let snapshotVersion = 1;
      const liveVersion = 2;
      sourceRead.mockImplementation(async () => ({
        projects: sourceProjection.projects,
        conversations: [
          ...sourceProjection.conversations.filter(
            (conversation) => conversation.conversationId !== branchId
          ),
          {
            conversationId: branchId,
            projectId: 'project',
            kind: 'root',
            lifecycle: 'ready',
            version: snapshotVersion,
          },
        ],
      }));
      selectConversation.mockImplementation(
        (request: { conversationId: string; version?: number }) => {
          if (request.conversationId === branchId && request.version !== liveVersion) {
            snapshotVersion = liveVersion;
            return Promise.resolve({
              accepted: false as const,
              error: 'Conversation authority is stale or unavailable.',
            }) as never;
          }
          return Promise.resolve({
            accepted: true as const,
            value: {
              conversationId: request.conversationId,
              projectId: 'project',
              kind: 'root' as const,
              lifecycle: 'ready' as const,
              version: request.version ?? liveVersion,
            },
          }) as never;
        }
      );
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          [branchId]: {
            ...state.conversations.parent,
            id: branchId,
            title: 'Parent (分支)',
            started: false,
            sessionFile: '/tmp/branch.jsonl',
            forkedFromConversationId: 'parent',
            forkedFromEntryId: 'leaf-1',
            parentId: undefined,
            error: undefined,
          },
        },
        order: [branchId, ...state.order],
      }));

      selectConversation.mockClear();
      sessionsModule.useSessionsStore.getState().selectConversation(branchId);
      await vi.waitFor(() =>
        expect(
          selectConversation.mock.calls.filter((call) => call[0]?.conversationId === branchId)
            .length
        ).toBeGreaterThanOrEqual(2)
      );
      expect(
        sessionsModule.useSessionsStore.getState().conversations[branchId]?.error
      ).toBeUndefined();
    });

    it('手机端新建的会话在后台收到首条用户消息时自动生成截断标题并触发标题总结', async () => {
      const freshPhoneSessionId = '88888888-8888-4888-8888-888888888888';
      summarizeTitle.mockClear();
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      // 1. 手机新建会话：adoptPairSession 登记，此时无标题且未在桌面激活（activeId 是 parent，作为冷会话）
      sessionsModule.useSessionsStore.getState().adoptPairSession(
        {
          ...pairSession,
          sessionId: freshPhoneSessionId,
        },
        pairSessionFile
      );
      sessionsModule.useSessionsStore.setState({ activeId: 'parent' });
      expect(
        sessionsModule.useSessionsStore.getState().conversations[freshPhoneSessionId]?.title
      ).toBe('');

      // 2. 手机端发送首条用户消息，worker 回传 message-upsert 事件
      onAgentEvent?.({
        type: 'message-upsert',
        identity: { sessionId: freshPhoneSessionId, generation: 'g1' },
        seq: 1,
        index: 0,
        message: {
          role: 'user',
          content: [{ type: 'text', text: '帮我写个贪吃蛇小游戏\n第二行内容' }],
        },
      });

      // 3. 验证冷会话也正确补全了截断标题，且触发了标题总结
      expect(
        sessionsModule.useSessionsStore.getState().conversations[freshPhoneSessionId]?.title
      ).toBe('帮我写个贪吃蛇小游戏');
      expect(summarizeTitle).toHaveBeenCalledWith(
        freshPhoneSessionId,
        { kind: 'initial', text: '帮我写个贪吃蛇小游戏\n第二行内容' },
        expect.objectContaining({ providerId: 'p', modelId: 'm' })
      );

      // 4. 当 title-generated 到达时，AI 标题覆盖基准截断标题
      onAgentEvent?.({
        type: 'title-generated',
        conversationId: freshPhoneSessionId,
        title: '贪吃蛇游戏开发',
      });
      expect(
        sessionsModule.useSessionsStore.getState().conversations[freshPhoneSessionId]?.title
      ).toBe('贪吃蛇游戏开发');
    });

    it('标题总结关闭时冷会话保留截断标题，不调用 summarizeTitle', async () => {
      const disabledSessionId = '99999999-9999-4999-8999-999999999999';
      summarizeTitle.mockClear();
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: false });

      sessionsModule.useSessionsStore.getState().adoptPairSession(
        {
          ...pairSession,
          sessionId: disabledSessionId,
        },
        pairSessionFile
      );
      sessionsModule.useSessionsStore.setState({ activeId: 'parent' });

      onAgentEvent?.({
        type: 'message-upsert',
        identity: { sessionId: disabledSessionId, generation: 'g1' },
        seq: 1,
        index: 0,
        message: {
          role: 'user',
          content: [{ type: 'text', text: '关闭总结时的标题测试' }],
        },
      });

      expect(
        sessionsModule.useSessionsStore.getState().conversations[disabledSessionId]?.title
      ).toBe('关闭总结时的标题测试');
      expect(summarizeTitle).not.toHaveBeenCalled();
    });

    it('热会话收到首条用户消息时同样补全标题并触发总结', async () => {
      const hotSessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      summarizeTitle.mockClear();
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });

      sessionsModule.useSessionsStore.getState().adoptPairSession(
        {
          ...pairSession,
          sessionId: hotSessionId,
        },
        pairSessionFile
      );
      // 设为热会话
      sessionsModule.useSessionsStore.setState({ activeId: hotSessionId });

      onAgentEvent?.({
        type: 'message-upsert',
        identity: { sessionId: hotSessionId, generation: 'g1' },
        seq: 1,
        index: 0,
        message: {
          role: 'user',
          content: [{ type: 'text', text: '热会话标题测试\n详细内容' }],
        },
      });

      expect(sessionsModule.useSessionsStore.getState().conversations[hotSessionId]?.title).toBe(
        '热会话标题测试'
      );
      expect(summarizeTitle).toHaveBeenCalledWith(
        hotSessionId,
        { kind: 'initial', text: '热会话标题测试\n详细内容' },
        expect.objectContaining({ providerId: 'p', modelId: 'm' })
      );
    });
  });

  describe('回合结束滚动刷新标题', () => {
    const digest = {
      firstUserText: '会话首条请求',
      userText: '本轮用户请求',
      assistantText: '本轮 assistant 结论',
    };

    /** 构造一个已 started、带标题与模型记忆的 root 会话，返回其 id */
    function seedStartedRoot(id: string, overrides: Record<string, unknown> = {}) {
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          [id]: {
            ...state.conversations.parent,
            id,
            title: '初始标题',
            started: true,
            spawning: false,
            status: 'running' as const,
            generation: 'g1',
            lastProviderId: 'provider-1',
            lastModelId: 'model-1',
            messages: [],
            ...overrides,
          },
        },
        order: [...state.order.filter((x) => x !== id), id],
      }));
    }

    function turnCompleted(id: string, d: typeof digest = digest) {
      onAgentEvent?.({
        type: 'turn-completed',
        identity: { sessionId: id, generation: 'g1' },
        seq: 2,
        turnId: 'turn-1',
        digest: d,
      });
    }

    // pendingTitleBaselines 是 store 闭包里的 Map，外层 beforeEach 的 setState 清不掉它。
    // 上一条用例若触发了滚动总结却没回流 title-generated，在飞基准会泄漏到下一条用例，
    // 让下一条的 turn-completed 被在飞去重误杀。这里对可能用到的会话 id 各回一个
    // title-generated：handler 会无条件 delete 该 id 的基准，从而隔离各用例。
    beforeEach(() => {
      for (const id of ['parent', 'cold', 'child-1']) {
        onAgentEvent?.({ type: 'title-generated', conversationId: id, title: '__reset__' });
      }
    });

    function seedDelivery(overrides: Record<string, unknown> = {}) {
      addToast.mockClear();
      const todos = [
        { id: 'a', body: 'Confirm changes', status: 'open', before_delivery: true },
        { id: 'b', body: 'Done task', status: 'done', before_delivery: true },
        { id: 'c', body: 'Ordinary task', status: 'open', before_delivery: false },
      ];
      const occupancy = { autonomous: { working: { revision: 2, todos } } };
      const messages = [
        {
          role: 'assistant',
          content: [{ type: 'text', text: digest.assistantText }],
          stopReason: 'stop',
        },
      ];
      seedStartedRoot('parent', { occupancy, messages, status: 'idle', lastSeq: 0, ...overrides });
      sessionsModule.useSessionsStore.setState({ activeId: 'parent' });
      return messages;
    }

    it('交付待办不弹窗、不主动发消息，只在成功交付时记录当前回合', async () => {
      const messages = seedDelivery();
      const current = () => sessionsModule.useSessionsStore.getState().conversations.parent;
      turnCompleted('parent');
      turnCompleted('parent');
      await vi.dynamicImportSettled();
      expect(addToast).not.toHaveBeenCalled();
      expect(agentPrompt).not.toHaveBeenCalled();
      expect(current().messages).toEqual(messages);
      expect(current().deliveryReview).toEqual({ turnId: 'turn-1', revision: 2 });
      expect(
        cachedPartializeSessions(sessionsModule.useSessionsStore.getState()).conversations.parent
          .deliveryReview
      ).toBeUndefined();
      onAgentEvent?.({
        type: 'turn-completed',
        identity: { sessionId: 'parent', generation: 'g1' },
        seq: 3,
        turnId: 'cancelled',
        aborted: true,
      });
      onAgentEvent?.({
        type: 'turn-completed',
        identity: { sessionId: 'parent', generation: 'old' },
        seq: 4,
        turnId: 'stale',
      });
      await vi.dynamicImportSettled();
      expect(addToast).not.toHaveBeenCalled();
      expect(current().deliveryReview).toBeUndefined();
    });

    const reviewTarget = { providerId: 'provider-1', modelId: 'model-1', cwd: '/workspace' };

    it('换模期间两次继续只能消费同一份交付一次，失败不写用户草稿和附件', async () => {
      const images = [{ data: 'AQ==', mimeType: 'image/png' }];
      const messages = seedDelivery({ draftText: 'draft', draftImages: images });
      const store = sessionsModule.useSessionsStore;
      turnCompleted('parent');
      const review = store.getState().conversations.parent.deliveryReview!;
      const switchModel = Promise.withResolvers<{ ok: boolean }>();
      agentSetModel.mockImplementationOnce(() => switchModel.promise);
      store.getState().setModel('parent', 'provider-1', 'model-1');
      agentPrompt.mockResolvedValueOnce({ ok: false });
      const send = () => store.getState().send('继续', reviewTarget, undefined, 'parent', review);
      const first = send();
      const remounted = send();
      expect(agentPrompt).not.toHaveBeenCalled();
      switchModel.resolve({ ok: true });
      await Promise.all([first, remounted]);
      expect(agentPrompt).toHaveBeenCalledTimes(1);
      expect(store.getState().conversations.parent).toMatchObject({
        messages,
        draftText: 'draft',
        draftImages: images,
      });
    });

    it('等待换模时若用户切走则不回显、不发送、不入队', async () => {
      const messages = seedDelivery();
      const store = sessionsModule.useSessionsStore;
      turnCompleted('parent');
      const review = store.getState().conversations.parent.deliveryReview!;
      const switchModel = Promise.withResolvers<{ ok: boolean }>();
      agentSetModel.mockImplementationOnce(() => switchModel.promise);
      store.getState().setModel('parent', 'provider-1', 'model-1');
      const pending = store.getState().send('继续', reviewTarget, undefined, 'parent', review);
      store.setState({ activeId: null });
      switchModel.resolve({ ok: true });
      await pending;
      const current = store.getState().conversations.parent;
      expect(agentPrompt).not.toHaveBeenCalled();
      expect(current.messages).toEqual(messages);
      expect(current.queuedMessages ?? []).toHaveLength(0);
    });

    it('冷会话用本轮成功摘要保留候选，待补回正文再显示', () => {
      seedDelivery({ messages: [], sessionFile: '/test/parent.jsonl' });
      const store = sessionsModule.useSessionsStore;
      store.setState({ activeId: null });
      turnCompleted('parent');
      expect(store.getState().conversations.parent.deliveryReview?.turnId).toBe('turn-1');
    });

    it.each(['running', 'paused', 'ending'] as const)(
      '蜂群 %s 时协调者让出回合，结束蜂群也不补发旧提醒',
      async (phase) => {
        seedDelivery();
        const swarm = useSwarmStore.getState();
        const view = { phase } as NonNullable<(typeof swarm.viewByConversation)[string]>;
        try {
          useSwarmStore.setState({ viewByConversation: { parent: view } });
          turnCompleted('parent');
          useSwarmStore.setState({ viewByConversation: { parent: { ...view, phase: 'ended' } } });
          await vi.dynamicImportSettled();
          const current = () => sessionsModule.useSessionsStore.getState().conversations.parent;
          expect(current().deliveryReview).toBeUndefined();
          expect(addToast).not.toHaveBeenCalled();
          expect(agentPrompt).not.toHaveBeenCalled();
          onAgentEvent?.({
            type: 'turn-completed',
            identity: { sessionId: 'parent', generation: 'g1' },
            seq: 3,
            turnId: 'final',
            digest,
          });
          expect(current().deliveryReview?.turnId).toBe('final');
        } finally {
          useSwarmStore.getState().reset();
        }
      }
    );

    it('子代理仍有异步 Run 时不把协调者等待记成最终交付', () => {
      seedDelivery();
      const { replace } = useSubagentRunsStore.getState();
      try {
        replace('parent', [
          { status: 'running', runId: 'r', agentId: 'a', title: 'QA', elapsedMs: 1 },
        ]);
        turnCompleted('parent');
      } finally {
        replace('parent', []);
      }
      expect(
        sessionsModule.useSessionsStore.getState().conversations.parent.deliveryReview
      ).toBeUndefined();
    });

    it.each([
      { abortRequested: true },
      { parentId: 'root' },
      { historyOnly: true },
      { goal: { status: 'waiting' } },
      { backgroundTasks: [{ status: 'running' }] },
      { subagents: [{ status: 'running' }] },
      { planState: { active: true } },
      { pendingApprovals: [{ requestId: 'permission' }] },
      { pendingAsks: [{ requestId: 'ask' }] },
      { messages: [{ role: 'toolResult', content: [] }] },
      {
        occupancy: {
          autonomous: {
            deliveryTodoIds: [],
            working: { revision: 2, todos: [{ id: 'old', status: 'open', before_delivery: true }] },
          },
        },
      },
      {
        occupancy: {
          autonomous: {
            working: { revision: 3, todos: [{ status: 'open', before_delivery: false }] },
          },
        },
      },
    ])('不把中止、等待、非最终回复或普通待办记为交付：%j', (overrides) => {
      seedDelivery(overrides);
      turnCompleted('parent');
      expect(
        sessionsModule.useSessionsStore.getState().conversations.parent.deliveryReview
      ).toBeUndefined();
    });

    it('已 started 的 root 会话收到 turn-completed{digest} → summarizeTitle 以 rolling 输入调用', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('parent');

      turnCompleted('parent');

      expect(summarizeTitle).toHaveBeenCalledWith(
        'parent',
        {
          kind: 'rolling',
          currentTitle: '初始标题',
          firstUserText: '会话首条请求',
          userText: '本轮用户请求',
          assistantText: '本轮 assistant 结论',
        },
        { providerId: 'provider-1', modelId: 'model-1' }
      );
    });

    it('本轮 user 是推进类短句（“开始实施”）→ 不发滚动总结，但 lastTurnDigest 照常写入', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('parent');

      const continuation = { ...digest, userText: '开始实施' };
      turnCompleted('parent', continuation);

      expect(summarizeTitle).not.toHaveBeenCalled();
      const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
      expect(conversation.lastTurnDigest).toEqual(continuation);
      expect(conversation.titleSummaryPending).toBeUndefined();
      expect(conversation.title).toBe('初始标题');
    });

    it('推进类短句带实词（“继续排查节点转圈”）→ 照常发滚动总结', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('parent');

      turnCompleted('parent', { ...digest, userText: '继续排查节点转圈' });

      expect(summarizeTitle).toHaveBeenCalledTimes(1);
    });

    it('在飞未回流时第二个 turn-completed 不再调用；收到 title-generated 后再触发', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('parent');

      turnCompleted('parent');
      expect(summarizeTitle).toHaveBeenCalledTimes(1);

      // 第二次 turn-completed：上一轮总结在飞，应跳过
      turnCompleted('parent');
      expect(summarizeTitle).toHaveBeenCalledTimes(1);

      // title-generated 回流，清掉在飞基准
      onAgentEvent?.({
        type: 'title-generated',
        conversationId: 'parent',
        title: '新标题',
      });
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.title).toBe('新标题');

      // 再来一次 turn-completed 应再次触发
      summarizeTitle.mockClear();
      // 更新 currentTitle 基准为新标题
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, title: '新标题' },
        },
      }));
      turnCompleted('parent');
      expect(summarizeTitle).toHaveBeenCalledTimes(1);
      expect(summarizeTitle).toHaveBeenCalledWith(
        'parent',
        expect.objectContaining({ kind: 'rolling', currentTitle: '新标题' }),
        { providerId: 'provider-1', modelId: 'model-1' }
      );
    });

    it('turn-failed 不触发滚动总结', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('parent');

      onAgentEvent?.({
        type: 'turn-failed',
        identity: { sessionId: 'parent', generation: 'g1' },
        seq: 2,
        turnId: 'turn-1',
        error: 'boom',
      });
      expect(summarizeTitle).not.toHaveBeenCalled();
    });

    it('先设置 abortRequested=true 再 turn-completed 不触发', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('parent', { abortRequested: true });

      turnCompleted('parent');
      expect(summarizeTitle).not.toHaveBeenCalled();
    });

    it('titleSummaryEnabled=false 不触发', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: false });
      summarizeTitle.mockClear();
      seedStartedRoot('parent');

      turnCompleted('parent');
      expect(summarizeTitle).not.toHaveBeenCalled();
    });

    it('turn-completed 无 digest 不触发', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('parent');

      onAgentEvent?.({
        type: 'turn-completed',
        identity: { sessionId: 'parent', generation: 'g1' },
        seq: 2,
        turnId: 'turn-1',
      });
      expect(summarizeTitle).not.toHaveBeenCalled();
    });

    it('有 parentId 的 child 会话不触发', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('child-1', { parentId: 'parent' });

      turnCompleted('child-1');
      expect(summarizeTitle).not.toHaveBeenCalled();
    });

    it('冷会话（activeId 是别的会话、messages 为空）turn-completed{digest} 同样触发', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('cold', { messages: [] });
      // 让冷会话不是当前查看的会话
      sessionsModule.useSessionsStore.setState({ activeId: 'parent' });

      turnCompleted('cold');
      expect(summarizeTitle).toHaveBeenCalledWith(
        'cold',
        expect.objectContaining({ kind: 'rolling', currentTitle: '初始标题' }),
        { providerId: 'provider-1', modelId: 'model-1' }
      );
    });

    it('renameConversation 后 conversation.titleLocked === true', async () => {
      seedStartedRoot('parent');
      sessionsModule.useSessionsStore.getState().renameConversation('parent', '手动改名');
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.titleLocked).toBe(
        true
      );
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.title).toBe(
        '手动改名'
      );
    });

    it('titleLocked 随 partialize 持久化', async () => {
      seedStartedRoot('parent');
      sessionsModule.useSessionsStore.getState().renameConversation('parent', '手动改名');
      const partialize = sessionsModule.useSessionsStore.persist.getOptions().partialize;
      const persisted = partialize?.(sessionsModule.useSessionsStore.getState()) as {
        conversations: Record<string, { title: string; titleLocked?: boolean }>;
      };
      expect(persisted.conversations.parent).toMatchObject({
        title: '手动改名',
        titleLocked: true,
      });
    });

    it('锁定后首条即时总结（spawn 路径）也不触发', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      const id = await sessionsModule.useSessionsStore.getState().newConversation('project');
      // 用户在发首条消息前就手动命名了这个会话
      sessionsModule.useSessionsStore.getState().renameConversation(id!, '预先命名');
      await sessionsModule.useSessionsStore
        .getState()
        .send('首条消息', { providerId: 'provider-1', modelId: 'model-1', cwd: '/project' });
      expect(summarizeTitle).not.toHaveBeenCalled();
      expect(sessionsModule.useSessionsStore.getState().conversations[id!].title).toBe('预先命名');
    });

    it('锁定后 turn-completed{digest} 不触发', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      seedStartedRoot('parent');
      sessionsModule.useSessionsStore.getState().renameConversation('parent', '手动改名');

      turnCompleted('parent');
      expect(summarizeTitle).not.toHaveBeenCalled();
    });

    it('锁定后 title-generated 迟到不覆盖标题', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      seedStartedRoot('parent');
      // 先制造一个在飞基准（模拟锁定前刚发起的总结）
      summarizeTitle.mockClear();
      turnCompleted('parent');
      expect(summarizeTitle).toHaveBeenCalledTimes(1);

      // 用户手动改名（锁定）
      sessionsModule.useSessionsStore.getState().renameConversation('parent', '手动改名');
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.title).toBe(
        '手动改名'
      );

      // 迟到的 title-generated 不应覆盖手动改的标题
      onAgentEvent?.({
        type: 'title-generated',
        conversationId: 'parent',
        title: 'AI 想改的标题',
      });
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.title).toBe(
        '手动改名'
      );
    });

    it('title-generated 的 title 与当前相同 → 标题不变，但在飞态清除', async () => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      seedStartedRoot('parent');
      // 制造在飞基准
      turnCompleted('parent');
      expect(
        sessionsModule.useSessionsStore.getState().conversations.parent.titleSummaryPending
      ).toBe(true);

      onAgentEvent?.({
        type: 'title-generated',
        conversationId: 'parent',
        title: '初始标题',
      });
      const after = sessionsModule.useSessionsStore.getState().conversations.parent;
      // 模型选择不改 → 标题保持；但“标题已准确”也是成功，转圈必须消失
      expect(after.title).toBe('初始标题');
      expect(after.titleSummaryPending).toBeUndefined();
    });
  });

  describe('标题总结在飞态、失败态与手动重试', () => {
    const digest = {
      firstUserText: '会话首条请求',
      userText: '本轮用户请求',
      assistantText: '本轮 assistant 结论',
    };
    const conv = () => sessionsModule.useSessionsStore.getState().conversations.parent;

    function seed(overrides: Record<string, unknown> = {}) {
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            title: '初始标题',
            started: true,
            spawning: false,
            status: 'idle' as const,
            generation: 'g1',
            lastProviderId: 'provider-1',
            lastModelId: 'model-1',
            messages: [],
            titleLocked: undefined,
            titleSummaryError: undefined,
            titleSummaryPending: undefined,
            lastTurnDigest: undefined,
            ...overrides,
          },
        },
      }));
    }

    function turnCompleted(seq = 2) {
      onAgentEvent?.({
        type: 'turn-completed',
        identity: { sessionId: 'parent', generation: 'g1' },
        seq,
        turnId: `turn-${seq}`,
        digest,
      });
    }

    beforeEach(() => {
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      summarizeTitle.mockClear();
      summarizeTitle.mockResolvedValue({ ok: true });
      // 清掉上一用例可能泄漏的在飞基准
      onAgentEvent?.({ type: 'title-generated', conversationId: 'parent', title: '__reset__' });
      seed();
    });

    it('发起总结后 titleSummaryPending=true；title-generated 到达后清除', async () => {
      turnCompleted();
      expect(conv().titleSummaryPending).toBe(true);
      onAgentEvent?.({ type: 'title-generated', conversationId: 'parent', title: '新标题' });
      expect(conv().titleSummaryPending).toBeUndefined();
      expect(conv().title).toBe('新标题');
    });

    it('title-failed 在飞 → 写 titleSummaryError、清 pending；标题不变', async () => {
      turnCompleted();
      onAgentEvent?.({
        type: 'title-failed',
        conversationId: 'parent',
        error: 'cursor/composer-2.5-fast: timed out after 60s',
      });
      expect(conv().titleSummaryError).toBe('cursor/composer-2.5-fast: timed out after 60s');
      expect(conv().titleSummaryPending).toBeUndefined();
      expect(conv().title).toBe('初始标题');
    });

    it('title-failed 不在飞（迟到） → state 引用不变', async () => {
      const before = sessionsModule.useSessionsStore.getState();
      onAgentEvent?.({ type: 'title-failed', conversationId: 'parent', error: 'late' });
      expect(sessionsModule.useSessionsStore.getState()).toBe(before);
    });

    it('title-failed 对 titleLocked 会话不写错误', async () => {
      turnCompleted();
      sessionsModule.useSessionsStore.getState().renameConversation('parent', '手动改名');
      // 改名已清在飞；即使再来一个在飞态（模拟竞态）也不该写错误
      onAgentEvent?.({ type: 'title-failed', conversationId: 'parent', error: 'x' });
      expect(conv().titleSummaryError).toBeUndefined();
      expect(conv().title).toBe('手动改名');
    });

    it('title-generated 成功清除之前的 titleSummaryError', async () => {
      seed({ titleSummaryError: '旧错误' });
      turnCompleted();
      // 发起时就已清错误
      expect(conv().titleSummaryError).toBeUndefined();
      seed({ titleSummaryError: '又出错', titleSummaryPending: true });
      onAgentEvent?.({ type: 'title-generated', conversationId: 'parent', title: '初始标题' });
      expect(conv().titleSummaryError).toBeUndefined();
    });

    it('renameConversation 清 titleSummaryError 与 titleSummaryPending', async () => {
      turnCompleted();
      seed({ titleSummaryError: '错', titleSummaryPending: true });
      sessionsModule.useSessionsStore.getState().renameConversation('parent', '手动');
      expect(conv().titleSummaryError).toBeUndefined();
      expect(conv().titleSummaryPending).toBeUndefined();
    });

    it('turn-completed 带 digest → lastTurnDigest 写入', async () => {
      turnCompleted();
      expect(conv().lastTurnDigest).toEqual(digest);
    });

    it('summarizeTitle IPC 同步拒绝 → 与 title-failed 同效', async () => {
      summarizeTitle.mockResolvedValueOnce({ ok: false, error: 'no usable title model' });
      turnCompleted();
      await Promise.resolve();
      await Promise.resolve();
      expect(conv().titleSummaryError).toBe('no usable title model');
      expect(conv().titleSummaryPending).toBeUndefined();
    });

    it('retryTitleSummary：有 lastTurnDigest → rolling，清 error，pending=true', async () => {
      seed({ lastTurnDigest: digest, titleSummaryError: '错' });
      sessionsModule.useSessionsStore.getState().retryTitleSummary('parent');
      expect(summarizeTitle).toHaveBeenCalledWith(
        'parent',
        { kind: 'rolling', currentTitle: '初始标题', ...digest },
        { providerId: 'provider-1', modelId: 'model-1' }
      );
      expect(conv().titleSummaryError).toBeUndefined();
      expect(conv().titleSummaryPending).toBe(true);
    });

    it('retryTitleSummary：无 digest 有正文 → initial(首条用户文本)', async () => {
      seed({
        messages: [
          { role: 'user', content: [{ type: 'text', text: '首条用户消息原文\n第二行' }] },
          { role: 'assistant', content: [{ type: 'text', text: '回复' }] },
        ],
      });
      sessionsModule.useSessionsStore.getState().retryTitleSummary('parent');
      expect(summarizeTitle).toHaveBeenCalledWith(
        'parent',
        { kind: 'initial', text: '首条用户消息原文\n第二行' },
        { providerId: 'provider-1', modelId: 'model-1' }
      );
    });

    it('retryTitleSummary：无 digest 无正文 → initial(当前标题)', async () => {
      sessionsModule.useSessionsStore.getState().retryTitleSummary('parent');
      expect(summarizeTitle).toHaveBeenCalledWith(
        'parent',
        { kind: 'initial', text: '初始标题' },
        { providerId: 'provider-1', modelId: 'model-1' }
      );
    });

    it('retryTitleSummary：titleLocked / 开关关 / 在飞 → 不调用', async () => {
      seed({ lastTurnDigest: digest, titleLocked: true });
      sessionsModule.useSessionsStore.getState().retryTitleSummary('parent');
      expect(summarizeTitle).not.toHaveBeenCalled();

      seed({ lastTurnDigest: digest });
      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: false });
      sessionsModule.useSessionsStore.getState().retryTitleSummary('parent');
      expect(summarizeTitle).not.toHaveBeenCalled();

      settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
      turnCompleted(); // 制造在飞
      summarizeTitle.mockClear();
      sessionsModule.useSessionsStore.getState().retryTitleSummary('parent');
      expect(summarizeTitle).not.toHaveBeenCalled();
    });

    it('开关切 false → 全部 titleSummaryError / titleSummaryPending 清空', async () => {
      turnCompleted();
      seed({ titleSummaryError: '错', titleSummaryPending: true });
      settingsModule.useSettingsStore.getState().setTitleSummaryEnabled(false);
      expect(conv().titleSummaryError).toBeUndefined();
      expect(conv().titleSummaryPending).toBeUndefined();
      // 在飞基准也已清：迟到的 title-generated 不再写回
      onAgentEvent?.({ type: 'title-generated', conversationId: 'parent', title: '迟到' });
      expect(conv().title).toBe('初始标题');
    });

    it('partialize 不含 titleSummaryError / titleSummaryPending / lastTurnDigest', async () => {
      seed({ titleSummaryError: '错', titleSummaryPending: true, lastTurnDigest: digest });
      const partialize = sessionsModule.useSessionsStore.persist.getOptions().partialize;
      const persisted = partialize?.(sessionsModule.useSessionsStore.getState()) as {
        conversations: Record<string, Record<string, unknown>>;
      };
      // partialize 用 `key: undefined` 剔除（与周围字段同款），JSON 落盘时不写该键
      expect(persisted.conversations.parent.titleSummaryError).toBeUndefined();
      expect(persisted.conversations.parent.titleSummaryPending).toBeUndefined();
      expect(persisted.conversations.parent.lastTurnDigest).toBeUndefined();
      expect(JSON.stringify(persisted.conversations.parent)).not.toMatch(
        /titleSummaryError|titleSummaryPending|lastTurnDigest/
      );
    });
  });

  it('interruptAndSendQueued aborts the running turn, then prompts once the turn settles', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'running' as const,
          queuedMessages: [{ id: 'q1', text: 'urgent' }],
        },
      },
    }));
    agentAbort.mockClear();
    agentPrompt.mockClear();

    const pending = sessionsModule.useSessionsStore
      .getState()
      .interruptAndSendQueued('parent', 'q1');

    await vi.waitFor(() => expect(agentAbort).toHaveBeenCalledWith('parent'));
    // 轮次未收束前不投递，避免打在还在跑的轮上
    expect(agentPrompt).not.toHaveBeenCalled();

    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, status: 'idle' as const },
      },
    }));
    await pending;

    expect(agentPrompt).toHaveBeenCalledWith('parent', 'urgent', undefined, expect.any(String));
    const echo = sessionsModule.useSessionsStore
      .getState()
      .conversations.parent.messages.find((message) => message.optimistic);
    // 投递标识与回显一致，worker 回执 delivery-settled 才能精确收回它
    expect(echo?.deliveryId).toBe((agentPrompt.mock.calls.at(-1) as unknown[] | undefined)?.[3]);
    expect(echo?.deliveryId).toEqual(expect.any(String));
    expect(
      sessionsModule.useSessionsStore.getState().conversations.parent.queuedMessages
    ).toHaveLength(0);
  });

  it('interruptAndSendQueued 在空闲压缩中：中断压缩并立即投递，不留中断标记', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'idle' as const,
          compaction: 'running',
          queuedMessages: [{ id: 'q1', text: 'urgent' }],
        },
      },
    }));
    agentAbort.mockClear();
    agentPrompt.mockClear();

    await sessionsModule.useSessionsStore.getState().interruptAndSendQueued('parent', 'q1');

    expect(agentAbort).toHaveBeenCalledWith('parent');
    expect(agentPrompt).toHaveBeenCalledWith('parent', 'urgent', undefined, expect.any(String));
    const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
    expect(conversation.queuedMessages).toHaveLength(0);
    expect(conversation.messages.some((message) => message.optimistic)).toBe(true);
    expect(conversation.abortRequested).not.toBe(true);
  });

  it('removeConversation releases a started idle parent so the worker drops it', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, started: true, status: 'idle' as const },
      },
    }));
    agentRelease.mockClear();
    agentAbort.mockClear();

    sessionsModule.useSessionsStore.getState().removeConversation('parent');

    expect(agentRelease).toHaveBeenCalledWith('parent');
    expect(agentAbort).not.toHaveBeenCalled();
  });

  it('enqueueMessage queues for the given conversation without touching activeId', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'running' as const,
          queuedMessages: [],
        },
      },
      activeId: null,
    }));
    agentPrompt.mockClear();

    sessionsModule.useSessionsStore.getState().enqueueMessage('parent', 'from phone');

    const queued =
      sessionsModule.useSessionsStore.getState().conversations.parent.queuedMessages ?? [];
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ text: 'from phone' });
    // 入队不投递，等本轮收束后由 flushQueue 发
    expect(agentPrompt).not.toHaveBeenCalled();
  });

  it('编辑排队消息保留图片', () => {
    const images = [{ data: 'AAAA', mimeType: 'image/png' }];
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          queuedMessages: [{ id: 'q1', text: 'before', images }],
        },
      },
    }));

    sessionsModule.useSessionsStore.getState().updateQueuedMessage('parent', 'q1', 'after');

    expect(sessionsModule.useSessionsStore.getState().conversations.parent.queuedMessages).toEqual([
      { id: 'q1', text: 'after', images },
    ]);
  });

  it('编辑后的排队消息发送时仍携带图片', async () => {
    const images = [{ data: 'AAAA', mimeType: 'image/png' }];
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'idle' as const,
          queuedMessages: [{ id: 'q1', text: 'before', images }],
        },
      },
    }));
    agentPrompt.mockClear();

    const store = sessionsModule.useSessionsStore.getState();
    store.updateQueuedMessage('parent', 'q1', 'after');
    store.sendQueuedNow('parent', 'q1');

    await vi.waitFor(() =>
      expect(agentPrompt).toHaveBeenCalledWith('parent', 'after', images, expect.any(String))
    );
  });

  it('仅图片回退事件也把图片交给输入框', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'pg1',
          messages: [{ role: 'user', entryId: 'e1', content: [{ type: 'text', text: '' }] }],
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0);
    onAgentEvent?.({
      type: 'rewind-done',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 1,
      editorImages: [{ data: 'AAAA', mimeType: 'image/png' }],
    });

    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      draftImages: [{ data: 'AAAA', mimeType: 'image/png' }],
    });
  });

  it('运行中每次只 steer 队首一条排队消息', async () => {
    const steer = vi.mocked(window.electronAPI.agent.steer);
    steer.mockClear();
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'running' as const,
          queuedMessages: [
            { id: 'q1', text: 'first' },
            { id: 'q2', text: 'second' },
          ],
        },
      },
    }));

    sessionsModule.useSessionsStore.getState().steerQueued('parent');

    await vi.waitFor(() => expect(steer).toHaveBeenCalledTimes(1));
    expect(steer.mock.calls[0][1]).toBe('first');
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.queuedMessages).toEqual([
      { id: 'q2', text: 'second' },
    ]);
  });

  it('未在运行时不 steer 排队消息', () => {
    const steer = vi.mocked(window.electronAPI.agent.steer);
    steer.mockClear();
    agentPrompt.mockClear();
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'idle' as const,
          queuedMessages: [{ id: 'q1', text: 'first' }],
        },
      },
    }));

    sessionsModule.useSessionsStore.getState().steerQueued('parent');

    expect(steer).not.toHaveBeenCalled();
    expect(agentPrompt).not.toHaveBeenCalled();
    expect(
      sessionsModule.useSessionsStore.getState().conversations.parent.queuedMessages
    ).toHaveLength(1);
  });

  it('别的窗口发起的回退不把回退文本写进本窗口输入框', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, generation: 'pg1', draftText: 'mine' },
      },
    }));
    onAgentEvent?.({
      type: 'rewind-done',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 1,
      editorText: 'theirs',
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.draftText).toBe('mine');
  });

  it('连续回退用本次内容成对替换草稿，避免文本和图片串台', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'pg1',
          draftText: 'stale text',
          draftImages: [{ data: 'OLD', mimeType: 'image/png' }],
          messages: [
            { role: 'user', entryId: 'e1', content: [{ type: 'text', text: 'one' }] },
            { role: 'user', entryId: 'e2', content: [{ type: 'text', text: 'two' }] },
          ],
        },
      },
    }));

    sessionsModule.useSessionsStore.getState().rewind('parent', 0);
    onAgentEvent?.({
      type: 'rewind-done',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 1,
      editorText: 'fresh text',
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      draftText: 'fresh text',
      draftImages: undefined,
    });

    sessionsModule.useSessionsStore.getState().rewind('parent', 0);
    onAgentEvent?.({
      type: 'rewind-done',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 2,
      editorImages: [{ data: 'NEW', mimeType: 'image/jpeg' }],
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      draftText: undefined,
      draftImages: [{ data: 'NEW', mimeType: 'image/jpeg' }],
    });
  });

  it('压缩进行中发送消息入队，不立刻 prompt', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'idle' as const,
          generation: 'pg1',
          compaction: 'running',
          queuedMessages: [],
        },
      },
      activeId: 'parent',
    }));
    agentPrompt.mockClear();

    const error = await sessionsModule.useSessionsStore
      .getState()
      .send('during compact', { providerId: 'p', modelId: 'm', cwd: '/workspace' });

    expect(error).toBeNull();
    expect(agentPrompt).not.toHaveBeenCalled();
    const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
    expect(conversation.queuedMessages).toEqual([
      expect.objectContaining({ text: 'during compact' }),
    ]);
    expect(conversation.messages.some((message) => message.optimistic)).toBe(false);
  });

  it('上下文压缩成功结束后自动投递排队消息', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'idle' as const,
          generation: 'pg1',
          compaction: 'running',
          queuedMessages: [{ id: 'q1', text: 'after compact' }],
        },
      },
    }));
    agentPrompt.mockClear();

    onAgentEvent?.({
      type: 'compaction',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 1,
      state: 'end',
    });

    await vi.waitFor(() =>
      expect(agentPrompt).toHaveBeenCalledWith(
        'parent',
        'after compact',
        undefined,
        expect.any(String)
      )
    );
    expect(
      sessionsModule.useSessionsStore.getState().conversations.parent.queuedMessages
    ).toHaveLength(0);
    expect(
      sessionsModule.useSessionsStore.getState().conversations.parent.compaction
    ).toBeUndefined();
  });

  it('压缩结束时已有投递在途（worker 等压完才起轮）：不再泵下一条', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'idle' as const,
          generation: 'pg1',
          compaction: 'running',
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: 'in flight' }],
              timestamp: 1,
              optimistic: true,
              deliveryId: 'd1',
            },
          ],
          queuedMessages: [{ id: 'q2', text: 'next' }],
        },
      },
    }));
    agentPrompt.mockClear();

    onAgentEvent?.({
      type: 'compaction',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 1,
      state: 'end',
    });
    await Promise.resolve();

    expect(agentPrompt).not.toHaveBeenCalled();
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.queuedMessages).toEqual([
      { id: 'q2', text: 'next' },
    ]);
  });

  it('运行中压缩时用户中断：压缩放弃收口不吞中断标记，被中断轮收束时也不泵队列', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'running' as const,
          generation: 'pg1',
          compaction: 'running',
          queuedMessages: [{ id: 'q1', text: 'keep queued' }],
        },
      },
    }));
    agentPrompt.mockClear();
    await sessionsModule.useSessionsStore.getState().abort('parent');
    const identity = { sessionId: 'parent', generation: 'pg1' };
    onAgentEvent?.({ type: 'status', identity, seq: 1, status: 'idle' });
    onAgentEvent?.({ type: 'compaction', identity, seq: 2, state: 'end', abandoned: true });
    onAgentEvent?.({ type: 'turn-completed', identity, seq: 3, turnId: 't1' });
    await Promise.resolve();

    expect(agentPrompt).not.toHaveBeenCalled();
    const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
    expect(conversation.queuedMessages).toEqual([{ id: 'q1', text: 'keep queued' }]);
    expect(conversation.abortRequested).toBe(false);
  });

  it('空闲压缩中停止：不留中断标记（无轮次收束可消费），下一轮完成照常泵队列', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'idle' as const,
          generation: 'pg1',
          compaction: 'running',
          queuedMessages: [{ id: 'q1', text: 'later' }],
        },
      },
    }));
    agentPrompt.mockClear();
    await sessionsModule.useSessionsStore.getState().abort('parent');
    const identity = { sessionId: 'parent', generation: 'pg1' };
    onAgentEvent?.({ type: 'compaction', identity, seq: 1, state: 'end', abandoned: true });
    await Promise.resolve();
    expect(agentPrompt).not.toHaveBeenCalled();
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.abortRequested).not.toBe(
      true
    );

    onAgentEvent?.({ type: 'turn-completed', identity, seq: 2, turnId: 't2' });
    await vi.waitFor(() =>
      expect(agentPrompt).toHaveBeenCalledWith('parent', 'later', undefined, expect.any(String))
    );
  });

  it('轮次结束时压缩仍在排队则不投递，等压缩结束再发', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'idle' as const,
          generation: 'pg1',
          compaction: 'queued',
          queuedMessages: [{ id: 'q1', text: 'wait for compact' }],
        },
      },
    }));
    agentPrompt.mockClear();

    onAgentEvent?.({
      type: 'turn-completed',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 2,
      turnId: 't1',
    });
    expect(agentPrompt).not.toHaveBeenCalled();
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.queuedMessages).toEqual([
      { id: 'q1', text: 'wait for compact' },
    ]);

    onAgentEvent?.({
      type: 'compaction',
      identity: { sessionId: 'parent', generation: 'pg1' },
      seq: 3,
      state: 'end',
    });
    await vi.waitFor(() =>
      expect(agentPrompt).toHaveBeenCalledWith(
        'parent',
        'wait for compact',
        undefined,
        expect.any(String)
      )
    );
  });

  it('partial snapshot 恢复后先泵排队消息；用户中断收束前不泵', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'idle' as const,
          generation: 'pg1',
          queuedMessages: [{ id: 'q1', text: 'after reload' }],
          abortRequested: true,
        },
      },
    }));
    agentPrompt.mockClear();
    const snapshot: RendererAgentEvent = {
      type: 'snapshot',
      partial: true,
      sessionId: 'parent',
      sessions: [
        {
          identity: { sessionId: 'parent', generation: 'pg1' },
          status: 'idle',
          messages: [],
          commands: [],
        },
      ],
    };

    onAgentEvent?.(snapshot);
    expect(agentPrompt).not.toHaveBeenCalled();
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.abortRequested).toBe(
      true
    );

    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, abortRequested: false },
      },
    }));
    onAgentEvent?.(snapshot);
    await vi.waitFor(() =>
      expect(agentPrompt).toHaveBeenCalledWith(
        'parent',
        'after reload',
        undefined,
        expect.any(String)
      )
    );
    expect(
      sessionsModule.useSessionsStore.getState().conversations.parent.queuedMessages
    ).toHaveLength(0);
  });

  describe('goal 续跑的无进展判定', () => {
    function seedGoal() {
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            started: true,
            status: 'idle' as const,
            generation: 'pg1',
            messages: [],
            lastTurnDigest: undefined,
            // digest 会顺带触发滚动标题总结并留下在飞基准，污染后续标题用例
            titleLocked: true,
            goal: {
              text: 'ship it',
              status: 'active' as const,
              autoTurns: 0,
              noProgressRuns: 2,
              lastOutput: 'old',
            },
          },
        },
      }));
      agentPrompt.mockClear();
    }

    it('正文被冷清空时回退到本轮 digest，不误判无进展', async () => {
      seedGoal();
      onAgentEvent?.({
        type: 'turn-completed',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 2,
        turnId: 't1',
        digest: {
          firstUserText: 'ship it',
          userText: 'ship it',
          assistantText: 'Refactored  the parser',
        },
      });
      await vi.waitFor(() =>
        expect(agentPrompt).toHaveBeenCalledWith(
          'parent',
          expect.stringContaining('<goal-continuation>'),
          undefined,
          expect.any(String)
        )
      );
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.goal).toMatchObject({
        status: 'active',
        autoTurns: 1,
        noProgressRuns: 0,
        lastOutput: 'refactored the parser',
      });
    });

    it('正文与 digest 都为空才计无进展，第三次暂停', () => {
      seedGoal();
      onAgentEvent?.({
        type: 'turn-completed',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 2,
        turnId: 't1',
      });
      expect(agentPrompt).not.toHaveBeenCalled();
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.goal).toMatchObject({
        status: 'paused',
        noProgressRuns: 3,
      });
    });
  });

  describe('上下文压缩：手动请求与 worker 生命周期', () => {
    function seedCompaction(over: Record<string, unknown> = {}) {
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            id: 'parent',
            started: true,
            status: 'idle' as const,
            generation: 'pg1',
            compaction: 'queued' as const,
            compactionNoticeAt: 3,
            compactionError: undefined,
            messages: [
              { role: 'user', content: [{ type: 'text', text: 'm0' }] },
              { role: 'assistant', content: [{ type: 'text', text: 'm1' }] },
              { role: 'user', content: [{ type: 'text', text: 'm2' }] },
              { role: 'assistant', content: [{ type: 'text', text: 'm3' }] },
              { role: 'user', content: [{ type: 'text', text: 'm4' }] },
            ],
            ...over,
          },
        },
      }));
    }

    it('手动压缩被 Main 拒绝时向聊天框投影可清除的错误，不改进度或成功锚点', async () => {
      seedCompaction({ compaction: undefined });
      const store = sessionsModule.useSessionsStore;
      agentCompact.mockResolvedValueOnce({ ok: false, error: 'worker unavailable' });
      store.getState().compact('parent');
      await Promise.resolve();

      expect(selectChatChrome(store.getState())?.compactionError).toBe('worker unavailable');
      expect(store.getState().conversations.parent.compaction).toBeUndefined();
      expect(store.getState().conversations.parent.compactionNoticeAt).toBe(3);
      store.getState().clearCompactionError('parent');
      expect(selectChatChrome(store.getState())?.compactionError).toBeUndefined();
    });

    it('/compact 的 IPC 异常也走同一错误提示，不插入用户消息', async () => {
      seedCompaction({ compaction: undefined });
      const store = sessionsModule.useSessionsStore;
      agentCompact.mockRejectedValueOnce(new Error('IPC disconnected'));
      await store.getState().send('/compact keep plans', {
        providerId: 'p',
        modelId: 'm',
        cwd: '/workspace',
      });

      expect(agentCompact).toHaveBeenCalledWith('parent', 'keep plans');
      expect(selectChatChrome(store.getState())?.compactionError).toBe('IPC disconnected');
      expect(store.getState().conversations.parent.messages).toHaveLength(5);
      expect(store.getState().conversations.parent.compactionNoticeAt).toBe(3);
    });

    it('迟到的失败不写入同 id 的新一代会话', async () => {
      seedCompaction({ compaction: undefined });
      const store = sessionsModule.useSessionsStore;
      const pending = Promise.withResolvers<AgentActionResult>();
      agentCompact.mockReturnValueOnce(pending.promise);
      store.getState().compact('parent');
      seedCompaction({ generation: 'pg2', compaction: 'running' });
      pending.resolve({ ok: false, error: 'stale generation' });
      await pending.promise;

      expect(store.getState().conversations.parent.compactionError).toBeUndefined();
      expect(store.getState().conversations.parent.compaction).toBe('running');
    });

    it('来源会话删除后，迟到的 IPC 异常不复活原会话或污染新会话', async () => {
      seedCompaction({ compaction: undefined });
      const store = sessionsModule.useSessionsStore;
      agentCompact.mockRejectedValueOnce(new Error('disconnected'));
      store.getState().compact('parent');
      store.setState(({ conversations }) => ({
        conversations: { next: { ...conversations.parent, id: 'next' } },
        order: ['next'],
        activeId: 'next',
      }));
      await Promise.resolve();

      expect(store.getState().conversations.parent).toBeUndefined();
      expect(store.getState().conversations.next.compactionError).toBeUndefined();
    });

    it('忙碌时允许手动压缩，IPC 受理后仍等 worker 事件才显示排队', async () => {
      seedCompaction({ compaction: undefined, status: 'running' });
      const store = sessionsModule.useSessionsStore;
      agentCompact.mockClear();
      store.getState().compact('parent');
      await Promise.resolve();
      expect(agentCompact).toHaveBeenCalledTimes(1);
      expect(store.getState().conversations.parent.compaction).toBeUndefined();
      expect(store.getState().conversations.parent.compactionError).toBeUndefined();
      expect(store.getState().conversations.parent.compactionNoticeAt).toBe(3);
      onAgentEvent?.({
        type: 'compaction',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 1,
        state: 'queued',
      });
      expect(store.getState().conversations.parent.compaction).toBe('queued');
      store.getState().compact('parent');
      expect(agentCompact).toHaveBeenCalledTimes(1);
    });

    it('失败轮压缩中只投递首条新输入一次，压完不重发旧队列或并发投递下一条', async () => {
      const old = { id: 'old', text: 'queued before failure' };
      seedCompaction({
        status: 'failed',
        error: 'model down',
        compaction: 'running',
        queuedMessages: [old],
      });
      const store = sessionsModule.useSessionsStore;
      const target = { providerId: 'p', modelId: 'm', cwd: '/workspace' };
      expect(await store.getState().send('new input', target)).toBeNull();
      const first = store.getState().conversations.parent;
      const echo = first.messages.at(-1);
      expect(agentPrompt).toHaveBeenCalledExactlyOnceWith(
        'parent',
        'new input',
        undefined,
        echo?.deliveryId
      );
      expect(echo).toMatchObject({ optimistic: true, deliveryId: expect.any(String) });
      expect(first.queuedMessages).toEqual([old]);

      expect(await store.getState().send('next input', target)).toBeNull();
      onAgentEvent?.({
        type: 'compaction',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 1,
        state: 'end',
      });
      const after = store.getState().conversations.parent;
      expect(agentPrompt).toHaveBeenCalledTimes(1);
      expect(after).toMatchObject({ status: 'failed', error: 'model down' });
      expect(after.compaction).toBeUndefined();
      expect(after.queuedMessages).toEqual([old, expect.objectContaining({ text: 'next input' })]);
      expect(after.messages.filter((message) => message.optimistic)).toHaveLength(1);
    });

    it('失败轮压缩中已明确拒收的旧回显不算在途，不拦新输入', async () => {
      const rejected = {
        role: 'user',
        content: [{ type: 'text', text: 'old input' }],
        optimistic: true,
        deliveryId: 'rejected',
        deliveryRejected: true,
      };
      seedCompaction({ status: 'failed', compaction: 'running', messages: [rejected] });
      const store = sessionsModule.useSessionsStore;
      await store
        .getState()
        .send('new input', { providerId: 'p', modelId: 'm', cwd: '/workspace' });
      expect(agentPrompt).toHaveBeenCalledExactlyOnceWith(
        'parent',
        'new input',
        undefined,
        expect.any(String)
      );
      expect(store.getState().conversations.parent.messages[0]).toEqual(rejected);
    });

    it.each([
      { queue: [], error: undefined },
      { queue: [], error: 'compact failed' },
      { queue: [{ id: 'old', text: 'queued before failure' }], error: undefined },
    ])(
      '失败轮压缩结束不自动续跑目标或投递失败前的队列：$queue，压缩错误：$error',
      ({ queue, error }) => {
        const goal = { text: 'ship it', status: 'active', autoTurns: 1, noProgressRuns: 0 };
        seedCompaction({
          status: 'failed',
          error: 'model down',
          compaction: 'running',
          queuedMessages: queue,
          goal,
        });
        onAgentEvent?.({
          type: 'compaction',
          identity: { sessionId: 'parent', generation: 'pg1' },
          seq: 1,
          state: 'end',
          error,
        });
        expect(agentPrompt).toHaveBeenCalledTimes(0);
        const after = sessionsModule.useSessionsStore.getState().conversations.parent;
        expect(after).toMatchObject({ status: 'failed', error: 'model down', goal });
        expect(after.compactionError).toBe(error);
        expect(after.queuedMessages).toEqual(queue);
        expect(after.messages).toHaveLength(5);
      }
    );

    it('abandoned end 清掉 compaction 进度，但不更新 compactionNoticeAt，也不产生 compactionError', () => {
      seedCompaction();
      onAgentEvent?.({
        type: 'compaction',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 1,
        state: 'end',
        abandoned: true,
      } as RendererAgentEvent);
      const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
      expect(conversation.compaction).toBeUndefined();
      expect(conversation.compactionNoticeAt).toBe(3);
      expect(conversation.compactionError).toBeUndefined();
    });

    it('对照：普通 end 仍会更新锚点到 messages.length', () => {
      seedCompaction({ compaction: 'running' });
      onAgentEvent?.({
        type: 'compaction',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 1,
        state: 'end',
      });
      const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
      expect(conversation.compaction).toBeUndefined();
      expect(conversation.compactionNoticeAt).toBe(5);
    });

    it('只持有尾窗时锚点取绝对下标，与时间线行 key 同口径', () => {
      seedCompaction({ compaction: 'running', historyBaseIndex: 100 });
      onAgentEvent?.({
        type: 'compaction',
        identity: { sessionId: 'parent', generation: 'pg1' },
        seq: 1,
        state: 'end',
      });
      expect(
        sessionsModule.useSessionsStore.getState().conversations.parent.compactionNoticeAt
      ).toBe(105);
    });
  });

  it('summon only pre-fills the parent composer and never dispatches', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, activeTabId: 'parent::cw-child-1' },
      },
    }));
    sessionsModule.useSessionsStore.getState().prefillAgent('agent:enso');
    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      activeTabId: undefined,
      prefillAgentTypeKey: 'agent:enso',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('发送首条带「从这里继续:」和 chat 引用块的消息时，暂存标题跳过引导词且总结源被清洗', async () => {
    const raw = [
      '从这里继续:',
      '[Referenced past chat "@旧会话" — transcript file: C:\\Users\\user\\s.jsonl (pi session jsonl; read it if relevant)]',
      '',
      '但是你说的这个都是针对性修改了吧，通用性会受影响吗？',
    ].join('\n');

    settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
    summarizeTitle.mockClear();

    const id = await sessionsModule.useSessionsStore.getState().newConversation('project');
    expect(id).toBeTruthy();

    await sessionsModule.useSessionsStore
      .getState()
      .send(raw, { providerId: 'provider-1', modelId: 'model-1', cwd: '/project' });

    const conv = sessionsModule.useSessionsStore.getState().conversations[id!];
    // 暂存标题跳过「从这里继续:」，直接提取首条正文
    expect(conv.title).toBe('但是你说的这个都是针对性修改了吧，通用性会受影响吗？');

    // 送给 summarizeTitle 的文本清洗掉内部标签和引导行
    expect(summarizeTitle).toHaveBeenCalledWith(
      id,
      { kind: 'initial', text: '但是你说的这个都是针对性修改了吧，通用性会受影响吗？' },
      { providerId: 'provider-1', modelId: 'model-1' }
    );

    // title-generated 事件到达时，会话标题成功更新
    onAgentEvent?.({
      type: 'title-generated',
      conversationId: id!,
      title: '配置层通用性评估',
    });
    expect(sessionsModule.useSessionsStore.getState().conversations[id!].title).toBe(
      '配置层通用性评估'
    );
  });

  it('parent-ready 抢在 spawn IPC 返回之前写入 sessionFile 时，首条消息的标题总结仍然发起', async () => {
    settingsModule.useSettingsStore.setState({ titleSummaryEnabled: true });
    summarizeTitle.mockClear();

    const id = await sessionsModule.useSessionsStore.getState().newConversation('project');
    expect(id).toBeTruthy();

    // 真机时序：worker 的 parent-ready（带 sessionFile）在 spawn() promise resolve 之前就到达 renderer
    const spawn = (
      window as unknown as { electronAPI: { agent: { spawn: ReturnType<typeof vi.fn> } } }
    ).electronAPI.agent.spawn;
    spawn.mockImplementationOnce(async () => {
      onAgentEvent?.({
        type: 'parent-ready',
        identity: { sessionId: id!, generation: 'g1' },
        seq: 1,
        sessionFile: '/tmp/fresh-session.jsonl',
        model: { providerId: 'provider-1', modelId: 'model-1' },
      });
      return { ok: true };
    });

    await sessionsModule.useSessionsStore.getState().send('帮我看看这个竞态问题', {
      providerId: 'provider-1',
      modelId: 'model-1',
      cwd: '/project',
    });

    expect(sessionsModule.useSessionsStore.getState().conversations[id!].sessionFile).toBe(
      '/tmp/fresh-session.jsonl'
    );
    expect(summarizeTitle).toHaveBeenCalledWith(
      id,
      { kind: 'initial', text: '帮我看看这个竞态问题' },
      { providerId: 'provider-1', modelId: 'model-1' }
    );
  });
});

describe('parent history tail hydrate', () => {
  beforeAll(async () => {
    settingsModule ??= await import('../settings');
    sessionsModule ??= await import('./index');
  });

  beforeEach(async () => {
    requestSnapshot.mockClear();
    readParentHistoryTail.mockReset();
    readParentHistoryTail.mockResolvedValue({
      ok: false,
      code: 'not-found',
      error: 'no',
    });
    if (sessionsModule.useSessionsStore.getState().conversations.parent) return;
    nextConversationId = 'parent';
    sourceProjection = {
      projects: [
        {
          projectId: 'project',
          canonicalPath: '/workspace',
          state: 'active',
          version: 1,
        },
      ],
      conversations: [],
    };
    sessionsModule.useSessionsStore.setState({
      conversations: {},
      order: [],
      activeId: null,
      pendingAgentPrefill: undefined,
    });
    settingsModule.useSettingsStore.setState({
      projects: [{ id: 'project', name: 'Project', path: '/workspace' }],
    });
    await seedParent();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('从空草稿派发 Enso 时，主会话不切换也会读空尾窗并结束加载', async () => {
    const id = 'enso-config-parent';
    const generation = '11111111-1111-4111-8111-111111111111';
    const store = sessionsModule.useSessionsStore;
    store.setState((state) => ({
      activeId: id,
      conversations: {
        ...state.conversations,
        [id]: {
          ...state.conversations.parent,
          id,
          generation,
          lastSeq: 0,
          status: 'idle',
          started: false,
          spawning: false,
          sessionFile: undefined,
          activeTabId: undefined,
          historyLoadAttempted: undefined,
          messages: [],
        },
      },
    }));
    readParentHistoryTail.mockResolvedValueOnce({ ok: true, messages: [], baseIndex: 0 });
    onAgentEvent?.({
      type: 'parent-ready',
      identity: { sessionId: id, generation },
      seq: 1,
      sessionFile: '/tmp/enso-config-parent.jsonl',
      model: { providerId: 'provider-1', modelId: 'model-1' },
    });

    expect(chatTimelineActivity(store.getState().conversations[id])).toBe('loading');
    await vi.waitFor(() => {
      const parent = store.getState().conversations[id];
      expect(chatTimelineActivity(parent)).toBeNull();
      expect(chatSurfaceBusy(parent)).toBe(false);
    });
    expect(store.getState().activeId).toBe(id);
    expect(readParentHistoryTail.mock.calls.filter(([target]) => target === id)).toHaveLength(1);
  });

  it('spawn 中仍能上屏尾巴，且不写 historyOnly', async () => {
    let resolveTail: ((value: ParentHistoryTailResult) => void) | undefined;
    readParentHistoryTail.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTail = resolve;
        })
    );
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        cold: {
          ...state.conversations.parent,
          id: 'cold',
          started: false,
          spawning: false,
          sessionFile: '/tmp/cold.jsonl',
          messages: [],
          historyLoadAttempted: undefined,
          generation: 'stale-generation',
        },
      },
      order: ['cold'],
      activeId: 'parent',
    }));
    sessionsModule.useSessionsStore.getState().selectConversation('cold');
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        cold: { ...state.conversations.cold, spawning: true, started: true },
      },
    }));
    resolveTail?.({
      ok: true,
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'tail' }] }],
      baseIndex: 12,
    });
    await vi.waitFor(() =>
      expect(sessionsModule.useSessionsStore.getState().conversations.cold.messages).toHaveLength(1)
    );
    const cold = sessionsModule.useSessionsStore.getState().conversations.cold;
    expect(cold.historyOnly).toBeUndefined();
    expect(cold.historyBaseIndex).toBe(12);
    expect(cold.generation).toBe('stale-generation');
  });

  it('上滑只按当前 historyBaseIndex 取更早一页', async () => {
    readParentHistoryTail.mockResolvedValue({
      ok: true,
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'older' }] }],
      baseIndex: 11,
    });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: false,
          sessionFile: '/tmp/parent.jsonl',
          historyBaseIndex: 12,
          messages: [{ role: 'assistant', content: [{ type: 'text', text: 'tail' }] }],
        },
      },
      activeId: 'parent',
    }));
    await sessionsModule.useSessionsStore.getState().loadOlderHistory('parent');
    expect(readParentHistoryTail).toHaveBeenCalledWith('parent', 12);
    const parent = sessionsModule.useSessionsStore.getState().conversations.parent;
    expect(parent.historyBaseIndex).toBe(11);
    expect(parent.messages.map((message) => (message.content[0] as { text: string }).text)).toEqual(
      ['older', 'tail']
    );
    expect(parent.historyLoading).toBeUndefined();
  });

  it('上滑在途时 historyLoading，结束后清除', async () => {
    let resolvePage: ((value: ParentHistoryTailResult) => void) | undefined;
    readParentHistoryTail.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePage = resolve;
        })
    );
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: false,
          sessionFile: '/tmp/parent.jsonl',
          historyBaseIndex: 12,
          messages: [{ role: 'assistant', content: [{ type: 'text', text: 'tail' }] }],
        },
      },
      activeId: 'parent',
    }));
    const pending = sessionsModule.useSessionsStore.getState().loadOlderHistory('parent');
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.historyLoading).toBe(
      true
    );
    resolvePage?.({
      ok: true,
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'older' }] }],
      baseIndex: 11,
    });
    await pending;
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.historyLoading).toBe(
      undefined
    );
  });

  it('resume 已在 spawn 时 send 不再二次 spawn', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: false,
          spawning: true,
          sessionFile: '/tmp/parent.jsonl',
          messages: [{ role: 'assistant', content: [{ type: 'text', text: 'tail' }] }],
        },
      },
      activeId: 'parent',
    }));
    agentSpawn.mockClear();
    agentPrompt.mockClear();
    await sessionsModule.useSessionsStore
      .getState()
      .send('follow up', { providerId: 'p', modelId: 'm', cwd: '/workspace' });
    expect(agentSpawn).not.toHaveBeenCalled();
    expect(agentPrompt).toHaveBeenCalled();
  });

  it('send 在未 started 时才 spawn，点开本身不 spawn', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: false,
          spawning: false,
          sessionFile: '/tmp/parent.jsonl',
          messages: [{ role: 'assistant', content: [{ type: 'text', text: 'tail' }] }],
        },
      },
      activeId: 'parent',
    }));
    agentSpawn.mockClear();
    expect(agentSpawn).not.toHaveBeenCalled();
    await sessionsModule.useSessionsStore
      .getState()
      .send('go', { providerId: 'p', modelId: 'm', cwd: '/workspace' });
    expect(agentSpawn).toHaveBeenCalledTimes(1);
  });

  it('只在切回完整热会话时带条件；越界修复和有待发队列必须无条件拿快照', () => {
    const store = sessionsModule.useSessionsStore;
    const id = 'guarded';
    const generation = '11111111-1111-4111-8111-111111111111';
    const identity = { sessionId: id, generation };
    const message = {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'hot' }],
    };
    store.setState((state) => ({
      conversations: {
        ...state.conversations,
        [id]: {
          ...state.conversations.parent,
          id,
          started: true,
          spawning: false,
          generation,
          activeTabId: undefined,
          historyBaseIndex: undefined,
          messages: [message],
          lastSeq: 5,
          snapshotOutOfSync: undefined,
        },
      },
      order: ['parent', id],
      activeId: id,
    }));
    const switchBack = () => {
      store.getState().selectConversation('parent');
      requestSnapshot.mockClear();
      store.getState().selectConversation(id);
    };
    switchBack();
    expect(requestSnapshot).toHaveBeenCalledExactlyOnceWith(id, { generation, lastSeq: 5 });
    requestSnapshot.mockClear();
    onAgentEvent?.({ type: 'message-upsert', identity, seq: 6, index: 3, message });
    expect(requestSnapshot).toHaveBeenCalledExactlyOnceWith(id);
    switchBack();
    expect(requestSnapshot).toHaveBeenCalledExactlyOnceWith(id);
    onAgentEvent?.({
      type: 'snapshot',
      sessionId: id,
      partial: true,
      snapshotSeq: 8,
      sessions: [{ identity, status: 'idle', messages: [message], commands: [] }],
    });
    switchBack();
    expect(requestSnapshot).toHaveBeenCalledExactlyOnceWith(id, { generation, lastSeq: 8 });
    store.setState((state) => ({
      conversations: {
        ...state.conversations,
        [id]: { ...state.conversations[id], queuedMessages: [{ id: 'q', text: 'go' }] },
      },
    }));
    switchBack();
    expect(requestSnapshot).toHaveBeenCalledExactlyOnceWith(id);
    store.getState().selectConversation('parent');
  });

  it('定向快照补齐错过的压缩进度与锚点，结束后的快照清除进度', () => {
    const store = sessionsModule.useSessionsStore;
    const identity = {
      sessionId: 'compacting',
      generation: '11111111-1111-4111-8111-111111111111',
    };
    store.setState((state) => ({
      conversations: {
        ...state.conversations,
        compacting: { ...state.conversations.parent, id: 'compacting' },
      },
      activeId: 'compacting',
    }));
    const snapshot = {
      identity,
      status: 'idle' as const,
      messages: [],
      commands: [],
      compactionNoticeAt: 4,
    };
    onAgentEvent?.({
      type: 'snapshot',
      sessionId: 'compacting',
      partial: true,
      snapshotSeq: 10,
      sessions: [{ ...snapshot, compaction: 'running' }],
    });
    expect(store.getState().conversations.compacting).toMatchObject({
      compaction: 'running',
      compactionNoticeAt: 4,
    });
    onAgentEvent?.({
      type: 'snapshot',
      sessionId: 'compacting',
      partial: true,
      snapshotSeq: 11,
      sessions: [snapshot],
    });
    expect(store.getState().conversations.compacting.compaction).toBeUndefined();
    store.getState().selectConversation('parent');
  });

  it('切到已有半截权威正文的会话仍要 snapshot，不打尾窗', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        partial: {
          ...state.conversations.parent,
          id: 'partial',
          started: true,
          spawning: false,
          status: 'idle',
          sessionFile: '/tmp/partial.jsonl',
          messages: [{ role: 'assistant', content: [{ type: 'text', text: '前半' }] }],
        },
      },
      order: ['parent', 'partial'],
      activeId: 'parent',
    }));
    requestSnapshot.mockClear();
    readParentHistoryTail.mockClear();
    sessionsModule.useSessionsStore.getState().selectConversation('partial');
    expect(requestSnapshot).toHaveBeenCalledWith('partial');
    expect(readParentHistoryTail).not.toHaveBeenCalled();
  });

  it('切到空窗可 resume 会话仍走尾窗 + snapshot', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        empty: {
          ...state.conversations.parent,
          id: 'empty',
          started: false,
          spawning: false,
          status: 'idle',
          sessionFile: '/tmp/empty.jsonl',
          messages: [],
          historyLoadAttempted: undefined,
        },
      },
      order: ['parent', 'empty'],
      activeId: 'parent',
    }));
    requestSnapshot.mockClear();
    readParentHistoryTail.mockClear();
    sessionsModule.useSessionsStore.getState().selectConversation('empty');
    expect(requestSnapshot).toHaveBeenCalledWith('empty');
    expect(readParentHistoryTail).toHaveBeenCalledWith('empty');
  });

  it('切到失败且空窗的已启动 coworker 仍要 snapshot，不能只剩红字', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, started: true, activeTabId: undefined },
        child: {
          ...state.conversations.parent,
          id: 'child',
          parentId: 'parent',
          started: true,
          spawning: false,
          status: 'failed' as const,
          error: 'Codex error: The usage limit has been reached',
          sessionFile: '/tmp/child.jsonl',
          messages: [],
        },
      },
      activeId: 'parent',
    }));
    requestSnapshot.mockClear();
    readParentHistoryTail.mockClear();
    readChildHistory.mockClear();
    sessionsModule.useSessionsStore.getState().selectTab('parent', 'child');
    expect(requestSnapshot).toHaveBeenCalledWith('child');
    expect(readParentHistoryTail).not.toHaveBeenCalled();
    expect(readChildHistory).not.toHaveBeenCalled();
  });

  function seedReleasable(id: string) {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        [id]: {
          ...state.conversations.parent,
          id,
          parentId: undefined,
          activeTabId: undefined,
          started: true,
          spawning: false,
          status: 'idle',
          generation: 'g1',
          lastSeq: 0,
          sessionFile: `/tmp/${id}.jsonl`,
          messages: [{ role: 'assistant', content: [{ type: 'text', text: '前半' }] }],
          customEntries: [{ kind: 'agent-completed', at: 1 } as never],
          historyBaseIndex: 3,
        },
      },
      order: ['parent', id],
      activeId: 'parent',
    }));
  }

  it('worker 释放冷会话（parent-ended）时清掉可能掉队的正文，切回走尾窗', () => {
    seedReleasable('released');
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        released: { ...state.conversations.released, historyLoadAttempted: true },
      },
    }));
    onAgentEvent?.({
      type: 'parent-ended',
      identity: { sessionId: 'released', generation: 'g1' },
      seq: 9,
      reason: 'evicted',
    });
    const released = sessionsModule.useSessionsStore.getState().conversations.released;
    expect(released.started).toBe(false);
    expect(released.messages).toEqual([]);
    expect(released.customEntries).toEqual([]);
    expect(released.historyBaseIndex).toBeUndefined();
    expect(released.historyLoadAttempted).toBeUndefined();
    readParentHistoryTail.mockClear();
    sessionsModule.useSessionsStore.getState().selectConversation('released');
    expect(readParentHistoryTail).toHaveBeenCalledWith('released');
  });

  it('worker 释放热会话（刚离开）时正文可信，保留', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    seedReleasable('warm');
    sessionsModule.useSessionsStore.getState().selectConversation('warm');
    sessionsModule.useSessionsStore.getState().selectConversation('parent');
    vi.setSystemTime(2_000);
    onAgentEvent?.({
      type: 'parent-ended',
      identity: { sessionId: 'warm', generation: 'g1' },
      seq: 9,
      reason: 'released',
    });
    const warm = sessionsModule.useSessionsStore.getState().conversations.warm;
    expect(warm.started).toBe(false);
    expect(warm.messages).toHaveLength(1);
    expect(warm.historyBaseIndex).toBe(3);
    vi.useRealTimers();
  });

  it('worker 释放冷会话清正文时留下最后活跃时刻，侧栏不回落到 createdAt', () => {
    seedReleasable('releasedAt');
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        releasedAt: {
          ...state.conversations.releasedAt,
          lastActiveAt: undefined,
          messages: [{ role: 'assistant', content: [], timestamp: 42_000 }],
        },
      },
    }));
    onAgentEvent?.({
      type: 'parent-ended',
      identity: { sessionId: 'releasedAt', generation: 'g1' },
      seq: 9,
      reason: 'evicted',
    });
    const released = sessionsModule.useSessionsStore.getState().conversations.releasedAt;
    expect(released.messages).toEqual([]);
    expect(released.lastActiveAt).toBe(42_000);
  });

  it('partial snapshot 不往冷会话灌正文，但 worker 持有即 started', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        phoneFed: {
          ...state.conversations.parent,
          id: 'phoneFed',
          parentId: undefined,
          activeTabId: undefined,
          started: false,
          spawning: false,
          status: 'idle',
          generation: undefined,
          sessionFile: '/tmp/phoneFed.jsonl',
          messages: [],
          customEntries: [],
        },
      },
      order: ['parent', 'phoneFed'],
      activeId: 'parent',
    }));
    onAgentEvent?.({
      type: 'snapshot',
      partial: true,
      sessions: [
        {
          identity: { sessionId: 'phoneFed', generation: 'g1' },
          status: 'idle',
          messages: [
            {
              role: 'assistant',
              content: [{ type: 'text', text: '手机灌进来的' }],
              timestamp: 77_000,
            },
          ],
          commands: [],
        },
      ],
    });
    const phoneFed = sessionsModule.useSessionsStore.getState().conversations.phoneFed;
    expect(phoneFed.messages).toEqual([]);
    expect(phoneFed.lastActiveAt).toBe(77_000);
    expect(phoneFed.started).toBe(true);
    expect(phoneFed.generation).toBe('g1');
  });

  it('冷会话正文本来就是空时，快照不清掉失败标记', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        emptyCold: {
          ...state.conversations.parent,
          id: 'emptyCold',
          parentId: undefined,
          activeTabId: undefined,
          started: true,
          spawning: false,
          status: 'idle',
          generation: 'g1',
          sessionFile: '/tmp/emptyCold.jsonl',
          messages: [],
          customEntries: [],
          historyLoadAttempted: true,
        },
      },
      order: ['parent', 'emptyCold'],
      activeId: 'parent',
    }));
    onAgentEvent?.({
      type: 'snapshot',
      partial: true,
      sessions: [
        {
          identity: { sessionId: 'emptyCold', generation: 'g1' },
          status: 'idle',
          messages: [],
          commands: [],
        },
      ],
    });
    expect(
      sessionsModule.useSessionsStore.getState().conversations.emptyCold.historyLoadAttempted
    ).toBe(true);
  });

  it('空 partial snapshot 带 sessionId：目标不在 worker 则收回 started，正在看就清空并读尾窗', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        gone: {
          ...state.conversations.parent,
          id: 'gone',
          parentId: undefined,
          activeTabId: undefined,
          started: true,
          spawning: false,
          status: 'idle',
          sessionFile: '/tmp/gone.jsonl',
          messages: [{ role: 'assistant', content: [{ type: 'text', text: '前半' }] }],
        },
      },
      order: ['parent', 'gone'],
      activeId: 'gone',
    }));
    readParentHistoryTail.mockClear();
    onAgentEvent?.({ type: 'snapshot', partial: true, sessionId: 'gone', sessions: [] });
    const gone = sessionsModule.useSessionsStore.getState().conversations.gone;
    expect(gone.started).toBe(false);
    expect(gone.messages).toEqual([]);
    expect(readParentHistoryTail).toHaveBeenCalledWith('gone');
  });

  it('空 partial snapshot 收回 started 时一并收口运行态，不留假审批与假任务', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        released: {
          ...state.conversations.parent,
          id: 'released',
          parentId: undefined,
          activeTabId: undefined,
          started: true,
          spawning: false,
          status: 'running',
          sessionFile: '/tmp/released.jsonl',
          messages: [{ role: 'assistant', content: [{ type: 'text', text: '前半' }] }],
          pendingApprovals: [{ id: 'approval-1' } as never],
          pendingAsks: [{ id: 'ask-1' } as never],
          toolOutputs: { call1: '半截输出' },
          toolDeadlineAt: { call1: Date.now() + 60_000 },
          compaction: { startedAt: Date.now() } as never,
          backgroundTasks: [{ id: 'task-1', status: 'running' } as never],
          subagents: [{ id: 'sg-1', status: 'running' } as never],
        },
      },
      order: ['parent', 'released'],
      activeId: 'parent',
    }));
    onAgentEvent?.({ type: 'snapshot', partial: true, sessionId: 'released', sessions: [] });
    const released = sessionsModule.useSessionsStore.getState().conversations.released;
    expect(released.started).toBe(false);
    expect(released.pendingApprovals).toEqual([]);
    expect(released.pendingAsks).toEqual([]);
    expect(released.toolOutputs).toEqual({});
    expect(released.toolDeadlineAt).toEqual({});
    expect(released.compaction).toBeUndefined();
    // 历史保留，但仍在跑的工作显示为失败
    expect(released.backgroundTasks?.map((task) => task.status)).toEqual(['failed']);
    expect(released.subagents?.map((agent) => agent.status)).toEqual(['failed']);
  });

  it('空 snapshot 清掉已尝试过的正文后仍会再读历史', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, activeTabId: 'watched-child' },
        'watched-child': {
          ...state.conversations.parent,
          id: 'watched-child',
          parentId: 'parent',
          started: true,
          spawning: false,
          status: 'idle',
          sessionFile: '/tmp/watched-child.jsonl',
          historyLoadAttempted: true,
          messages: [{ role: 'assistant', content: [{ type: 'text', text: '前半' }] }],
        },
      },
      activeId: 'parent',
    }));
    readChildHistory.mockResolvedValueOnce({
      ok: true,
      projection: {
        records: [{ type: 'safe-assistant-text', text: '补回', at: 1 }],
        partial: false,
      },
    } as never);
    onAgentEvent?.({
      type: 'snapshot',
      partial: true,
      sessionId: 'watched-child',
      sessions: [],
    });
    await vi.waitFor(() =>
      expect(
        sessionsModule.useSessionsStore.getState().conversations['watched-child'].messages
      ).toHaveLength(1)
    );
    expect(readChildHistory).toHaveBeenCalledWith('watched-child');
  });

  it('空 partial snapshot 带 sessionId：spawning 中的会话不动', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        reviving: {
          ...state.conversations.parent,
          id: 'reviving',
          parentId: undefined,
          activeTabId: undefined,
          started: true,
          spawning: true,
          status: 'idle',
          sessionFile: '/tmp/reviving.jsonl',
          messages: [{ role: 'assistant', content: [{ type: 'text', text: '前半' }] }],
        },
      },
      order: ['parent', 'reviving'],
      activeId: 'parent',
    }));
    onAgentEvent?.({ type: 'snapshot', partial: true, sessionId: 'reviving', sessions: [] });
    const reviving = sessionsModule.useSessionsStore.getState().conversations.reviving;
    expect(reviving.started).toBe(true);
    expect(reviving.messages).toHaveLength(1);
  });

  it('在会话里坐超 TTL 再离开，TTL 内后台 upsert 仍写入', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const template = sessionsModule.useSessionsStore.getState().conversations.parent;
    sessionsModule.useSessionsStore.setState({
      conversations: {
        stay: {
          ...template,
          id: 'stay',
          started: false,
          sessionFile: undefined,
          activeTabId: undefined,
          parentId: undefined,
          messages: [],
        },
        leave: {
          ...template,
          id: 'leave',
          started: true,
          sessionFile: '/tmp/leave.jsonl',
          status: 'running',
          generation: 'g1',
          lastSeq: 0,
          historyBaseIndex: undefined,
          activeTabId: undefined,
          parentId: undefined,
          messages: [{ role: 'assistant', content: [{ type: 'text', text: '前半' }] }],
        },
      },
      order: ['stay', 'leave'],
      activeId: 'stay',
    });
    sessionsModule.useSessionsStore.getState().selectConversation('leave');
    vi.setSystemTime(1_000 + MESSAGE_CACHE_TTL_MS + 1);
    sessionsModule.useSessionsStore.getState().selectConversation('stay');
    onAgentEvent?.({
      type: 'message-upsert',
      identity: { sessionId: 'leave', generation: 'g1' },
      seq: 1,
      index: 0,
      message: { role: 'assistant', content: [{ type: 'text', text: '后半' }] },
    });
    const message = sessionsModule.useSessionsStore.getState().conversations.leave.messages[0];
    expect((message.content[0] as { text: string }).text).toBe('后半');
  });

  describe('后台热会话流式合并', () => {
    const identity = { sessionId: 'stream', generation: '11111111-1111-4111-8111-111111111111' };
    const read = () => sessionsModule.useSessionsStore.getState().conversations.stream;
    function update(seq: number, text: string, stopReason = 'pending') {
      onAgentEvent?.({
        type: 'message-upsert',
        identity,
        seq,
        index: 1,
        message: { role: 'assistant', stopReason, content: [{ type: 'text', text }] },
      });
    }

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(10_000);
      const store = sessionsModule.useSessionsStore;
      const parent = store.getState().conversations.parent;
      store.setState({
        conversations: {
          parent,
          stream: {
            ...parent,
            id: identity.sessionId,
            title: 'stream',
            started: true,
            spawning: false,
            status: 'running',
            generation: identity.generation,
            lastSeq: 1,
            activeTabId: undefined,
            historyBaseIndex: undefined,
            messages: [
              { role: 'user', content: [{ type: 'text', text: 'go' }] },
              { role: 'assistant', stopReason: 'pending', content: [] },
            ],
          },
        },
        order: ['parent', 'stream'],
        activeId: 'stream',
      });
      store.getState().selectConversation('parent');
      requestSnapshot.mockClear();
    });

    function pendingCoworker() {
      const store = sessionsModule.useSessionsStore;
      const child = childIdentity(8);
      const readChild = () => store.getState().conversations[child.sessionId];
      const emit = (seq: number, text: string) =>
        onAgentEvent?.({
          type: 'message-upsert',
          identity: child,
          seq,
          index: 0,
          message: { role: 'assistant', stopReason: 'pending', content: [{ type: 'text', text }] },
        });
      store.setState(({ conversations }) => ({
        conversations: {
          ...conversations,
          parent: {
            ...conversations.parent,
            generation: child.parent.generation,
            lastSeq: 1,
            activeTabId: undefined,
            coworkerIds: [],
          },
        },
      }));
      onAgentEvent?.(reserve(8));
      onAgentEvent?.({
        type: 'child-ready',
        identity: child,
        seq: 2,
        sessionFile: '/tmp/child.jsonl',
      });
      store.getState().selectTab('parent', child.sessionId);
      onAgentEvent?.({ type: 'status', identity: child, seq: 3, status: 'running' });
      emit(4, 'start');
      store.getState().selectTab('parent');
      requestSnapshot.mockClear();
      emit(5, 'tail');
      expect(readChild().lastSeq).toBe(4);
      return { child, readChild, emit };
    }

    it('父会话先发 dismissed、子会话再发 child-ended，退场时仍能读到最后一段正文', () => {
      const { child, readChild } = pendingCoworker();
      onAgentEvent?.({
        type: 'coworker-update',
        identity: child.parent,
        seq: 2,
        coworker: {
          id: child.sessionId,
          name: child.instanceName,
          status: 'dismissed',
          createdAt: 0,
        },
      });
      expect(readChild()).toMatchObject({ started: false, historyOnly: true, lastSeq: 5 });
      onAgentEvent?.({ type: 'child-ended', identity: child, seq: 6, reason: 'dismissed' });
      vi.advanceTimersByTime(150);
      expect(readChild()).toMatchObject({ ended: true, lastSeq: 0 });
      expect(readChild().messages[0].content).toEqual([{ type: 'text', text: 'tail' }]);
      expect(readChild().snapshotOutOfSync).toBeFalsy();
    });

    it('切回热协作者标签先补齐正文，再用新序号校验快照', () => {
      const { child, readChild, emit } = pendingCoworker();
      sessionsModule.useSessionsStore.getState().selectTab('parent', child.sessionId);
      expect(readChild().messages[0].content).toEqual([{ type: 'text', text: 'tail' }]);
      expect(requestSnapshot).toHaveBeenCalledWith(child.sessionId, {
        generation: child.generation,
        lastSeq: 5,
      });
      emit(6, 'visible');
      expect(readChild().lastSeq).toBe(6);
    });

    it('开始只读观察时立即显示已到正文，观察期间不再合并', async () => {
      const { child, readChild, emit } = pendingCoworker();
      const store = sessionsModule.useSessionsStore;
      reloadConversation.mockResolvedValueOnce({ ok: false, error: 'unavailable' });
      const release = store.getState().acquireObservation(child.sessionId);
      try {
        expect(readChild().messages[0].content).toEqual([{ type: 'text', text: 'tail' }]);
        await store.getState().reloadConversation(child.sessionId);
        emit(6, 'observed');
        expect(readChild().lastSeq).toBe(6);
      } finally {
        release();
      }
    });

    it('手动重读先排空合并窗口，快照到达后按序重放在途更新', async () => {
      update(2, 'before');
      reloadConversation.mockImplementationOnce(async () => ({
        ok: true,
        source: 'live',
        seq: 2,
        snapshot: { identity, status: 'running', messages: read().messages, commands: [] },
      }));
      const pending = sessionsModule.useSessionsStore
        .getState()
        .reloadConversation(identity.sessionId);
      expect(read().messages[1].content).toEqual([{ type: 'text', text: 'before' }]);
      update(3, 'during');
      expect(read().lastSeq).toBe(3);
      expect(await pending).toBeNull();
      vi.advanceTimersByTime(150);
      expect(read().messages[1].content).toEqual([{ type: 'text', text: 'during' }]);
      expect(read().lastSeq).toBe(3);
    });

    function steerWhilePending() {
      const store = sessionsModule.useSessionsStore;
      store.setState(({ conversations }) => ({
        conversations: {
          ...conversations,
          stream: { ...conversations.stream, queuedMessages: [{ id: 'q', text: 'steer' }] },
        },
      }));
      update(2, 'tail');
      store.getState().steerQueued(identity.sessionId);
      expect(read().lastSeq).toBe(1);
      expect(read().messages[2]).toMatchObject({ role: 'user', optimistic: true });
    }

    it('合并窗口内插话追加的乐观尾巴保留在权威正文之后', async () => {
      steerWhilePending();
      const echo = read().messages[2];
      await vi.advanceTimersByTimeAsync(150);
      expect(read().messages[1].content).toEqual([{ type: 'text', text: 'tail' }]);
      expect(read().messages[2]).toBe(echo);
      expect(read().lastSeq).toBe(2);
    });

    it('插话被拒绝时回滚乐观尾巴，不丢失已收到的助手正文', async () => {
      vi.mocked(window.electronAPI.agent.steer).mockResolvedValueOnce({
        ok: false,
        error: 'rejected',
      });
      steerWhilePending();
      await vi.advanceTimersByTimeAsync(150);
      expect(read()).toMatchObject({
        started: false,
        status: 'failed',
        queuedMessages: [{ id: 'q' }],
      });
      expect(read().messages).toHaveLength(2);
      expect(read().messages[1].content).toEqual([{ type: 'text', text: 'tail' }]);
      expect(read().lastSeq).toBe(2);
    });

    it('长时间静默后首条可见输出立即续心跳，不让超时检查读到旧进度', () => {
      const store = sessionsModule.useSessionsStore;
      store.setState(({ conversations }) => ({
        conversations: {
          ...conversations,
          stream: { ...conversations.stream, lastOutputAt: Date.now() },
        },
      }));
      vi.advanceTimersByTime(119_990);
      update(2, '恢复输出');
      expect(read().lastOutputAt).toBe(Date.now());
      expect(read().lastSeq).toBe(2);
    });

    it('持续输出按窗口发布一次，保留实际输出时间与连续序号', () => {
      const published: number[] = [];
      const stop = sessionsModule.useSessionsStore.subscribe(({ conversations }) =>
        published.push(conversations.stream.lastSeq)
      );
      try {
        update(2, 'a');
        vi.advanceTimersByTime(32);
        update(3, 'ab');
        vi.advanceTimersByTime(32);
        update(4, 'ab');
        vi.advanceTimersByTime(56);
        expect(published).toEqual([4]);
        expect(read().lastOutputAt).toBe(10_032);
        expect(read().snapshotOutOfSync).toBeFalsy();
        expect(read().messages[1].content).toEqual([{ type: 'text', text: 'ab' }]);
      } finally {
        stop();
      }
    });

    it('当前会话仅在窗口失焦时合并，回焦同步交付并继续即时发布', () => {
      const originalWindow = window;
      const originalDocument = document;
      let focused = false;
      const host = Object.assign(new EventTarget(), window);
      vi.stubGlobal('window', host);
      vi.stubGlobal(
        'document',
        Object.assign(new EventTarget(), document, {
          visibilityState: 'visible',
          hasFocus: () => focused,
        })
      );
      const unbind = bindWindowActivity();
      try {
        sessionsModule.useSessionsStore.getState().selectConversation('stream');
        update(2, 'a');
        update(3, 'ab');
        expect(read().lastSeq).toBe(1);
        focused = true;
        host.dispatchEvent(new Event('focus'));
        expect(read().lastSeq).toBe(3);
        expect(read().messages[1].content).toEqual([{ type: 'text', text: 'ab' }]);
        update(4, 'abc');
        expect(read().lastSeq).toBe(4);
      } finally {
        unbind();
        vi.stubGlobal('window', originalWindow);
        vi.stubGlobal('document', originalDocument);
      }
    });

    it('切回时按最新水位请求快照，前台后续更新不等待', () => {
      update(2, 'a');
      update(3, 'ab');
      sessionsModule.useSessionsStore.getState().selectConversation('stream');
      expect(requestSnapshot).toHaveBeenCalledWith('stream', {
        generation: identity.generation,
        lastSeq: 3,
      });
      expect(read().lastSeq).toBe(3);
      update(4, 'abc');
      expect(read().lastSeq).toBe(4);
    });

    it('先交付正文再处理结构事件，真实跳号保留脱节标记', () => {
      update(2, 'before');
      onAgentEvent?.({ type: 'tool-output', identity, seq: 3, toolCallId: 'tool', output: 'ok' });
      expect(read().messages[1].content).toEqual([{ type: 'text', text: 'before' }]);
      expect(read().toolOutputs.tool).toBe('ok');
      expect(read().snapshotOutOfSync).toBeFalsy();
      update(4, 'next');
      update(6, 'gap');
      expect(read().lastSeq).toBe(6);
      expect(read().snapshotOutOfSync).toBe(true);
      update(7, 'finished', 'stop');
      vi.advanceTimersByTime(150);
      expect(read().messages[1].content).toEqual([{ type: 'text', text: 'finished' }]);
    });

    it('等待时替换会话代次，旧正文不得覆盖新一代', () => {
      update(2, 'old');
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          stream: { ...read(), generation: 'new', lastSeq: 0, messages: [] },
        },
      }));
      vi.advanceTimersByTime(150);
      expect(read().messages).toEqual([]);
      expect(read().lastSeq).toBe(0);
    });

    it('本地更换代次但复用旧消息引用，新一代的连续序号不能被旧批次吞掉', () => {
      update(2, 'old');
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          stream: { ...read(), generation: 'new', lastSeq: 2 },
        },
      }));
      onAgentEvent?.({
        type: 'message-upsert',
        identity: { ...identity, generation: 'new' },
        seq: 3,
        index: 1,
        message: {
          role: 'assistant',
          stopReason: 'pending',
          content: [{ type: 'text', text: 'new' }],
        },
      });
      vi.advanceTimersByTime(150);
      expect(read().messages[1].content).toEqual([{ type: 'text', text: 'new' }]);
      expect(read().lastSeq).toBe(3);
    });

    it('快照覆盖正在合并的消息，后续定时器不会让旧正文复活', () => {
      update(2, 'old');
      onAgentEvent?.({
        type: 'snapshot',
        partial: true,
        snapshotSeq: 3,
        sessionId: identity.sessionId,
        sessions: [
          {
            identity,
            status: 'running',
            messages: [{ role: 'assistant', content: [{ type: 'text', text: 'snapshot' }] }],
            commands: [],
          },
        ],
      });
      vi.advanceTimersByTime(150);
      expect(read().messages).toHaveLength(1);
      expect(read().messages[0].content).toEqual([{ type: 'text', text: 'snapshot' }]);
      expect(read().lastSeq).toBe(3);
    });

    it('受限于四个连续增量，定时器尚未执行也发布，并保留本地编辑', () => {
      update(2, 'a');
      update(3, 'ab');
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          stream: { ...read(), title: 'local title' },
        },
      }));
      update(4, 'abc');
      update(5, 'abcd');
      expect(read().lastSeq).toBe(5);
      expect(read().title).toBe('local title');
      expect(read().messages[1].content).toEqual([{ type: 'text', text: 'abcd' }]);
    });

    it('独立的审批与派发通道在显示状态前先发布对应会话的正文', () => {
      const child = { ...childIdentity(1), ...identity };
      update(2, 'requested');
      onCapabilityAsk?.({
        child,
        turnId: 'turn-1',
        requestId: '123e4567-e89b-42d3-a456-426614174030',
        capabilityId: 'providers.oauth.login',
        summary: 'Open browser authorization',
        host: { kind: 'oauth-login', providerId: 'anthropic', providerLabel: 'Anthropic' },
      });
      expect(read().lastSeq).toBe(2);
      expect(read().pendingCapabilityAsks).toHaveLength(1);
      update(3, 'dispatched');
      onDispatchEvent?.({
        dispatchId: '123e4567-e89b-42d3-a456-426614174060',
        child,
        mainSeq: 1,
        phase: 'running',
      });
      expect(read().lastSeq).toBe(3);
    });

    it('正文跨过热缓存期限已被驱逐时不写回', () => {
      vi.advanceTimersByTime(MESSAGE_CACHE_TTL_MS - 30);
      update(2, 'late');
      vi.advanceTimersByTime(150);
      expect(read().messages).toEqual([]);
      expect(read().snapshotOutOfSync).toBe(true);
    });
  });

  it('连续切 coworker 时，已过 TTL 的正文马上清掉，不等下一次满 TTL', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const template = sessionsModule.useSessionsStore.getState().conversations.parent;
    const body = (text: string) => [
      { role: 'assistant' as const, content: [{ type: 'text' as const, text }] },
    ];
    sessionsModule.useSessionsStore.setState({
      conversations: {
        parent: {
          ...template,
          id: 'parent',
          parentId: undefined,
          activeTabId: undefined,
          coworkerIds: ['cw-a', 'cw-b'],
          messages: body('parent-body'),
        },
        'cw-a': {
          ...template,
          id: 'cw-a',
          parentId: 'parent',
          activeTabId: undefined,
          messages: body('a-body'),
        },
        'cw-b': {
          ...template,
          id: 'cw-b',
          parentId: 'parent',
          activeTabId: undefined,
          messages: body('b-body'),
        },
      },
      order: ['parent'],
      activeId: 'parent',
    });
    const store = sessionsModule.useSessionsStore.getState();
    // 先钉住当前视图再写正文，避免沿用上一个测试留下的过期盖章。
    try {
      store.selectTab('parent', undefined);
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            activeTabId: undefined,
            messages: body('parent-body'),
          },
          'cw-a': { ...state.conversations['cw-a'], messages: body('a-body') },
          'cw-b': { ...state.conversations['cw-b'], messages: body('b-body') },
        },
      }));
      store.selectTab('parent', 'cw-a');
      // 若 cw-b 还带着过期盖章，上面这次切换会清掉它；补回后再离开，才算仍在 TTL 内。
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          'cw-b': { ...state.conversations['cw-b'], messages: body('b-body') },
        },
      }));
      store.selectTab('parent', 'cw-b');
      vi.setSystemTime(10_000 + MESSAGE_CACHE_TTL_MS);
      store.selectTab('parent', undefined);

      const conversations = sessionsModule.useSessionsStore.getState().conversations;
      expect(conversations['cw-a'].messages).toEqual([]);
      expect(conversations['cw-b'].messages).toEqual(body('b-body'));
      expect(conversations.parent.messages).toEqual(body('parent-body'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('冷会话的可见输出仍续 lastOutputAt（节流），正文不落地，用户消息不算', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const template = sessionsModule.useSessionsStore.getState().conversations.parent;
    sessionsModule.useSessionsStore.setState({
      conversations: {
        stay: {
          ...template,
          id: 'stay',
          started: false,
          sessionFile: undefined,
          activeTabId: undefined,
          parentId: undefined,
          messages: [],
        },
        bgRun: {
          ...template,
          id: 'bgRun',
          started: true,
          sessionFile: '/tmp/bgRun.jsonl',
          status: 'running',
          generation: 'g1',
          lastSeq: 0,
          lastOutputAt: 1_000,
          historyBaseIndex: undefined,
          activeTabId: undefined,
          parentId: undefined,
          messages: [],
        },
      },
      order: ['stay', 'bgRun'],
      activeId: 'stay',
    });
    const upsert = (
      seq: number,
      message: Extract<RendererAgentEvent, { type: 'message-upsert' }>['message']
    ) =>
      onAgentEvent?.({
        type: 'message-upsert',
        identity: { sessionId: 'bgRun', generation: 'g1' },
        seq,
        index: seq - 1,
        message,
      });
    const bgRun = () => sessionsModule.useSessionsStore.getState().conversations.bgRun;

    vi.setSystemTime(60_000);
    upsert(1, { role: 'user', content: [{ type: 'text', text: 'hi' }] });
    expect(bgRun().lastOutputAt).toBe(1_000);

    upsert(2, { role: 'assistant', content: [{ type: 'text', text: 'working' }] });
    expect(bgRun().messages).toEqual([]);
    expect(bgRun().lastOutputAt).toBe(60_000);

    vi.setSystemTime(62_000);
    upsert(3, { role: 'assistant', content: [{ type: 'text', text: 'working more' }] });
    expect(bgRun().lastOutputAt).toBe(60_000);
  });

  it('冷会话新消息推进 lastActiveAt，侧栏时间不停在冷却那一刻', () => {
    const template = sessionsModule.useSessionsStore.getState().conversations.parent;
    sessionsModule.useSessionsStore.setState({
      conversations: {
        stay: { ...template, id: 'stay', activeTabId: undefined, parentId: undefined },
        coldRun: {
          ...template,
          id: 'coldRun',
          started: true,
          sessionFile: '/tmp/coldRun.jsonl',
          status: 'running',
          generation: 'g1',
          lastSeq: 0,
          lastActiveAt: 5_000,
          activeTabId: undefined,
          parentId: undefined,
          messages: [],
        },
      },
      order: ['stay', 'coldRun'],
      activeId: 'stay',
    });
    const upsert = (seq: number, timestamp: number) =>
      onAgentEvent?.({
        type: 'message-upsert',
        identity: { sessionId: 'coldRun', generation: 'g1' },
        seq,
        index: seq - 1,
        message: { role: 'assistant', content: [{ type: 'text', text: 'x' }], timestamp },
      });
    const coldRun = () => sessionsModule.useSessionsStore.getState().conversations.coldRun;

    upsert(1, 9_000);
    expect(coldRun().messages).toEqual([]);
    expect(coldRun().lastActiveAt).toBe(9_000);
    upsert(2, 3_000);
    expect(coldRun().lastActiveAt).toBe(9_000);
  });
});

describe('manual conversation reload', () => {
  beforeAll(async () => {
    settingsModule ??= await import('../settings');
    sessionsModule ??= await import('./index');
  });

  beforeEach(async () => {
    reloadConversation.mockReset();
    if (!sessionsModule.useSessionsStore.getState().conversations.parent) {
      nextConversationId = 'parent';
      sourceProjection = {
        projects: [
          { projectId: 'project', canonicalPath: '/workspace', state: 'active', version: 1 },
        ],
        conversations: [],
      };
      sessionsModule.useSessionsStore.setState({
        conversations: {},
        order: [],
        activeId: null,
        pendingAgentPrefill: undefined,
      });
      settingsModule.useSettingsStore.setState({
        projects: [{ id: 'project', name: 'Project', path: '/workspace' }],
      });
      await seedParent();
    }
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        live: {
          ...state.conversations.parent,
          id: 'live',
          parentId: undefined,
          activeTabId: undefined,
          started: true,
          spawning: false,
          status: 'running',
          generation: 'g1',
          lastSeq: 5,
          draftText: 'unsent draft',
          messages: [{ role: 'assistant', content: [{ type: 'text', text: 'stale' }] }],
        },
      },
      order: ['parent', 'live'],
      activeId: 'live',
    }));
  });

  const liveResult = (seq: number, text: string): ConversationReloadResult => ({
    ok: true,
    source: 'live',
    seq,
    snapshot: {
      identity: { sessionId: 'live', generation: 'g1' },
      status: 'running',
      messages: [{ role: 'assistant', content: [{ type: 'text', text }] }],
      commands: [],
    },
  });
  const textsOf = (id: string) =>
    sessionsModule.useSessionsStore
      .getState()
      .conversations[id].messages.map((message) => (message.content[0] as { text: string }).text);

  it('成功：权威正文替换，草稿与 started 保留，返回 null', async () => {
    const before =
      sessionsModule.useSessionsStore.getState().conversations.live.fileMutationRev ?? 0;
    reloadConversation.mockResolvedValue(liveResult(9, 'fresh'));
    const error = await sessionsModule.useSessionsStore.getState().reloadConversation('live');
    expect(error).toBeNull();
    expect(reloadConversation).toHaveBeenCalledWith('live');
    const live = sessionsModule.useSessionsStore.getState().conversations.live;
    expect(textsOf('live')).toEqual(['fresh']);
    expect(live.fileMutationRev).toBe(before + 1);
    expect(live.draftText).toBe('unsent draft');
    expect(live.started).toBe(true);
    expect(live.lastSeq).toBe(9);
    expect(live.reloading).toBeUndefined();
  });

  it('在途：reloading 标记，同会话并发合并为一次 IPC', async () => {
    let resolveReload: ((value: ConversationReloadResult) => void) | undefined;
    reloadConversation.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveReload = resolve;
        })
    );
    const first = sessionsModule.useSessionsStore.getState().reloadConversation('live');
    const second = sessionsModule.useSessionsStore.getState().reloadConversation('live');
    expect(sessionsModule.useSessionsStore.getState().conversations.live.reloading).toBe(true);
    expect(reloadConversation).toHaveBeenCalledTimes(1);
    resolveReload?.(liveResult(9, 'fresh'));
    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(sessionsModule.useSessionsStore.getState().conversations.live.reloading).toBeUndefined();
  });

  it('在途期间到达的实时事件既即时上屏，也在快照落地后按水位重放', async () => {
    let resolveReload: ((value: ConversationReloadResult) => void) | undefined;
    reloadConversation.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveReload = resolve;
        })
    );
    const pending = sessionsModule.useSessionsStore.getState().reloadConversation('live');
    onAgentEvent?.({
      type: 'message-upsert',
      identity: { sessionId: 'live', generation: 'g1' },
      seq: 10,
      index: 1,
      message: { role: 'assistant', content: [{ type: 'text', text: 'after' }] },
    });
    expect(textsOf('live')).toEqual(['stale', 'after']);
    resolveReload?.(liveResult(9, 'fresh'));
    await pending;
    expect(textsOf('live')).toEqual(['fresh', 'after']);
    expect(sessionsModule.useSessionsStore.getState().conversations.live.lastSeq).toBe(10);
  });

  it('失败：正文不变，返回错误原因', async () => {
    reloadConversation.mockResolvedValue({ ok: false, error: 'History file is missing.' });
    const error = await sessionsModule.useSessionsStore.getState().reloadConversation('live');
    expect(error).toBe('History file is missing.');
    expect(textsOf('live')).toEqual(['stale']);
    expect(sessionsModule.useSessionsStore.getState().conversations.live.reloading).toBeUndefined();
  });

  it('会话在途中被删除：结果丢弃，不复活', async () => {
    let resolveReload: ((value: ConversationReloadResult) => void) | undefined;
    reloadConversation.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveReload = resolve;
        })
    );
    const pending = sessionsModule.useSessionsStore.getState().reloadConversation('live');
    sessionsModule.useSessionsStore.setState((state) => {
      const { live: _live, ...rest } = state.conversations;
      return { conversations: rest, order: ['parent'], activeId: 'parent' };
    });
    resolveReload?.(liveResult(9, 'fresh'));
    await pending;
    expect(sessionsModule.useSessionsStore.getState().conversations.live).toBeUndefined();
  });

  it('IPC 抛异常：当失败处理，不留 reloading', async () => {
    reloadConversation.mockRejectedValue(new Error('ipc down'));
    const error = await sessionsModule.useSessionsStore.getState().reloadConversation('live');
    expect(error).toBe('ipc down');
    expect(sessionsModule.useSessionsStore.getState().conversations.live.reloading).toBeUndefined();
  });
});

describe('withdraw undelivered messages', () => {
  beforeEach(async () => {
    await seedParent();
    agentRewind.mockClear();
    agentPrompt.mockClear();
  });

  it('等待中断期间撤回的队列项不能再被后台发送', async () => {
    const store = sessionsModule.useSessionsStore;
    store.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          status: 'running',
          queuedMessages: [{ id: 'q1', text: 'cancel me' }],
        },
      },
    }));
    const pending = store.getState().interruptAndSendQueued('parent', 'q1');
    store.getState().withdrawMessage('parent', { kind: 'queue', id: 'q1' });
    store.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          status: 'idle',
        },
      },
    }));
    await pending;
    expect(agentPrompt).not.toHaveBeenCalled();
    expect(store.getState().conversations.parent.messages).toEqual([]);
    expect(store.getState().conversations.parent.draftText).toBe('cancel me');
  });

  it('撤回本地队列并恢复附件，保留已有草稿、历史和计划', () => {
    const store = sessionsModule.useSessionsStore;
    const image = { data: 'aW1hZ2U=', mimeType: 'image/png' };
    store.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          draftText: 'existing',
          draftImages: [image],
          planState: {
            active: false,
            executing: { planId: 'plan', title: 'Plan', text: 'steps' },
            resolutions: { plan: 'approved' },
          },
          messages: [
            {
              role: 'toolResult',
              content: [],
              todos: [
                { content: 'done', status: 'completed' },
                { content: 'next', status: 'pending' },
              ],
            },
          ],
          queuedMessages: [
            { id: 'q1', text: 'continue', images: [image] },
            { id: 'q2', text: 'keep' },
          ],
        },
      },
    }));
    const before = store.getState().conversations.parent;
    store.getState().withdrawMessage('parent', { kind: 'queue', id: 'q1' });
    const after = store.getState().conversations.parent;
    expect(after.queuedMessages).toEqual([{ id: 'q2', text: 'keep' }]);
    expect(after).toMatchObject({
      draftText: 'existing\n\ncontinue',
      draftImages: [image, image],
      draftAppend: true,
    });
    expect(after.messages).toBe(before.messages);
    expect(after.planState).toBe(before.planState);
    expect(agentRewind).not.toHaveBeenCalled();
    expect(agentPrompt).not.toHaveBeenCalled();
    store.getState().withdrawMessage('parent', { kind: 'queue', id: 'q1' });
    expect(store.getState().conversations.parent).toBe(after);
    store.getState().clearDraft('parent');
    expect(store.getState().conversations.parent.draftAppend).toBeUndefined();
  });

  it.each(['rejected', 'pending', 'persisted'])(
    '只撤回明确拒收的精确投递，不靠失败状态推测（%s）',
    (delivery) => {
      const store = sessionsModule.useSessionsStore;
      const echo = {
        role: 'user' as const,
        content: [{ type: 'text' as const, text: 'continue' }],
        optimistic: true,
        deliveryId: 'd1',
        deliveryRejected: delivery !== 'pending',
        ...(delivery === 'persisted' ? { entryId: 'entry' } : {}),
      };
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            status: 'failed',
            messages: [echo, { ...echo, deliveryId: 'd2' }],
          },
        },
      }));
      const before = store.getState().conversations.parent;
      store.getState().withdrawMessage('parent', { kind: 'delivery', id: 'd1' });
      const after = store.getState().conversations.parent;
      if (delivery === 'rejected') {
        expect(after.messages).toEqual([before.messages[1]]);
        expect(after.draftText).toBe('continue');
        expect(after.draftAppend).toBe(true);
      } else expect(after).toBe(before);
      expect(agentRewind).not.toHaveBeenCalled();
    }
  );
});

const rewindMessages = () =>
  ['one', 'two'].map((text) => ({
    role: 'user' as const,
    entryId: `entry-${text}`,
    content: [{ type: 'text' as const, text }],
  }));

function emitRewindSnapshot(sessionId = 'parent') {
  onAgentEvent?.({
    type: 'snapshot',
    partial: true,
    sessions: [
      {
        identity: { sessionId, generation: 'g-ready' },
        status: 'idle',
        messages: rewindMessages(),
        commands: [],
      },
    ],
  });
}

function enableRewindResumeModel() {
  settingsModule.useSettingsStore.setState({
    projects: [{ id: 'project', name: 'Project', path: '/workspace' }],
    providers: [
      {
        id: 'p1',
        name: 'p1',
        api: 'openai-completions',
        apiKey: 'k',
        baseUrl: 'https://example.test/v1',
        enabled: true,
        models: [{ id: 'm1' }],
      },
    ],
    defaultModel: { providerId: 'p1', modelId: 'm1' },
  });
}

describe('rewind 在 failed 状态放行、running 仍拦截', () => {
  beforeAll(async () => {
    settingsModule = await import('../settings');
    sessionsModule = await import('./index');
  });

  beforeEach(async () => {
    agentRewind.mockClear();
    agentSpawn.mockClear();
    agentSpawn.mockResolvedValue({ ok: true });
    nextConversationId = 'parent';
    sourceProjection = {
      projects: [
        {
          projectId: 'project',
          canonicalPath: '/workspace',
          state: 'active',
          version: 1,
        },
      ],
      conversations: [],
    };
    sessionsModule.useSessionsStore.setState({
      conversations: {},
      order: [],
      activeId: null,
      pendingAgentPrefill: undefined,
    });
    settingsModule.useSettingsStore.setState({
      projects: [{ id: 'project', name: 'Project', path: '/workspace' }],
    });
    await seedParent();
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, messages: rewindMessages() },
      },
    }));
  });

  it('status:failed 时调用 window.electronAPI.agent.rewind', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'failed' as const,
          generation: 'g1',
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    expect(agentRewind).toHaveBeenCalledWith('parent', 'entry-two', false);
  });

  it.each([false, true])(
    '未确认继续不裁剪进度、不唤醒或下发回退（restoreFiles=%s）',
    (restoreFiles) => {
      const messages = [
        { role: 'user', entryId: 'execute', content: [{ type: 'text' as const, text: 'execute' }] },
        {
          role: 'toolResult',
          toolName: 'todo',
          content: [],
          todos: [{ content: 'done', status: 'completed' as const }],
        },
        { role: 'user', optimistic: true, content: [{ type: 'text' as const, text: 'continue' }] },
      ];
      sessionsModule.useSessionsStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            started: true,
            spawning: false,
            status: 'failed',
            messages,
          },
        },
      }));
      sessionsModule.useSessionsStore.getState().rewind('parent', 0, restoreFiles);
      expect(agentRewind).not.toHaveBeenCalled();
      expect(agentSpawn).not.toHaveBeenCalled();
      const after = sessionsModule.useSessionsStore.getState().conversations.parent;
      expect(after.messages).toEqual(messages);
      expect(after.rewinding).toBeFalsy();
      expect(after.restoringFiles).toBeFalsy();
    }
  );

  it('回退已确认目标使用 ID，后面的未确认消息不使 worker 选错轮次', () => {
    const messages = [
      { role: 'user', entryId: 'execute', content: [] },
      { role: 'user', entryId: 'continue', content: [] },
      { role: 'user', optimistic: true, content: [] },
    ];
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'failed',
          messages,
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 1, false);
    expect(agentRewind).toHaveBeenCalledWith('parent', 'continue', false);
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual([
      messages[0],
    ]);
  });

  it.each(['rejected', 'offline'])(
    '回退投递失败恢复原进度，不留下乐观截断（%s）',
    async (error) => {
      const store = sessionsModule.useSessionsStore;
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, started: true, spawning: false, status: 'idle' },
        },
      }));
      const { messages, fileMutationRev } = store.getState().conversations.parent;
      if (error === 'rejected') agentRewind.mockResolvedValueOnce({ ok: false, error });
      else agentRewind.mockRejectedValueOnce(new Error(error));
      store.getState().rewind('parent', 0, true);
      await vi.waitFor(() => {
        const after = store.getState().conversations.parent;
        expect(after.messages).toEqual(messages);
        expect(after.fileMutationRev).toBe((fileMutationRev ?? 0) + 2);
        expect(after.rewinding).toBeFalsy();
        expect(after.restoringFiles).toBeFalsy();
        expect(after.error).toBe(error);
      });
    }
  );

  it('热会话回退立刻截掉目标 user 及之后，不空等 worker', () => {
    const user = (text: string) => ({
      role: 'user' as const,
      entryId: `entry-${text}`,
      content: [{ type: 'text' as const, text }],
    });
    const assistant = (text: string) => ({
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text }],
    });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'g1',
          messages: [user('one'), assistant('a'), user('two'), assistant('b')],
        },
      },
    }));
    const revisionBefore =
      sessionsModule.useSessionsStore.getState().workspaceRevisionByConversation.parent ?? 0;
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    expect(agentRewind).toHaveBeenCalledWith('parent', 'entry-two', false);
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual([
      user('one'),
      assistant('a'),
    ]);
    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      draftText: 'two',
      rewinding: true,
      restoringFiles: undefined,
    });
    expect(sessionsModule.useSessionsStore.getState().workspaceRevisionByConversation.parent).toBe(
      revisionBefore + 1
    );
  });

  it('回退第一条：时间线空窗，不把空窗当缺正文去拉快照', () => {
    requestSnapshot.mockClear();
    const user = (text: string) => ({
      role: 'user' as const,
      entryId: `entry-${text}`,
      content: [{ type: 'text' as const, text }],
    });
    const assistant = (text: string) => ({
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text }],
    });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'g1',
          historyLoadAttempted: undefined,
          messages: [user('first'), assistant('a'), user('second'), assistant('b')],
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 1, false);
    const conversation = sessionsModule.useSessionsStore.getState().conversations.parent;
    expect(conversation.messages).toEqual([]);
    expect(conversation.draftText).toBe('first');
    expect(conversation.historyLoadAttempted).toBe(true);
    onAgentEvent?.({
      type: 'messages-truncated',
      identity: { sessionId: 'parent', generation: 'g1' },
      seq: 1,
      length: 0,
    });
    expect(requestSnapshot).not.toHaveBeenCalled();
  });

  it('尾窗内回退第一条：补前缀快照，不把更长的旧会话写回', () => {
    requestSnapshot.mockClear();
    const user = (text: string) => ({
      role: 'user' as const,
      entryId: `entry-${text}`,
      content: [{ type: 'text' as const, text }],
    });
    const assistant = (text: string) => ({
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text }],
    });
    const prefix = [user('kept-a'), assistant('kept-b')];
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'g1',
          historyBaseIndex: 40,
          messages: [user('first-in-window'), assistant('a'), user('second'), assistant('b')],
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 1, false);
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual([]);
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.historyBaseIndex).toBe(
      40
    );
    onAgentEvent?.({
      type: 'messages-truncated',
      identity: { sessionId: 'parent', generation: 'g1' },
      seq: 1,
      length: 40,
    });
    expect(requestSnapshot).toHaveBeenCalledWith('parent');
    onAgentEvent?.({
      type: 'snapshot',
      partial: true,
      sessions: [
        {
          identity: { sessionId: 'parent', generation: 'g1' },
          status: 'idle',
          messages: prefix,
          commands: [],
        },
      ],
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual(
      prefix
    );
    onAgentEvent?.({
      type: 'snapshot',
      partial: true,
      sessions: [
        {
          identity: { sessionId: 'parent', generation: 'g1' },
          status: 'idle',
          messages: [...prefix, ...Array.from({ length: 40 }, (_, i) => user(`stale-${i}`))],
          commands: [],
        },
      ],
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual(
      prefix
    );
  });

  it('尾窗内回退最后一条也要补前缀快照', () => {
    requestSnapshot.mockClear();
    vi.setSystemTime(Date.now() + 3_000);
    const user = (text: string) => ({
      role: 'user' as const,
      entryId: `entry-${text}`,
      content: [{ type: 'text' as const, text }],
    });
    const assistant = (text: string) => ({
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text }],
    });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'g1',
          historyBaseIndex: 40,
          messages: [user('first-in-window'), assistant('a'), user('second'), assistant('b')],
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual([
      user('first-in-window'),
      assistant('a'),
    ]);
    onAgentEvent?.({
      type: 'messages-truncated',
      identity: { sessionId: 'parent', generation: 'g1' },
      seq: 1,
      length: 42,
    });
    expect(requestSnapshot).toHaveBeenCalledWith('parent');
    vi.useRealTimers();
  });

  it('回退中的全量快照不能把刚裁掉的旧会话写回', () => {
    const user = (text: string) => ({
      role: 'user' as const,
      entryId: `entry-${text}`,
      content: [{ type: 'text' as const, text }],
    });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'g1',
          messages: [user('one'), user('two')],
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual([
      user('one'),
    ]);
    onAgentEvent?.({
      type: 'snapshot',
      partial: true,
      sessions: [
        {
          identity: { sessionId: 'parent', generation: 'g1' },
          status: 'idle',
          messages: [user('one'), user('two'), user('stale')],
          commands: [],
        },
      ],
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent.messages).toEqual([
      user('one'),
    ]);
  });

  it('对话+文件立刻标 restoringFiles，草稿不等 worker', () => {
    const user = (text: string) => ({
      role: 'user' as const,
      entryId: `entry-${text}`,
      content: [{ type: 'text' as const, text }],
    });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'g1',
          messages: [user('keep'), user('back')],
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, true);
    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      draftText: 'back',
      rewinding: true,
      restoringFiles: true,
    });
  });

  it('rewind-done 清 rewinding；filesRestored 清 restoringFiles；不覆盖已改草稿', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'idle' as const,
          generation: 'g1',
          messages: [
            { role: 'user', entryId: 'entry-keep', content: [{ type: 'text', text: 'keep' }] },
            { role: 'user', entryId: 'entry-back', content: [{ type: 'text', text: 'back' }] },
          ],
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, true);
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, draftText: 'edited' },
      },
    }));
    onAgentEvent?.({
      type: 'rewind-done',
      identity: { sessionId: 'parent', generation: 'g1' },
      seq: 1,
      editorText: 'back',
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      draftText: 'edited',
      rewinding: undefined,
      restoringFiles: true,
    });
    const revisionAfterRewind =
      sessionsModule.useSessionsStore.getState().workspaceRevisionByConversation.parent ?? 0;
    onAgentEvent?.({
      type: 'rewind-done',
      identity: { sessionId: 'parent', generation: 'g1' },
      seq: 2,
      filesRestored: true,
    });
    expect(sessionsModule.useSessionsStore.getState().conversations.parent).toMatchObject({
      draftText: 'edited',
      restoringFiles: undefined,
    });
    expect(sessionsModule.useSessionsStore.getState().workspaceRevisionByConversation.parent).toBe(
      revisionAfterRewind + 1
    );
  });

  it('status:running 时不调用 window.electronAPI.agent.rewind', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: false,
          status: 'running' as const,
          generation: 'g1',
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    expect(agentRewind).not.toHaveBeenCalled();
  });

  it('started 但仍 spawning（尚未 parent-ready）时不下发 rewind', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: true,
          status: 'idle' as const,
          generation: 'g1',
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    expect(agentRewind).not.toHaveBeenCalled();
  });

  it('热路径 spawning 时等待；空 snapshot 不发，含该会话 snapshot 后只发一次', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: true,
          status: 'idle' as const,
          sessionFile: '/tmp/cold.jsonl',
          generation: 'g-ready',
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    expect(agentRewind).not.toHaveBeenCalled();
    onAgentEvent?.({ type: 'snapshot', partial: true, sessions: [] });
    await Promise.resolve();
    expect(agentRewind).not.toHaveBeenCalled();
    emitRewindSnapshot();
    await vi.waitFor(() => expect(agentRewind).toHaveBeenCalledTimes(1));
    expect(agentRewind).toHaveBeenCalledWith('parent', 'entry-two', false);
  });

  it.each([false, true])(
    '等待恢复时绑定原 entryId，目标消失不替换成同位置消息（removed=%s）',
    async (removed) => {
      const store = sessionsModule.useSessionsStore;
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            started: true,
            spawning: true,
            status: 'idle',
            sessionFile: '/tmp/cold.jsonl',
          },
        },
      }));
      store.getState().rewind('parent', 0, true);
      const messages = [
        ...rewindMessages().filter((message) => !removed || message.entryId !== 'entry-two'),
        { role: 'user', entryId: 'new', content: [] },
      ];
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            messages,
            historyBaseIndex: 40,
            spawning: false,
          },
        },
      }));
      await Promise.resolve();
      await Promise.resolve();
      if (removed) {
        expect(agentRewind).not.toHaveBeenCalled();
        expect(store.getState().conversations.parent.messages).toEqual(messages);
      } else {
        expect(agentRewind).toHaveBeenCalledWith('parent', 'entry-two', true);
        expect(store.getState().conversations.parent.messages).toEqual([messages[0]]);
      }
    }
  );

  it('同一 tick 状态变 ready 后再 rewind 仍走 inFlight 不双发', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: true,
          spawning: true,
          status: 'idle' as const,
          sessionFile: '/tmp/cold.jsonl',
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    expect(agentRewind).not.toHaveBeenCalled();
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: { ...state.conversations.parent, spawning: false },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    expect(agentRewind).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(agentRewind).toHaveBeenCalledTimes(1));
  });

  it.each(['workspaceMigrating', 'worktreeMissing'] as const)(
    'ready 到实际下发之间出现 %s 时取消回退',
    async (flag) => {
      const store = sessionsModule.useSessionsStore;
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: {
            ...state.conversations.parent,
            started: true,
            spawning: true,
            status: 'idle' as const,
            sessionFile: '/tmp/cold.jsonl',
          },
        },
      }));
      store.getState().rewind('parent', 0, true);
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, spawning: false },
        },
      }));
      store.setState((state) => ({
        conversations: {
          ...state.conversations,
          parent: { ...state.conversations.parent, [flag]: true },
        },
      }));
      await Promise.resolve();
      expect(agentRewind).not.toHaveBeenCalled();
    }
  );

  it('冷加载历史主会话 spawn ack 不下发，含该会话 snapshot 后才 rewind', async () => {
    enableRewindResumeModel();
    let finishSpawn: ((value: { ok: true }) => void) | undefined;
    agentSpawn.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSpawn = resolve;
        })
    );
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: false,
          spawning: false,
          status: 'idle' as const,
          sessionFile: '/tmp/cold.jsonl',
          lastProviderId: 'p1',
          lastModelId: 'm1',
        },
        other: { ...state.conversations.parent, id: 'other', started: true },
      },
      activeId: 'other',
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 1, false);
    await vi.waitFor(() => expect(agentSpawn).toHaveBeenCalled());
    expect(agentRewind).not.toHaveBeenCalled();
    finishSpawn?.({ ok: true });
    await vi.waitFor(() =>
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.started).toBe(true)
    );
    expect(agentRewind).not.toHaveBeenCalled();
    emitRewindSnapshot();
    await vi.waitFor(() => expect(agentRewind).toHaveBeenCalledWith('parent', 'entry-one', false));
    expect(agentSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'parent', resumeFile: '/tmp/cold.jsonl' })
    );
    expect(agentRewind).not.toHaveBeenCalledWith('other', expect.anything(), expect.anything());
  });

  it('冷会话 resume 失败不下发 rewind', async () => {
    enableRewindResumeModel();
    agentSpawn.mockResolvedValueOnce({ ok: false });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: false,
          spawning: false,
          status: 'idle' as const,
          sessionFile: '/tmp/cold.jsonl',
          lastProviderId: 'p1',
          lastModelId: 'm1',
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    await vi.waitFor(() => expect(agentSpawn).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.status).toBe('failed')
    );
    expect(agentRewind).not.toHaveBeenCalled();
  });

  it('resume 期间目标 jsonl 被换掉或变 running 后不下发 rewind', async () => {
    enableRewindResumeModel();
    let finishSpawn: ((value: { ok: true }) => void) | undefined;
    agentSpawn.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSpawn = resolve;
        })
    );
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: false,
          spawning: false,
          status: 'idle' as const,
          sessionFile: '/tmp/cold.jsonl',
          lastProviderId: 'p1',
          lastModelId: 'm1',
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('parent', 0, false);
    await vi.waitFor(() => expect(agentSpawn).toHaveBeenCalled());
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          sessionFile: '/tmp/other.jsonl',
          status: 'running' as const,
        },
      },
    }));
    finishSpawn?.({ ok: true });
    await vi.waitFor(() =>
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.started).toBe(true)
    );
    expect(agentRewind).not.toHaveBeenCalled();
  });

  it('未恢复的 coworker / historyOnly 不唤醒也不 rewind', () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        child: {
          ...state.conversations.parent,
          id: 'child',
          parentId: 'parent',
          started: false,
          spawning: false,
          status: 'idle' as const,
          sessionFile: '/tmp/child.jsonl',
          historyOnly: true,
        },
        coworker: {
          ...state.conversations.parent,
          id: 'coworker',
          parentId: 'parent',
          started: false,
          spawning: false,
          status: 'idle' as const,
          sessionFile: '/tmp/coworker.jsonl',
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().rewind('child', 0, false);
    sessionsModule.useSessionsStore.getState().rewind('coworker', 0, false);
    expect(agentSpawn).not.toHaveBeenCalled();
    expect(agentRewind).not.toHaveBeenCalled();
  });

  it('冷加载主会话分支：先 resume，含该会话 snapshot 后才 fork', async () => {
    enableRewindResumeModel();
    agentFork.mockClear();
    let finishSpawn: ((value: { ok: true }) => void) | undefined;
    agentSpawn.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSpawn = resolve;
        })
    );
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: false,
          spawning: false,
          status: 'idle' as const,
          sessionFile: '/tmp/cold.jsonl',
          lastProviderId: 'p1',
          lastModelId: 'm1',
        },
      },
    }));
    nextConversationId = 'forked';
    const forked = sessionsModule.useSessionsStore.getState().forkFromMessage('parent', 1);
    await vi.waitFor(() =>
      expect(agentSpawn).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'parent', resumeFile: '/tmp/cold.jsonl' })
      )
    );
    finishSpawn?.({ ok: true });
    await vi.waitFor(() =>
      expect(sessionsModule.useSessionsStore.getState().conversations.parent.started).toBe(true)
    );
    expect(agentFork).not.toHaveBeenCalled();
    emitRewindSnapshot();
    await expect(forked).resolves.toBe('forked');
    expect(agentFork).toHaveBeenCalledWith('parent', 'forked', { userIndexFromEnd: 1 });
  });

  it('冷会话 resume 失败不 fork、不建分支会话', async () => {
    enableRewindResumeModel();
    agentFork.mockClear();
    agentSpawn.mockResolvedValueOnce({ ok: false });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        parent: {
          ...state.conversations.parent,
          started: false,
          spawning: false,
          status: 'idle' as const,
          sessionFile: '/tmp/cold.jsonl',
          lastProviderId: 'p1',
          lastModelId: 'm1',
        },
      },
    }));
    nextConversationId = 'forked';
    await expect(
      sessionsModule.useSessionsStore.getState().forkFromMessage('parent', 0)
    ).resolves.toBe(null);
    expect(agentFork).not.toHaveBeenCalled();
    expect(sessionsModule.useSessionsStore.getState().conversations.forked).toBeUndefined();
  });
});

describe('btw session send', () => {
  beforeAll(async () => {
    settingsModule ??= await import('../settings');
    sessionsModule ??= await import('./index');
  });

  beforeEach(async () => {
    agentPrompt.mockClear();
    agentSpawn.mockClear();
    btwSpawn.mockReset().mockResolvedValue({ ok: true });
    btwDispose.mockReset().mockResolvedValue({ ok: true });
    nextConversationId = 'parent';
    sourceProjection = {
      projects: [
        {
          projectId: 'project',
          canonicalPath: '/workspace',
          state: 'active',
          version: 1,
        },
      ],
      conversations: [],
    };
    sessionsModule.useSessionsStore.setState({
      conversations: {},
      order: [],
      activeId: null,
      pendingAgentPrefill: undefined,
    });
    settingsModule.useSettingsStore.setState({
      projects: [{ id: 'project', name: 'Project', path: '/workspace' }],
    });
    await seedParent();
  });

  it('send(conversationId) 旁路会话走 btw.spawn 且不切走主会话', async () => {
    const parentId = sessionsModule.useSessionsStore.getState().activeId!;
    settingsModule.useSettingsStore.setState({ loadLocalSkills: false });
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        [parentId]: {
          ...state.conversations[parentId],
          presetId: 'coding',
          approvalMode: 'supervised',
        },
      },
    }));
    sessionsModule.useSessionsStore.getState().ensureBtwConversation({
      id: 'btw-1',
      projectId: 'project',
      btwParentId: parentId,
      rolePrompt: 'You are aside',
    });
    await sessionsModule.useSessionsStore
      .getState()
      .send(
        'hello aside',
        { providerId: 'provider-1', modelId: 'model-1', cwd: '/workspace' },
        undefined,
        'btw-1'
      );
    expect(btwSpawn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'btw-1',
        parentConversationId: parentId,
        rolePrompt: 'You are aside',
        presetId: 'coding',
        approvalMode: 'supervised',
        loadLocalSkills: false,
      })
    );
    expect(agentSpawn).not.toHaveBeenCalled();
    expect(agentPrompt).toHaveBeenCalled();
    expect(sessionsModule.useSessionsStore.getState().activeId).toBe(parentId);
    expect(sessionsModule.useSessionsStore.getState().order).not.toContain('btw-1');
  });

  it('主会话前台时旁路仍应用 message-upsert，不因冷缓存丢正文', async () => {
    const parentId = sessionsModule.useSessionsStore.getState().activeId!;
    sessionsModule.useSessionsStore.getState().ensureBtwConversation({
      id: 'btw-1',
      projectId: 'project',
      btwParentId: parentId,
      rolePrompt: 'You are aside',
    });
    onAgentEvent?.({
      type: 'message-upsert',
      identity: { sessionId: 'btw-1', generation: 'g1' },
      seq: 1,
      index: 0,
      message: { role: 'assistant', content: [{ type: 'text', text: '旁路答完了' }] },
    });
    const messages = sessionsModule.useSessionsStore.getState().conversations['btw-1']?.messages;
    expect(messages?.some((message) => message.role === 'assistant')).toBe(true);
    expect(JSON.stringify(messages)).toContain('旁路答完了');
  });

  it('旁路首条 role 前缀 user upsert 消费乐观回显并上屏助手', async () => {
    const parentId = sessionsModule.useSessionsStore.getState().activeId!;
    sessionsModule.useSessionsStore.getState().ensureBtwConversation({
      id: 'btw-1',
      projectId: 'project',
      btwParentId: parentId,
      rolePrompt: 'You are aside',
    });
    await sessionsModule.useSessionsStore
      .getState()
      .send(
        '刚刚聊到什么工具',
        { providerId: 'provider-1', modelId: 'model-1', cwd: '/workspace' },
        undefined,
        'btw-1'
      );
    expect(
      sessionsModule.useSessionsStore
        .getState()
        .conversations['btw-1']?.messages.some((message) => message.optimistic)
    ).toBe(true);
    onAgentEvent?.({
      type: 'message-upsert',
      identity: { sessionId: 'btw-1', generation: 'g1' },
      seq: 1,
      index: 0,
      message: {
        role: 'user',
        content: [{ type: 'text', text: '<role>\nYou are aside\n</role>\n\n刚刚聊到什么工具' }],
      },
    });
    onAgentEvent?.({
      type: 'message-upsert',
      identity: { sessionId: 'btw-1', generation: 'g1' },
      seq: 2,
      index: 1,
      message: { role: 'assistant', content: [{ type: 'text', text: '用的是 bash' }] },
    });
    const messages = sessionsModule.useSessionsStore.getState().conversations['btw-1']?.messages;
    expect(messages?.some((message) => message.optimistic)).toBe(false);
    expect(messages?.some((message) => message.role === 'assistant')).toBe(true);
    expect(JSON.stringify(messages)).toContain('用的是 bash');
  });
});

describe('Plan 模式', () => {
  beforeAll(async () => {
    settingsModule ??= await import('../settings');
    sessionsModule ??= await import('./index');
  });

  beforeEach(async () => {
    nextConversationId = 'plan-parent';
    sourceProjection = {
      projects: [
        { projectId: 'project', canonicalPath: '/workspace', state: 'active', version: 1 },
      ],
      conversations: [],
    };
    sessionsModule.useSessionsStore.setState({
      conversations: {},
      order: [],
      activeId: null,
      pendingAgentPrefill: undefined,
    });
    settingsModule.useSettingsStore.setState({
      projects: [{ id: 'project', name: 'Project', path: '/workspace' }],
    });
    await seedParent();
    agentSpawn.mockClear();
    agentPrompt.mockClear();
    agentSetPlanMode.mockClear();
  });

  const conv = () => sessionsModule.useSessionsStore.getState().conversations['plan-parent'];
  const target = { providerId: 'provider-1', modelId: 'model-1', cwd: '/workspace' };

  it('手选计划或输入 /plan 都替换蜂群偏好，切回标准不再复活蜂群', async () => {
    const store = sessionsModule.useSessionsStore;
    const choose = store.getState().setExecutionMode;
    choose('plan-parent', 'swarm');
    choose('plan-parent', 'plan');
    expect(conv().planState?.active).toBe(true);
    expect(conv().swarmMode).toBeUndefined();
    choose('plan-parent', 'swarm');
    expect(conv().planState?.active).toBe(false);
    expect(conv().swarmMode).toBe(true);
    await store.getState().send('/plan', target);
    await store.getState().send('/plan off', target);
    expect(conv().planState?.active).toBe(false);
    expect(conv().swarmMode).toBeUndefined();
    expect(agentPrompt).not.toHaveBeenCalled();
  });

  it('切换计划被拒绝后恢复蜂群，但过期回包不覆盖新选择', async () => {
    const store = sessionsModule.useSessionsStore;
    store.setState((state) => ({
      conversations: { 'plan-parent': { ...state.conversations['plan-parent'], started: true } },
    }));
    const choose = store.getState().setExecutionMode;
    choose('plan-parent', 'swarm');
    agentSetPlanMode.mockResolvedValueOnce({ ok: false });
    choose('plan-parent', 'plan');
    await vi.waitFor(() => expect(conv().swarmMode).toBe(true));
    expect(conv().planState?.active).not.toBe(true);
    const result = Promise.withResolvers<{ ok: boolean }>();
    agentSetPlanMode.mockReturnValueOnce(result.promise);
    choose('plan-parent', 'plan');
    choose('plan-parent', 'standard');
    result.resolve({ ok: false });
    await result.promise;
    expect(conv().swarmMode).toBeUndefined();
    expect(conv().planState?.active).toBe(false);
  });

  it('未启动时 /plan 正文：开启 Plan 随 spawn 下发，正文照常发送', async () => {
    await sessionsModule.useSessionsStore.getState().send('/plan 帮我重构登录', target);
    expect(conv()?.planState?.active).toBe(true);
    expect(agentSetPlanMode).not.toHaveBeenCalled();
    expect(agentSpawn).toHaveBeenCalledWith(expect.objectContaining({ planMode: true }));
    expect(agentPrompt).toHaveBeenCalledWith(
      'plan-parent',
      '帮我重构登录',
      undefined,
      expect.anything()
    );
  });

  it('已启动时 /plan off 即时下发且不发消息；下发失败回滚', async () => {
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        'plan-parent': {
          ...state.conversations['plan-parent'],
          started: true,
          planState: { active: true, resolutions: {} },
        },
      },
    }));
    await sessionsModule.useSessionsStore.getState().send('/plan off', target);
    expect(agentSetPlanMode).toHaveBeenCalledWith('plan-parent', false);
    expect(agentPrompt).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(conv()?.planState?.active).toBe(false));

    agentSetPlanMode.mockResolvedValueOnce({ ok: false, error: 'stale' });
    sessionsModule.useSessionsStore.getState().setPlanMode('plan-parent', true);
    await vi.waitFor(() => expect(conv()?.planState?.active).toBe(false));
  });

  it('setPlanMode 失败回包晚于删除时不会复活会话', async () => {
    let finish!: (result: { ok: boolean; error?: string }) => void;
    const pending = new Promise<{ ok: boolean; error?: string }>((resolve) => {
      finish = resolve;
    });
    // 捕获回调完成态，也让旧实现中 partialize 半截会话的异常由测试接住。
    const then = vi.spyOn(pending, 'then');
    agentSetPlanMode.mockReturnValueOnce(pending);
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        'plan-parent': { ...state.conversations['plan-parent'], started: true },
      },
    }));
    sessionsModule.useSessionsStore.getState().setPlanMode('plan-parent', true);
    expect(conv()?.planState?.active).toBe(true);
    sessionsModule.useSessionsStore.getState().removeConversation('plan-parent');
    expect(conv()).toBeUndefined();

    finish({ ok: false, error: 'stale' });
    const completed = await Promise.allSettled([then.mock.results[0].value]);
    expect(conv()).toBeUndefined();
    expect(completed[0].status).toBe('fulfilled');
    expect(sessionsModule.useSessionsStore.getState().order).not.toContain('plan-parent');
  });
});

describe('会话静音', () => {
  beforeAll(async () => {
    settingsModule ??= await import('../settings');
    sessionsModule ??= await import('./index');
  });

  beforeEach(async () => {
    nextConversationId = 'mute-parent';
    sourceProjection = {
      projects: [
        { projectId: 'project', canonicalPath: '/workspace', state: 'active', version: 1 },
      ],
      conversations: [],
    };
    sessionsModule.useSessionsStore.setState({
      conversations: {},
      order: [],
      activeId: null,
      pendingAgentPrefill: undefined,
    });
    settingsModule.useSettingsStore.setState({
      projects: [{ id: 'project', name: 'Project', path: '/workspace' }],
      autoArchiveIdleDays: 0,
    });
    await seedParent();
    sessionsModule.useSessionsStore.setState((state) => {
      const parent = state.conversations['mute-parent'];
      return {
        conversations: {
          ...state.conversations,
          'mute-parent': {
            ...parent,
            unread: true,
            status: 'running',
            pendingApprovals: [
              { requestId: 'apr-1', tool: 'bash', kind: 'command', summary: 'pnpm test' },
            ],
            pendingAsks: [{ requestId: 'ask-1', question: '继续吗？' }],
            messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }],
          },
          'mute-parent::cw-x': {
            ...parent,
            id: 'mute-parent::cw-x',
            parentId: 'mute-parent',
            title: 'child',
          },
        },
        order: ['mute-parent'],
        activeId: 'mute-parent',
      };
    });
    agentSetSessionMuted.mockClear();
  });

  const conv = (id: string) => sessionsModule.useSessionsStore.getState().conversations[id];

  it('静音后立刻通知 main；正文、状态、未读、审批与提问都不动', () => {
    sessionsModule.useSessionsStore.getState().toggleMuteConversation('mute-parent');
    const muted = conv('mute-parent');
    expect(muted?.muted).toBe(true);
    expect(muted?.unread).toBe(true);
    expect(muted?.status).toBe('running');
    expect(muted?.pendingApprovals).toHaveLength(1);
    expect(muted?.pendingAsks).toHaveLength(1);
    expect(muted?.messages).toHaveLength(1);
    expect(agentSetSessionMuted).toHaveBeenCalledWith('mute-parent', true);

    sessionsModule.useSessionsStore.getState().toggleMuteConversation('mute-parent');
    expect(conv('mute-parent')?.muted).toBeUndefined();
    expect(conv('mute-parent')?.unread).toBe(true);
    expect(agentSetSessionMuted).toHaveBeenLastCalledWith('mute-parent', false);
  });

  it('子会话不能单独静音，静音根会话即覆盖子会话', () => {
    sessionsModule.useSessionsStore.getState().toggleMuteConversation('mute-parent::cw-x');
    expect(conv('mute-parent::cw-x')?.muted).toBeUndefined();
    expect(agentSetSessionMuted).not.toHaveBeenCalled();

    sessionsModule.useSessionsStore.getState().toggleMuteConversation('mute-parent');
    expect(agentSetSessionMuted).toHaveBeenCalledTimes(1);
    expect(agentSetSessionMuted).toHaveBeenCalledWith('mute-parent', true);
  });

  it('归档清掉静音并告诉 main；取消归档不回填静音', () => {
    sessionsModule.useSessionsStore.getState().toggleMuteConversation('mute-parent');
    agentSetSessionMuted.mockClear();
    sessionsModule.useSessionsStore.getState().toggleArchiveConversation('mute-parent');
    expect(conv('mute-parent')?.archived).toBe(true);
    expect(conv('mute-parent')?.muted).toBeUndefined();
    expect(agentSetSessionMuted).toHaveBeenCalledWith('mute-parent', false);

    agentSetSessionMuted.mockClear();
    sessionsModule.useSessionsStore.getState().toggleArchiveConversation('mute-parent');
    expect(conv('mute-parent')?.archived).toBeUndefined();
    expect(conv('mute-parent')?.muted).toBeUndefined();
    expect(agentSetSessionMuted).not.toHaveBeenCalled();
  });

  it('闲置自动归档同样清掉静音', async () => {
    sessionsModule.useSessionsStore.getState().toggleMuteConversation('mute-parent');
    agentSetSessionMuted.mockClear();
    const now = Date.now();
    sessionsModule.useSessionsStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        'mute-parent': {
          ...state.conversations['mute-parent'],
          status: 'idle',
          unread: false,
          pendingAsks: [],
          pendingApprovals: [],
          lastActiveAt: now - 10 * 86_400_000,
        },
      },
      activeId: null,
    }));
    settingsModule.useSettingsStore.setState({ autoArchiveIdleDays: 1 });
    await sessionsModule.useSessionsStore.getState().autoArchiveStaleConversations(now);
    expect(conv('mute-parent')?.archived).toBe(true);
    expect(conv('mute-parent')?.muted).toBeUndefined();
    expect(agentSetSessionMuted).toHaveBeenCalledWith('mute-parent', false);
  });

  it('删除清掉静音并告诉 main', () => {
    sessionsModule.useSessionsStore.getState().toggleMuteConversation('mute-parent');
    agentSetSessionMuted.mockClear();
    sessionsModule.useSessionsStore.getState().removeConversation('mute-parent');
    expect(conv('mute-parent')).toBeUndefined();
    expect(agentSetSessionMuted).toHaveBeenLastCalledWith('mute-parent', false);
  });

  it('静音随 partialize 持久化，未静音不写这个字段', () => {
    sessionsModule.useSessionsStore.getState().toggleMuteConversation('mute-parent');
    const state = sessionsModule.useSessionsStore.getState();
    const persisted = cachedPartializeSessions({
      conversations: state.conversations,
      order: state.order,
      activeId: state.activeId,
    });
    expect(persisted.conversations['mute-parent']?.muted).toBe(true);
    expect(persisted.conversations['mute-parent']?.messages).toEqual([]);
    expect(persisted.conversations['mute-parent']?.pendingAsks).toEqual([]);

    sessionsModule.useSessionsStore.getState().toggleMuteConversation('mute-parent');
    const cleared = cachedPartializeSessions({
      conversations: sessionsModule.useSessionsStore.getState().conversations,
      order: state.order,
      activeId: state.activeId,
    });
    expect(cleared.conversations['mute-parent']?.muted).toBeUndefined();
  });
});
