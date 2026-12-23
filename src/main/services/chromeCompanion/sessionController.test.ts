import { describe, expect, it, vi } from 'vitest';
import type {
  CompanionAgentEvent,
  CompanionModelOption,
} from '../../../shared/chromeCompanion/protocol';
import { ChromeCompanionSessionController, type CompanionAgentRuntime } from './sessionController';

function createFakeRuntime(): CompanionAgentRuntime & {
  prompted: Array<{ sessionId: string; text: string }>;
  aborted: string[];
  released: string[];
  approvals: Array<{ sessionId: string; requestId: string; decision: string }>;
  asks: Array<{ sessionId: string; requestId: string; answer: string }>;
} {
  const prompted: Array<{ sessionId: string; text: string }> = [];
  const aborted: string[] = [];
  const released: string[] = [];
  const approvals: Array<{ sessionId: string; requestId: string; decision: string }> = [];
  const asks: Array<{ sessionId: string; requestId: string; answer: string }> = [];
  const models: CompanionModelOption[] = [
    { providerId: 'openai', providerName: 'OpenAI', modelId: 'gpt-5', modelName: 'GPT-5' },
  ];
  return {
    prompted,
    aborted,
    released,
    approvals,
    asks,
    listModels: vi.fn(async () => ({
      defaultModel: { providerId: 'openai', modelId: 'gpt-5' },
      models,
    })),
    createScratchSession: vi.fn(async ({ sessionId, providerId, modelId }) => ({
      sessionId,
      providerId,
      modelId,
    })),
    prompt: vi.fn(async (sessionId, text) => {
      prompted.push({ sessionId, text });
    }),
    abort: vi.fn(async (sessionId) => {
      aborted.push(sessionId);
    }),
    closeSession: vi.fn(async (sessionId) => {
      released.push(sessionId);
    }),
    setModel: vi.fn(async () => {}),
    respondApproval: vi.fn(async (sessionId, requestId, decision) => {
      approvals.push({ sessionId, requestId, decision });
    }),
    respondAsk: vi.fn(async (sessionId, requestId, answer) => {
      asks.push({ sessionId, requestId, answer });
    }),
    cancelBrowserForSession: vi.fn(),
  };
}

describe('ChromeCompanionSessionController', () => {
  it('creates isolated companion sessions, tracks ownership, and forwards only companion session events', async () => {
    const runtime = createFakeRuntime();
    const pushed: Array<{ sessionId: string; event: CompanionAgentEvent }> = [];
    const finishedTurns: string[] = [];
    const controller = new ChromeCompanionSessionController({
      pushEvent: (sessionId, event) => pushed.push({ sessionId, event }),
      onTurnFinished: (sessionId) => finishedTurns.push(sessionId),
    });
    controller.setRuntime(runtime);

    const created = (await controller.handleRequest('session.create', {
      assistantName: '小满',
    })) as { sessionId: string; providerId: string; modelId: string };
    expect(created.sessionId).toBeTruthy();
    expect(controller.isCompanionSession(created.sessionId)).toBe(true);
    expect(controller.isCompanionSession('desktop-session-1')).toBe(false);

    // Events for unrelated desktop sessions are ignored
    controller.observeAgentEvent({
      type: 'status',
      identity: { sessionId: 'desktop-session-1', generation: 'g1' },
      seq: 1,
      status: 'running',
    });
    expect(pushed).toHaveLength(0);

    // Events for companion session are forwarded
    controller.observeAgentEvent({
      type: 'status',
      identity: {
        sessionId: created.sessionId,
        generation: vi.mocked(runtime.createScratchSession).mock.calls[0][0].generation,
      },
      seq: 2,
      status: 'running',
    });
    expect(pushed).toMatchObject([
      { sessionId: created.sessionId, event: { type: 'status', status: 'running' } },
    ]);

    // Prompt with active tab context prepends compact page context cleanly
    await controller.handleRequest('session.prompt', {
      sessionId: created.sessionId,
      text: '看看这个项目',
      pageContext: {
        tabId: 101,
        url: 'https://github.com/OpenMuseAgent/OpenMuse',
        title: 'OpenMuse',
      },
    });
    expect(runtime.prompted).toHaveLength(1);
    expect(runtime.prompted[0].text).toContain('看看这个项目');
    expect(runtime.prompted[0].text).toContain('https://github.com/OpenMuseAgent/OpenMuse');

    // User takeover cancels in-flight browser op, finishes turn overlay, and aborts active turn
    await controller.handleTakeover({
      sessionId: created.sessionId,
      tabId: 101,
      reason: 'user-stop',
    });
    expect(runtime.cancelBrowserForSession).toHaveBeenCalledWith(created.sessionId);
    expect(finishedTurns).toContain(created.sessionId);
    expect(runtime.aborted).toEqual([created.sessionId]);

    // Closing removes ownership
    await controller.handleRequest('session.close', { sessionId: created.sessionId });
    expect(controller.isCompanionSession(created.sessionId)).toBe(false);
    expect(runtime.released).toEqual([created.sessionId]);
  });

  it('drops stale identities and sequences, strips raw tool data, stops on ungroup and holds ownership on failed release', async () => {
    const runtime = createFakeRuntime();
    const pushEvent = vi.fn();
    const c = new ChromeCompanionSessionController({ pushEvent });
    c.setRuntime(runtime);
    await c.handleRequest('session.create', {});
    const { sessionId, generation } = vi.mocked(runtime.createScratchSession).mock.calls[0][0];
    const identity = { sessionId, generation };
    await c.handleRequest('session.prompt', { sessionId, text: 'hello', turnId: 't' });
    await expect(
      c.handleRequest('session.prompt', { sessionId, text: 'double', turnId: 't2' })
    ).rejects.toThrow();
    pushEvent.mockClear();
    c.observeAgentEvent({
      type: 'message-upsert',
      identity,
      seq: 4,
      index: 0,
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', text: 'private' },
          { type: 'toolCall', id: '1', name: 'browser_fill', arguments: { text: 'private' } },
        ],
        editDiff: { oldText: 'private', newText: 'private' },
      },
    });
    c.observeAgentEvent({
      type: 'message-upsert',
      identity,
      seq: 2,
      index: 0,
      message: { role: 'assistant', content: [] },
    });
    c.observeAgentEvent({
      type: 'parent-ended',
      identity: { sessionId, generation: 'old' },
      seq: 8,
      reason: 'old',
    });
    expect(pushEvent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(pushEvent.mock.calls)).not.toContain('private');
    await c.handleTakeover({ sessionId, reason: 'tab-ungrouped' });
    expect(runtime.aborted).toEqual([sessionId]);
    vi.mocked(runtime.closeSession).mockRejectedValueOnce(new Error('timeout'));
    await expect(c.handleRequest('session.close', { sessionId })).rejects.toThrow();
    expect(c.isCompanionSession(sessionId)).toBe(true);
    await expect(c.handleRequest('session.prompt', { sessionId, text: 'no' })).rejects.toThrow();
    await c.handleRequest('session.close', { sessionId });
    expect(c.isCompanionSession(sessionId)).toBe(false);
  });

  it('restores a bounded worker snapshot with absolute indices, pending questions and a sequence watermark', async () => {
    const runtime = createFakeRuntime();
    const c = new ChromeCompanionSessionController({ pushEvent: vi.fn() });
    c.setRuntime(runtime);
    await c.handleRequest('session.create', {});
    const { sessionId, generation } = vi.mocked(runtime.createScratchSession).mock.calls[0][0];
    runtime.reload = async () => ({
      ok: true,
      seq: 17,
      snapshot: {
        identity: { sessionId, generation },
        status: 'running',
        commands: [],
        baseIndex: 55,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
        pendingAsks: [{ requestId: 'q', question: 'continue?' }],
      },
    });
    expect(await c.handleRequest('session.snapshot', { sessionId })).toMatchObject({
      sessionId,
      generation,
      seq: 17,
      baseIndex: 55,
      messages: [{ role: 'user' }],
      pendingAsks: [{ requestId: 'q' }],
    });
  });

  it('rejects requests targeting non-companion desktop sessions', async () => {
    const runtime = createFakeRuntime();
    const controller = new ChromeCompanionSessionController({ pushEvent: () => {} });
    controller.setRuntime(runtime);

    await expect(
      controller.handleRequest('session.prompt', {
        sessionId: 'desktop-session-secret',
        text: 'hijack',
      })
    ).rejects.toThrow(/not found|not owned/i);
  });
});
