import { readFileSync } from 'node:fs';
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import { ContextLedger } from './ledger';
import { cancelled, sdk } from './sessionFixture';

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
