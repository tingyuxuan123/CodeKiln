import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AssistantMessage,
  getCurrentSystemPrompt,
  getCurrentTools,
  type ToolCall,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { getModel } from '@earendil-works/pi-ai/compat';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { afterEach, expect, it, vi } from 'vitest';
import { contextEngineInlineExtension as makeEngine } from './extension';
import { ContextLedger } from './ledger';

const cleanup: Array<() => void> = [];
const cancelled = new WeakSet<TranscriptContext>();
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});
type Step = { name: string; args: ToolCall['arguments'] } | string;
async function sdk(steps: Step[], capacity = 100000, initial?: string) {
  const root = mkdtempSync(join(tmpdir(), 'enso-context-sdk-'));
  cleanup.push(() =>
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 })
  );
  const manager = SessionManager.create(root, root);
  if (initial) manager.appendMessage({ role: 'user', content: initial, timestamp: 1 });
  const model = getModel('openai', 'gpt-4o-mini')!;
  const runtime = await ModelRuntime.create({
    authPath: join(root, 'auth.json'),
    modelsPath: join(root, 'models.json'),
    refreshOnCreate: false,
  });
  vi.spyOn(runtime, 'hasConfiguredAuth').mockReturnValue(true);
  const requests: TranscriptContext[] = [];
  vi.spyOn(runtime, 'streamSimple').mockImplementation((_model, context, options) => {
    requests.push(structuredClone(context as TranscriptContext));
    if (options?.signal?.aborted) cancelled.add(requests.at(-1)!);
    const stream = createAssistantMessageEventStream();
    const step = steps.shift() ?? 'end';
    const stopReason = typeof step === 'string' ? 'stop' : 'toolUse';
    const message: AssistantMessage = {
      role: 'assistant',
      provider: model.provider,
      model: model.id,
      api: model.api,
      stopReason,
      timestamp: Date.now(),
      content:
        typeof step === 'string'
          ? [{ type: 'text', text: step }]
          : [
              {
                type: 'toolCall',
                name: step.name,
                id: `call${requests.length}`,
                arguments: step.args,
              },
            ],
      usage: {
        input: 4000,
        cacheRead: 400,
        cacheWrite: 100,
        output: 15,
        totalTokens: 4515,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
    stream.push({ type: 'done', reason: stopReason, message });
    return stream;
  });
  const engine = makeEngine({
    cwd: root,
    manager,
    config: () => ({
      contextWindow: capacity,
      provider: model.provider,
      model: model.id,
      api: model.api,
    }),
  });
  const loader = new DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    noExtensions: true,
    noContextFiles: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    extensionFactories: [engine.extension],
  });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    modelRuntime: runtime,
    model,
    thinkingLevel: 'off',
    resourceLoader: loader,
    sessionManager: manager,
    noTools: 'builtin',
    customTools: engine.tools,
    settingsManager: SettingsManager.inMemory({
      retry: { enabled: false },
      compaction: { enabled: false },
    }),
  });
  cleanup.push(() => session.dispose());
  return { session, requests, manager, engine, root };
}

it('Pi real session: advice → retry → single block → read archived original → cold resume', async () => {
  const range = {
    topic: 'verified',
    state: ['finished setup'],
    start_ref: 'm00002',
    end_ref: 'm00002',
  };
  const { session, requests, manager, engine, root } = await sdk([
    {
      name: 'working_state_update',
      args: { goal: 'verify', todos: [{ body: 'finish', before_delivery: true }] },
    },
    'first done',
    { name: 'compress_context', args: { ranges: [range] } },
    { name: 'compress_context', args: { ranges: [{ ...range, end_ref: 'm00003' }] } },
    { name: 'read_context', args: { target: { kind: 'message', ref: 'm00002' }, view: 'raw' } },
    'last done',
  ]);
  await session.prompt('first');
  await session.prompt('second');
  expect(requests).toHaveLength(6);
  expect(getCurrentSystemPrompt(requests[0].messages)).toContain('working_state_update');
  expect(JSON.stringify(requests[3].messages)).toMatch(/suggested start_ref.*m00003/);
  const projected = JSON.stringify(requests[4].messages);
  expect(projected).toContain('<history');
  expect(projected).toContain('b00001');
  expect(projected).toContain('input_omitted');
  expect(projected).toContain('<runtime>');
  const reply = requests[5].messages.find(
    (m) => m.role === 'toolResult' && m.toolCallId === 'call5'
  );
  expect(reply).toMatchObject({ isError: false });
  expect(JSON.stringify(reply)).toContain('working_state_update');
  const live = engine.ledger.snapshot();
  expect(live.working).toMatchObject({ revision: 1, goal: 'verify', todos: [{ body: 'finish' }] });
  expect(live.blocks).toMatchObject([{ id: 'b00001' }]);
  expect(live.budget.samples.at(-1)?.actual).toBe(4500);
  const file = manager.getSessionFile()!;
  expect(readFileSync(file, 'utf8')).not.toContain('"input_omitted":true');
  const cold = new ContextLedger(SessionManager.open(file, root)).snapshot();
  expect(cold).toEqual(live);
});

it('the very first over-budget request declares only maintenance tools; settlement restores all', async () => {
  const { session, requests, engine } = await sdk(['stop'], 6000);
  const normal = session.getActiveToolNames();
  expect(normal).toContain('read_context');
  await session.prompt('oversize '.repeat(5000));
  expect(
    getCurrentTools(requests[0].messages)
      .map((t) => t.name)
      .sort()
  ).toEqual(['compress_context', 'context_outline']);
  expect(session.getActiveToolNames()).toEqual(normal);
  expect(engine.ledger.snapshot().budget.samples).toEqual([]);
});

it('journal write failure never causes an unprojected request to leave the worker', async () => {
  const { session, requests, manager } = await sdk(['unexpected']);
  vi.spyOn(manager, 'appendCustomEntry').mockImplementation(() => {
    throw new Error('disk full');
  });
  await session.prompt('private').catch(() => undefined);
  // Pi's loop enters the adapter even on abort, so verify both the signal and the data.
  expect(
    JSON.stringify(requests.flatMap((r) => r.messages).filter((m) => m.role !== 'system'))
  ).not.toContain('private');
  expect(requests.every((request) => cancelled.has(request))).toBe(true);
});

it('a restricted outline uses only the reserved maintenance budget and cannot call other tools', async () => {
  const { session, requests } = await sdk(
    [{ name: 'context_outline', args: { limit: 3 } }, 'stop'],
    16000,
    'old '.repeat(16000)
  );
  await session.prompt('continue');
  const result = requests[1].messages.find(
    (m) => m.role === 'toolResult' && m.toolCallId === 'call1'
  );
  expect(result).toMatchObject({ isError: false });
  expect(JSON.stringify(result)).toContain('m00001');
});

it('compression restores the full loadout on the next request, without waiting for settlement', async () => {
  const { session, requests, engine } = await sdk(
    [
      {
        name: 'compress_context',
        args: {
          ranges: [{ start_ref: 'm00001', end_ref: 'm00001', topic: 'old', state: ['done'] }],
        },
      },
      'recovered',
    ],
    16000,
    'old '.repeat(20000)
  );
  const normal = session.getActiveToolNames().sort();
  await session.prompt('new');
  expect(requests).toHaveLength(2);
  expect(engine.ledger.snapshot().blocks).toHaveLength(1);
  expect(engine.ledger.snapshot().budget.samples).toHaveLength(1);
  expect(engine.status().report.allowed).toBe(true);
  expect(
    getCurrentTools(requests[0].messages)
      .map((t) => t.name)
      .sort()
  ).toEqual(['compress_context', 'context_outline']);
  expect(
    getCurrentTools(requests[1].messages)
      .map((t) => t.name)
      .sort()
  ).toEqual(normal);
});
