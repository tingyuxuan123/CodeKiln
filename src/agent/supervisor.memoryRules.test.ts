import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ExtensionUIContext, ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { AgentCommand, AgentWorkerEvent } from '@shared/types/agent';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sessions: [] as Array<Record<string, unknown>>,
  managers: [] as Array<{
    appendCustomEntry: ReturnType<typeof vi.fn>;
  }>,
  mcpToolsFor: vi.fn(),
  mcpResolve: vi.fn(),
  mcpRefresh: vi.fn(),
  createAgentSession: vi.fn(),
  loaderOptions: [] as Array<Record<string, unknown>>,
}));

vi.mock('./cursor/loadProvider', () => ({
  CURSOR_PROVIDER_ID: 'cursor',
  loadCursorProvider: vi.fn(async () => undefined),
}));
vi.mock('./mcp', () => ({
  McpManager: class {
    toolsFor = mocks.mcpToolsFor;
    resolve = mocks.mcpResolve;
    refresh = mocks.mcpRefresh;
    closeAll = vi.fn(async () => undefined);
  },
}));
vi.mock('@earendil-works/pi-coding-agent', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  class Loader {
    constructor(options: Record<string, unknown>) {
      mocks.loaderOptions.push(options);
    }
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
  const noUI: Pick<ExtensionUIContext, 'select' | 'confirm'> = {
    select: async () => undefined,
    confirm: async () => false,
  };
  const listeners = new Set<(event: { type: string; [key: string]: unknown }) => void>();
  const value = {
    model: options.model,
    resourceLoader: options.resourceLoader,
    extensionRunner: {
      getUIContext: () => noUI,
      setUIContext: () => {},
      createContext: () => ({ hasUI: false, ui: noUI }),
      hasHandlers: vi.fn(() => false),
      emit: vi.fn(async () => undefined),
    },
    sessionManager: options.sessionManager,
    messages: [],
    sessionFile: `/tmp/session-${mocks.sessions.length}.jsonl`,
    subscribe: vi.fn((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    emit(event: { type: string; [key: string]: unknown }) {
      for (const listener of listeners) listener(event);
    },
    prompt: vi.fn(async () => undefined),
    agent: { steeringQueue: { messages: [] as unknown[] } },
    getSteeringMessages: () => [],
    _emitQueueUpdate: vi.fn(),
    _queueSteer: async () => {},
    steer: vi.fn(async () => 'queued' as const),
    abort: vi.fn(async () => undefined),
    abortRetry: vi.fn(),
    waitForIdle: vi.fn(async () => undefined),
    dispose: vi.fn(),
    setThinkingLevel: vi.fn(),
    navigateTree: vi.fn(async () => ({ cancelled: false })),
    isStreaming: false,
    isRetrying: false,
    isCompacting: false,
    isIdle: true,
    getActiveToolNames: () => [],
    setActiveToolsByName: vi.fn(),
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
  for (let i = 0; i < 30; i++) {
    if (events.some((event) => event.type === type)) return;
    await settle();
  }
  throw new Error(`timed out waiting for ${type}`);
}

function spawnAppendText(loaderIndex: number): string | undefined {
  const factories = (mocks.loaderOptions[loaderIndex]?.extensionFactories ?? []) as Array<{
    name?: string;
    factory(pi: {
      on(
        event: string,
        handler: (event: { systemPromptOptions: Record<string, unknown> }) => void
      ): void;
    }): void;
  }>;
  const extension = factories.find((factory) => factory.name === 'spawn-append');
  if (!extension) return undefined;
  let appended: string | undefined;
  extension.factory({
    on: (event, handler) => {
      if (event !== 'before_agent_start') return;
      const options: Record<string, unknown> = {};
      handler({ systemPromptOptions: options });
      appended = options.appendSystemPrompt as string | undefined;
    },
  });
  return appended;
}

function scoutConfig() {
  return {
    typeKey: 'builtin:scout' as const,
    displayName: 'Scout',
    description: 'Read-only scout',
    spawnSpecId: 'spawn-scout',
    systemPrompt: 'scout role',
    model,
    tools: 'readonly' as const,
    skillPaths: [],
    skillBindingIds: [],
    mcpServers: [],
    mcpBindingIds: [],
    systemPromptHash: 'hash',
  };
}

beforeEach(() => {
  vi.useRealTimers();
  mocks.sessions.length = 0;
  mocks.managers.length = 0;
  mocks.loaderOptions.length = 0;
  mocks.createAgentSession.mockReset();
  mocks.mcpToolsFor.mockReset().mockResolvedValue([]);
  mocks.createAgentSession.mockImplementation(async (options: Record<string, unknown>) => ({
    session: session(options),
  }));
});

it('applies and records worker rules on spawn-child and restores stored rules on resume', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'enso-rules-'));
  const events: AgentWorkerEvent[] = [];
  const supervisor = new SessionSupervisor({
    emit: (event) => events.push(event),
    agentDir: root,
    sessionDir: root,
  });
  try {
    supervisor.handleCommand({ type: 'spawn-parent', identity: parent, cwd: root, model });
    await waitFor(events, 'parent-ready');
    const hash = 'a'.repeat(64);
    const first = {
      sessionId: 'parent::cw-first',
      generation: '22222222-2222-4222-8222-222222222222',
      parent,
      instanceId: '33333333-3333-4333-8333-333333333333',
      instanceName: 'First-33333333',
      typeKey: 'builtin:scout' as const,
    };
    supervisor.handleCommand({
      type: 'spawn-child',
      identity: first,
      cwd: root,
      config: scoutConfig(),
      systemPromptAppend: 'RULE FROM MEMORY',
      memoryRulesHash: hash,
    });
    await waitFor(events, 'child-ready');
    expect(spawnAppendText(1)).toContain('RULE FROM MEMORY');
    expect(mocks.managers[1]?.appendCustomEntry).toHaveBeenCalledWith('enso.memory-rules', {
      version: 1,
      hash,
      text: 'RULE FROM MEMORY',
    });

    const resumeFile = path.join(root, 'resumed.jsonl');
    writeFileSync(
      resumeFile,
      `${JSON.stringify({
        type: 'custom',
        customType: 'enso.memory-rules',
        data: { version: 1, hash: 'b'.repeat(64), text: 'STORED RULE' },
      })}\n`
    );
    events.length = 0;
    const resumed = {
      sessionId: 'parent::cw-resumed',
      generation: '44444444-4444-4444-8444-444444444444',
      parent,
      instanceId: '55555555-5555-4555-8555-555555555555',
      instanceName: 'Resumed-55555555',
      typeKey: 'builtin:scout' as const,
    };
    supervisor.handleCommand({
      type: 'spawn-child',
      identity: resumed,
      cwd: root,
      config: scoutConfig(),
      resumeFile,
    });
    await waitFor(events, 'child-ready');
    expect(spawnAppendText(2)).toContain('STORED RULE');
  } finally {
    await supervisor.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

it('accepts memory rule fields on resume-coworker commands', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'enso-rules-cw-'));
  const events: AgentWorkerEvent[] = [];
  const supervisor = new SessionSupervisor({
    emit: (event) => events.push(event),
    agentDir: root,
    sessionDir: root,
  });
  try {
    supervisor.handleCommand({ type: 'spawn-parent', identity: parent, cwd: root, model });
    await waitFor(events, 'parent-ready');
    const resumeFile = path.join(root, 'legacy.jsonl');
    writeFileSync(resumeFile, '');
    const command: AgentCommand = {
      type: 'resume-coworker',
      parent,
      coworkerId: 'parent::cw-legacy',
      name: 'legacy',
      resumeFile,
      systemPromptAppend: 'COWORKER RULE',
      memoryRulesHash: 'c'.repeat(64),
    };
    supervisor.handleCommand(command);
    await waitFor(events, 'coworker-update');
    expect(spawnAppendText(1)).toContain('COWORKER RULE');
    expect(mocks.managers[1]?.appendCustomEntry).toHaveBeenCalledWith('enso.memory-rules', {
      version: 1,
      hash: 'c'.repeat(64),
      text: 'COWORKER RULE',
    });
  } finally {
    await supervisor.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});
