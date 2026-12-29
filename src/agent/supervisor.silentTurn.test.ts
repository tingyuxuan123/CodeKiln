import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { AgentWorkerEvent } from '@shared/types/agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as projection from './projection';
import type { SilentTurnKind } from './silentTurn';

const mocks = vi.hoisted(() => ({
  sessions: [] as Array<Record<string, unknown>>,
  managers: [] as Array<Record<string, unknown>>,
  mcpToolsFor: vi.fn(),
  createAgentSession: vi.fn(),
  recoveryCallbacks: [] as Array<(kind: SilentTurnKind) => void>,
}));

vi.mock('./sessionAdapter', async (importOriginal) => {
  const original = await importOriginal<typeof import('./sessionAdapter')>();
  return {
    ...original,
    silentTurnRecoveryExtension(onRecovery: (kind: SilentTurnKind) => void) {
      mocks.recoveryCallbacks.push(onRecovery);
      return original.silentTurnRecoveryExtension(onRecovery);
    },
  };
});

vi.mock('./cursor/loadProvider', () => ({
  CURSOR_PROVIDER_ID: 'cursor',
  loadCursorProvider: vi.fn(async () => undefined),
}));

vi.mock('./mcp', () => ({
  McpManager: class {
    toolsFor = mocks.mcpToolsFor;
    closeAll = vi.fn(async () => undefined);
  },
}));

vi.mock('@earendil-works/pi-coding-agent', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  class Loader {
    constructor(readonly options: { extensionFactories?: Array<{ name?: string }> }) {}
    async reload() {}
    getSkills() {
      return { skills: [] };
    }
    getPrompts() {
      return { prompts: [] };
    }
  }
  const manager = () => {
    const branch: unknown[] = [];
    const value = {
      getBranch: vi.fn(() => branch),
      appendCustomEntry: vi.fn((customType: string, data: unknown) => {
        branch.push({ type: 'custom', customType, data });
        return `entry-${branch.length}`;
      }),
      buildSessionContext: vi.fn(() => ({ messages: [] })),
    };
    mocks.managers.push(value);
    return value;
  };
  const runtime = {
    models: new Map<string, Record<string, unknown>>(),
    registerProvider(providerId: string, config: { models?: Record<string, unknown>[] }) {
      for (const model of config.models ?? []) {
        this.models.set(`${providerId}/${model.id}`, { ...model, provider: providerId });
      }
    },
    getModel(providerId: string, modelId: string) {
      return this.models.get(`${providerId}/${modelId}`);
    },
    getModels() {
      return [...this.models.values()];
    },
    resolveModel: vi
      .fn<ModelRuntime['resolveModel']>()
      .mockRejectedValue(new Error('Unexpected virtual model routing in ordinary-runtime fixture')),
    getAuth: vi.fn<ModelRuntime['getAuth']>().mockResolvedValue(undefined),
    getProvider(providerId: string) {
      if (![...this.models.keys()].some((key) => key.startsWith(`${providerId}/`)))
        return undefined;
      return { id: providerId, models: [], stream: vi.fn(), streamSimple: vi.fn() };
    },
    registerNativeProvider: vi.fn(),
    refresh: vi.fn(async () => ({ aborted: false, errors: new Map() })),
    completeSimple: vi.fn(async () => ({ content: [] })),
  };
  return {
    ...original,
    DefaultResourceLoader: Loader,
    ModelRuntime: { create: vi.fn(async () => runtime) },
    SessionManager: { create: vi.fn(manager), open: vi.fn(manager), inMemory: vi.fn(manager) },
    createAgentSession: mocks.createAgentSession,
  };
});

import { SessionSupervisor } from './supervisor';

const parent = {
  sessionId: 'parent',
  generation: '11111111-1111-4111-8111-111111111111',
};
const model = {
  api: 'openai-completions' as const,
  baseUrl: 'https://example.test/v1',
  apiKey: 'secret',
  modelId: 'model',
  settingsProviderId: 'settings-provider',
};

function session(options: Record<string, unknown>) {
  let activeTools = ((options.customTools ?? []) as Array<{ name: string }>).map(
    (tool) => tool.name
  );
  const listeners = new Set<(event: { type: string; [key: string]: unknown }) => void>();
  const agentState = {
    messages: [] as unknown[],
    get systemPrompt() {
      const extra = this.messages.flatMap((message) =>
        typeof message === 'object' &&
        message !== null &&
        'role' in message &&
        message.role === 'system' &&
        'content' in message &&
        typeof message.content === 'string'
          ? [message.content]
          : []
      );
      return ['base system', ...extra].join('\n\n');
    },
  };
  const agent = {
    state: agentState,
    continue: vi.fn(async () => {
      agent.promptAtContinue = agentState.systemPrompt;
    }),
    promptAtContinue: undefined as string | undefined,
  };
  const value = {
    model: options.model,
    getActiveToolNames: () => [...activeTools],
    setActiveToolsByName: (names: string[]) => {
      activeTools = [...names];
    },
    resourceLoader: options.resourceLoader,
    sessionManager: options.sessionManager,
    sessionFile: `/tmp/session-${mocks.sessions.length}.jsonl`,
    agent,
    get messages() {
      return agentState.messages;
    },
    set messages(next: unknown[]) {
      agentState.messages = next;
    },
    subscribe: vi.fn((listener: (event: { type: string; [key: string]: unknown }) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    emit(event: { type: string; [key: string]: unknown }) {
      for (const listener of listeners) listener(event);
    },
    prompt: vi.fn(async () => undefined),
    steer: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
    compact: vi.fn(async () => undefined),
    dispose: vi.fn(),
    setThinkingLevel: vi.fn(),
    navigateTree: vi.fn(async () => ({ cancelled: false })),
    isStreaming: false,
    isIdle: true,
    isRetrying: false,
    settingsManager: {
      getRetrySettings: () => ({
        enabled: true,
        maxRetries: 3,
        baseDelayMs: 2000,
        maxAgentDelayMs: 60_000,
      }),
      getRetryEnabled: () => true,
    },
  };
  mocks.sessions.push(value);
  return value;
}

async function settle(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setImmediate(resolve);
  await promise;
}

async function waitFor(events: AgentWorkerEvent[], type: AgentWorkerEvent['type']): Promise<void> {
  for (let i = 0; i < 20; i++) {
    if (events.some((event) => event.type === type)) return;
    await settle();
  }
  throw new Error(`timed out waiting for ${type}`);
}

describe('SessionSupervisor terminal turn handling', () => {
  let sessionDir = '';

  beforeEach(() => {
    mocks.sessions.length = 0;
    mocks.managers.length = 0;
    mocks.recoveryCallbacks.length = 0;
    mocks.createAgentSession.mockReset();
    mocks.mcpToolsFor.mockReset().mockResolvedValue([]);
    sessionDir = mkdtempSync(path.join(tmpdir(), 'enso-silent-'));
    mocks.createAgentSession.mockImplementation(async (options: Record<string, unknown>) => ({
      session: session(options),
    }));
  });

  afterEach(() => {
    rmSync(sessionDir, { recursive: true, force: true });
  });

  async function spawn(): Promise<{
    events: AgentWorkerEvent[];
    supervisor: SessionSupervisor;
    parentSession: ReturnType<typeof session>;
  }> {
    const events: AgentWorkerEvent[] = [];
    const supervisor = new SessionSupervisor({
      emit: (event) => events.push(event),
      agentDir: '/tmp/agent',
      sessionDir,
    });
    supervisor.handleCommand({
      type: 'spawn-parent',
      identity: parent,
      cwd: '/workspace',
      model,
    });
    await waitFor(events, 'parent-ready');
    return { events, supervisor, parentSession: mocks.sessions[0] as ReturnType<typeof session> };
  }

  it('有正文或 toolCall 的轮次不触发恢复', async () => {
    const { events, supervisor, parentSession } = await spawn();
    parentSession.emit({ type: 'agent_start' });
    await settle();
    parentSession.messages.push({
      role: 'assistant',
      content: [{ type: 'text', text: 'done' }],
    });
    parentSession.emit({ type: 'agent_end', willRetry: false });
    parentSession.emit({ type: 'agent_settled' });
    await settle();
    expect(parentSession.agent.continue).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === 'turn-completed')).toBe(true);

    await supervisor.shutdown();
  });

  it('手动重试由SDK结算：agent_end不人工收口，唯一agent_settled后idle', async () => {
    const { events, supervisor, parentSession } = await spawn();
    Object.assign(mocks.managers[0]!, {
      buildSessionProjection: vi.fn(() => ({ entries: [] })),
    });
    parentSession.messages.push({ role: 'user', content: [{ type: 'text', text: 'hi' }] });
    const finish = Promise.withResolvers<void>();
    const run = vi.fn(async function (this: { _prepareRun(): Promise<unknown[]> }) {
      expect(await this._prepareRun()).toEqual([]);
      parentSession.emit({ type: 'agent_start' });
      parentSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
      parentSession.emit({ type: 'agent_end', willRetry: false });
      await finish.promise;
      parentSession.emit({ type: 'agent_settled' });
    });
    Object.assign(parentSession, { _startRun: run, _prepareRun: vi.fn(async () => []) });

    supervisor.handleCommand({ type: 'retry', identity: parent });
    await settle();
    expect(events.filter((event) => event.type === 'turn-completed')).toHaveLength(0);
    finish.resolve();
    await waitFor(events, 'turn-completed');
    expect(run).toHaveBeenCalledTimes(1);
    expect(parentSession.agent.continue).not.toHaveBeenCalled();
    expect(events.filter((event) => event.type === 'turn-completed')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'status').at(-1)).toMatchObject({
      status: 'idle',
    });

    await supervisor.shutdown();
  });

  it('compaction/branch summary等非idle状态拒绝retry，不编辑上下文', async () => {
    const { supervisor, parentSession } = await spawn();
    const projection = vi.fn(() => ({ entries: [] }));
    Object.assign(mocks.managers[0]!, { buildSessionProjection: projection });
    parentSession.isIdle = false;
    supervisor.handleCommand({ type: 'retry', identity: parent });
    await settle();
    expect(projection).not.toHaveBeenCalled();
    expect(parentSession.agent.continue).not.toHaveBeenCalled();
    await supervisor.shutdown();
  });

  it('手动重试再遇限流：由 SDK 重试并在最终失败时收口', async () => {
    const { events, supervisor, parentSession } = await spawn();
    Object.assign(mocks.managers[0]!, {
      buildSessionProjection: vi.fn(() => ({
        entries: parentSession.messages.map((message, index) => ({
          sourceEntry: { type: 'message', id: `m${index}`, message },
          messages: [message],
        })),
      })),
    });
    parentSession.messages.push({ role: 'user', content: [{ type: 'text', text: 'hi' }] });
    Object.assign(parentSession, {
      _prepareRun: vi.fn(),
      _startRun: vi.fn(async () => {
        parentSession.emit({ type: 'agent_start' });
        parentSession.messages.push({
          role: 'assistant',
          content: [],
          stopReason: 'error',
          errorMessage: '429 rate limited',
        });
        parentSession.emit({ type: 'agent_end', willRetry: false });
        parentSession.emit({ type: 'agent_settled' });
      }),
    });

    supervisor.handleCommand({ type: 'retry', identity: parent });
    await waitFor(events, 'turn-failed');
    expect(events.find((event) => event.type === 'turn-failed')).toMatchObject({
      error: '429 rate limited',
    });
    expect(events.filter((event) => event.type === 'status').at(-1)).toMatchObject({
      status: 'failed',
    });
    expect(events.some((event) => event.type === 'messages-truncated')).toBe(false);

    await supervisor.shutdown();
  });

  it('agent_end 后 pi 续跑（排队消息/扩展续跑）：等 agent_settled 才收口，全程同一轮', async () => {
    const { events, supervisor, parentSession } = await spawn();
    parentSession.emit({ type: 'agent_start' });
    parentSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'a' }] });
    parentSession.emit({ type: 'agent_end', willRetry: false });
    await settle();
    expect(events.some((event) => event.type === 'turn-completed')).toBe(false);
    expect(events.filter((event) => event.type === 'status').at(-1)).toMatchObject({
      status: 'running',
    });

    parentSession.emit({ type: 'agent_start' });
    parentSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'b' }] });
    parentSession.emit({ type: 'agent_end', willRetry: false });
    parentSession.emit({ type: 'agent_settled' });
    await settle();
    const statuses = events.filter((event) => event.type === 'status').map((e) => e.status);
    expect(statuses.slice(statuses.indexOf('running'))).toEqual(['running', 'running', 'idle']);
    expect(events.filter((event) => event.type === 'turn-completed')).toHaveLength(1);

    await supervisor.shutdown();
  });

  it('上下文溢出错误后 pi 压缩并续跑成功：不先报失败', async () => {
    const { events, supervisor, parentSession } = await spawn();
    parentSession.emit({ type: 'agent_start' });
    parentSession.messages.push({
      role: 'assistant',
      content: [],
      stopReason: 'error',
      errorMessage: 'prompt is too long: context length exceeded',
    });
    parentSession.emit({ type: 'agent_end', willRetry: false });
    await settle();
    expect(events.some((event) => event.type === 'turn-failed')).toBe(false);

    parentSession.messages.length = 0;
    parentSession.messages.push({ role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
    parentSession.emit({ type: 'agent_start' });
    parentSession.emit({ type: 'agent_end', willRetry: false });
    parentSession.emit({ type: 'agent_settled' });
    await settle();
    expect(events.some((event) => event.type === 'turn-failed')).toBe(false);
    expect(events.filter((event) => event.type === 'turn-completed')).toHaveLength(1);

    await supervisor.shutdown();
  });

  it('用户中断：agent_end/agent_settled 回流只收一次轮次终态（renderer 靠它清中断标记）', async () => {
    const { events, supervisor, parentSession } = await spawn();
    parentSession.emit({ type: 'agent_start' });
    await settle();
    supervisor.handleCommand({ type: 'abort', identity: parent });
    await settle();
    parentSession.messages.push({ role: 'assistant', content: [], stopReason: 'aborted' });
    parentSession.emit({ type: 'agent_end', willRetry: false });
    parentSession.emit({ type: 'agent_settled' });
    await settle();
    const terminal = events.filter(
      (event) => event.type === 'turn-completed' || event.type === 'turn-failed'
    );
    expect(terminal).toHaveLength(1);

    await supervisor.shutdown();
  });

  it('重试倒计时中中断：已按失败收口，随后的 agent_settled 不再补发完成', async () => {
    const { events, supervisor, parentSession } = await spawn();
    parentSession.emit({ type: 'agent_start' });
    parentSession.messages.push({ role: 'assistant', content: [], stopReason: 'error' });
    parentSession.emit({ type: 'agent_end', willRetry: true });
    parentSession.emit({
      type: 'auto_retry_start',
      attempt: 1,
      maxAttempts: 3,
      delayMs: 1000,
      errorMessage: '503',
    });
    parentSession.isRetrying = true;
    await settle();
    supervisor.handleCommand({ type: 'abort', identity: parent });
    await settle();
    parentSession.emit({ type: 'auto_retry_end', success: false, attempt: 1 });
    parentSession.emit({ type: 'agent_settled' });
    await settle();
    expect(events.filter((event) => event.type === 'turn-failed')).toHaveLength(1);
    expect(events.some((event) => event.type === 'turn-completed')).toBe(false);

    await supervisor.shutdown();
  });

  it('自动重试上限实时覆盖会话的 pi 重试设置；无限重试的 turn-retry 以 0 下发', async () => {
    const { events, supervisor, parentSession } = await spawn();
    const retry = parentSession.settingsManager;
    expect(retry.getRetrySettings()).toMatchObject({ enabled: true, maxRetries: 3 });
    supervisor.handleCommand({ type: 'set-auto-retry-limit', limit: -1 });
    expect(retry.getRetrySettings()).toEqual({
      enabled: true,
      maxRetries: Number.POSITIVE_INFINITY,
      baseDelayMs: 2000,
      maxAgentDelayMs: 60_000,
    });
    supervisor.handleCommand({ type: 'set-auto-retry-limit', limit: 0 });
    expect(retry.getRetrySettings()).toMatchObject({ enabled: false, maxRetries: 0 });
    expect(retry.getRetryEnabled()).toBe(false);

    parentSession.emit({ type: 'agent_start' });
    parentSession.emit({
      type: 'auto_retry_start',
      attempt: 4,
      maxAttempts: Number.POSITIVE_INFINITY,
      delayMs: 1000,
      errorMessage: '503',
    });
    await settle();
    expect(events.filter((event) => event.type === 'turn-retry').at(-1)).toMatchObject({
      attempt: 4,
      maxAttempts: 0,
    });

    await supervisor.shutdown();
  });

  it('willRetry 与终态错误优先，不走空轮次恢复', async () => {
    const { events, supervisor, parentSession } = await spawn();
    parentSession.emit({ type: 'agent_start' });
    await settle();
    parentSession.messages.push({ role: 'assistant', content: [], stopReason: 'error' });
    parentSession.emit({ type: 'agent_end', willRetry: true });
    await settle();
    expect(parentSession.agent.continue).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === 'turn-completed')).toBe(false);
    expect(events.some((event) => event.type === 'turn-failed')).toBe(false);

    parentSession.messages.push({
      role: 'assistant',
      content: [],
      stopReason: 'error',
      errorMessage: 'down',
    });
    parentSession.emit({ type: 'agent_end', willRetry: false });
    parentSession.emit({ type: 'agent_settled' });
    await settle();
    await settle();
    expect(parentSession.agent.continue).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === 'turn-failed')).toBe(true);

    await supervisor.shutdown();
  });

  it('已注册恢复 hook，工具后恢复仍为空时失败而非完成', async () => {
    const { events, supervisor, parentSession } = await spawn();
    const loader = parentSession.resourceLoader as {
      options: { extensionFactories: Array<{ name?: string }> };
    };
    expect(
      loader.options.extensionFactories.some((item) => item.name === 'silent-turn-recovery')
    ).toBe(true);
    expect(mocks.recoveryCallbacks).toHaveLength(1);
    parentSession.emit({ type: 'agent_start' });
    mocks.recoveryCallbacks[0]!('post-tool');
    parentSession.messages.push(
      { role: 'user', content: [{ type: 'text', text: 'go' }] },
      { role: 'toolResult', content: [{ type: 'text', text: 'done' }] },
      { role: 'assistant', content: [] },
      { role: 'assistant', content: [] }
    );
    parentSession.emit({ type: 'agent_end', willRetry: false });
    parentSession.emit({ type: 'agent_settled' });
    await settle();
    expect(events.some((event) => event.type === 'turn-failed')).toBe(true);
    expect(events.some((event) => event.type === 'turn-completed')).toBe(false);
    expect(parentSession.agent.continue).not.toHaveBeenCalled();
    await supervisor.shutdown();
  });

  it('worker 退出时中止在跑的会话：pi 据中断信号杀掉 bash 进程组，不留孤儿进程', async () => {
    const { supervisor, parentSession } = await spawn();
    parentSession.emit({ type: 'agent_start' });
    parentSession.isStreaming = true;
    await settle();
    parentSession.abort.mockImplementation(() => new Promise<undefined>(() => {}));
    await supervisor.shutdown();
    expect(parentSession.abort).toHaveBeenCalledTimes(1);
  });

  describe('流式增量合并', () => {
    const assistant = (text: string) => ({
      role: 'assistant',
      content: [{ type: 'text', text }],
    });

    async function start() {
      const { events, supervisor, parentSession } = await spawn();
      vi.useFakeTimers({ now: 1000 });
      parentSession.emit({ type: 'message_start', message: assistant('') });
      events.length = 0;
      const update = (text: string) =>
        parentSession.emit({ type: 'message_update', message: assistant(text) });
      const upserts = () => events.filter((event) => event.type === 'message-upsert');
      return { events, supervisor, parentSession, update, upserts };
    }

    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    it('100 条只投影首尾两次，并按到达时间标记首 token 和思考结束', async () => {
      const { supervisor, parentSession, update, upserts } = await start();
      const project = vi.spyOn(projection, 'projectMessage');
      for (let i = 1; i <= 100; i++) update('x'.repeat(i * 10));
      expect(project).toHaveBeenCalledTimes(1);
      expect(upserts()).toMatchObject([{ message: assistant('x'.repeat(10)) }]);
      vi.advanceTimersByTime(32);
      expect(project).toHaveBeenCalledTimes(2);
      expect(upserts().at(-1)?.message).toMatchObject(assistant('x'.repeat(1000)));
      vi.advanceTimersByTime(32);
      expect(vi.getTimerCount()).toBe(0);
      parentSession.emit({ type: 'message_start', message: assistant('') });
      parentSession.emit({
        type: 'message_update',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'wait' }] },
      });
      vi.advanceTimersByTime(5);
      update('first');
      vi.advanceTimersByTime(27);
      expect(upserts().at(-1)?.message.timing).toMatchObject({
        firstTokenMs: 1064,
        thinkingEndMs: 1069,
      });
      await supervisor.shutdown();
    });

    it('持续 320ms 每 16ms 更新，按 32ms 合并并保持序号和末帧', async () => {
      const { supervisor, update, upserts } = await start();
      const times: number[] = [];
      for (let i = 1; i <= 20; i++) {
        vi.advanceTimersByTime(16);
        update('x'.repeat(i));
        if (upserts().length > times.length) times.push(Date.now());
      }
      vi.advanceTimersByTime(16);
      if (upserts().length > times.length) times.push(Date.now());
      expect(upserts().length).toBeLessThanOrEqual(12);
      expect(times).toEqual(Array.from({ length: 11 }, (_, i) => 1016 + 32 * i));
      const seq = upserts().map((event) => event.seq);
      expect(seq).toEqual(seq.map((_, i) => seq[0] + i));
      expect(upserts().at(-1)?.message).toMatchObject(assistant('x'.repeat(20)));
      await supervisor.shutdown();
    });

    it.each(['snapshot', 'all', 'reload-session'])(
      '%s 先排空，再取正文和水位，之后无迟到帧',
      async (kind) => {
        const { supervisor, update, upserts, events } = await start();
        for (let i = 1; i <= 20; i++) update('x'.repeat(i));
        const lastSeq = upserts()[0].seq;
        if (kind === 'reload-session') {
          supervisor.handleCommand({
            type: 'reload-session',
            sessionId: parent.sessionId,
            requestId: 'manual',
          });
        } else if (kind === 'all') {
          supervisor.handleCommand({ type: 'snapshot' });
        } else {
          supervisor.handleCommand({
            type: 'snapshot',
            sessionId: parent.sessionId,
            ifSynced: { generation: parent.generation, lastSeq },
          });
        }
        const latest = assistant('x'.repeat(20));
        expect(events.at(-2)).toMatchObject({
          type: 'message-upsert',
          seq: lastSeq + 1,
          message: latest,
        });
        const snapshot = { messages: [latest] };
        expect(events.at(-1)).toMatchObject(
          kind === 'reload-session'
            ? { type: 'session-reloaded', result: { ok: true, seq: lastSeq + 1, snapshot } }
            : {
                type: 'snapshot',
                sessions: [snapshot],
                ...(kind === 'snapshot' ? { snapshotSeq: lastSeq + 1 } : {}),
              }
        );
        vi.advanceTimersByTime(100);
        expect(upserts()).toHaveLength(2);
        await supervisor.shutdown();
      }
    );

    it('没有 message_start 也能补入首条，释放会话后不再发迟到正文', async () => {
      const { supervisor, parentSession, events } = await spawn();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      events.length = 0;
      const update = (text: string) =>
        parentSession.emit({ type: 'message_update', message: assistant(text) });
      update('a');
      update('ab');
      supervisor.handleCommand({ type: 'release-parent', identity: parent });
      await waitFor(events, 'parent-ended');
      expect(events).toMatchObject([
        { type: 'message-upsert', index: 0, message: assistant('a') },
        { type: 'message-upsert', index: 0, message: assistant('ab') },
        { type: 'parent-ended' },
      ]);
      update('late');
      expect(vi.getTimerCount()).toBe(0);
      await supervisor.shutdown();
    });

    it('工具开始前发完最新正文，message_end 和 shutdown 清理未发数据与定时器', async () => {
      const { supervisor, parentSession, events, update, upserts } = await start();
      update('a');
      update('ab');
      parentSession.emit({ type: 'tool_execution_start', toolCallId: 't1' });
      const seq = upserts()[0].seq;
      expect(events).toMatchObject([
        { type: 'message-upsert', seq, message: assistant('a') },
        { type: 'message-upsert', seq: seq + 1, message: assistant('ab') },
        { type: 'tool-output', seq: seq + 2, toolCallId: 't1' },
      ]);
      update('abc');
      update('abcd');
      parentSession.emit({ type: 'message_end', message: assistant('abcde') });
      expect(
        upserts()
          .slice(-2)
          .map((event) => event.message)
      ).toMatchObject([assistant('abcd'), assistant('abcde')]);
      expect(vi.getTimerCount()).toBe(0);
      update('abcdef');
      update('abcdefg');
      await supervisor.shutdown();
      update('late');
      expect(vi.getTimerCount()).toBe(0);
      expect(upserts().at(-1)?.message).toMatchObject(assistant('abcdefg'));
    });
  });

  describe('前台中止后的子代理完成通知', () => {
    const notified = (parentSession: ReturnType<typeof session>, text: string) =>
      parentSession.prompt.mock.calls.filter((call: unknown[]) => String(call[0]).includes(text));
    const until = async (predicate: () => boolean) => {
      for (let i = 0; i < 100 && !predicate(); i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const abortSettlesAsError = (parentSession: ReturnType<typeof session>) => {
      parentSession.messages.push({
        role: 'assistant',
        content: [],
        stopReason: 'error',
        errorMessage: 'This operation was aborted',
      });
      parentSession.emit({ type: 'agent_end', willRetry: false });
      parentSession.emit({ type: 'agent_settled' });
    };
    const notify = (supervisor: SessionSupervisor, text: string) =>
      supervisor.handleCommand({ type: 'agent-notify', identity: parent, text, urgent: false });

    it('中止后 pi 仍在收尾时到达的通知，收尾结束后自动投递且只投一次', async () => {
      const { supervisor, parentSession } = await spawn();
      parentSession.emit({ type: 'agent_start' });
      supervisor.handleCommand({ type: 'abort', identity: parent });
      parentSession.prompt.mockRejectedValueOnce(new Error('Agent is already processing.'));
      notify(supervisor, 'run-fast finished');
      await until(() => notified(parentSession, 'run-fast finished').length === 1);
      expect(notified(parentSession, 'run-fast finished')).toHaveLength(1);

      abortSettlesAsError(parentSession);
      await until(() => notified(parentSession, 'run-fast finished').length > 1);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(notified(parentSession, 'run-fast finished')).toHaveLength(2);
      await supervisor.shutdown();
    });

    it('中止收口为失败后，再完成的子代理通知直接唤起一轮', async () => {
      const { events, supervisor, parentSession } = await spawn();
      parentSession.emit({ type: 'agent_start' });
      supervisor.handleCommand({ type: 'abort', identity: parent });
      abortSettlesAsError(parentSession);
      await settle();
      expect(events.filter((event) => event.type === 'status').at(-1)).toMatchObject({
        status: 'failed',
      });

      notify(supervisor, 'run-bg finished');
      await until(() => notified(parentSession, 'run-bg finished').length > 0);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(notified(parentSession, 'run-bg finished')).toHaveLength(1);
      await supervisor.shutdown();
    });
  });
});
