import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ExtensionUIContext, ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { AgentWorkerEvent } from '@shared/types/agent';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  customTools: [] as Array<
    Array<{ name: string; execute: (...args: unknown[]) => Promise<unknown> }>
  >,
  loaderOptions: [] as Array<Record<string, unknown>>,
  createAgentSession: vi.fn(),
}));

vi.mock('./cursor/loadProvider', () => ({
  CURSOR_PROVIDER_ID: 'cursor',
  loadCursorProvider: vi.fn(async () => undefined),
}));
vi.mock('./mcp', () => ({
  McpManager: class {
    toolsFor = vi.fn(async () => []);
    resolve = vi.fn(async () => ({ ok: false, error: 'none' }));
    refresh = vi.fn(async () => undefined);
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
    return {
      getBranch: vi.fn(() => branch),
      appendCustomEntry: vi.fn((customType: string, data: unknown) => {
        branch.push({ type: 'custom', customType, data });
        return `entry-${branch.length}`;
      }),
      buildSessionContext: vi.fn(() => ({ messages: [] })),
    };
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
    resolveModel: vi.fn<ModelRuntime['resolveModel']>().mockRejectedValue(new Error('unexpected')),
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

beforeEach(() => {
  mocks.customTools.length = 0;
  mocks.loaderOptions.length = 0;
  mocks.createAgentSession.mockReset();
  mocks.createAgentSession.mockImplementation(async (options: Record<string, unknown>) => {
    mocks.customTools.push(
      (options.customTools as Array<{
        name: string;
        execute: (...args: unknown[]) => Promise<unknown>;
      }>) ?? []
    );
    const noUI: Pick<ExtensionUIContext, 'select' | 'confirm'> = {
      select: async () => undefined,
      confirm: async () => false,
    };
    return {
      session: {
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
        sessionFile: '/tmp/dream.jsonl',
        subscribe: vi.fn(() => () => {}),
        prompt: vi.fn(async () => undefined),
        agent: { steeringQueue: { messages: [] } },
        getSteeringMessages: () => [],
        _emitQueueUpdate: vi.fn(),
        _queueSteer: async () => {},
        steer: vi.fn(async () => 'queued'),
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
      },
    };
  });
});

it.each([
  ['off', 'off'],
  ['on', 'high'],
] as const)(
  'dream respects model reasoning=%s and keeps the locked tool profile',
  async (reasoning, level) => {
    const root = mkdtempSync(path.join(tmpdir(), 'enso-dream-sup-'));
    const events: AgentWorkerEvent[] = [];
    const supervisor = new SessionSupervisor({
      emit: (event) => events.push(event),
      agentDir: root,
      sessionDir: root,
    });
    try {
      supervisor.handleCommand({
        type: 'spawn-parent',
        identity: {
          sessionId: 'dream-test-1',
          generation: '11111111-1111-4111-8111-111111111111',
        },
        cwd: root,
        model: {
          api: 'openai-completions',
          baseUrl: 'https://example.test/v1',
          apiKey: 'secret',
          modelId: 'model',
          settingsProviderId: 'settings-provider',
          reasoning,
        },
        reasoningEnabled: true,
        thinkingLevel: 'high',
        approvalMode: 'auto-edits',
        disabledTools: ['subagent', 'todo'],
        dream: {
          runId: 'run-1',
          projectKey: 'a'.repeat(64),
          writeScope: ['runs/aaaaaaaaaaaa/run-1/candidate/*.md'],
        },
      });
      for (let i = 0; i < 40; i += 1) {
        if (events.some((event) => event.type === 'parent-ready')) break;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(events.some((event) => event.type === 'parent-ready')).toBe(true);
      expect(mocks.createAgentSession.mock.calls[0][0]).toMatchObject({
        model: { reasoning: reasoning === 'on' },
        thinkingLevel: level,
      });
      const tools = mocks.customTools[0] ?? [];
      const names = tools.map((tool) => tool.name);
      expect(names).toContain('publish_wiki');
      expect(names).not.toContain('memory_write');
      expect(names).not.toContain('bash');
      expect(names).not.toContain('subagent');

      // Mutation tool enforces candidate-only writeScope (apply_patch by default, write/edit if configured).
      const writeTool =
        tools.find((tool) => tool.name === 'write') ??
        tools.find((tool) => tool.name === 'apply_patch');
      expect(writeTool).toBeDefined();
      const args =
        writeTool!.name === 'apply_patch'
          ? { input: '*** Begin Patch\n*** Add File: sop.md\n+hacked\n*** End Patch' }
          : { path: 'sop.md', content: 'hacked' };
      await expect(writeTool!.execute('c1', args)).rejects.toThrow(/write scope/);
    } finally {
      await supervisor.shutdown();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
    }
  }
);
