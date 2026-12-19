import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssistantMessage, ToolCall, TranscriptContext } from '@earendil-works/pi-ai';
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
import { contextEngineInlineExtension as makeEngine } from './extension';

const cleanup: Array<() => void> = [];
export const cancelled = new WeakSet<TranscriptContext>();
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});
type Step = { name: string; args: ToolCall['arguments'] } | string;
export async function sdk(
  steps: Step[],
  capacity = 100000,
  initial?: string,
  resident?: () => Promise<import('@shared/memory/types').MemoryResident>
) {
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
    resident,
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
