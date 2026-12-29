import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type ChildSessionIdentity, SYSTEM_ASSISTANT_DISPLAY_NAME } from '@shared/builtinAgents';
import type { CapabilityReceipt } from '@shared/capabilities/types';
import type {
  AgentControlThinkingLevel,
  AgentSessionCustomEntry,
  DispatchMainEvent,
  RendererAgentEvent,
  ResolvedAgentTypeSpawnConfig,
  SubagentModelOption,
} from '@shared/types/agent';
import {
  parseAgentCommand,
  parseAgentWorkerEvent,
  parseChildConversationMetadata,
} from '@shared/types/agent';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickChildReasoningOverride, resolveChildReasoning } from '../../agent/childReasoning';
import { ActiveConversationRegistry } from './activeConversationRegistry';
import { AgentDispatchService, selectHiredAgentType } from './agentDispatchService';
import { resolveModelSelection, resolveSubagentModelSelection } from './agentHost';
import { AgentSessionIndex } from './agentSessionIndex';
import { SourceAuthorityRegistry } from './sourceAuthorityRegistry';

const worktrees = vi.hoisted(() => new Map<string, { path: string }>());
const busyWorktrees = vi.hoisted(() => new Set<string>());
vi.mock('../../agent/index?modulePath', () => ({ default: '/tmp/agent.js' }));
vi.mock('./modelDirectory', () => ({
  getModelDirectorySnapshot: () => ({ revision: 0, generatedAt: 0, providers: [] }),
  onModelDirectoryChanged: () => () => {},
}));
vi.mock('../ipc/settings', () => ({
  readSettings: () => ({
    'enso-settings': {
      state: {
        providers: [
          {
            id: 'canonical-id',
            name: 'Human Name',
            api: 'openai-completions',
            baseUrl: 'https://example.test/v1',
            apiKey: 'fixture',
            enabled: true,
            models: [
              { id: 'family/model' },
              { id: 'on-preset' },
              { id: 'off-preset', reasoning: 'on', thinkingLevels: ['low', 'high'] },
              { id: 'low-preset', reasoning: 'on', thinkingLevels: ['low', 'high'] },
              { id: 'no-reasoning', reasoning: 'off' },
              { id: 'limited', thinkingLevels: ['minimal', 'low'] },
            ],
          },
        ],
        subagentModelsEnabled: true,
        subagentModels: [
          { modelId: 'family/model', thinkingLevel: 'high' },
          { modelId: 'on-preset', reasoning: 'on' },
          { modelId: 'off-preset', reasoning: 'off' },
          { modelId: 'low-preset', reasoning: 'on', thinkingLevel: 'low' },
          { modelId: 'no-reasoning', reasoning: 'on', thinkingLevel: 'high' },
          { modelId: 'limited', reasoning: 'on', thinkingLevel: 'high' },
        ].map((entry) => ({
          id: entry.modelId,
          providerId: 'canonical-id',
          description: '',
          ...entry,
        })),
      },
    },
  }),
}));
vi.mock('../ipc/worktree', () => ({
  sessionWorktree: (conversationId: string) => worktrees.get(conversationId),
  sessionWorktreeBusy: (conversationId: string) => busyWorktrees.has(conversationId),
}));

const roots: string[] = [];
afterEach(() => {
  worktrees.clear();
  busyWorktrees.clear();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('selectHiredAgentType', () => {
  const builtinWorker = {
    typeKey: 'builtin:worker' as const,
    displayName: 'worker',
    description: 'builtin',
    source: 'builtin' as const,
    locked: false,
    canDisable: true,
    canEdit: false,
  };
  const customWorker = {
    typeKey: 'custom:14478e0b-5089-4801-967e-0adeadfb4813' as const,
    displayName: 'worker',
    description: 'custom',
    source: 'custom' as const,
    locked: false,
    canDisable: false,
    canEdit: true,
  };

  it('未指定类型时选内置 worker', () => {
    expect(selectHiredAgentType([builtinWorker])?.typeKey).toBe('builtin:worker');
  });

  it('同名自定义类型换掉 builtin:worker 后，未指定类型仍选到 worker', () => {
    expect(selectHiredAgentType([customWorker])?.typeKey).toBe(customWorker.typeKey);
  });

  it('内置仍在时不改用同名自定义类型', () => {
    expect(selectHiredAgentType([customWorker, builtinWorker])?.typeKey).toBe('builtin:worker');
  });

  it('显式未知类型不回退到 worker', () => {
    expect(selectHiredAgentType([customWorker], 'reviewer')).toBeUndefined();
  });
});

interface SetupOptions {
  /** 注入持久化会话状态（settings.json 的 enso-conversations.state） */
  persistedState?: (conversationId: string) => Record<string, unknown>;
  /** 覆盖 resolveAgentType（模拟类型已删） */
  resolveAgentTypeError?: string;
  allowsModelOverride?: boolean;
  modelMode?: 'fixed' | 'agent_pick' | 'follow';
  brokenBinding?: boolean;
  unavailableProvider?: string;
  typeThinking?: Pick<ResolvedAgentTypeSpawnConfig, 'reasoning' | 'thinkingLevel'>;
  readCredentials?: () => Promise<ReadonlySet<string>>;
  /** 跳过写入 draft selection，模拟新对话尚未选过模型 */
  persistSelection?: boolean;
  resolveDefaultModel?: () => { providerId: string; modelId: string } | null;
  scratch?: boolean;
  rejectChild?: string;
}

async function setup(
  proofOverride?: (proof: ResolvedAgentTypeSpawnConfig) => Partial<ResolvedAgentTypeSpawnConfig>,
  options: SetupOptions = {}
) {
  const root = path.join(process.cwd(), 'temp', `dispatch-${crypto.randomUUID()}`);
  const projectPath = path.join(root, options.scratch ? 'scratch' : 'project');
  mkdirSync(projectPath, { recursive: true });
  roots.push(root);
  const authority = new SourceAuthorityRegistry({ registryFile: path.join(root, 'registry.json') });
  const scratch = options.scratch ? authority.ensureScratchProject(projectPath) : undefined;
  const project = scratch
    ? { accepted: true as const, value: scratch }
    : authority.createProject({ requestId: 'p', path: projectPath });
  if (!project.accepted) throw new Error(project.error);
  const conversation = authority.createConversation({
    requestId: 'c',
    projectId: project.value.projectId,
    projectVersion: project.value.version,
  });
  if (!conversation.accepted) throw new Error(conversation.error);
  const selected =
    options.persistSelection === false
      ? conversation
      : authority.updateSelection({
          requestId: 's',
          conversationId: conversation.value.conversationId,
          version: conversation.value.version,
          selection: { providerId: 'provider', modelId: 'model' },
        });
  if (!selected.accepted) throw new Error(selected.error);
  let persistedConversationId = '';
  const index = new AgentSessionIndex({
    readSettings: () =>
      options.persistedState && persistedConversationId
        ? {
            'enso-conversations': {
              state: options.persistedState(persistedConversationId),
            },
          }
        : null,
  });
  persistedConversationId = conversation.value.conversationId;
  const bindings = new ActiveConversationRegistry({
    authority,
    sessionIndex: index,
    isMainWebContents: (id) => id === 1,
    ...(options.resolveDefaultModel ? { resolveDefaultModel: options.resolveDefaultModel } : {}),
  });
  bindings.selectConversation(1, selected.value.conversationId);
  const parentBinding = bindings.bindSource(1, { requestId: 'bind' });
  if (!parentBinding.accepted) throw new Error(parentBinding.error);
  const selection = bindings.registerModelSelection(
    1,
    {
      parentBindingId: parentBinding.parentBindingId,
      selection: { providerId: 'provider', modelId: 'model' },
    },
    true
  );
  if (!selection.accepted) throw new Error(selection.error);
  const config: ResolvedAgentTypeSpawnConfig = {
    typeKey: 'agent:enso',
    displayName: 'Enso',
    description: 'Built in',
    spawnSpecId: crypto.randomUUID(),
    systemPrompt: 'safe',
    model: Object.assign(
      {
        api: 'openai-completions' as const,
        baseUrl: 'https://example.com',
        apiKey: 'key',
        modelId: 'model',
      },
      { settingsProviderId: 'provider' }
    ),
    tools: 'enso-locked',
    skillPaths: [],
    skillBindingIds: [],
    mcpServers: [],
    mcpBindingIds: [],
    systemPromptHash: 'hash',
    lockedProfileId: 'enso-locked-v1',
  };
  const mainEvents: DispatchMainEvent[] = [];
  const rendererEvents: RendererAgentEvent[] = [];
  const customEntries: AgentSessionCustomEntry[] = [];
  const spawnParentCalls: Array<{ sessionId: string; cwd: string }> = [];
  const childConfigs: ResolvedAgentTypeSpawnConfig[] = [];
  const spawnChildCalls: Array<{
    identity: ChildSessionIdentity;
    cwd: string;
    providerId: string;
    modelId: string;
    resumeFile?: string;
  }> = [];
  const resumeCoworkerCalls: Array<{
    parent: { sessionId: string; generation: string };
    coworkerId: string;
    name: string;
    agentType?: string;
    resumeFile: string;
  }> = [];
  const capabilityBindings: ChildSessionIdentity[] = [];
  const terminatedGenerations: ChildSessionIdentity[] = [];
  const promptedTasks: string[] = [];
  const dismissedChildren: ChildSessionIdentity[] = [];
  const resolveModel = (providerId: string, modelId: string) => ({
    ok: providerId !== options.unavailableProvider,
    selection: {
      ref: { providerId, modelId },
      runtimeRef: { providerId: 'runtime', modelId },
      config: { ...config.model, settingsProviderId: providerId, modelId },
    },
  });
  const toolsFor = (typeKey: string) =>
    typeKey === 'agent:enso' ? ['enso_capabilities', 'enso_app', 'ask_user'] : ['read'];
  let service!: AgentDispatchService;
  service = new AgentDispatchService({
    registerCapabilityInvocation: (context) => {
      capabilityBindings.push(context.child);
      return true;
    },
    terminateGeneration: (child) => {
      terminatedGenerations.push(child);
    },
    sourceRegistry: bindings,
    sessionIndex: index,
    readStoredOauthCredentialKeys: options.readCredentials ?? (async () => new Set()),
    emitRendererEvent: (event) => rendererEvents.push(event),
    emitDispatchEvent: (_owner, event) => mainEvents.push(event),
    host: {
      registrySnapshot: () => ({
        revision: 1,
        candidates: [
          {
            kind: 'agent-type',
            id: 'agent:enso',
            typeKey: 'agent:enso',
            displayName: SYSTEM_ASSISTANT_DISPLAY_NAME,
            description: 'Built in',
            source: 'system',
            locked: true,
            canDisable: false,
            canEdit: false,
          },
          {
            kind: 'agent-type',
            id: 'builtin:reviewer',
            typeKey: 'builtin:reviewer',
            displayName: 'reviewer',
            description: 'Reviewer',
            source: 'builtin',
            locked: false,
            canDisable: true,
            canEdit: false,
          },
        ],
      }),
      resolveModel: (providerId, modelId, keys) =>
        providerId === 'canonical-id'
          ? resolveModelSelection(providerId, modelId, keys)
          : resolveModel(providerId, modelId),
      resolveSubagentModel: (name, keys) => {
        if (name === 'review-preset') return resolveModel('picked-provider', 'picked-model');
        return resolveSubagentModelSelection(name, keys);
      },
      resolveAgentType: (typeKey, parentModel, _keys, _parent, swarmModel) => {
        if (options.resolveAgentTypeError)
          return { ok: false, error: options.resolveAgentTypeError };
        if (options.brokenBinding && !swarmModel)
          return { ok: false, error: 'Fixed model unavailable' };
        const selected =
          swarmModel ??
          (options.modelMode === 'fixed'
            ? resolveModel('bound', 'reviewer').selection
            : parentModel);
        if (!selected) return { ok: false, error: 'No model available' };
        return {
          ok: true,
          config:
            typeKey === 'agent:enso'
              ? config
              : {
                  ...config,
                  ...options.typeThinking,
                  model: selected.config,
                  typeKey,
                  tools: 'readonly',
                  lockedProfileId: undefined,
                },
          expectedModel: selected.ref,
          modelMode: options.modelMode ?? 'follow',
          expectedToolIds: toolsFor(typeKey),
          allowsModelOverride: options.allowsModelOverride,
        };
      },
      spawnParent: (identity, request) => {
        spawnParentCalls.push({ sessionId: identity.sessionId, cwd: request.cwd });
        queueMicrotask(() =>
          service.observe({
            type: 'parent-ready',
            identity,
            seq: 1,
            sessionFile: path.join(root, 'parent.jsonl'),
            model: { providerId: 'provider', modelId: 'model' },
          })
        );
        return { ok: true };
      },
      spawnChild: (identity, cwd, spawnConfig, resumeFile, swarm) => {
        if (
          swarm &&
          !parseAgentCommand({ type: 'spawn-child', identity, cwd, config: spawnConfig, swarm })
        ) {
          return { ok: false, error: 'Worker rejected spawn-child protocol' };
        }
        childConfigs.push(spawnConfig);
        spawnChildCalls.push({
          identity,
          cwd,
          providerId: spawnConfig.model.settingsProviderId,
          modelId: spawnConfig.model.modelId,
          ...(resumeFile ? { resumeFile } : {}),
        });
        if (options.rejectChild) {
          const reason = options.rejectChild;
          queueMicrotask(() =>
            service.observe({ type: 'child-rejected', identity, seq: 0, reason })
          );
          return { ok: true };
        }
        const altered = proofOverride?.(config) ?? {};
        queueMicrotask(() => {
          const ready = {
            type: 'child-ready',
            identity,
            seq: 1,
            sessionFile: path.join(root, 'child.jsonl'),
            proof: {
              spawnSpecId: altered.spawnSpecId ?? config.spawnSpecId,
              typeKey: spawnConfig.typeKey,
              model: {
                providerId: (altered.model ?? spawnConfig.model).settingsProviderId,
                modelId: (altered.model ?? spawnConfig.model).modelId,
              },
              toolIds: toolsFor(spawnConfig.typeKey),
              loadedSkillBindingIds: config.skillBindingIds,
              loadedMcpBindingIds: config.mcpBindingIds,
              systemPromptHash: altered.systemPromptHash ?? config.systemPromptHash,
            },
          } as const;
          service.observe(swarm ? parseAgentWorkerEvent(ready)! : ready);
        });
        return { ok: true };
      },
      promptChild: (_identity, _requestId, task) => {
        promptedTasks.push(task.text);
        return { ok: true };
      },
      appendCustomEntry: (_identity, entry) => {
        customEntries.push(entry);
        return { ok: true };
      },
      dismissChild: (_parent, child) => {
        dismissedChildren.push(child);
        return { ok: true };
      },
      resumeCoworker: (parent, coworkerId, name, agentType, resumeFile) => {
        resumeCoworkerCalls.push({
          parent,
          coworkerId,
          name,
          ...(agentType ? { agentType } : {}),
          resumeFile,
        });
        return { ok: true };
      },
    },
  });
  return {
    service,
    conversationId: conversation.value.conversationId,
    selectionBindingId: selection.binding.selectionBindingId,
    mainEvents,
    rendererEvents,
    customEntries,
    bindings,
    index,
    spawnParentCalls,
    spawnChildCalls,
    childConfigs,
    resumeCoworkerCalls,
    capabilityBindings,
    terminatedGenerations,
    projectPath: project.value.canonicalPath,
    root,
    promptedTasks,
    dismissedChildren,
  };
}

describe('AgentDispatchService delta coordination', () => {
  it('rejects a busy workspace before any parent or child spawn', async () => {
    const fixture = await setup();
    busyWorktrees.add(fixture.conversationId);
    const result = await fixture.service.dispatch(
      {
        requestId: 'busy',
        selectionBindingId: fixture.selectionBindingId,
        typeKey: 'agent:enso',
        task: { text: 'task', images: [], fileMentions: [] },
      },
      1
    );
    expect(result.accepted).toBe(false);
    expect(fixture.spawnParentCalls).toEqual([]);
    expect(fixture.spawnChildCalls).toEqual([]);
  });

  it('uses the binding completed during credential lookup for cwd and file mentions', async () => {
    let finish!: () => void;
    const fixture = await setup(undefined, {
      readCredentials: () =>
        new Promise((resolve) => {
          finish = () => resolve(new Set());
        }),
    });
    const cwd = path.join(fixture.root, 'worktree');
    mkdirSync(cwd);
    writeFileSync(path.join(fixture.projectPath, 'file.txt'), 'wrong main content');
    writeFileSync(path.join(cwd, 'file.txt'), 'correct worktree content');
    const pending = fixture.service.dispatch(
      {
        requestId: 'late-binding',
        selectionBindingId: fixture.selectionBindingId,
        typeKey: 'agent:enso',
        task: {
          text: 'task',
          images: [],
          fileMentions: [{ id: 'file', relativePath: 'file.txt' }],
        },
      },
      1
    );
    worktrees.set(fixture.conversationId, { path: cwd });
    finish();
    expect((await pending).accepted).toBe(true);
    expect(fixture.spawnParentCalls[0].cwd).toBe(cwd);
    expect(fixture.spawnChildCalls[0].cwd).toBe(cwd);
    expect(fixture.promptedTasks[0]).toContain('correct worktree content');
    expect(fixture.promptedTasks[0]).not.toContain('wrong main content');
  });

  it('skips directory file mentions when snapshotting dispatch task text', async () => {
    const fixture = await setup();
    mkdirSync(path.join(fixture.projectPath, 'src'));
    writeFileSync(path.join(fixture.projectPath, 'note.txt'), 'note body');
    const result = await fixture.service.dispatch(
      {
        requestId: 'dir-mention',
        selectionBindingId: fixture.selectionBindingId,
        typeKey: 'agent:enso',
        task: {
          text: 'look at @src/ and @note.txt',
          images: [],
          fileMentions: [
            { id: 'src/', relativePath: 'src/' },
            { id: 'note.txt', relativePath: 'note.txt' },
          ],
        },
      },
      1
    );
    expect(result.accepted).toBe(true);
    expect(fixture.promptedTasks[0]).toContain('look at @src/ and @note.txt');
    expect(fixture.promptedTasks[0]).toContain('note body');
    expect(fixture.promptedTasks[0]).not.toContain('path="src/"');
  });

  it.each([true, false])(
    '冷 parent 首次 dispatch 按 root registry 选择 cwd（worktree=%s）',
    async (isolated) => {
      const fixture = await setup();
      const cwd = isolated ? path.join(fixture.root, 'worktree') : fixture.projectPath;
      mkdirSync(cwd, { recursive: true });
      if (isolated) worktrees.set(fixture.conversationId, { path: cwd });

      const result = await fixture.service.dispatch(
        {
          requestId: 'worktree-dispatch',
          selectionBindingId: fixture.selectionBindingId,
          typeKey: 'agent:enso',
          task: { text: 'do it', images: [], fileMentions: [] },
        },
        1
      );

      expect(result.accepted).toBe(true);
      expect(fixture.spawnParentCalls).toEqual([{ sessionId: fixture.conversationId, cwd }]);
      expect(fixture.spawnChildCalls).toHaveLength(1);
      expect(fixture.spawnChildCalls[0].cwd).toBe(cwd);
      expect(fixture.bindings.resolveParentSource(fixture.conversationId)?.parentProjectPath).toBe(
        fixture.projectPath
      );
    }
  );

  it('scratch 子会话与父会话用相同独立 cwd，忽略遗留 worktree (#184)', async () => {
    const fixture = await setup(undefined, { scratch: true });
    worktrees.set(fixture.conversationId, { path: '/wrong-worktree' });
    const result = await fixture.service.dispatch(
      {
        requestId: crypto.randomUUID(),
        selectionBindingId: fixture.selectionBindingId,
        typeKey: 'agent:enso',
        task: { text: 'help', images: [], fileMentions: [] },
      },
      1
    );
    expect(result.accepted).toBe(true);
    expect(fixture.spawnChildCalls[0]?.cwd).toBe(
      path.join(fixture.projectPath, fixture.conversationId)
    );
    expect(fixture.bindings.resolveParentSource(fixture.conversationId)?.parentProjectPath).toBe(
      fixture.projectPath
    );
  });

  it('新对话未写入 draft selection 时仍能按 binding 解析 spawn cwd', async () => {
    const fixture = await setup(undefined, {
      persistSelection: false,
      resolveDefaultModel: () => ({ providerId: 'provider', modelId: 'model' }),
    });
    const result = await fixture.service.dispatch(
      {
        requestId: 'draft-dispatch',
        selectionBindingId: fixture.selectionBindingId,
        typeKey: 'agent:enso',
        task: { text: 'do it', images: [], fileMentions: [] },
      },
      1
    );
    expect(result).toMatchObject({ accepted: true });
    expect(fixture.spawnParentCalls).toEqual([
      { sessionId: fixture.conversationId, cwd: fixture.projectPath },
    ]);
  });

  it('receipt 的每笔调用 requestId 与派发 requestId 不同时，完成通知仍带安全 summary', async () => {
    const { service, selectionBindingId, customEntries } = await setup();
    const result = await service.dispatch(
      {
        requestId: 'turn-1',
        selectionBindingId,
        typeKey: 'agent:enso',
        task: { text: 'do it', images: [], fileMentions: [] },
      },
      1
    );
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const child = result.child;
    // 生产形状：ensoApp 每笔 capability 调用自己 randomUUID()，与派发 requestId 无关。
    const callRequestId = 'capability-call-uuid';
    service.observeReceipt({
      type: 'receipt-started',
      child,
      turnId: 'turn-1',
      requestId: callRequestId,
      receiptId: 'r1',
      receiptSeq: 1,
      executionState: 'executing',
    });
    service.observe({ type: 'turn-completed', identity: child, seq: 2, turnId: 'turn-1' });
    service.observeReceipt({
      type: 'receipt-settled',
      child,
      turnId: 'turn-1',
      requestId: callRequestId,
      receiptId: 'r1',
      receiptSeq: 1,
      executionState: 'settled',
      receipt: {
        receiptId: 'r1',
        operationId: 'op',
        child,
        turnId: 'turn-1',
        requestId: callRequestId,
        capabilityId: 'appearance.theme',
        risk: 'reversible',
        subject: { kind: 'setting', id: 'theme', label: 'Application theme' },
        outcome: 'succeeded',
        summary: 'theme: system → dark',
        occurredAt: 1,
        sequence: 1,
      },
    });
    const completed = customEntries.filter((entry) => entry.kind === 'agent-completed');
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ receiptSummary: 'theme: system → dark' });
  });

  it('settles receipt + turn exactly once with strictly increasing Main seq', async () => {
    const { service, selectionBindingId, mainEvents, customEntries, bindings } = await setup();
    const result = await service.dispatch(
      {
        requestId: 'turn-1',
        selectionBindingId,
        typeKey: 'agent:enso',
        task: { text: 'do it', images: [], fileMentions: [] },
      },
      1
    );
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const child = result.child;
    service.observeReceipt({
      type: 'receipt-started',
      child,
      turnId: 'turn-1',
      requestId: 'turn-1',
      receiptId: 'r1',
      receiptSeq: 1,
      executionState: 'executing',
    });
    service.observe({ type: 'turn-completed', identity: child, seq: 2, turnId: 'turn-1' });
    expect(mainEvents.at(-1)?.phase).not.toBe('terminal');
    const receipt: CapabilityReceipt = {
      receiptId: 'r1',
      operationId: 'op',
      child,
      turnId: 'turn-1',
      requestId: 'turn-1',
      capabilityId: 'appearance.theme',
      risk: 'reversible',
      subject: { kind: 'setting', id: 'theme', label: 'Theme' },
      outcome: 'succeeded',
      summary: 'saved',
      occurredAt: 1,
      sequence: 1,
    };
    service.observeReceipt({
      type: 'receipt-settled',
      child,
      turnId: 'turn-1',
      requestId: 'turn-1',
      receiptId: 'r1',
      receiptSeq: 1,
      executionState: 'settled',
      receipt,
    });
    service.observeReceipt({
      type: 'receipt-settled',
      child,
      turnId: 'turn-1',
      requestId: 'turn-1',
      receiptId: 'r1',
      receiptSeq: 1,
      executionState: 'settled',
      receipt,
    });
    expect(mainEvents.filter((event) => event.phase === 'terminal')).toHaveLength(1);
    expect(mainEvents.map((event) => event.mainSeq)).toEqual(
      mainEvents.map((_event, index) => index + 1)
    );
    expect(customEntries.filter((entry) => entry.kind === 'agent-completed')).toHaveLength(1);
    const reboundParent = bindings.bindSource(1, { requestId: 'bind-again' });
    expect(reboundParent.accepted).toBe(true);
    if (!reboundParent.accepted) return;
    const reboundSelection = bindings.registerModelSelection(
      1,
      {
        parentBindingId: reboundParent.parentBindingId,
        selection: { providerId: 'provider', modelId: 'model' },
      },
      true
    );
    expect(reboundSelection.accepted).toBe(true);
    if (!reboundSelection.accepted) return;
    await expect(
      service.dispatch(
        {
          requestId: 'turn-2',
          selectionBindingId: reboundSelection.binding.selectionBindingId,
          typeKey: 'agent:enso',
          task: { text: 'again', images: [], fileMentions: [] },
        },
        1
      )
    ).resolves.toMatchObject({ accepted: true });
  });

  it('派发回合结束不撤销能力授权，child 生命周期结束才撤销', async () => {
    const { service, selectionBindingId, capabilityBindings, terminatedGenerations } =
      await setup();
    const result = await service.dispatch(
      {
        requestId: 'turn-1',
        selectionBindingId,
        typeKey: 'agent:enso',
        task: { text: 'do it', images: [], fileMentions: [] },
      },
      1
    );
    expect(result.accepted).toBe(true);
    if (!result.accepted) return;
    const child = result.child;
    expect(capabilityBindings).toHaveLength(1);
    // 派发轮结束只是本次任务收口；child 会话仍活着，后续轮次的 enso_app 调用必须继续可用
    service.observe({ type: 'turn-completed', identity: child, seq: 2, turnId: 'turn-1' });
    expect(terminatedGenerations).toHaveLength(0);
    // 真正的撤销边界是 child 结束
    service.observe({ type: 'child-ended', identity: child, seq: 3, reason: 'dismissed' });
    expect(terminatedGenerations).toEqual([child]);
  });

  it('rejects ordinary/locked child when exact spawn proof drifts', async () => {
    const { service, selectionBindingId } = await setup(() => ({ systemPromptHash: 'drifted' }));
    const result = await service.dispatch(
      {
        requestId: 'turn-2',
        selectionBindingId,
        typeKey: 'agent:enso',
        task: { text: 'do it', images: [], fileMentions: [] },
      },
      1
    );
    expect(result).toMatchObject({ accepted: false, code: 'dispatch-failed' });
  });
});

describe('parent-ready 级联恢复 child（§7.3）', () => {
  const INSTANCE_ID = '99999999-9999-4999-8999-999999999999';
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  /** 持久化形状：typed child（带 metadata）+ 工具直雇 legacy + 已 ended + 缺 sessionFile */
  function persistedState(conversationId: string) {
    const typedId = `${conversationId}::cw-${INSTANCE_ID}`;
    const legacyId = `${conversationId}::cw-bob`;
    const endedId = `${conversationId}::cw-ended`;
    const noFileId = `${conversationId}::cw-nofile`;
    return {
      conversations: {
        [conversationId]: { coworkerIds: [typedId, legacyId, endedId, noFileId] },
        [typedId]: {
          sessionFile: '/tmp/typed.jsonl',
          child: {
            parentId: conversationId,
            childGeneration: '77777777-7777-4777-8777-777777777777',
            agentTypeKey: 'agent:enso',
            agentInstanceId: INSTANCE_ID,
            agentInstanceName: 'Enso · 9999',
            dispatchOrigin: 'typed-mention',
            lockedProfileId: 'enso-locked-v1',
          },
        },
        [legacyId]: {
          sessionFile: '/tmp/bob.jsonl',
          coworkerName: 'bob',
          agentType: 'scout',
        },
        [endedId]: {
          ended: true,
          sessionFile: '/tmp/ended.jsonl',
          coworkerName: 'gone',
        },
        [noFileId]: { coworkerName: 'nofile' },
      },
    };
  }

  async function ready(fixture: Awaited<ReturnType<typeof setup>>, generation: string) {
    const identity = { sessionId: fixture.conversationId, generation };
    fixture.index.prepareParent(identity);
    fixture.service.observe({
      type: 'parent-ready',
      identity,
      seq: 1,
      sessionFile: path.join(fixture.root, 'parent.jsonl'),
      model: { providerId: 'provider', modelId: 'model' },
    });
    await settle();
    return identity;
  }

  describe('Swarm model selection', () => {
    async function prepare(options: SetupOptions, wrongModel = false) {
      const fixture = await setup(
        wrongModel
          ? (config) => ({ model: { ...config.model, modelId: 'unexpected' } })
          : undefined,
        options
      );
      const parent = await ready(fixture, crypto.randomUUID());
      const swarmChild = { swarmId: 'swarm-pick', memberName: 'qa', kind: 'verifier' } as const;
      const spawn = (input: {
        agentType?: string;
        model?: string;
        preferredModel?: string;
        preferredModelPreset?: SubagentModelOption['preset'];
        preferredThinking?: AgentControlThinkingLevel;
        defaultModel?: string;
        defaultThinking?: AgentControlThinkingLevel | null;
        thinking?: AgentControlThinkingLevel;
      }) =>
        fixture.service.spawnSwarmWorker({
          parentConversationId: parent.sessionId,
          cwd: fixture.projectPath,
          ...swarmChild,
          swarmChild,
          ...input,
        });
      return { ...fixture, spawn };
    }

    it.each([
      [{ defaultModel: 'role/ref', defaultThinking: 'xhigh' }, 'on', 'xhigh'],
      [{ defaultThinking: 'low' }, 'on', 'low'],
      [{ defaultThinking: 'off' }, 'off', undefined],
      [{ defaultThinking: 'off', thinking: 'high' }, 'on', 'high'],
      [{ defaultThinking: 'max', thinking: 'off' }, 'off', undefined],
      [{ defaultThinking: null }, undefined, undefined],
      [
        {
          preferredModel: 'role/ref',
          preferredThinking: 'medium',
          defaultModel: 'role/ref',
          defaultThinking: 'off',
        },
        'on',
        'medium',
      ],
      [
        { preferredModel: 'role/ref', defaultModel: 'role/ref', defaultThinking: 'high' },
        undefined,
        undefined,
      ],
      [
        {
          preferredModel: 'role/ref',
          preferredThinking: 'off',
          defaultModel: 'role/ref',
          defaultThinking: 'high',
        },
        'off',
        undefined,
      ],
    ] as const)(
      '角色档位只作用于会话，显式派发优先，不改模型能力 %j',
      async (input, enabled, level) => {
        const f = await prepare({});
        const result = await f.spawn(input);
        expect(result.thinking).toBe(enabled === 'off' ? 'off' : level);
        const config = f.childConfigs[0];
        expect(config.reasoning).toBe(enabled);
        expect(config.thinkingLevel).toBe(level);
        expect(config.model).not.toHaveProperty('reasoning');
        expect(config.model).not.toHaveProperty('thinkingLevel');
      }
    );

    it('角色默认档不覆盖固定类型或协调者指定的模型池预设', async () => {
      const fixed = await prepare({ modelMode: 'fixed' });
      await fixed.spawn({ defaultModel: 'role/ref', defaultThinking: 'max' });
      expect(fixed.childConfigs[0]).not.toHaveProperty('thinkingLevel');
      const pool = await prepare({});
      await pool.spawn({ model: 'Human Name/family/model', defaultThinking: 'off' });
      expect(pool.childConfigs[0].thinkingLevel).toBe('high');
      expect(pool.childConfigs[0]).not.toHaveProperty('reasoning');
    });

    it.each([
      ['off-preset', undefined, undefined, true, 'off'],
      ['low-preset', undefined, undefined, true, 'low'],
      ['on-preset', undefined, undefined, false, 'high'],
      ['family/model', undefined, undefined, false, 'off'],
      ['family/model', { reasoning: 'on' }, undefined, false, 'high'],
      ['low-preset', { reasoning: 'off' }, undefined, true, 'off'],
      ['low-preset', { thinkingLevel: 'high' }, undefined, false, 'high'],
      ['off-preset', { reasoning: 'off' }, 'high', true, 'high'],
      ['low-preset', { reasoning: 'on' }, 'off', true, 'off'],
    ] as const)(
      '按物理引用恢复池条目 %s，保留类型 %j 和派发 %s 的优先级（父开关 %s）',
      async (id, typeThinking, thinking, parentEnabled, expected) => {
        const first = await prepare({ typeThinking });
        const selected = await first.spawn({ model: `Human Name/${id}`, thinking });
        expect(selected.model).toBe(`canonical-id/${id}`);
        const next = await prepare({ typeThinking });
        const restored = await next.spawn({
          preferredModel: selected.model,
          preferredModelPreset: selected.modelPreset,
          preferredThinking: selected.thinking,
          defaultThinking: 'medium',
        });
        expect(restored.modelSource).toBe('restored');
        const initial = first.childConfigs[0];
        const resumed = next.childConfigs[0];
        expect(resumed.model).toEqual(initial.model);
        for (const config of [initial, resumed]) {
          const override = pickChildReasoningOverride(undefined, config, config.model);
          expect(resolveChildReasoning(override, parentEnabled, 'high').level).toBe(expected);
        }
        expect(resumed.reasoning).toBe(initial.reasoning);
        expect(resumed.thinkingLevel).toBe(initial.thinkingLevel);
        expect(restored.modelPreset).toEqual(selected.modelPreset);
      }
    );

    it('恢复时保留池条目的原始字段，仍以当前类型为先', async () => {
      const f = await prepare({ typeThinking: { thinkingLevel: 'high' } });
      const selected = await f.spawn({ model: 'Human Name/low-preset' });
      const preference = {
        preferredModel: selected.model,
        preferredModelPreset: selected.modelPreset,
        preferredThinking: selected.thinking,
      };
      const next = await prepare({ typeThinking: { reasoning: 'off' } });
      await next.spawn(preference);
      expect(next.childConfigs[0]).toMatchObject({ reasoning: 'off', thinkingLevel: 'low' });
    });

    it.each([undefined, 'new/model'])(
      '失效模型的预设和派发档位不跟到回退或新选模型 %s',
      async (model) => {
        const f = await prepare({ unavailableProvider: 'missing' });
        const result = await f.spawn({
          model,
          preferredModel: 'missing/old',
          preferredModelPreset: { reasoning: 'off' },
          preferredThinking: 'high',
          defaultModel: 'role/ref',
        });
        expect(result.model).toBe(model ?? 'role/ref');
        expect(result.modelPreset).toBeUndefined();
        expect(result.thinking).toBeUndefined();
        expect(f.childConfigs[0]).not.toHaveProperty('reasoning');
        expect(f.childConfigs[0]).not.toHaveProperty('thinkingLevel');
      }
    );

    it.each([
      ['off-preset', 'on', ['low', 'high']],
      ['low-preset', 'on', ['low', 'high']],
      ['no-reasoning', 'off', undefined],
      ['limited', undefined, ['minimal', 'low']],
    ] as const)(
      '显式 high 覆盖池预设，保留自定义模型 %s 的真实能力供 worker 钳位',
      async (id, reasoning, levels) => {
        const f = await prepare({});
        await f.spawn({ model: `Human Name/${id}`, thinking: 'high' });
        const config = f.childConfigs[0];
        expect(config).toMatchObject({ reasoning: 'on', thinkingLevel: 'high' });
        expect(config.model.modelId).toBe(id);
        expect(config.model.reasoning).toBe(reasoning);
        expect(config.model.thinkingLevels).toEqual(levels);
        expect(config.model).not.toHaveProperty('thinkingLevel');
      }
    );

    it.each([
      ['task', 'off-preset', undefined, undefined, 'off', undefined],
      ['coworker', 'low-preset', undefined, undefined, 'on', 'low'],
      ['task', 'low-preset', 'medium', undefined, 'on', 'medium'],
      ['coworker', 'off-preset', undefined, 'high', 'on', 'high'],
    ] as const)(
      '普通 %s 逐字段应用派发、类型和模型池预设 %s (%s, %s)',
      async (mode, id, typeLevel, thinking, reasoning, level) => {
        const f = await prepare({
          allowsModelOverride: true,
          typeThinking: typeLevel ? { thinkingLevel: typeLevel } : undefined,
        });
        const result = await f.service.hireCoworker(
          f.conversationId,
          'helper',
          'reviewer',
          undefined,
          'agent-tool',
          mode,
          { model: `Human Name/${id}`, thinking }
        );
        expect(result.ok).toBe(true);
        expect(f.childConfigs[0].reasoning).toBe(reasoning);
        expect(f.childConfigs[0].thinkingLevel).toBe(level);
        expect(f.childConfigs[0].model.reasoning).toBe('on');
        expect(f.childConfigs[0].model).not.toHaveProperty('thinkingLevel');
      }
    );

    it('角色默认模型不可用时回退协调者，仍应用角色独立保存的思考档', async () => {
      const f = await prepare({ unavailableProvider: 'missing' });
      const result = await f.spawn({ defaultModel: 'missing/default', defaultThinking: 'high' });
      expect(result).toMatchObject({ modelSource: 'coordinator', thinking: 'high' });
      expect(f.childConfigs[0]).toMatchObject({ reasoning: 'on', thinkingLevel: 'high' });
    });

    it('关闭思考移除类型预设的旧档位', async () => {
      const f = await prepare({ typeThinking: { reasoning: 'on', thinkingLevel: 'high' } });
      expect(await f.spawn({ thinking: 'off' })).toMatchObject({ thinking: 'off' });
      expect(f.childConfigs[0].reasoning).toBe('off');
      expect(f.childConfigs[0]).not.toHaveProperty('thinkingLevel');
    });

    it.each(['agent:enso', SYSTEM_ASSISTANT_DISPLAY_NAME])(
      '预约前拒绝以锁定系统类型 %s 启动工蜂',
      async (agentType) => {
        const f = await prepare({});
        const reserve = vi.spyOn(f.index, 'reserveChild');
        await expect(f.spawn({ agentType, thinking: 'high' })).rejects.toThrow(/locked.*swarm/i);
        expect(reserve).not.toHaveBeenCalled();
        expect(f.rendererEvents.some((e) => e.type === 'child-reserved')).toBe(false);
        expect(f.spawnChildCalls).toHaveLength(0);
      }
    );

    it('普通系统代理仍可启动，锁定类型不应用也不回报派发思考档', async () => {
      const f = await prepare({});
      const result = await f.service.hireCoworker(
        f.conversationId,
        'helper',
        'agent:enso',
        undefined,
        'agent-tool',
        'coworker',
        { thinking: 'high' }
      );
      expect(result.ok).toBe(true);
      expect(result).not.toHaveProperty('thinking');
      expect(f.childConfigs[0].tools).toBe('enso-locked');
      expect(f.childConfigs[0]).not.toHaveProperty('reasoning');
      expect(f.childConfigs[0]).not.toHaveProperty('thinkingLevel');
    });

    it.each([
      ['fixed', 'picked/ref', 'previous/model', 'role/ref', 'picked/ref', 'explicit'],
      ['fixed', 'review-preset', undefined, 'role/ref', 'picked-provider/picked-model', 'explicit'],
      [
        'fixed',
        undefined,
        'previous/family/model',
        'role/ref',
        'previous/family/model',
        'restored',
      ],
      ['fixed', undefined, 'missing/old', 'role/ref', 'bound/reviewer', 'agent-type'],
      ['fixed', undefined, undefined, 'role/ref', 'bound/reviewer', 'agent-type'],
      ['agent_pick', undefined, 'missing/old', 'role/ref', 'role/ref', 'role-default'],
      ['follow', undefined, undefined, 'role/family/ref', 'role/family/ref', 'role-default'],
      ['agent_pick', undefined, 'missing/old', 'missing/default', 'provider/model', 'coordinator'],
      ['follow', undefined, undefined, undefined, 'provider/model', 'coordinator'],
    ] as const)(
      '%s explicit=%s preferred=%s default=%s selects %s (%s)',
      async (modelMode, model, preferredModel, defaultModel, expected, modelSource) => {
        const f = await prepare({ modelMode, unavailableProvider: 'missing' });
        const result = await f.spawn({ model, preferredModel, defaultModel });
        expect(result).toMatchObject({ model: expected, modelSource });
        const actual = f.spawnChildCalls[0];
        expect(`${actual.providerId}/${actual.modelId}`).toBe(expected);
      }
    );

    it.each([
      ['fixed', undefined, 'bound/reviewer', 'agent-type'],
      ['follow', 'role/ref', 'role/ref', 'role-default'],
    ] as const)(
      'can use %s even if the running coordinator model has since been removed',
      async (modelMode, defaultModel, model, modelSource) => {
        const f = await prepare({ modelMode, unavailableProvider: 'provider' });
        expect(await f.spawn({ defaultModel })).toMatchObject({ model, modelSource });
      }
    );

    it('resolves a pool display name with slashes before treating it as a raw id, preserving the preset', async () => {
      const f = await prepare({ modelMode: 'fixed', brokenBinding: true });
      expect(await f.spawn({ model: 'Human Name/family/model' })).toMatchObject({
        model: 'canonical-id/family/model',
        modelSource: 'explicit',
      });
      expect(f.childConfigs[0].thinkingLevel).toBe('high');
      expect(f.childConfigs[0].model).not.toHaveProperty('thinkingLevel');
    });

    it('a usable restored reference can supersede a lost binding, a missing one cannot escape fixed', async () => {
      const f = await prepare({
        modelMode: 'fixed',
        brokenBinding: true,
        unavailableProvider: 'missing',
      });
      await expect(
        f.spawn({ preferredModel: 'missing/a', defaultModel: 'role/ref' })
      ).rejects.toThrow();
      expect(f.spawnChildCalls).toHaveLength(0);
      expect(await f.spawn({ preferredModel: 'prev/available' })).toMatchObject({
        model: 'prev/available',
        modelSource: 'restored',
      });
    });

    it.each(['missing/bad', 'bad-name', '', '   ', 'p/', '/unbound'])(
      'rejects invalid explicit model %j before reserving a worker',
      async (model) => {
        const f = await prepare({ modelMode: 'fixed', unavailableProvider: 'missing' });
        await expect(f.spawn({ model, defaultModel: 'role/default' })).rejects.toThrow();
        expect(f.spawnChildCalls).toHaveLength(0);
        expect(f.rendererEvents.some((e) => e.type === 'child-reserved')).toBe(false);
      }
    );

    it('dismisses a worker whose child-ready proof disagrees with the selected model', async () => {
      const f = await prepare({}, true);
      const observed = vi.spyOn(f.service, 'observe');
      await expect(f.spawn({ model: 'picked/model' })).rejects.toThrow(/model/i);
      expect(observed).toHaveReturnedWith(false);
      expect(f.dismissedChildren).toEqual([f.spawnChildCalls[0].identity]);
      expect(f.index.currentIdentity(f.spawnChildCalls[0].identity.sessionId)).toBeUndefined();
    });
  });

  it('Swarm 预约身份能穿过真实 spawn/ready/prompt 协议，冷启动不当成普通 coworker 恢复', async () => {
    const fixture = await setup();
    const parent = await ready(fixture, crypto.randomUUID());
    const swarmChild = { swarmId: 'swarm-review', memberName: 'qa', kind: 'verifier' } as const;
    const { identity } = await fixture.service.spawnSwarmWorker({
      parentConversationId: parent.sessionId,
      cwd: fixture.projectPath,
      ...swarmChild,
      swarmChild,
    });
    expect(identity.sessionId).toBe(`${parent.sessionId}::cw-${identity.instanceId}`);
    expect(
      parseAgentCommand({
        type: 'prompt-child',
        identity,
        requestId: 'r',
        task: { text: 'check', images: [], fileMentions: [] },
      })
    ).not.toBeNull();
    const metadata = fixture.index.childMetadata(identity);
    expect(parseChildConversationMetadata(metadata)).toMatchObject({
      swarmId: swarmChild.swarmId,
      agentInstanceId: identity.instanceId,
    });
    expect(parseChildConversationMetadata({ ...metadata, swarmId: 1 })).toBeNull();
    const cold = await setup(undefined, {
      persistedState: (id) => {
        const childId = `${id}::cw-${identity.instanceId}`;
        return {
          conversations: {
            [id]: { coworkerIds: [childId] },
            [childId]: { sessionFile: 'qa.jsonl', child: { ...metadata, parentId: id } },
          },
        };
      },
    });
    await ready(cold, crypto.randomUUID());
    expect(cold.spawnChildCalls).toEqual([]);
    expect(cold.resumeCoworkerCalls).toEqual([]);
  });

  it.each([
    ['coworker', 'review-preset'],
    ['task', 'review-preset'],
    ['coworker', undefined],
  ] as const)('agent-tool 只为显式选模的 coworker 下发模型引用（%s，%s）', async (mode, model) => {
    const fixture = await setup(undefined, { allowsModelOverride: Boolean(model) });
    await ready(fixture, '11111111-1111-4111-8111-111111111111');
    const result = await fixture.service.hireCoworker(
      fixture.conversationId,
      'helper',
      'reviewer',
      undefined,
      'agent-tool',
      mode,
      { model }
    );
    expect(result.ok).toBe(true);
    const event = fixture.rendererEvents.find((entry) => entry.type === 'child-reserved');
    expect(event?.metadata).toMatchObject({ dispatchOrigin: 'agent-tool', mode });
    if (model && mode === 'coworker') {
      expect(event?.modelOverride).toEqual({
        providerId: 'picked-provider',
        modelId: 'picked-model',
      });
    } else {
      expect(event).not.toHaveProperty('modelOverride');
    }
  });

  it.each(['manual', 'agent-tool'] as const)(
    'worker 拒绝 child：%s 释放预约、保留调用方错误边界且可继续雇用',
    async (origin) => {
      const options = { rejectChild: 'Child source does not match.' };
      const fixture = await setup(undefined, options);
      await ready(fixture, '11111111-1111-4111-8111-111111111111');
      const result = await fixture.service.hireCoworker(
        fixture.conversationId,
        'helper',
        'agent:enso',
        undefined,
        origin
      );
      expect(result).toMatchObject({ ok: false, code: 'unavailable' });
      if (origin === 'agent-tool')
        expect(result.ok ? '' : result.error).toContain('Child source does not match.');
      else expect(result.ok ? '' : result.error).toBe('Agent session was rejected before ready.');
      expect(fixture.dismissedChildren).toEqual([fixture.spawnChildCalls[0].identity]);
      expect(fixture.index.listCoworkers(fixture.conversationId)).toMatchObject({
        ok: true,
        data: [],
      });
      options.rejectChild = '';
      expect(
        (await fixture.service.hireCoworker(fixture.conversationId, 'helper', 'agent:enso')).ok
      ).toBe(true);
    }
  );

  it.each([true, false])('hire 按 root registry 选择 cwd（worktree=%s）', async (isolated) => {
    const fixture = await setup();
    await ready(fixture, '11111111-1111-4111-8111-111111111111');
    const cwd = isolated ? path.join(fixture.root, 'worktree') : fixture.projectPath;
    mkdirSync(cwd, { recursive: true });
    if (isolated) worktrees.set(fixture.conversationId, { path: cwd });

    const result = await fixture.service.hireCoworker(
      fixture.conversationId,
      'helper',
      'agent:enso'
    );

    expect(result.ok).toBe(true);
    expect(fixture.spawnParentCalls).toHaveLength(0);
    expect(fixture.spawnChildCalls).toHaveLength(1);
    expect(fixture.spawnChildCalls[0].cwd).toBe(cwd);
  });

  it.each([true, false])(
    'typed child 恢复按 root 而非 child registry 选择 cwd（worktree=%s）',
    async (isolated) => {
      const fixture = await setup(undefined, { persistedState });
      const cwd = isolated ? path.join(fixture.root, 'worktree') : fixture.projectPath;
      mkdirSync(cwd, { recursive: true });
      if (isolated) worktrees.set(fixture.conversationId, { path: cwd });
      worktrees.set(`${fixture.conversationId}::cw-${INSTANCE_ID}`, {
        path: path.join(fixture.root, 'wrong-child-worktree'),
      });

      await ready(fixture, '11111111-1111-4111-8111-111111111111');

      expect(fixture.spawnChildCalls).toHaveLength(1);
      expect(fixture.spawnChildCalls[0]).toMatchObject({ cwd, resumeFile: '/tmp/typed.jsonl' });
      expect(fixture.resumeCoworkerCalls).toHaveLength(1);
    }
  );

  it('typed child 走 resume 预约 + spawnChild(resumeFile)；legacy 走 resumeCoworker；ended/缺文件跳过', async () => {
    const fixture = await setup(undefined, { persistedState });
    const identity = await ready(fixture, '11111111-1111-4111-8111-111111111111');

    expect(fixture.spawnChildCalls).toHaveLength(1);
    const typed = fixture.spawnChildCalls[0];
    expect(typed.identity.instanceId).toBe(INSTANCE_ID);
    expect(typed.identity.instanceName).toBe('Enso · 9999');
    expect(typed.identity.generation).not.toBe('77777777-7777-4777-8777-777777777777');
    expect(typed.identity.parent).toEqual(identity);
    expect(typed.resumeFile).toBe('/tmp/typed.jsonl');

    expect(fixture.resumeCoworkerCalls).toHaveLength(1);
    expect(fixture.resumeCoworkerCalls[0]).toMatchObject({
      parent: identity,
      coworkerId: `${fixture.conversationId}::cw-bob`,
      name: 'bob',
      agentType: 'scout',
      resumeFile: '/tmp/bob.jsonl',
    });
  });

  it('同一 parent generation 只级联一次（派发触发的 parent-ready 重放不重复 spawn）', async () => {
    const fixture = await setup(undefined, { persistedState });
    const identity = await ready(fixture, '11111111-1111-4111-8111-111111111111');
    fixture.service.observe({
      type: 'parent-ready',
      identity,
      seq: 2,
      sessionFile: path.join(fixture.root, 'parent.jsonl'),
      model: { providerId: 'provider', modelId: 'model' },
    });
    await settle();
    expect(fixture.spawnChildCalls).toHaveLength(1);
    expect(fixture.resumeCoworkerCalls).toHaveLength(1);
  });

  const last = { providerId: 'last-provider', modelId: 'last-model' };
  const explicit = { providerId: 'picked-provider', modelId: 'picked-model' };
  const role = { providerId: 'provider', modelId: 'model' };
  it.each([
    { label: '旧 agent_pick 使用上次实际模型', expected: last },
    { label: 'follow / fixed 不绑定上次模型', allows: false, expected: role },
    { label: 'typed-mention 不绑定上次模型', origin: 'typed-mention', expected: role },
    { label: '显式覆盖优先于上次模型', override: explicit, expected: explicit },
    { label: '关闭选模开关不丢已派发模型', override: explicit, allows: false, expected: explicit },
    {
      label: '已失效的显式模型直接回退角色',
      override: explicit,
      unavailable: explicit.providerId,
      expected: role,
    },
    { label: '已失效的旧模型回退角色', unavailable: last.providerId, expected: role },
    { label: '锁定角色忽略上次模型', locked: true, expected: role },
    { label: '锁定角色忽略显式覆盖', locked: true, override: explicit, expected: role },
  ])(
    '恢复 coworker：$label',
    async ({ allows, origin, override, unavailable, locked, expected }) => {
      const fixture = await setup(undefined, {
        allowsModelOverride: allows ?? true,
        unavailableProvider: unavailable,
        persistedState: (id) => {
          const state = persistedState(id);
          const childId = `${id}::cw-${INSTANCE_ID}`;
          const child = state.conversations[childId];
          return {
            conversations: {
              ...state.conversations,
              [childId]: {
                ...child,
                child: {
                  ...child.child,
                  ...(!locked
                    ? { agentTypeKey: 'builtin:reviewer', lockedProfileId: undefined }
                    : {}),
                  dispatchOrigin: origin ?? 'agent-tool',
                  mode: 'coworker',
                },
                lastProviderId: last.providerId,
                lastModelId: last.modelId,
                coworkerModelOverride: override,
              },
            },
          };
        },
      });
      await ready(fixture, '11111111-1111-4111-8111-111111111111');
      expect(fixture.spawnChildCalls[0]).toMatchObject({
        ...expected,
        resumeFile: '/tmp/typed.jsonl',
      });
    }
  );

  it('类型解析失败（已删/禁用）时该 child 跳过，不静默降级、不影响其他 child', async () => {
    const fixture = await setup(undefined, {
      persistedState,
      resolveAgentTypeError: 'Agent type is unavailable.',
    });
    await ready(fixture, '11111111-1111-4111-8111-111111111111');
    expect(fixture.spawnChildCalls).toHaveLength(0);
    expect(fixture.resumeCoworkerCalls).toHaveLength(1);
  });

  it('无持久化 coworkerIds 时零动作', async () => {
    const fixture = await setup();
    await ready(fixture, '11111111-1111-4111-8111-111111111111');
    expect(fixture.spawnChildCalls).toHaveLength(0);
    expect(fixture.resumeCoworkerCalls).toHaveLength(0);
  });
});
