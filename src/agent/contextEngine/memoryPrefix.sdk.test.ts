import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TranscriptContext } from '@earendil-works/pi-ai';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { validateAndPlanRanges } from '@shared/contextEngine';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryService } from '../../main/services/memory/store';
import { ContextLedger } from './ledger';
import { memoryCandidate } from './memoryPrefix';
import { sdk } from './sessionFixture';

const key = 'a'.repeat(64),
  dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true, maxRetries: 5 });
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'enso-prefix-'));
  dirs.push(dir);
  const service = new MemoryService(dir);
  const load = () => service.scanResident(key);
  const add = (text: string) =>
    service.write(
      {
        scope: 'project',
        project_id: key,
        created_session: 'chat',
        op: 'create',
        reason: 'user explicitly asked',
        entry: {
          kind: 'user_rule',
          title: 'rule',
          body: text,
          audience: 'both',
          sources: ['schat/m00001'],
          quote_ref: 'schat/m00001',
          quote: text,
          why_long_term: 'standing rule',
        },
      },
      async () => ({ text, isRealUserInput: true })
    );
  return { service, load, add };
}
function bodies(request: TranscriptContext) {
  return request.messages
    .filter((m) => m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
}
function prefix(request: TranscriptContext) {
  return bodies(request).find((text) => text.includes('<memory_snapshot>'));
}
it('a completed native compaction still counts the frozen prefix and only retained notices', async () => {
  const { load, add } = setup();
  await add('frozen preference');
  const scan = vi.fn(load);
  const { session, engine } = await sdk(
    ['one', 'two', 'three', 'summary'],
    100_000,
    undefined,
    scan
  );
  vi.spyOn(session.settingsManager, 'getCompactionKeepRecentTokens').mockReturnValue(64);
  const memoryTokens = () =>
    engine.status().nextPreview!.partitions.find((p) => p.name === 'memory')?.tokens ?? 0;
  await session.prompt('first');
  const prefixOnly = memoryTokens();
  await add('notice on the old input');
  await session.prompt('old input '.repeat(60));
  await add('notice on the retained input');
  await session.prompt('recent input '.repeat(60));
  const before = memoryTokens();
  const scans = scan.mock.calls.length;

  await session.compact();

  const after = memoryTokens();
  expect(after).toBeGreaterThan(prefixOnly);
  expect(after).toBeLessThan(before);
  expect(scan).toHaveBeenCalledTimes(scans);
});

it('real Pi requests freeze the first resident bytes and replay one committed tail notice after a disk change', async () => {
  const { load, add } = setup();
  await add('initial preference');
  const { session, manager, requests, engine, root } = await sdk(
    ['one', 'two', 'three'],
    100000,
    undefined,
    load
  );
  expect(
    manager.getBranch().some((e) => e.type === 'custom' && e.customType === 'enso.memory-prefix')
  ).toBe(false);
  await session.prompt('turn one');
  expect(prefix(requests[0])).toContain('initial preference');
  await add('fresh preference');
  await session.prompt('turn two');
  await session.prompt('turn three');
  for (const request of requests.slice(1)) {
    expect(prefix(request)).toBe(prefix(requests[0]));
    const texts = bodies(request);
    expect(texts.filter((t) => t.includes('[Memory Change]'))).toHaveLength(1);
    expect(texts.findIndex((t) => t.includes('fresh preference'))).toBeGreaterThan(
      texts.findIndex((t) => t.includes('turn two'))
    );
  }
  const custom = manager
    .getBranch()
    .filter((e) => e.type === 'custom')
    .map((e) => e.customType);
  expect(custom.filter((t) => t === 'enso.memory-prefix')).toHaveLength(1);
  expect(custom.filter((t) => t === 'enso.memory-change')).toHaveLength(1);
  const fork = SessionManager.open(manager.getSessionFile()!, root);
  fork.createBranchedSession(manager.getLeafId()!);
  engine.ledger.bindFork(fork);
  expect(
    fork.getBranch().findLast((e) => e.type === 'custom' && e.customType === 'enso.memory-prefix')
  ).toMatchObject({ data: { prefix: { state: 'unfrozen' } } });
});
it('empty freeze is stable, unavailable scans never infer revocation and restricted requests defer changes', async () => {
  const { load, add } = setup();
  const scan = vi.fn(load);
  const { session, requests, manager } = await sdk(['a', 'b', 'c', 'd'], 16000, undefined, scan);
  await session.prompt('first');
  await add('added after empty');
  await session.prompt('second');
  expect(prefix(requests[1])).toBeUndefined();
  expect(bodies(requests[1]).join()).toContain('added after empty');
  scan.mockRejectedValueOnce(new Error('sensitive local path'));
  await session.prompt('third');
  expect(bodies(requests[2]).join()).not.toContain('sensitive local path');
  await add('cannot deliver yet');
  await session.prompt('long '.repeat(50000));
  expect(requests).toHaveLength(3);
  expect(session.messages.at(-1)).toMatchObject({
    stopReason: 'error',
    errorMessage: expect.stringContaining('BudgetBlocked'),
  });
  expect(
    manager.getBranch().filter((e) => e.type === 'custom' && e.customType === 'enso.memory-change')
  ).toHaveLength(1);
  expect(
    manager.getBranch().find((e) => e.type === 'custom' && e.customType === 'enso.memory-prefix')
  ).toMatchObject({ data: { prefix: { state: 'frozen_empty' } } });
});
it('a candidate is branch-bound; compressing the notice anchor prompts one re-delivery', async () => {
  const { add, load } = setup();
  const manager = SessionManager.inMemory();
  const ledger = new ContextLedger(manager);
  const user = (content: string) => manager.appendMessage({ role: 'user', content, timestamp: 1 });
  const first = user('base');
  user('stale');
  const candidate = () => memoryCandidate(manager, ledger.snapshot(), load);
  const stale = await candidate();
  manager.branch(first);
  user('replacement');
  stale.commit(false);
  expect(
    manager.getBranch().filter((e) => e.type === 'custom' && e.customType === 'enso.memory-prefix')
  ).toHaveLength(0);
  (await candidate()).commit(false);
  await add('second preference');
  user('notify');
  const fresh = await candidate();
  expect(fresh.pending).toContain('second preference');
  fresh.commit(false);
  user('later');
  const after = await candidate();
  expect(after.pending).toBeUndefined();
  const s = ledger.snapshot(),
    ref = s.messages.at(-2)!.ref;
  const { plans } = validateAndPlanRanges(s, [
    { start_ref: ref, end_ref: ref, topic: 'covered', state: ['done'] },
  ]);
  ledger.commit('compress', plans);
  const again = await candidate();
  expect(again.pending).toContain('second preference');
  expect(again.notices.size).toBe(0);
  again.commit(false);
  expect((await candidate()).pending).toBeUndefined();
  const keep = user('post native compact');
  manager.appendCompaction('manual fallback summary', keep, 3000);
  const afterNative = await candidate();
  expect(afterNative.notices.size).toBe(0);
  expect(afterNative.pending).toContain('second preference');
});

it('a failed first scan freezes an empty prefix; recovery delivers only a tail delta', async () => {
  const { load, add } = setup();
  await add('recovered rule');
  const scan = vi.fn(load).mockRejectedValueOnce(new Error('denied'));
  const { session, requests } = await sdk(['a', 'b'], 100000, undefined, scan);
  await session.prompt('one');
  await session.prompt('two');
  expect(prefix(requests[1])).toBeUndefined();
  expect(bodies(requests[1]).find((t) => t.includes('[Memory Change]'))).toContain(
    'recovered rule'
  );
});

it('an aborted initial projection cannot freeze a candidate that was never sent', async () => {
  const { load, add } = setup();
  await add('never sent');
  const { session, manager } = await sdk([], 16000, undefined, load);
  vi.spyOn(manager, 'appendCustomEntry').mockImplementationOnce(() => {
    throw new Error('IO');
  });
  await session.prompt('no projection').catch(() => undefined);
  expect(
    manager.getBranch().filter((e) => e.type === 'custom' && e.customType === 'enso.memory-prefix')
  ).toEqual([]);
});
