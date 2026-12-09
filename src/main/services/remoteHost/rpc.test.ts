import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyPairQueueActionHeadless,
  applyPairSessionConfigHeadless,
  isPairHeadless,
  resumePairSessionHeadless,
} from '../pairSessionHost';
import { updateRemoteCatalog } from './catalog';
import {
  dispatchRemoteRequest,
  setRemoteAgentBridge,
  setRemoteFilePort,
  setRemoteImagePort,
} from './rpc';

vi.mock('../pairSessionHost', () => ({
  applyPairQueueActionHeadless: vi.fn(),
  applyPairSessionConfigHeadless: vi.fn(),
  isPairHeadless: vi.fn(() => false),
  resumePairSessionHeadless: vi.fn(async () => {}),
}));

const context = (scope: 'read' | 'operate' = 'operate') => ({
  scope,
  subscriptions: new Set<string>(),
  stream: vi.fn(),
  uploads: new Map<number, Uint8Array>(),
});
const req = (method: string, params: unknown = {}) => ({ type: 'req', id: 'r', method, params });

describe('remote RPC authorization and receipts', () => {
  const prompt = vi.fn();
  const createSession = vi.fn(async () => {});
  const dispatchPresets = [
    {
      presetId: 'review',
      name: 'V/m',
      providerId: 'v',
      modelId: 'm',
      description: '审查和测试',
      reasoning: 'on' as const,
      thinkingLevel: 'high' as const,
    },
  ];
  const listDispatchModels = vi.fn(async () => dispatchPresets);
  const snapshot = vi.fn(async () => ({
    ok: true as const,
    source: 'tail' as const,
    messages: [],
    baseIndex: 0,
  }));
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isPairHeadless).mockReturnValue(false);
    updateRemoteCatalog({
      catalog: [{ id: 's', title: '', projectId: 'p', projectName: 'P', status: 'idle' }],
      projects: [{ id: 'p', name: 'P', path: '/trusted' }],
      projectPaths: [{ id: 'p', path: '/trusted' }],
      providers: [{ id: 'v', name: 'V', models: [{ id: 'm' }] }],
      theme: 'system',
    });
    setRemoteAgentBridge({
      prompt,
      steer: vi.fn(),
      abort: vi.fn(),
      respondApproval: vi.fn(),
      respondAsk: vi.fn(),
      createSession,
      listDispatchModels,
      snapshot,
      history: vi.fn(async () => ({ ok: true as const, messages: [], baseIndex: 0 })),
    });
  });

  it('offers only a redacted dispatch model projection to operate devices', async () => {
    const request = req('subagents.models');
    expect(await dispatchRemoteRequest(request, context('read'))).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    expect(listDispatchModels).not.toHaveBeenCalled();
    expect(await dispatchRemoteRequest(request, context())).toMatchObject({
      ok: true,
      result: {
        models: [
          {
            presetId: 'review',
            name: 'V/m',
            description: '审查和测试',
            reasoning: 'on',
            thinkingLevel: 'high',
          },
        ],
      },
    });
    const reply = await dispatchRemoteRequest(request, context());
    expect(JSON.stringify(reply)).not.toMatch(/providerId|modelId|apiKey|baseUrl/);
  });

  it('resolves the preset on creation and rejects revoked or mixed raw-model parameters', async () => {
    const create = req('sessions.create', { projectId: 'p', modelPresetId: 'review' });
    expect(await dispatchRemoteRequest(create, context())).toMatchObject({
      ok: true,
      result: {
        accepted: true,
        modelPresetId: 'review',
        reasoningEnabled: true,
        thinkingLevel: 'high',
      },
    });
    expect(createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p',
        providerId: 'v',
        modelId: 'm',
        reasoningEnabled: true,
        thinkingLevel: 'high',
      }),
      expect.any(Function)
    );
    listDispatchModels.mockResolvedValueOnce([]);
    expect(await dispatchRemoteRequest(create, context())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PARAMS' },
    });
    expect(
      await dispatchRemoteRequest(
        req('sessions.create', { ...(create.params as object), thinkingLevel: 'low' }),
        context()
      )
    ).toMatchObject({ ok: false });
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it('rejects read-scope mutations before consuming uploads or invoking authority', async () => {
    const ctx = context('read');
    ctx.uploads.set(1, new Uint8Array([1]));
    const result = await dispatchRemoteRequest(
      req('sessions.prompt', {
        sessionId: 's',
        text: 'hello',
        images: [{ streamId: 1, mimeType: 'image/png' }],
      }),
      ctx
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(prompt).not.toHaveBeenCalled();
    expect(ctx.uploads.has(1)).toBe(true);
  });

  it('rejects unknown methods, dirty params and unadvertised sessions', async () => {
    for (const request of [
      req('shell.exec'),
      req('sessions.prompt', { sessionId: 's', text: 'x', cwd: '/tmp' }),
      req('sessions.open', { sessionId: 'missing' }),
    ]) {
      expect(await dispatchRemoteRequest(request, context())).toMatchObject({ ok: false });
    }
    expect(prompt).not.toHaveBeenCalled();
  });

  it.each([
    'sessions.create',
    'sessions.prompt',
    'sessions.steer',
    'sessions.abort',
    'sessions.setConfig',
    'approvals.respond',
    'asks.respond',
    'queue.enqueue',
    'queue.update',
    'queue.remove',
    'queue.sendNow',
    'queue.interruptSend',
    'goal.set',
    'goal.pause',
    'goal.resume',
    'goal.clear',
    'sessions.compact',
    'sessions.retry',
    'sessions.rewind',
    'tasks.stop',
    'subagents.stop',
  ])('enforces read scope for %s before validating write arguments', async (method) => {
    expect(await dispatchRemoteRequest(req(method), context('read'))).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
  });

  it.each([
    null,
    [],
    { type: 'req', id: '', method: 'catalog.get', params: {} },
    req('catalog.get', null),
    req('sessions.abort', { sessionId: 's', extra: true }),
    req('sessions.rewind', { sessionId: 's', userIndexFromEnd: 0.1 }),
    req('sessions.history', { sessionId: 's', beforeIndex: -1 }),
    req('sessions.setConfig', { sessionId: 's', thinkingLevel: 'arbitrary' }),
  ])('rejects malformed RPC input %#', async (value) => {
    expect(await dispatchRemoteRequest(value, context())).toMatchObject({ ok: false });
  });

  it('fails closed without a foreground ACK handler and never invokes headless actions', async () => {
    expect(
      await dispatchRemoteRequest(
        req('queue.enqueue', { sessionId: 's', text: 'queued' }),
        context()
      )
    ).toMatchObject({ ok: false, error: { code: 'NOT_AVAILABLE' } });
    expect(
      await dispatchRemoteRequest(
        req('sessions.setConfig', { sessionId: 's', reasoningEnabled: true }),
        context()
      )
    ).toMatchObject({ ok: false, error: { code: 'NOT_AVAILABLE' } });
    expect(applyPairQueueActionHeadless).not.toHaveBeenCalled();
    expect(applyPairSessionConfigHeadless).not.toHaveBeenCalled();
  });

  it('awaits correlated foreground ACK and propagates timeout rejection', async () => {
    let ack: (() => void) | undefined;
    const queueAction = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          ack = resolve;
        })
    );
    setRemoteAgentBridge({
      prompt,
      steer: vi.fn(),
      abort: vi.fn(),
      respondApproval: vi.fn(),
      respondAsk: vi.fn(),
      createSession: vi.fn(),
      snapshot: vi.fn(),
      history: vi.fn(),
      queueAction,
    });
    let settled = false;
    const pending = dispatchRemoteRequest(
      req('queue.enqueue', { sessionId: 's', text: 'queued' }),
      context()
    ).then((value) => {
      settled = true;
      return value;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(queueAction).toHaveBeenCalledWith({
      type: 'enqueue',
      sessionId: 's',
      text: 'queued',
      images: undefined,
    });
    ack?.();
    expect(await pending).toMatchObject({ ok: true, result: { accepted: true } });
    queueAction.mockRejectedValueOnce(new Error('ACK timeout'));
    expect(
      await dispatchRemoteRequest(
        req('queue.enqueue', { sessionId: 's', text: 'queued' }),
        context()
      )
    ).toMatchObject({ ok: false });
    expect(applyPairQueueActionHeadless).not.toHaveBeenCalled();
  });

  it('routes headless mutations only through Main authority', async () => {
    vi.mocked(isPairHeadless).mockReturnValue(true);
    expect(
      await dispatchRemoteRequest(
        req('queue.enqueue', { sessionId: 's', text: 'queued' }),
        context()
      )
    ).toMatchObject({ ok: true });
    expect(applyPairQueueActionHeadless).toHaveBeenCalledOnce();
    expect(
      await dispatchRemoteRequest(
        req('sessions.setConfig', { sessionId: 's', reasoningEnabled: true }),
        context()
      )
    ).toMatchObject({ ok: true });
    expect(applyPairSessionConfigHeadless).toHaveBeenCalledOnce();
  });

  it('awaits execution, reports rejection and never acknowledges a failed command', async () => {
    prompt.mockRejectedValueOnce(new Error('worker unavailable'));
    expect(
      await dispatchRemoteRequest(
        req('sessions.prompt', { sessionId: 's', text: 'hello' }),
        context()
      )
    ).toMatchObject({ type: 'res', id: 'r', ok: false });
    expect(
      await dispatchRemoteRequest(
        req('sessions.prompt', { sessionId: 's', text: 'hello' }),
        context()
      )
    ).toEqual({ type: 'res', id: 'r', ok: true, result: { accepted: true } });
  });

  it('opens only authorized sessions and returns their awaited snapshot', async () => {
    const ctx = context('read');
    expect(
      await dispatchRemoteRequest(req('sessions.open', { sessionId: 's' }), ctx)
    ).toMatchObject({ ok: true, result: { messages: [] } });
    expect([...ctx.subscriptions]).toEqual(['s']);
  });

  it('installs subscriptions before snapshot watermarks and rolls back only newly-added subscriptions', async () => {
    const ctx = context('read');
    let subscribedDuringSnapshot = false;
    snapshot.mockImplementationOnce(async () => {
      subscribedDuringSnapshot = ctx.subscriptions.has('s');
      throw new Error('snapshot unavailable');
    });
    expect(
      await dispatchRemoteRequest(req('sessions.open', { sessionId: 's' }), ctx)
    ).toMatchObject({ ok: false });
    expect(subscribedDuringSnapshot).toBe(true);
    expect(ctx.subscriptions.has('s')).toBe(false);
    ctx.subscriptions.add('s');
    snapshot.mockRejectedValueOnce(new Error('snapshot unavailable'));
    expect(
      await dispatchRemoteRequest(req('sessions.open', { sessionId: 's' }), ctx)
    ).toMatchObject({ ok: false });
    expect(ctx.subscriptions.has('s')).toBe(true);
    expect(resumePairSessionHeadless).not.toHaveBeenCalled();
  });

  it('resumes cold sessions on prompt writes but never on read-only open/history', async () => {
    await dispatchRemoteRequest(req('sessions.open', { sessionId: 's' }), context('read'));
    await dispatchRemoteRequest(req('sessions.history', { sessionId: 's' }), context('read'));
    expect(resumePairSessionHeadless).not.toHaveBeenCalled();
    expect(
      await dispatchRemoteRequest(
        req('sessions.prompt', { sessionId: 's', text: 'hello' }),
        context()
      )
    ).toMatchObject({ ok: true });
    expect(resumePairSessionHeadless).toHaveBeenCalledWith('s');
  });

  it('does not accept arbitrary spawn paths, keys or unlisted models', async () => {
    for (const extra of [{ cwd: '/evil' }, { apiKey: 'secret' }, { modelId: 'not-enabled' }]) {
      expect(
        await dispatchRemoteRequest(
          req('sessions.create', { projectId: 'p', providerId: 'v', modelId: 'm', ...extra }),
          context()
        )
      ).toMatchObject({ ok: false });
    }
  });

  it('consumes upload ownership once and never sends base64 over RPC', async () => {
    const ctx = context();
    ctx.uploads.set(7, new Uint8Array([1, 2, 3]));
    const request = req('sessions.prompt', {
      sessionId: 's',
      text: '',
      images: [{ streamId: 7, mimeType: 'image/png' }],
    });
    expect(await dispatchRemoteRequest(request, ctx)).toMatchObject({ ok: true });
    expect(ctx.uploads.size).toBe(0);
    expect(prompt).toHaveBeenCalledWith('s', '', [{ data: 'AQID', mimeType: 'image/png' }]);
    expect(await dispatchRemoteRequest(request, ctx)).toMatchObject({ ok: false });
  });

  it('rejects duplicate, missing, oversized or unsupported uploads atomically', async () => {
    const ctx = context();
    ctx.uploads.set(1, new Uint8Array([1]));
    ctx.uploads.set(2, new Uint8Array(20 * 1024 * 1024 + 1));
    for (const images of [
      [{ streamId: 1, mimeType: 'text/html' }],
      [{ streamId: 3, mimeType: 'image/png' }],
      [{ streamId: 2, mimeType: 'image/png' }],
      [
        { streamId: 1, mimeType: 'image/png' },
        { streamId: 1, mimeType: 'image/png' },
      ],
    ]) {
      expect(
        await dispatchRemoteRequest(
          req('sessions.prompt', { sessionId: 's', text: 'x', images }),
          ctx
        )
      ).toMatchObject({ ok: false });
      expect(ctx.uploads.has(1)).toBe(true);
    }
    expect(prompt).not.toHaveBeenCalled();
  });

  it('rejects image path traversal and emits authorized images as bytes', async () => {
    const handle = vi.fn(async (command, reply) =>
      reply({
        type: 'session-image-result',
        requestId: command.requestId,
        dataUrl: 'data:image/png;base64,AQID',
      })
    );
    setRemoteImagePort({ handle, canAccess: () => true, accessKey: () => 'root-v1' });
    const ctx = context();
    for (const params of [
      { sessionId: 's', rel: '../secret.png' },
      { sessionId: 's', rel: '/secret.png' },
      { sessionId: 's', rel: 'a.png', toolCallId: 'tool' },
    ]) {
      expect(await dispatchRemoteRequest(req('images.get', params), ctx)).toMatchObject({
        ok: false,
      });
    }
    expect(handle).not.toHaveBeenCalled();
    expect(
      await dispatchRemoteRequest(req('images.get', { sessionId: 's', rel: 'a.png' }), ctx)
    ).toMatchObject({ ok: true, result: { size: 3, mimeType: 'image/png' } });
    expect(ctx.stream).toHaveBeenCalledWith(expect.any(Number), new Uint8Array([1, 2, 3]), true);
  });

  it('does not publish bytes if authority changes during disk IO', async () => {
    let version = 'v1';
    setRemoteFilePort({
      canAccess: () => true,
      accessKey: () => version,
      async handle(command, reply) {
        version = 'v2';
        await reply({
          type: 'file-read-result',
          requestId: command.requestId,
          name: 'a',
          size: 3,
          offset: 0,
          data: 'AQID',
        });
      },
    });
    const ctx = context();
    expect(
      await dispatchRemoteRequest(
        req('files.read', { sessionId: 's', fileId: 'a'.repeat(64) }),
        ctx
      )
    ).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(ctx.stream).not.toHaveBeenCalled();
  });

  it('streams file bytes and rechecks authorization before publishing', async () => {
    const ctx = context();
    let access = true;
    setRemoteFilePort({
      canAccess: () => access,
      accessKey: () => (access ? 'root-v1' : null),
      async handle(command, reply) {
        await reply({
          type: 'file-read-result',
          requestId: command.requestId,
          name: 'a',
          size: 3,
          offset: 0,
          data: 'AQID',
        });
      },
    });
    const request = req('files.read', { sessionId: 's', fileId: 'a'.repeat(64) });
    const result = await dispatchRemoteRequest(request, ctx);
    expect(result).toMatchObject({ ok: true, result: { size: 3, name: 'a', offset: 0 } });
    expect(JSON.stringify(result)).not.toContain('AQID');
    expect(ctx.stream).toHaveBeenCalledWith(expect.any(Number), new Uint8Array([1, 2, 3]), true);
    access = false;
    ctx.stream.mockClear();
    expect(await dispatchRemoteRequest(request, ctx)).toMatchObject({ ok: false });
    expect(ctx.stream).not.toHaveBeenCalled();
  });

  it('uploads arbitrary files only with operate scope and consumes stream once', async () => {
    const upload = vi.fn(async (_target, name: string, bytes: Uint8Array) => ({
      rel: `.codekiln/uploads/deadbeef-${name}`,
      name,
      size: bytes.byteLength,
    }));
    setRemoteFilePort({
      canAccess: () => true,
      accessKey: () => 'root-v1',
      async handle() {},
      upload,
    });

    // read scope 被拒绝且不消费流
    const readOnly = context('read');
    readOnly.uploads.set(5, new Uint8Array([1, 2, 3, 4]));
    expect(
      await dispatchRemoteRequest(
        req('files.upload', { sessionId: 's', name: 'report.docx', streamId: 5 }),
        readOnly
      )
    ).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(readOnly.uploads.has(5)).toBe(true);
    expect(upload).not.toHaveBeenCalled();

    // 非法文件名被拒绝
    const ctx = context();
    ctx.uploads.set(6, new Uint8Array([1, 2, 3, 4]));
    expect(
      await dispatchRemoteRequest(
        req('files.upload', { sessionId: 's', name: '../escape.docx', streamId: 6 }),
        ctx
      )
    ).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } });
    expect(upload).not.toHaveBeenCalled();

    // 正常上传：消费流并返回工作区相对路径
    const ok = await dispatchRemoteRequest(
      req('files.upload', { sessionId: 's', name: '季度复盘.docx', streamId: 6 }),
      ctx
    );
    expect(ok).toMatchObject({
      ok: true,
      result: {
        rel: '.codekiln/uploads/deadbeef-季度复盘.docx',
        name: '季度复盘.docx',
        size: 4,
      },
    });
    expect(ctx.uploads.has(6)).toBe(false);

    // 同一流不能重复消费
    expect(
      await dispatchRemoteRequest(
        req('files.upload', { sessionId: 's', name: '季度复盘.docx', streamId: 6 }),
        ctx
      )
    ).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } });
  });

  it('does not report a retryable upload rejection if authorization changed after a write', async () => {
    let allowed = true;
    const ctx = context();
    ctx.uploads.set(7, new Uint8Array([1, 2, 3]));
    setRemoteFilePort({
      canAccess: () => allowed,
      accessKey: () => 'root-v1',
      async handle() {},
      async upload() {
        allowed = false;
        return { rel: '.codekiln/uploads/written.txt', size: 3, name: 'original.txt' };
      },
    });
    expect(
      await dispatchRemoteRequest(
        req('files.upload', {
          sessionId: 's',
          name: 'original.txt',
          streamId: 7,
        }),
        ctx
      )
    ).toMatchObject({ ok: false, error: { code: 'OUTCOME_UNKNOWN' } });
    expect(ctx.uploads.has(7)).toBe(false);
  });
});
