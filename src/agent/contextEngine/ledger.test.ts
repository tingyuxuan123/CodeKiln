import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { emptyWorkingState, validateAndPlanRanges } from '@shared/contextEngine';
import { afterEach, expect, it, vi } from 'vitest';

import * as ledger from './ledger';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'context-ledger-'));
  dirs.push(dir);
  const manager = SessionManager.create(dir, dir);
  const user = (content: string) => manager.appendMessage({ role: 'user', timestamp: 1, content });
  const answer = (id: string, name = 'read') =>
    manager.appendMessage({
      role: 'assistant',
      timestamp: 1,
      content: [{ type: 'toolCall', name, arguments: { path: 'x' }, id }],
      provider: 'p',
      api: 'openai-completions',
      model: 'test',
      usage: {
        input: 1,
        output: 1,
        totalTokens: 2,
        cacheRead: 0,
        cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'toolUse',
    });
  const result = (id: string, name = 'read') =>
    manager.appendMessage({
      role: 'toolResult',
      timestamp: 1,
      toolCallId: id,
      toolName: name,
      content: [{ type: 'text', text: 'raw' }],
      isError: false,
    });
  return { dir, manager, user, answer, result };
}

it('a query page and budget sample do not themselves invalidate the next cursor', () => {
  const { user, manager, answer, result } = setup();
  user('query');
  const store = new ledger.ContextLedger(manager);
  const earlier = store.snapshot();
  answer('search1', 'search_context');
  result('search1', 'search_context');
  store.record({ contextWindow: 99999 }, { local: 24, estimatedBeforeSend: 24, actual: 25 });
  answer('search2', 'search_context');
  const later = store.snapshot();
  expect(later.messages).toHaveLength(4);
  expect(later.revision).toBe(earlier.revision);
  expect(later.budget.samples).toHaveLength(1);
  user('replace query');
  expect(store.snapshot().revision).not.toBe(earlier.revision);
});

it('internal review entries cannot be searched or consume refs, even with identical timestamps', () => {
  const { user, manager, answer, result } = setup();
  user('before');
  manager.appendCustomMessageEntry('codekiln.project-memory-review', 'internal', false);
  answer('private');
  result('private');
  user('after');
  answer('kept');
  result('kept');
  const snap = new ledger.ContextLedger(manager).snapshot();
  expect(snap.messages.map((m) => m.ref)).toEqual(['m00001', 'm00002', 'm00003', 'm00004']);
  expect(JSON.stringify(snap.messages)).not.toContain('private');
  expect(snap.messages.at(-1)?.resultId).toBe('kept');
});

it('real SDK: legacy IDs and off-branch high-water marks survive branch, resume and file fork', () => {
  const { user, manager, dir } = setup();
  const first = user('one');
  user('never read sibling');
  const store = new ledger.ContextLedger(manager);
  expect(store.snapshot().messages.map((m) => m.ref)).toEqual(['m00001', 'm00002']);
  store.save({ ...emptyWorkingState(), revision: 1, goal: 'private' });
  manager.branch(first);
  const leaf = user('third');
  const current = store.snapshot();
  expect(current.working.goal).toBe('');
  expect(current.messages.map((m) => m.ref)).toEqual(['m00001', 'm00003']);
  expect(current.messages.map((m) => m.group)).toEqual([first, leaf]);
  expect(current.currentGroup).toBe(leaf);
  const file = manager.getSessionFile()!;
  const before = readFileSync(file, 'utf8');
  const reopened = SessionManager.open(file, dir);
  expect(new ledger.ContextLedger(reopened).snapshot()).toEqual(current);
  const fork = reopened.createBranchedSession(leaf)!;
  store.bindFork(reopened);
  const inherited = new ledger.ContextLedger(SessionManager.open(fork, dir)).snapshot();
  expect(inherited.messages.map((m) => m.ref)).toEqual(['m00001', 'm00003']);
  expect(inherited.thinkingCutoff).toBe('m00003');
  expect(readFileSync(file, 'utf8')).toBe(before);
  const archived = ledger.readContextSnapshot(SessionManager.open(file, dir).getBranch());
  expect(archived.messages.map((m) => m.ref)).toEqual(['m00001', 'm00003']);
  expect(archived.working.goal).toBe('');
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(readFileSync(fork, 'utf8')).not.toContain('never read sibling');
});

it('a multi-block commit writes once and a failed append leaves active blocks untouched', () => {
  const { manager, dir, user, answer, result } = setup();
  user('one');
  answer('a');
  result('a');
  answer('b');
  result('b');
  user('latest');
  answer('active');
  const store = new ledger.ContextLedger(manager);
  const snapshot = store.snapshot();
  const ranges = [
    { start_ref: 'm00002', end_ref: 'm00003', topic: 'one', state: ['ok'] },
    { start_ref: 'm00004', end_ref: 'm00005', topic: 'two', state: ['ok'] },
  ];
  const { plans, errors } = validateAndPlanRanges(snapshot, ranges);
  expect(errors).toEqual([]);
  const fail = vi.spyOn(manager, 'appendCustomEntry').mockImplementationOnce(() => {
    throw new Error('disk full');
  });
  expect(() => store.commit('call', plans)).toThrow('disk full');
  expect(store.snapshot().blocks).toEqual([]);
  expect(store.commit('call', plans).map((b) => b.id)).toEqual(['b00001', 'b00002']);
  expect(store.snapshot().thinkingCutoff).toBe('m00007');
  expect(() => store.commit('call', plans)).toThrow();
  expect(fail).toHaveBeenCalledTimes(2);
  fail.mockRestore();
  const next = validateAndPlanRanges(store.snapshot(), [{ ...ranges[0], end_ref: 'm00005' }]);
  expect(next.errors).toEqual([]);
  store.commit('next', next.plans);
  manager.appendCustomEntry('enso.context-block', { version: 2, blocks: [] });
  manager.appendCustomEntry('enso.working-state', { version: 1, revision: 22 });
  const real = new ledger.ContextLedger(
    SessionManager.open(manager.getSessionFile()!, dir)
  ).snapshot();
  expect(real.allBlocks).toHaveLength(3);
  expect(real.blocks).toMatchObject([{ id: 'b00003', supersedes: ['b00001', 'b00002'] }]);
  expect(real.messages.map((m) => m.archived)).toEqual([
    false,
    true,
    true,
    true,
    true,
    false,
    false,
  ]);
  expect(real.messages[2].message).toMatchObject({ content: [{ text: 'raw' }] });
  expect(real.working).toEqual(emptyWorkingState());
  expect(real.committedCalls).toEqual(new Set(['call', 'next']));
});

it('stale batches, invalid references, invalid supersessions and partial tool groups fail closed', () => {
  const { manager, user, answer, result } = setup();
  user('one');
  answer('c');
  result('c');
  user('latest');
  const store = new ledger.ContextLedger(manager);
  const plans = validateAndPlanRanges(store.snapshot(), [
    { start_ref: 'm00002', end_ref: 'm00003', topic: 'x', state: ['ok'] },
  ]).plans;
  const stale = { ...plans[0], end: 1 };
  expect(() => store.commit('c', [stale])).toThrow();
  const block = {
    id: 'b00001',
    start_ref: 'm00002',
    end_ref: 'm00003',
    topic: 't',
    summary: 's',
    supersedes: [],
  };
  for (const change of [
    { end_ref: 'm00002' },
    { end_ref: 'm00004' },
    { end_ref: 'm00009' },
    { id: 'b00002', supersedes: ['b00001'] },
  ]) {
    manager.appendCustomEntry('enso.context-block', {
      version: 1,
      callId: 'fake',
      blocks: [{ ...block, ...change }],
      thinkingCutoff: 'm00004',
    });
  }
  expect(store.snapshot().blocks).toEqual([]);
  const s = store.snapshot();
  expect(store.snapshot()).toBe(s);
  store.save({ ...s.working, revision: 1, goal: 'new' });
  expect(store.snapshot().working.goal).toBe('new');
  expect(() => store.save({ ...s.working, revision: 1, goal: 'stale' })).toThrow();
});
