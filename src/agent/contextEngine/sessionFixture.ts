import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssistantMessage, Message, ToolCall, TranscriptContext } from '@earendil-works/pi-ai';
import { getModel } from '@earendil-works/pi-ai/compat';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { afterEach, vi } from 'vitest';
import { imageContextExtension } from '../imageContext';
import { microcompactExtension } from '../microcompact';
import { contextEngineInlineExtension as makeEngine } from './extension';

const cleanup: Array<() => void> = [];
export const cancelled = new WeakSet<TranscriptContext>();
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});
type Step =
  | { name: string; args: ToolCall['arguments']; preamble?: string }
  | string
  | { authFailure: true }
  | { overflow: true };
export async function sdk(
  steps: Step[],
  capacity = 100000,
  initial?: string | Message[],
  resident?: () => Promise<import('@shared/memory/types').MemoryResident>,
  extraToolBytes = 0,
  budgetOverrides?: {
    maxTokens?: number;
    configRef?: { contextWindow: number; maxTokens?: number; model?: string };
    autoCompaction?: boolean;
  }
) {
  const root = mkdtempSync(join(tmpdir(), 'enso-context-sdk-'));
  cleanup.push(() =>
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 })
  );
  const manager = SessionManager.create(root, root);
  if (Array.isArray(initial)) {
    for (const message of initial) manager.appendMessage(message);
  } else if (initial) manager.appendMessage({ role: 'user', content: initial, timestamp: 1 });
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
    // Pi may summarize the history and the split turn in two separate calls.
    const step =
      budgetOverrides?.autoCompaction && session.isCompacting
        ? 'short summary'
        : (steps.shift() ?? 'end');
    if (typeof step !== 'string' && ('authFailure' in step || 'overflow' in step)) {
      queueMicrotask(() =>
        stream.push({
          type: 'error',
          reason: 'error',
          error: {
            role: 'assistant',
            api: model.api,
            provider: model.provider,
            model: model.id,
            content: [],
            timestamp: Date.now(),
            stopReason: 'error',
            errorMessage:
              'overflow' in step
                ? 'Your input exceeds the context window of this model'
                : 'Missing local auth',
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          },
        })
      );
      return stream;
    }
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
              ...(step.preamble ? [{ type: 'text' as const, text: step.preamble }] : []),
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
    const text = message.content[0];
    if (text?.type === 'text') {
      stream.push({ type: 'start', partial: message });
      stream.push({ type: 'text_delta', contentIndex: 0, delta: text.text, partial: message });
    }
    stream.push({ type: 'done', reason: stopReason, message });
    return stream;
  });
  const microcompact = { enabled: Boolean(budgetOverrides?.autoCompaction) };
  const engine = makeEngine({
    microcompact,
    resident,
    cwd: root,
    manager,
    config: () => ({
      contextWindow: budgetOverrides?.configRef?.contextWindow ?? capacity,
      ...(budgetOverrides?.configRef?.maxTokens !== undefined
        ? { maxTokens: budgetOverrides.configRef.maxTokens }
        : budgetOverrides?.maxTokens !== undefined
          ? { maxTokens: budgetOverrides.maxTokens }
          : {}),
      provider: model.provider,
      model: budgetOverrides?.configRef?.model ?? model.id,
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
    extensionFactories: [
      microcompactExtension(microcompact),
      imageContextExtension,
      engine.extension,
    ],
  });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    modelRuntime: runtime,
    model: budgetOverrides?.autoCompaction ? { ...model, contextWindow: capacity } : model,
    thinkingLevel: 'off',
    resourceLoader: loader,
    sessionManager: manager,
    noTools: 'builtin',
    customTools: extraToolBytes
      ? [
          ...engine.tools,
          { ...engine.tools[0], name: 'large_test_tool', description: 'X'.repeat(extraToolBytes) },
        ]
      : engine.tools,
    settingsManager: SettingsManager.inMemory({
      retry: { enabled: false },
      compaction: budgetOverrides?.autoCompaction
        ? { enabled: true, keepRecentTokens: 64 }
        : { enabled: false },
    }),
  });
  engine.bind(session);
  cleanup.push(() => session.dispose());
  return { session, requests, manager, engine, root, microcompact };
}
