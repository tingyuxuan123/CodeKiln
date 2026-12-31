import { readFileSync } from 'node:fs';
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import { buildContextReport } from '../../main/services/contextReport';
import { continueSessionActivity, editLatestAssistantForRetry } from '../sessionAdapter';
import { ContextLedger } from './ledger';
import { cancelled, sdk } from './sessionFixture';

it('checks delivery in the existing request, not a follow-up or a persisted user message', async () => {
  const { session, requests, manager } = await sdk([
    {
      name: 'working_state_update',
      args: { todos: [{ id: 'qa', body: 'test', before_delivery: true }] },
    },
    { name: 'working_state_update', args: { todos: [{ id: 'qa', status: 'done' }] } },
    'verified',
  ]);
  await session.prompt('check this');
  expect(requests.map((r) => JSON.stringify(r.messages).includes('[Delivery check]'))).toEqual([
    false,
    true,
    false,
  ]);
  expect(JSON.stringify(manager.getBranch())).not.toContain('[Delivery check]');
  expect(session.messages.filter((message) => message.role === 'user')).toHaveLength(1);
});

it('keeps checks across worker wakeups and continuation but not an unrelated request, even after resume', async () => {
  const { session, requests, engine, manager, root } = await sdk([
    {
      name: 'working_state_update',
      args: { todos: [{ id: 'qa', body: 'test', before_delivery: true }] },
    },
    'waiting',
    'worker report',
    'still checking',
    'different answer',
    {
      name: 'working_state_update',
      args: { todos: [{ id: 'new', body: 'publish', before_delivery: true }] },
    },
    'new answer',
  ]);
  await session.prompt('work on A');
  await session.prompt(
    '<agent-notification>\n<swarm_roster>completed</swarm_roster>\n</agent-notification>'
  );
  await session.prompt('继续');
  await session.prompt('what about B?');
  expect(requests.map((r) => JSON.stringify(r.messages).includes('[Delivery check]'))).toEqual([
    false,
    true,
    true,
    true,
    false,
  ]);
  expect(engine.ledger.snapshot().deliveryTodoIds).toEqual([]);
  await session.prompt('do C');
  const cold = new ContextLedger(SessionManager.open(manager.getSessionFile()!, root)).snapshot();
  expect(cold.deliveryTodoIds).toEqual(['new']);
  expect(cold.working.todos.filter((item) => item.before_delivery)).toHaveLength(2);
});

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

it.each([0, 60000])(
  'dispatches foreign history without charging replay metadata (extra tool bytes: %i)',
  async (extra) => {
    const noise = 'x'.repeat(120_000);
    const { session, requests, engine } = await sdk(
      ['answer'],
      16000,
      [
        { role: 'user', content: 'earlier', timestamp: 1 },
        {
          role: 'assistant',
          provider: 'old',
          api: 'openai-responses',
          model: 'old',
          timestamp: 2,
          stopReason: 'toolUse',
          usage: {
            input: 100,
            output: 10,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 110,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          content: [
            { type: 'thinking', thinking: '', thinkingSignature: noise },
            { type: 'toolCall', name: 'read', id: 'old', arguments: {} },
          ],
        },
        {
          role: 'toolResult',
          toolCallId: 'old',
          toolName: 'read',
          isError: false,
          timestamp: 3,
          content: [{ type: 'text', text: 'done' }],
          details: { fileChanges: noise },
        },
      ],
      undefined,
      extra
    );
    await session.prompt('continue');
    expect(requests).toHaveLength(1);
    const tools = getCurrentTools(requests[0].messages)
      .map((t) => t.name)
      .sort();
    if (extra) expect(tools).toEqual(['compress_context', 'context_outline']);
    else {
      expect(tools).toContain('read_context');
      expect(engine.ledger.snapshot().budget.samples.at(-1)?.actual).toBe(4500);
    }
  }
);

it('a maintenance request that still cannot fit is stopped before provider dispatch', async () => {
  const { session, requests, engine, manager } = await sdk(['must not run'], 6000, 'prior turn');
  await session.prompt('oversize '.repeat(5000));
  expect(requests).toHaveLength(0);
  expect(session.messages.at(-1)).toMatchObject({
    role: 'assistant',
    stopReason: 'error',
    errorMessage: expect.stringContaining('BudgetBlocked'),
  });
  const blockedMessage = (session.messages.at(-1) as { errorMessage?: string }).errorMessage ?? '';
  expect(blockedMessage).toContain('/compact');
  expect(blockedMessage).toMatch(/有效输入容量/);
  expect(blockedMessage).toMatch(/窗口/);
  expect(engine.ledger.snapshot().budget.samples).toEqual([]);
  expect(
    manager.getBranch().some((e) => e.type === 'custom' && e.customType === 'enso.context-request')
  ).toBe(false);
  expect(session.getActiveToolNames()).toContain('read_context');
});

it('high model maxTokens does not starve a large context window into BudgetBlocked', async () => {
  // 模拟 512K 窗口 + 384K maxTokens，约 160K 历史上下文应正常通过而非在 128K 处被拦截
  const largeHistory = 'alpha beta gamma '.repeat(26_000);
  const { session, requests } = await sdk(['ok'], 512_000, largeHistory, undefined, 0, {
    maxTokens: 384_000,
  });
  await session.prompt('continue');
  expect(requests).toHaveLength(1);
  expect(getCurrentTools(requests[0].messages).some((tool) => tool.name === 'read_context')).toBe(
    true
  );
});

it('occupancy recomputes against the latest model config instead of returning stale nextPreview', async () => {
  const configRef = { contextWindow: 512_000, maxTokens: 32_000, model: 'model-a' };
  const { session, engine } = await sdk(['done'], 512_000, undefined, undefined, 0, { configRef });
  await session.prompt('hello');
  expect(engine.occupancy()?.report.capacity).toBe(512_000 - 32_000);

  configRef.contextWindow = 1_000_000;
  configRef.maxTokens = 384_000;
  configRef.model = 'model-b';
  expect(engine.occupancy()?.report.capacity).toBe(1_000_000 - 32_768);
});

it('publishes the compacted branch budget at manual compaction end, without another prompt', async () => {
  const { session, engine, manager } = await sdk(
    ['done', 'short summary'],
    100_000,
    'old '.repeat(12_000)
  );
  vi.spyOn(session.settingsManager, 'getCompactionKeepRecentTokens').mockReturnValue(64);
  await session.prompt('keep this recent input '.repeat(20));
  const before = engine.occupancy()!.report;
  const lastSent = engine.status().lastSent;
  const beforeCompact = manager.getLeafId()!;
  let atEnd: ReturnType<typeof engine.occupancy>;
  session.subscribe((event) => {
    if (event.type === 'compaction_end' && event.result) atEnd = engine.occupancy();
  });

  await session.compact();

  const preview = engine.status().nextPreview!;
  expect(preview.budget.estimate).toBeLessThan(before.estimate);
  expect(atEnd?.report).toEqual(preview.budget);
  expect(atEnd?.restricted).toBe(preview.restricted);
  expect(engine.status().lastSent).toEqual(lastSent);
  const build = vi.spyOn(manager, 'buildSessionContext');
  expect(engine.occupancy()?.report).toEqual(preview.budget);
  expect(build).not.toHaveBeenCalled();
  // Background journal metadata may land before the user asks anything else.
  manager.appendCustomEntry('test-metadata', { note: 'no change to the model context' });
  expect(engine.occupancy()?.report).toEqual(preview.budget);
  // A sibling branch can have identical message refs but not contain this compaction.
  manager.branch(beforeCompact);
  manager.appendCustomEntry('test-metadata', { note: 'sibling branch' });
  expect(engine.status().nextPreview!.budget.localEstimate).toBeGreaterThan(
    preview.budget.localEstimate
  );
});

it('does not dispatch maintenance on a first prompt with no history to compress', async () => {
  // The limited request fits; the full tool declarations do not. Outlining
  // this one protected message can only create maintenance history of its own.
  const { session, requests, engine } = await sdk(
    ['must not run'],
    16000,
    undefined,
    undefined,
    60000
  );
  await session.prompt('first request');
  expect(requests).toHaveLength(0);
  expect(session.messages.at(-1)).toMatchObject({
    stopReason: 'error',
    errorMessage: expect.stringContaining('没有可压缩的历史'),
  });
  expect(engine.ledger.snapshot().lastSent).toBeUndefined();
  // Retry removes the failed response from the projection, not the journal.
  expect(editLatestAssistantForRetry(session)).toBe(true);
  await continueSessionActivity(session);
  expect(requests).toHaveLength(0);
  expect(session.messages.at(-1)).toMatchObject({
    stopReason: 'error',
    errorMessage: expect.stringContaining('没有可压缩的历史'),
  });
});

it.each([0, 60000])('dispatches an attached image intact (extra tool bytes: %i)', async (extra) => {
  const image = { type: 'image' as const, mimeType: 'image/png', data: 'A'.repeat(2_800_856) };
  const { session, requests } = await sdk(
    ['answer'],
    20_000,
    [{ role: 'user', timestamp: 1, content: [image] }],
    undefined,
    extra
  );
  await session.prompt('inspect the previous image');
  expect(requests).toHaveLength(1);
  expect(
    requests[0].messages.some(
      (m) =>
        m.role === 'user' &&
        Array.isArray(m.content) &&
        m.content.some((p) => p.type === 'image' && p.data === image.data)
    )
  ).toBe(true);
  const tools = getCurrentTools(requests[0].messages).map((t) => t.name);
  if (extra) expect(tools.sort()).toEqual(['compress_context', 'context_outline']);
  else expect(tools).toContain('read_context');
});

it('a restricted text-only response is never streamed, saved as an answer or counted as success', async () => {
  const { session, requests, engine, manager } = await sdk(
    ['private maintenance text'],
    16000,
    'earlier task',
    undefined,
    60000
  );
  const events: unknown[] = [];
  session.subscribe((event) => events.push(event));
  const normal = session.getActiveToolNames();
  expect(normal).toContain('read_context');
  await session.prompt('continue');
  expect(
    getCurrentTools(requests[0].messages)
      .map((t) => t.name)
      .sort()
  ).toEqual(['compress_context', 'context_outline']);
  expect(session.getActiveToolNames()).toEqual(normal);
  expect(JSON.stringify(events)).not.toContain('private maintenance text');
  expect(JSON.stringify(manager.getBranch())).not.toContain('private maintenance text');
  expect(session.messages.at(-1)).toMatchObject({
    role: 'assistant',
    stopReason: 'error',
    errorMessage: expect.stringContaining('BudgetBlocked'),
  });
  expect(engine.ledger.snapshot().budget.samples).toEqual([]);
});

it('journal write failure never causes an unprojected request to leave the worker', async () => {
  const { session, requests, manager } = await sdk(['unexpected']);
  vi.spyOn(manager, 'appendCustomEntry').mockImplementation(() => {
    throw new Error('disk full');
  });
  await session.prompt('private').catch(() => undefined);
  // Pi enters streamFunction even on abort. Never reach the actual provider.
  expect(requests).toHaveLength(0);
  expect(
    JSON.stringify(requests.flatMap((r) => r.messages).filter((m) => m.role !== 'system'))
  ).not.toContain('private');
  expect(requests.every((request) => cancelled.has(request))).toBe(true);
});

it('a restricted outline uses only the reserved maintenance budget and cannot call other tools', async () => {
  const { session, requests } = await sdk(
    [{ name: 'context_outline', args: { limit: 3 }, preamble: 'hidden before outline' }, 'stop'],
    16000,
    'old '.repeat(1000),
    undefined,
    60000
  );
  await session.prompt('continue');
  const result = requests[1].messages.find(
    (m) => m.role === 'toolResult' && m.toolCallId === 'call1'
  );
  expect(result).toMatchObject({ isError: false });
  expect(JSON.stringify(result)).toContain('m00001');
  expect(JSON.stringify(session.messages)).not.toContain('hidden before outline');
});

it('denies a non-maintenance tool even if the model invents a hidden call', async () => {
  const { session, engine } = await sdk(
    [{ name: 'working_state_update', args: { goal: 'must not write' } }, 'stop'],
    16000,
    'earlier task',
    undefined,
    60000
  );
  await session.prompt('continue');
  expect(engine.ledger.snapshot().working.goal).toBe('');
  expect(session.messages.find((m) => m.role === 'toolResult')).toMatchObject({ isError: true });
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
      {
        name: 'read_context',
        args: {
          target: { kind: 'message', ref: 'm00001' },
          view: 'text',
          lines: { start: 1, count: 1 },
        },
      },
      'recovered',
    ],
    32000,
    'old\n'.repeat(6300),
    undefined,
    50000
  );
  const normal = session.getActiveToolNames().sort();
  await session.prompt('new');
  const read = session.messages.find((m) => m.role === 'toolResult' && m.toolCallId === 'call2');
  expect(read, JSON.stringify(read)?.slice(0, 300)).toMatchObject({ isError: false });
  expect(JSON.stringify(read)).toContain('old');
  expect(requests).toHaveLength(3);
  expect(engine.ledger.snapshot().blocks).toHaveLength(1);
  expect(engine.ledger.snapshot().budget.samples).toHaveLength(2);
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

it('a local authentication failure from a lazy stream cannot replace the last sent manifest', async () => {
  const { session, engine } = await sdk(['first success', { authFailure: true }]);
  await session.prompt('first');
  const last = engine.status().lastSent;
  expect(last?.actualInput).toBe(4500);
  await session.prompt('uncallable');
  expect(session.messages.at(-1)).toMatchObject({ stopReason: 'error' });
  expect(engine.status().lastSent).toEqual(last);
  expect(engine.ledger.snapshot().lastSent).toEqual(last);
  expect(engine.ledger.snapshot().nextPreview).toBeUndefined();
});

it('freezes only sent requests and independently previews the updated projected history', async () => {
  const { session, engine, manager, root } = await sdk(['new answer'.repeat(240)]);
  await session.prompt('private question');
  const { lastSent, nextPreview } = engine.status();
  expect(lastSent).toMatchObject({
    restricted: false,
    actualInput: 4500,
    cachedRead: 400,
    cacheWrite: 100,
  });
  expect(nextPreview?.revision).toEqual(engine.ledger.snapshot().revision);
  expect(nextPreview?.largest.some((item) => item.ref === 'm00002')).toBe(true);
  expect(lastSent?.largest.some((item) => item.ref === 'm00002')).toBe(false);
  expect(nextPreview?.actualInput).toBeUndefined();
  for (const manifest of [lastSent!, nextPreview!]) {
    expect(manifest.partitions.reduce((sum, p) => sum + p.tokens, 0)).toEqual(
      manifest.budget.localEstimate
    );
    expect(JSON.stringify(manifest)).not.toMatch(/private question|new answer/);
  }
  const cold = new ContextLedger(SessionManager.open(manager.getSessionFile()!, root)).snapshot();
  expect(cold.lastSent).toEqual(lastSent);
  expect(cold.nextPreview).toEqual(nextPreview);
  const report = buildContextReport('c', manager.getBranch());
  expect(report).toMatchObject({ ok: true, report: { lastSent, nextPreview } });
  manager.appendMessage({ role: 'user', timestamp: Date.now(), content: 'changed' });
  expect(engine.ledger.snapshot().nextPreview).toBeUndefined();
  expect(engine.ledger.snapshot().lastSent).toEqual(lastSent);
  manager.appendCustomEntry('enso.context-request', {
    version: 1,
    lastSent: { ...lastSent, rawBody: 'secret' },
    nextPreview,
  });
  expect(JSON.stringify(buildContextReport('c', manager.getBranch()))).not.toContain('secret');
});
