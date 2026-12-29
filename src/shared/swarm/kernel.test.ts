import { describe, expect, it } from 'vitest';
import {
  applySwarmEvent,
  beginTurn,
  COORDINATOR_CLIP_CHARS,
  checkSpawn,
  checkStuck,
  completeTurn,
  DEFAULT_SWARM_LIMITS,
  directMessage,
  EMPTY_SWARM_STATE,
  endSwarm,
  failTurn,
  finishWaiting,
  foldSwarmEvents,
  formatCoordinatorDelivery,
  formatWorkerDelivery,
  groupSwarmEventsBySwarm,
  isCoordinatorReadOnly,
  isVerified,
  LONG_COMMAND_REMINDER_MS,
  MAX_QUESTIONS_PER_WORK,
  type MemberName,
  parseMemberName,
  parseSwarmEvent,
  parseSwarmToolRequest,
  pauseSwarm,
  prepareLanding,
  prepareRemoval,
  projectSwarmView,
  queryBoard,
  recordCopyContent,
  recordDiscardRestored,
  recordLandingOutcome,
  recordLandingUndone,
  recordMemberProgress,
  recoverAfterRestart,
  resumeSwarm,
  retireWorker,
  routePost,
  type SwarmContext,
  type SwarmEvent,
  settleTasksAtEnd,
  spawnWorkers,
  swarmEventId,
  swarmId,
  updateSwarmTasks,
} from './index';

const ctx = (now = 1_000, maxActiveWorkers = 2, maxWorkersPerSwarm = 5): SwarmContext => ({
  now,
  limits: { maxActiveWorkers, maxWorkersPerSwarm },
});

const name = (raw: string): MemberName => {
  const parsed = parseMemberName(raw);
  if (!parsed.ok) throw new Error(`bad name ${raw}`);
  return parsed.name;
};

function spawnBase(overrides?: Partial<Parameters<typeof spawnWorkers>[1]>, context = ctx()) {
  const result = spawnWorkers(
    EMPTY_SWARM_STATE,
    {
      requestedBy: 'coordinator',
      swarmId: swarmId('swarm-1'),
      originToolCallId: 'tool-1',
      goal: 'Ship feature X',
      workers: [
        {
          name: 'frontend',
          kind: 'general',
          agentType: 'worker',
          brief: 'Build the UI',
          workingCopy: {
            kind: 'copy',
            id: 'wc-fe',
            copyKind: 'git-worktree',
            path: '/copies/wc-fe',
            cwd: '/copies/wc-fe',
            hash: 'clean-fe',
          },
        },
        {
          name: 'verifier',
          kind: 'verifier',
          agentType: 'reviewer',
          brief: 'Verify UI changes',
        },
      ],
      ...overrides,
    },
    context
  );
  if (!result.ok) throw new Error(`spawn failed: ${JSON.stringify(result.error)}`);
  return result;
}

describe('Swarm pure kernel invariants', () => {
  it('a confirmed standalone user prompt starts only its own work, not a concurrent board post', () => {
    const member = name('frontend');
    const state = spawnBase().state;
    const accepted = directMessage(state, { member, text: 'direct', startTurn: true }, ctx());
    if (!accepted.ok) throw new Error('expected acceptance');
    expect(accepted.state.members.get(member)?.activity.kind).toBe('working');
    const done = completeTurn(
      accepted.state,
      { participant: member, finalText: 'direct only' },
      ctx()
    );
    expect(done.state.posts.at(-1)).toMatchObject({ source: 'auto-reply', to: ['user'] });
    const next = beginTurn(done.state, member, ctx());
    expect(next.turn).toMatchObject({
      kind: 'started',
      posts: [{ text: 'Build the UI' }],
      directives: [],
    });
  });
  it('enforces single-level hierarchy and name/limit rules (Invariant 1 & 4)', () => {
    const initial = spawnBase();
    expect(isCoordinatorReadOnly(initial.state)).toBe(true);

    // Worker cannot spawn, remove, or land.
    expect(
      checkSpawn(initial.state, name('frontend'), [{ name: 'sub', kind: 'readonly' }], ctx())
    ).toEqual({ ok: false, error: { kind: 'not-coordinator' } });
    expect(
      prepareLanding(initial.state, { requestedBy: name('frontend'), member: name('frontend') })
    ).toEqual({ ok: false, error: { kind: 'not-coordinator' } });
    expect(
      prepareRemoval(
        initial.state,
        { requestedBy: name('frontend'), member: name('verifier') },
        ctx()
      )
    ).toEqual({ ok: false, error: { kind: 'not-coordinator' } });

    // Reserved & duplicate names rejected.
    expect(parseMemberName('coordinator')).toEqual({ ok: false, error: 'reserved' });
    expect(parseMemberName('all')).toEqual({ ok: false, error: 'reserved' });
    expect(parseMemberName('user')).toEqual({ ok: false, error: 'reserved' });
    expect(parseMemberName('Bad Name!')).toEqual({ ok: false, error: 'invalid' });

    // Total limit rejects spawn cleanly.
    const capped = spawnWorkers(
      initial.state,
      {
        requestedBy: 'coordinator',
        swarmId: swarmId('swarm-1'),
        workers: [
          { name: 'w3', kind: 'readonly', brief: 'r3' },
          { name: 'w4', kind: 'readonly', brief: 'r4' },
          { name: 'w5', kind: 'readonly', brief: 'r5' },
          { name: 'w6', kind: 'readonly', brief: 'r6' },
        ],
      },
      ctx(2_000, 2, 5)
    );
    expect(capped).toEqual({ ok: false, error: { kind: 'total-limit', limit: 5, spawned: 2 } });

    // Active concurrency limit queues extra workers and wakes them when a slot frees.
    const withThird = spawnWorkers(
      initial.state,
      {
        requestedBy: 'coordinator',
        swarmId: swarmId('swarm-1'),
        workers: [{ name: 'scout', kind: 'readonly', brief: 'research' }],
      },
      ctx(2_000, 2, 5)
    );
    if (!withThird.ok) throw new Error('expected spawn');
    let state = withThird.state;
    const t1 = beginTurn(state, name('frontend'), ctx(2_100, 2, 5));
    expect(t1.turn.kind).toBe('started');
    state = t1.state;
    const t2 = beginTurn(state, name('verifier'), ctx(2_100, 2, 5));
    expect(t2.turn.kind).toBe('started');
    state = t2.state;
    const t3 = beginTurn(state, name('scout'), ctx(2_100, 2, 5));
    expect(t3.turn.kind).toBe('queued');
    state = t3.state;

    // Completing verifier frees a slot and wakes queued scout.
    const done = completeTurn(
      state,
      { participant: name('verifier'), finalText: 'Looks good' },
      ctx(2_200, 2, 5)
    );
    expect(done.wake).toContain(name('scout'));
  });

  it('delivers each post at most once, clips coordinator replies at 4K, and folds events idempotently (Invariant 2 & 3)', () => {
    const events: SwarmEvent[] = [];
    const s0 = spawnBase();
    events.push(...s0.events);
    let state = s0.state;

    // Coordinator finishes initial spawn turn.
    const cEnd = completeTurn(
      state,
      { participant: 'coordinator', finalText: 'Spawned' },
      ctx(1_100)
    );
    events.push(...cEnd.events);
    state = cEnd.state;

    // Frontend starts turn, receives only its brief (never clipped).
    const feStart = beginTurn(state, name('frontend'), ctx(1_200));
    events.push(...feStart.events);
    state = feStart.state;
    expect(feStart.turn.kind).toBe('started');
    if (feStart.turn.kind === 'started') {
      expect(feStart.turn.posts).toHaveLength(1);
      expect(formatWorkerDelivery(feStart.turn.posts, feStart.turn.directives)).toContain(
        'Build the UI'
      );
    }

    // Frontend finishes with a 6000-char reply.
    const longReply = 'A'.repeat(6000);
    const feEnd = completeTurn(
      state,
      {
        participant: name('frontend'),
        finalText: longReply,
        copy: { hash: 'dirty-1', files: 2 },
      },
      ctx(1_300)
    );
    events.push(...feEnd.events);
    state = feEnd.state;
    expect(feEnd.wake).toContain('coordinator');

    // Coordinator turn receives the auto-reply clipped at 4K, while board_read returns full text.
    const cStart = beginTurn(state, 'coordinator', ctx(1_400));
    events.push(...cStart.events);
    state = cStart.state;
    if (cStart.turn.kind !== 'started') throw new Error('expected started');
    const delivered = formatCoordinatorDelivery(state, cStart.turn.posts, { now: 1_400 });
    expect(delivered).toContain(`Cut at ${COORDINATOR_CLIP_CHARS} characters`);
    expect(delivered).toContain('<swarm_roster');
    expect(delivered).toContain('<swarm_plan>');

    const page = queryBoard(state, { from: 'frontend', limit: 10 });
    const latestPost = page.posts.at(-1);
    expect(latestPost?.source).toBe('auto-reply');
    if (latestPost?.source === 'auto-reply') {
      expect(latestPost.text).toBe(longReply);
    }

    // Folding all events (including duplicates and out-of-order replays) produces identical state.
    const folded = foldSwarmEvents([...events, ...events]);
    expect(folded.posts.length).toBe(state.posts.length);
    expect(folded.members.size).toBe(state.members.size);
    expect(folded.swarm).toEqual(state.swarm);
    let stepByStep = EMPTY_SWARM_STATE;
    for (const ev of events) stepByStep = applySwarmEvent(stepByStep, ev);
    expect(stepByStep.swarm).toEqual(state.swarm);
    expect(new Set(events.map(swarmEventId)).size).toBe(events.length);

    // parseSwarmEvent validates persisted custom entries and rejects corrupt payloads.
    for (const ev of events) {
      const parsed = parseSwarmEvent(ev.type, { ...ev });
      expect(parsed).not.toBeNull();
    }
    expect(parseSwarmEvent('swarm_state_v1', { broken: true })).toBeNull();
    expect(parseSwarmEvent('unknown_v1', {})).toBeNull();
  });

  it('cuts echo back to trigger and caps worker-to-worker follow-up questions at 3 (Invariant 5)', () => {
    const s0 = spawnBase({
      workers: [
        { name: 'alice', kind: 'readonly', brief: 'work A' },
        { name: 'bob', kind: 'readonly', brief: 'work B' },
      ],
    });
    let state = completeTurn(
      s0.state,
      { participant: 'coordinator', finalText: 'go' },
      ctx(1_100)
    ).state;

    // Start alice; alice questions coordinator (who triggered alice) -> downgraded to inform!
    state = beginTurn(state, name('alice'), ctx(1_200)).state;
    const echoToCoord = routePost(
      state,
      { author: name('alice'), to: ['coordinator'], intent: 'question', text: 'are you sure?' },
      ctx(1_250)
    );
    expect(echoToCoord.ok).toBe(true);
    if (!echoToCoord.ok) return;
    expect(echoToCoord.deliveries).toEqual([{ recipient: 'coordinator', intent: 'inform' }]);
    expect(echoToCoord.wake).not.toContain('coordinator');
    state = echoToCoord.state;

    // Alice can ask bob up to MAX_QUESTIONS_PER_WORK times across follow-up rounds; the 4th downgrades.
    for (let round = 1; round <= MAX_QUESTIONS_PER_WORK + 1; round++) {
      const askBob = routePost(
        state,
        { author: name('alice'), to: ['bob'], intent: 'question', text: `Q${round}` },
        ctx(1_300 + round * 100)
      );
      expect(askBob.ok).toBe(true);
      if (!askBob.ok) return;
      const expectedIntent = round <= MAX_QUESTIONS_PER_WORK ? 'question' : 'inform';
      expect(askBob.deliveries).toEqual([{ recipient: name('bob'), intent: expectedIntent }]);
      state = askBob.state;
      if (expectedIntent === 'question') {
        // Alice ends turn waiting on bob's child work (so alice's work stays open!).
        state = completeTurn(
          state,
          { participant: name('alice'), finalText: 'waiting' },
          ctx(1_310 + round * 100)
        ).state;
        // Bob answers alice.
        state = beginTurn(state, name('bob'), ctx(1_320 + round * 100)).state;
        state = completeTurn(
          state,
          { participant: name('bob'), finalText: `A${round}` },
          ctx(1_330 + round * 100)
        ).state;
        // Alice wakes up integrating bob's reply.
        state = beginTurn(state, name('alice'), ctx(1_340 + round * 100)).state;
      }
    }
  });

  it('tracks verification, outdated verdicts, unlanded retirement guard, discard restore, and undo (Invariant 6)', () => {
    const s0 = spawnBase();
    let state = completeTurn(
      s0.state,
      { participant: 'coordinator', finalText: 'go' },
      ctx(1_100)
    ).state;

    // Frontend edits copy -> unlanded changes exist.
    state = beginTurn(state, name('frontend'), ctx(1_200)).state;
    state = completeTurn(
      state,
      { participant: name('frontend'), finalText: 'done', copy: { hash: 'h1', files: 3 } },
      ctx(1_300)
    ).state;

    // Cannot retire cleanly while unlanded changes remain.
    expect(
      prepareRemoval(state, { requestedBy: 'coordinator', member: name('frontend') }, ctx(1_350))
    ).toEqual({ ok: false, error: { kind: 'changes-need-decision', name: name('frontend') } });
    expect(
      retireWorker(state, { member: name('frontend'), disposition: { kind: 'clean' } }, ctx(1_350))
    ).toEqual({ ok: false, error: { kind: 'unlanded-changes', name: name('frontend') } });

    // A verifier must explicitly pass the exact working copy version.
    state = beginTurn(state, name('verifier'), ctx(1_400)).state;
    const verdict = routePost(
      state,
      {
        author: name('verifier'),
        to: ['coordinator'],
        intent: 'inform',
        text: 'LGTM',
        verdict: { worker: 'frontend', result: 'passed' },
      },
      ctx(1_450)
    );
    if (!verdict.ok) throw new Error('expected ok');
    state = verdict.state;
    expect(isVerified(state, state.members.get(name('frontend'))!)).toBe(true);
    const approved = recordLandingOutcome(
      state,
      {
        member: name('frontend'),
        outcome: {
          status: 'landed',
          files: ['ok.ts'],
          landingId: 'approved',
          copyHash: 'clean',
          sourceHash: 'h1',
        },
      },
      ctx()
    );
    expect(approved.state.landings.get('approved')).toMatchObject({
      verified: true,
      verdictOutdated: false,
    });

    // If copy changes afterwards, verdict becomes outdated!
    state = recordCopyContent(
      state,
      { member: name('frontend'), content: { hash: 'h2', files: 4 } },
      ctx(1_500)
    ).state;
    expect(isVerified(state, state.members.get(name('frontend'))!)).toBe(false);

    // Landing records verdictOutdated=true and clears unlanded changes.
    state = recordLandingOutcome(
      state,
      {
        member: name('frontend'),
        outcome: { status: 'landed', files: ['a.ts'], landingId: 'land-1', copyHash: 'h2' },
      },
      ctx(1_600)
    ).state;
    const landing = state.landings.get('land-1');
    expect(landing?.kind === 'landed' && landing.verdictOutdated).toBe(true);

    // Undo marks landing undone and makes changes unlanded again.
    state = recordLandingUndone(state, 'land-1', ctx(1_650), { hash: 'h2', files: 1 }).state;
    expect(
      retireWorker(state, { member: name('frontend'), disposition: { kind: 'clean' } }, ctx(1_660))
    ).toEqual({ ok: false, error: { kind: 'unlanded-changes', name: name('frontend') } });

    // Discard with snapshot retires frontend; restoring keeps frontend retired but awaits landing!
    const disc = retireWorker(
      state,
      {
        member: name('frontend'),
        disposition: { kind: 'discarded', landingId: 'disc-1', snapshotRef: 'wc-fe' },
      },
      ctx(1_700)
    );
    if (!disc.ok) throw new Error('expected retired');
    state = disc.state;
    state = recordDiscardRestored(state, 'disc-1', ctx(1_750)).state;

    // Retiring the last live worker (verifier) does NOT end swarm while restored changes await landing.
    const retV = retireWorker(
      state,
      { member: name('verifier'), disposition: { kind: 'clean' } },
      ctx(1_800)
    );
    expect(retV.ok && retV.swarmEnded).toBe(false);
    if (!retV.ok) return;
    state = retV.state;

    // Coordinator can land the restored retired worker's copy directly!
    expect(prepareLanding(state, { requestedBy: 'coordinator', member: name('frontend') })).toEqual(
      { ok: true, copyId: 'wc-fe' }
    );
    state = recordLandingOutcome(
      state,
      {
        member: name('frontend'),
        outcome: { status: 'landed', files: ['a.ts'], landingId: 'land-2', copyHash: 'h2' },
      },
      ctx(1_850)
    ).state;
    const endRes = endSwarm(state, ctx(1_900));
    expect(endRes.ok && endRes.outcome).toBe('ended');
  });

  it('round-trips explicit verification and rejects invalid verdicts', () => {
    const post = {
      op: 'board_post',
      to: ['coordinator'],
      intent: 'inform',
      text: 'checked',
      verdict: { worker: 'ui', result: 'inconclusive' },
    };
    expect(parseSwarmToolRequest(post)).toEqual(post);
    expect(parseSwarmToolRequest({ ...post, verdict: { worker: 'ui', result: 'ok' } })).toBeNull();
    expect(parseSwarmToolRequest({ ...post, verdict: { worker: 1, result: 'passed' } })).toBeNull();
  });

  it('pauses without retiring on stop/restart, supports continue vs redirect, retries, direct messages, and stuck detection (Invariant 7)', () => {
    const s0 = spawnBase();
    let state = completeTurn(
      s0.state,
      { participant: 'coordinator', finalText: 'go' },
      ctx(1_100)
    ).state;
    state = beginTurn(state, name('frontend'), ctx(1_200)).state;

    // Direct message while working yields steer text + coordinator inform without waking coordinator.
    const dm = directMessage(
      state,
      { member: name('frontend'), text: 'Use dark border tokens' },
      ctx(1_250)
    );
    expect(dm.ok && dm.steer).toBe('Use dark border tokens');
    expect(dm.ok && dm.wake).toEqual([]);
    if (!dm.ok) return;
    state = dm.state;

    // Automatic retry budget spends up to default (2) then exhausts -> blocked.
    const r1 = failTurn(state, { member: name('frontend'), message: 'timeout' }, ctx(1_260));
    expect(r1.retryAfterMs).not.toBeNull();
    state = r1.state;
    const r2 = failTurn(state, { member: name('frontend'), message: 'timeout' }, ctx(1_270));
    expect(r2.retryAfterMs).not.toBeNull();
    state = r2.state;
    // Pause via restart interrupts without retiring.
    const paused = recoverAfterRestart(state, ctx(1_300));
    expect(paused.state.swarm?.phase.kind).toBe('paused');
    expect(paused.state.members.get(name('frontend'))?.unfinishedTurn).toBe(true);
    expect(paused.interrupt).toEqual([]); // Processes already gone after restart.
    state = paused.state;

    // Pause during stop interrupts live workers.
    const resumed = resumeSwarm(state, 'continue', ctx(1_400));
    expect(resumed.state.swarm?.phase.kind).toBe('running');
    expect(resumed.wake).toContain(name('frontend'));
    state = resumed.state;

    state = beginTurn(state, name('frontend'), ctx(1_450)).state;
    const userStop = pauseSwarm(state, 'user-stop', ctx(1_500));
    expect(userStop.interrupt).toContain(name('frontend'));
    state = userStop.state;

    // Redirect voids pending deliveries/works.
    const redirected = resumeSwarm(state, 'redirect', ctx(1_600));
    expect(redirected.wake).toEqual([]);
    state = redirected.state;

    // Stuck detection: all-idle wakes coordinator once.
    const stuck1 = checkStuck(state, ctx(1_700));
    expect(stuck1.wake).toContain('coordinator');
    const stuck2 = checkStuck(stuck1.state, ctx(1_800));
    expect(stuck2.wake).toEqual([]);

    // Long background command triggers one inform after 30 min.
    const askAgain = routePost(
      stuck1.state,
      { author: 'coordinator', to: ['frontend'], intent: 'question', text: 'run build' },
      ctx(2_000)
    );
    if (!askAgain.ok) throw new Error('expected ok');
    state = beginTurn(askAgain.state, name('frontend'), ctx(2_100)).state;
    state = completeTurn(
      state,
      {
        participant: name('frontend'),
        finalText: 'running',
        waiting: { kind: 'background-command', label: 'pnpm build', since: 2_100, reminded: false },
      },
      ctx(2_200)
    ).state;
    const longCheck = checkStuck(state, ctx(2_200 + LONG_COMMAND_REMINDER_MS));
    expect(longCheck.wake).toEqual([]); // inform only, never wakes
    expect(
      longCheck.state.posts.some((p) => p.source === 'system' && p.notice.kind === 'long-command')
    ).toBe(true);
    const finishedWait = finishWaiting(
      longCheck.state,
      name('frontend'),
      ctx(2_300 + LONG_COMMAND_REMINDER_MS)
    );
    expect(finishedWait.wake).toContain(name('frontend'));

    // Tasks update, progress, settleTasksAtEnd, view projection & multi-swarm grouping.
    const updatedTasks = updateSwarmTasks(
      finishedWait.state,
      [
        { id: 1, status: 'in_progress' },
        { title: 'Write docs', worker: 'verifier' },
      ],
      ctx(3_000)
    );
    expect(updatedTasks.ok).toBe(true);
    if (!updatedTasks.ok) return;
    state = recordMemberProgress(
      updatedTasks.state,
      {
        member: name('frontend'),
        usage: { input: 100, output: 50, cacheRead: 20, cacheWrite: 0, costTotal: 0.12 },
        todos: [
          { content: 'Step 1', status: 'done' },
          { content: 'Step 2', status: 'pending' },
        ],
        session: { id: 'child-1', file: '/sessions/child-1.jsonl' },
        ranBackgroundCommand: true,
      },
      ctx(3_100)
    ).state;
    state = settleTasksAtEnd(state, [2], ctx(3_200)).state;
    const view = projectSwarmView(state, [], { now: 3_200 });
    expect(view).not.toBeNull();
    expect(view?.totalCostUsd).toBeCloseTo(0.12);
    expect(view?.mayExcludeExternalCost).toBe(true);
    expect(view?.workers[0]?.agentType).toBe('worker');
    expect(view?.workers[0]?.todo).toEqual({ done: 1, total: 2 });

    // Multi-swarm grouping works across multiple swarms in one session.
    const grouped = groupSwarmEventsBySwarm([
      ...s0.events,
      {
        type: 'swarm_state_v1',
        swarmId: swarmId('swarm-1'),
        swarm: { ...s0.state.swarm!, rev: 99, phase: { kind: 'ended', at: 4_000 } },
      },
      {
        type: 'swarm_state_v1',
        swarmId: swarmId('swarm-2'),
        swarm: {
          ...s0.state.swarm!,
          id: swarmId('swarm-2'),
          rev: 1,
          startedAt: 5_000,
          goal: 'Second swarm',
          phase: { kind: 'running' },
        },
      },
    ]);
    expect(grouped.current.swarm?.id).toBe('swarm-2');
    expect(grouped.earlier).toHaveLength(1);
    expect(grouped.earlier[0]?.swarm?.id).toBe('swarm-1');
    expect(DEFAULT_SWARM_LIMITS.maxActiveWorkers).toBe(5);
  });
});
