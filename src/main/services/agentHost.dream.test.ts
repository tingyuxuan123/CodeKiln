import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AgentCommand, parseAgentCommand } from '@shared/types/agent';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { getDreamRunner, startAgentWorker, stopAgentWorker } from './agentHost';
import type { DreamRunnerOptions } from './dreaming/runner';

const ref = (modelId: string) => ({ providerId: 'p', modelId });
const state: Record<string, unknown> = {
  providers: [
    {
      id: 'p',
      name: 'P',
      api: 'openai-completions',
      baseUrl: 'https://example.test',
      apiKey: 'fake',
      enabled: true,
      models: ['first', 'default', 'compact', 'dream'].map((id) => ({
        id,
        reasoning: 'on',
        thinkingLevel: 'max',
      })),
    },
  ],
};
let executeSession: NonNullable<DreamRunnerOptions['executeSession']>;
let root: string;
const worker = Object.assign(new EventEmitter(), {
  kill: vi.fn(),
  postMessage: vi.fn((command: AgentCommand): void => {
    if (command.type !== 'spawn-parent') return;
    const { identity } = command;
    worker.emit('message', {
      type: 'parent-ready',
      identity,
      seq: 1,
      sessionFile: join(root, 'dream.jsonl'),
      model: { providerId: command.model.settingsProviderId, modelId: command.model.modelId },
    });
    worker.emit('message', { type: 'turn-completed', identity, seq: 2, turnId: 'turn' });
  }),
});
vi.mock('../../agent/index?modulePath', () => ({ default: '/tmp/agent.js' }));
vi.mock('electron', () => ({
  app: { getPath: () => root, getAppPath: () => root, on: () => {} },
  utilityProcess: { fork: () => worker },
}));
vi.mock('../ipc/settings', () => ({ readSettings: () => ({ 'enso-settings': { state } }) }));
vi.mock('./oauthProviders', () => ({
  readStoredOauthCredentialKeys: async () => new Set(['anthropic#2', 'anthropic#3']),
}));
vi.mock('./modelDirectory', () => ({
  getModelDirectorySnapshot: () => ({
    revision: 1,
    generatedAt: 1,
    providers: [
      {
        key: 'anthropic',
        kind: 'oauth',
        label: 'Test',
        models: [{ id: 'catalog-first' }, { id: 'catalog-next' }],
      },
    ],
  }),
  onModelDirectoryChanged: () => () => {},
}));
vi.mock('../ipc/agent', () => ({ getSourceAuthorityRegistry: () => ({}) }));
vi.mock('../ipc/capabilities', () => ({ agentSessionIndex: {} }));
const handleQuery = vi.fn();
vi.mock('./memory/host', () => ({
  MemoryHost: class {
    handle = handleQuery;
    setDreamRunner() {}
  },
}));
vi.mock('./dreaming/runner', () => ({
  DreamRunner: class {
    constructor(options: DreamRunnerOptions) {
      executeSession = options.executeSession!;
    }
  },
}));

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'enso-dream-spawn-'));
  writeFileSync(join(root, 'dream.jsonl'), '');
  await getDreamRunner();
  startAgentWorker();
  worker.emit('spawn');
});
afterAll(() => {
  stopAgentWorker();
  rmSync(root, { recursive: true, force: true });
});

it('取消帧只停止同一会话、代次、请求的查询，不回传已取消的结果', async () => {
  const request = {
    type: 'context-remote-query',
    identity: {
      sessionId: '33333333-3333-4333-8333-333333333333',
      generation: '44444444-4444-4444-8444-444444444444',
    },
    requestId: 'query-1',
  };
  const deferred = Promise.withResolvers<unknown>();
  handleQuery.mockReturnValueOnce(deferred.promise);
  worker.emit('message', {
    ...request,
    tool: 'search_context',
    args: { scope: 'tasks', terms: ['xyz'] },
  });
  await vi.waitFor(() => expect(handleQuery).toHaveBeenCalledOnce());
  const signal = handleQuery.mock.calls[0][1] as AbortSignal;
  expect(signal?.aborted).toBe(false);
  worker.emit('message', {
    ...request,
    cancel: true,
    identity: { ...request.identity, generation: '55555555-5555-4555-8555-555555555555' },
  });
  worker.emit('message', { ...request, cancel: true, requestId: 'query-2' });
  expect(signal.aborted).toBe(false);
  worker.emit('message', { ...request, cancel: true });
  await vi.waitFor(() => expect(signal.aborted).toBe(true));
  deferred.resolve({ type: 'memory-rpc-result', requestId: request.requestId });
  await new Promise((resolve) => setImmediate(resolve));
  expect(worker.postMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ requestId: request.requestId })
  );
});

async function spawn(sessionId?: string) {
  worker.postMessage.mockClear();
  const result = await executeSession({
    projectId: 'project',
    projectKey: 'a'.repeat(64),
    projectRoot: root,
    dreamingRoot: root,
    runId: 'run',
    runDir: root,
    writeScope: ['runs/aaaaaaaaaaaa/run/candidate/*.md'],
    sessionId,
    openingPrompt: 'dream',
    hasSourceDiff: false,
    hasSourceTree: false,
    manifestRevision: 1,
    bindSession: vi.fn(),
  });
  expect(result.error).toBeUndefined();
  const command = worker.postMessage.mock.calls.find(([cmd]) => cmd.type === 'spawn-parent')?.[0];
  expect(parseAgentCommand(command)).toMatchObject({
    type: 'spawn-parent',
    dream: { runId: 'run' },
  });
  return { command, sessionId: result.sessionId };
}

it.each([
  undefined,
  { reasoningEnabled: false, thinkingLevel: 'xhigh' },
  { reasoningEnabled: true, thinkingLevel: 'invalid' },
  { reasoningEnabled: 'false', thinkingLevel: 'high' },
])('做梦档位缺省、关闭或非法时不启用思考：%j', async (reasoning) => {
  state.dreamModel = ref('dream');
  state.dreamReasoning = reasoning;
  const { command } = await spawn();
  expect(command).toMatchObject({ reasoningEnabled: false });
  expect(command).not.toHaveProperty('thinkingLevel');
});

it.each([
  ['dream', 'compact', 'default', 'dream'],
  [null, 'compact', 'default', 'compact'],
  ['missing', 'missing', 'default', 'default'],
  ['missing', null, null, 'first'],
])(
  '做梦使用独立档位，模型按 %s → %s → %s → 首个可用模型回退',
  async (dream, compact, fallback, expected) => {
    state.dreamModel = dream && ref(dream);
    state.smartCompactModel = compact && ref(compact);
    state.defaultModel = fallback && ref(fallback);
    state.dreamReasoning = { reasoningEnabled: true, thinkingLevel: 'high' };
    const { command } = await spawn();
    expect(command).toMatchObject({
      model: { modelId: expected, reasoning: 'on', thinkingLevel: 'max' },
      reasoningEnabled: true,
      thinkingLevel: 'high',
    });
  }
);

it.for([
  [[], false, 'catalog-first'],
  [[{ id: 'catalog-first', enabled: false }], true, 'catalog-next'],
] as const)(
  '做梦最终回退按物化目录和稀疏覆盖 %j 选首个可用 OAuth 模型',
  async ([models, withFallback, expected], { onTestFinished }) => {
    const previous = state.providers;
    onTestFinished(() => {
      state.providers = previous;
    });
    const oauth = {
      id: 'subscription',
      name: 'Test',
      api: 'anthropic-messages',
      baseUrl: '',
      apiKey: '',
      oauthAccountKey: 'anthropic#3',
      enabled: true,
      models,
    };
    state.providers = [
      { ...oauth, id: 'logged-out', oauthAccountKey: 'anthropic' },
      { ...oauth, id: 'disabled', oauthAccountKey: 'anthropic#2', enabled: false },
      oauth,
      ...(withFallback && Array.isArray(previous) ? previous : []),
    ];
    state.dreamModel = ref('missing');
    state.smartCompactModel = null;
    state.defaultModel = null;
    state.dreamReasoning = { reasoningEnabled: true, thinkingLevel: 'low' };
    const { command } = await spawn();
    expect(command).toMatchObject({
      model: {
        settingsProviderId: oauth.id,
        oauthAccountKey: oauth.oauthAccountKey,
        modelId: expected,
      },
      reasoningEnabled: true,
      thinkingLevel: 'low',
    });
  }
);

it('做梦续跑重新读取档位，关闭后不带上次的思考深度', async () => {
  state.dreamModel = ref('dream');
  state.dreamReasoning = { reasoningEnabled: true, thinkingLevel: 'high' };
  const { sessionId } = await spawn();
  state.dreamReasoning = { reasoningEnabled: true, thinkingLevel: 'low' };
  const enabled = await spawn(sessionId);
  expect(enabled.command).toMatchObject({
    resumeFile: join(root, 'dream.jsonl'),
    reasoningEnabled: true,
    thinkingLevel: 'low',
  });
  state.dreamReasoning = { reasoningEnabled: false, thinkingLevel: 'low' };
  const resumed = await spawn(sessionId);
  expect(resumed.command).toMatchObject({
    resumeFile: join(root, 'dream.jsonl'),
    reasoningEnabled: false,
  });
  expect(resumed.command).not.toHaveProperty('thinkingLevel');
});
