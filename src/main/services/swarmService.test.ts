import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ChildSessionIdentity, SessionIdentity } from '@shared/builtinAgents';
import {
  DEFAULT_SWARM_LIMITS,
  foldSwarmEvents,
  parseSwarmEvent,
  projectSwarmView,
  type SwarmEvent,
  type SwarmRendererEvent,
} from '@shared/swarm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SwarmService, type SwarmServiceRuntime } from './swarmService';
import { resolveSystemGit, WorkingCopyService } from './workingCopy';

function runGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

describe('SwarmService (Main orchestrator + real WorkingCopyService)', () => {
  let tmp: string;
  let repo: string;
  let wcRoot: string;
  let workingCopy: WorkingCopyService;
  let persistedEvents: SwarmEvent[];
  let rendererEvents: SwarmRendererEvent[];
  let prompts: Array<{ target: string; text: string }>;
  let turnIds: string[];
  let steers: Array<{ target: string; text: string }>;
  let aborts: string[];
  let dismissed: string[];
  let gates: Array<{
    sessionId: string;
    coordinatorReadOnly?: boolean;
    writeClaims?: readonly string[];
  }>;
  let spawnedCwds: Map<string, string>;
  let service: SwarmService;
  let runtime: SwarmServiceRuntime;

  const parent: SessionIdentity = {
    sessionId: 'conv-1',
    generation: '11111111-1111-4111-8111-111111111111',
  };

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'enso-swarm-svc-')));
    repo = path.join(tmp, 'repo');
    wcRoot = path.join(tmp, 'working-copies');
    mkdirSync(repo, { recursive: true });
    runGit(repo, 'init', '-q');
    writeFileSync(path.join(repo, 'app.ts'), 'export const v = 1;\n');
    runGit(repo, 'add', '-A');
    runGit(repo, 'commit', '-m', 'init');

    workingCopy = new WorkingCopyService({ root: wcRoot, resolveGit: resolveSystemGit });
    persistedEvents = [];
    rendererEvents = [];
    prompts = [];
    turnIds = [];
    steers = [];
    aborts = [];
    dismissed = [];
    gates = [];
    spawnedCwds = new Map();

    let seq = 0;
    runtime = {
      resolveCoordinatorCwd: () => repo,
      resolveParentIdentity: (conversationId) =>
        conversationId === parent.sessionId ? parent : undefined,
      isWorkerReady: () => true,
      isSwarmAllowedForConversation: () => true,
      getLimits: () => DEFAULT_SWARM_LIMITS,
      appendSwarmEvents: (_identity, events) => {
        persistedEvents.push(...events);
        return { ok: true };
      },
      readPersistedSwarmEvents: () => [...persistedEvents],
      spawnWorker: async (input) => {
        seq += 1;
        spawnedCwds.set(input.memberName, input.cwd);
        const child: ChildSessionIdentity = {
          sessionId: `${parent.sessionId}::swarm-${input.memberName}-${seq}`,
          generation: `22222222-2222-4222-8222-${String(seq).padStart(12, '0')}`,
          parent,
          instanceId: `33333333-3333-4333-8333-${String(seq).padStart(12, '0')}`,
          instanceName: input.memberName,
          typeKey: 'builtin:worker',
        };
        return { identity: child, sessionFile: path.join(tmp, `${input.memberName}.jsonl`) };
      },
      promptCoordinator: (_identity, text) => {
        prompts.push({ target: 'coordinator', text });
        return { ok: true };
      },
      promptWorker: (child, text, turnId) => {
        prompts.push({ target: child.instanceName, text });
        turnIds.push(turnId);
        if (turnId?.startsWith('swarm-direct-')) acknowledge(child, turnId, text);
        return { ok: true };
      },
      steerWorker: (child, text, deliveryId) => {
        steers.push({ target: child.instanceName, text });
        if (deliveryId) acknowledge(child, deliveryId, text);
        return { ok: true };
      },
      withdrawSteer: vi.fn(),
      abortSession: (identity) => {
        aborts.push('instanceName' in identity ? identity.instanceName : 'coordinator');
      },
      dismissWorker: (_parent, child) => {
        dismissed.push(child.instanceName);
      },
      syncSwarmGates: (identity, patch) => {
        gates.push({ sessionId: identity.sessionId, ...patch });
      },
      emitRendererEvent: (event) => {
        rendererEvents.push(event);
      },
    };

    service = new SwarmService({ runtime, workingCopy, now: () => 10_000 });
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(tmp, { recursive: true, force: true });
  });

  const cid = parent.sessionId;
  it('Swarm model selection: publishes one verified model batch and restores by preference, not a hard override', async () => {
    const spawn = runtime.spawnWorker;
    const calls = vi.spyOn(runtime, 'appendSwarmEvents');
    const requests: Parameters<typeof spawn>[0][] = [];
    runtime.spawnWorker = async (input) => {
      requests.push(input);
      const result = await spawn(input);
      if (input.resumeFile)
        return { ...result, model: 'new-provider/next', modelSource: 'role-default' };
      return input.memberName === 'qa'
        ? { ...result, model: 'id/family/model', modelSource: 'explicit', thinking: 'off' }
        : { ...result, model: 'bound/reviewer', modelSource: 'agent-type' };
    };
    expect(
      (
        await service.handleToolInvoke(parent, {
          op: 'spawn',
          workers: [
            {
              name: 'qa',
              kind: 'readonly',
              brief: 'Read',
              model: 'Display/family/model',
              thinking: 'off',
            },
            { name: 'verify', kind: 'verifier', brief: 'Verify' },
          ],
        })
      ).ok
    ).toBe(true);
    const batch = calls.mock.calls[0][1];
    expect(projectSwarmView(foldSwarmEvents(batch))?.workers).toMatchObject([
      { name: 'qa', model: 'id/family/model', modelSource: 'explicit' },
      { name: 'verify', model: 'bound/reviewer', modelSource: 'agent-type' },
    ]);
    expect(JSON.stringify(batch)).not.toContain('Display/family/model');
    expect(requests[0].model).toBe('Display/family/model');
    expect(requests[0].thinking).toBe('off');
    await service.onCoordinatorTurnEnd(cid, 'wait');
    service = new SwarmService({ runtime, workingCopy });
    await service.onParentReady(cid);
    expect((await service.resume(cid)).ok).toBe(true);
    expect(requests.slice(2).map((r) => [r.preferredModel, r.model])).toEqual([
      ['id/family/model', undefined],
      ['bound/reviewer', undefined],
    ]);
    expect(requests.slice(2).map((r) => r.preferredThinking)).toEqual(['off', undefined]);
    const restored = [...foldSwarmEvents(persistedEvents).members.values()].find(
      (m) => m.name === 'qa'
    );
    expect(restored?.thinking).toBeUndefined();
    const confirmed = {
      model: 'new-provider/next',
      modelSource: 'role-default',
      childConversationId: child().sessionId,
    };
    expect((await view()).workers[0]).toMatchObject(confirmed);
    const replay = persistedEvents.map(
      (event) => parseSwarmEvent(event.type, JSON.parse(JSON.stringify(event)))!
    );
    expect(projectSwarmView(foldSwarmEvents(replay))?.workers[0]).toMatchObject(confirmed);
  });

  it('Swarm model selection: 池条目预设随确认模型跨重启回放，换模型后清除', async () => {
    const spawn = runtime.spawnWorker;
    const requests: Parameters<typeof spawn>[0][] = [];
    const modelPreset = { thinkingLevel: 'low' } as const;
    runtime.spawnWorker = async (input) => {
      requests.push(input);
      const child = await spawn(input);
      if (requests.length === 3)
        return { ...child, model: 'other/model', modelSource: 'coordinator' };
      return {
        ...child,
        model: 'id/family/model',
        modelSource: input.resumeFile ? 'restored' : 'explicit',
        modelPreset,
      };
    };
    runtime.readPersistedSwarmEvents = () =>
      persistedEvents.map((e) => parseSwarmEvent(e.type, JSON.parse(JSON.stringify(e)))!);
    await launch();
    for (let i = 1; i <= 2; i++) {
      service = new SwarmService({ runtime, workingCopy });
      await service.onParentReady(cid);
      expect((await service.resume(cid)).ok).toBe(true);
      expect(requests[i]).toMatchObject({
        preferredModel: 'id/family/model',
        preferredModelPreset: modelPreset,
      });
      expect(requests[i].preferredThinking).toBeUndefined();
    }
    const [member] = foldSwarmEvents(runtime.readPersistedSwarmEvents(cid)).members.values();
    expect(member.model).toBe('other/model');
    expect(member.modelPreset).toBeUndefined();
  });

  it('Swarm model selection: reads legacy member records without a source and rejects malformed model fields', async () => {
    await launch();
    const sample = persistedEvents.find((e) => e.type === 'swarm_member_v1')!;
    expect(parseSwarmEvent(sample.type, sample)).not.toBeNull();
    for (const fields of [
      { model: 42 },
      { model: 'p/id', modelSource: 'arbitrary' },
      { modelSource: 'restored', model: null },
      { thinking: 42 },
      { thinking: 'ultra' },
      { model: null, modelPreset: { reasoning: 'off' } },
      { model: 'p/id', modelPreset: 'off' },
      { model: 'p/id', modelPreset: { reasoning: true } },
      { model: 'p/id', modelPreset: { thinkingLevel: 'off' } },
      { model: 'p/id', modelPreset: { reasoning: 'on', thinkingLevels: ['low'] } },
    ]) {
      expect(
        parseSwarmEvent(sample.type, { ...sample, member: { ...sample.member, ...fields } })
      ).toBeNull();
    }
  });

  it.each(['', '  '])(
    'Swarm model selection: invalid explicit %j cannot be cleared by truthy checks',
    async (model) => {
      expect(
        (
          await service.handleToolInvoke(parent, {
            op: 'spawn',
            workers: [{ name: 'qa', kind: 'readonly', brief: 'read', model }],
          })
        ).ok
      ).toBe(false);
      expect(prompts).toHaveLength(0);
      expect(persistedEvents).toHaveLength(0);
    }
  );
  const view = async () => (await service.getView(cid)).view!;
  const child = () => service.childIdentityFor(cid, 'qa')!;
  function acknowledge(identity: ChildSessionIdentity, deliveryId: string, text: string) {
    queueMicrotask(() =>
      service.observeWorkerEvent({
        type: 'message-upsert',
        identity,
        deliveryId,
        seq: 11,
        index: 2,
        message: { role: 'user', content: [{ type: 'text', text }] },
      })
    );
  }
  const launch = async (kind: 'readonly' | 'general' = 'readonly', brief = 'inspect') => {
    expect(
      await service.handleToolInvoke(parent, {
        op: 'spawn',
        workers: [{ name: 'qa', kind, brief }],
      })
    ).toMatchObject({ ok: true });
    await service.onCoordinatorTurnEnd(cid, 'waiting');
    return child();
  };
  const restart = async () => {
    const old = await launch();
    service = new SwarmService({ runtime, workingCopy });
    await service.onParentReady(cid);
    prompts.length = 0;
    return old;
  };
  const delayRestore = () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const spawn = runtime.spawnWorker;
    runtime.spawnWorker = async (request) => {
      const result = await spawn(request);
      started.resolve();
      await finish.promise;
      return result;
    };
    return { started: started.promise, release: finish.resolve };
  };

  it('does not settle a different swarm or another turn while measuring the previous copy', async () => {
    const old = await launch('general');
    const gate = Promise.withResolvers<{ hash: string; files: number }>();
    vi.spyOn(workingCopy, 'measure').mockReturnValueOnce(gate.promise);
    const stale = service.onWorkerTurnEnd(old, { finalText: 'OLD RESULT' });
    await service.endByUser(cid);
    await launch('readonly', 'NEW TASK');
    const count = persistedEvents.length;
    gate.resolve({ hash: 'old', files: 3 });
    await stale;
    expect(persistedEvents).toHaveLength(count);
    expect((await view()).workers[0].state.kind).toBe('working');
    expect((await service.readPosts(cid)).posts).toEqual([
      expect.objectContaining({ text: 'NEW TASK' }),
    ]);
  });

  it('ignores delayed turn events and stale child generations even with the same session id', async () => {
    const current = await launch();
    const first = turnIds.at(-1)!;
    await service.pause(cid);
    await service.resume(cid);
    const count = persistedEvents.length;
    service.observeWorkerEvent({
      type: 'turn-completed',
      identity: current,
      turnId: first,
      seq: 5,
    });
    const stale = { ...current, generation: parent.generation };
    await service.onWorkerTurnEnd(stale, { finalText: 'wrong generation' });
    service.observeWorkerEvent({
      type: 'child-ended',
      identity: stale,
      seq: 6,
      reason: 'dismissed',
    });
    expect(child()).toEqual(current);
    expect(persistedEvents).toHaveLength(count);
    expect((await view()).workers[0].state.kind).toBe('working');
  });

  it.each(['pause', 'end', 'plan', 'delete', 'parent'] as const)(
    'disposes a child restored after %s without prompting it',
    async (action) => {
      await restart();
      const gate = delayRestore();
      const resume = service.resume(cid);
      await gate.started;
      if (action === 'end') expect((await service.endByUser(cid)).ok).toBe(true);
      if (action === 'pause') expect((await service.pause(cid)).ok).toBe(true);
      if (action === 'delete') await service.onConversationDeleted(cid);
      if (action === 'plan') runtime.isSwarmAllowedForConversation = () => false;
      if (action === 'parent')
        runtime.resolveParentIdentity = () => ({ ...parent, generation: 'new' });
      gate.release();
      expect(await resume).toMatchObject({ ok: false });
      expect(prompts).toEqual([]);
      expect(child()).toBeUndefined();
      expect(dismissed).toEqual(['qa']);
      if (action === 'end') expect((await view()).ended).toBe(true);
      if (action === 'pause' || action === 'plan') expect((await view()).paused).toBe(true);
    }
  );

  it('rejects a directive in the restore gap and rebinds the view and replay to the live child', async () => {
    const old = await restart();
    const gate = delayRestore();
    const resume = service.resume(cid);
    await gate.started;
    const id = (await view()).swarmId;
    const count = persistedEvents.length;
    const dm = await service.directMessage(cid, 'qa', 'not delivered', id);
    gate.release();
    expect(dm.ok).toBe(false);
    expect(persistedEvents).toHaveLength(count);
    expect((await resume).ok).toBe(true);
    expect(child().sessionId).not.toBe(old.sessionId);
    expect((await view()).workers[0].childConversationId).toBe(child().sessionId);
    expect(projectSwarmView(foldSwarmEvents(persistedEvents))?.workers[0].childConversationId).toBe(
      child().sessionId
    );
    await service.onWorkerTurnEnd(child(), { finalText: 'original only' });
    expect(rendererEvents.some((e) => e.type === 'swarm-worker-reply')).toBe(false);
  });

  it('keeps failed restores resumable, with work still pending and no phantom delivery', async () => {
    await restart();
    const spawn = runtime.spawnWorker;
    runtime.spawnWorker = async () => {
      throw new Error('session file missing');
    };
    expect(await service.resume(cid)).toMatchObject({ ok: false });
    expect((await view()).paused).toBe(true);
    expect((await view()).workers[0].state.kind).not.toBe('working');
    expect(child()).toBeUndefined();
    runtime.spawnWorker = spawn;
    expect((await service.resume(cid)).ok).toBe(true);
    expect(prompts).toEqual([{ target: 'qa', text: expect.stringContaining('Continue') }]);
  });

  it('does not stand down live workers on duplicate or stale parent-ready', async () => {
    await service.onParentReady(cid);
    const live = await launch();
    for (const identity of [parent, { ...parent, generation: live.generation }]) {
      service.observeWorkerEvent({
        type: 'parent-ready',
        identity,
        seq: 9,
        sessionFile: 'history.jsonl',
        model: { providerId: 'test', modelId: 'fake' },
      });
      expect((await view()).phase).toBe('running');
      expect(child()).toEqual(live);
    }
    service.observeWorkerEvent({ type: 'worker-exited' });
    expect((await view()).paused).toBe(true);
    await service.onParentReady(cid);
    expect(projectSwarmView(foldSwarmEvents(persistedEvents))?.paused).toBe(true);
    expect((await service.resume(cid)).ok).toBe(true);
    expect(child().sessionId).not.toBe(live.sessionId);
  });

  it.each(['pause', 'end'] as const)(
    'prevents retries immediately when %s is waiting for a copy measurement',
    async (action) => {
      const old = await launch('general');
      const gate = Promise.withResolvers<{ hash: string; files: number }>();
      vi.spyOn(workingCopy, 'measure').mockReturnValueOnce(gate.promise);
      vi.useFakeTimers();
      service.observeWorkerEvent({
        type: 'child-ended',
        identity: old,
        seq: 7,
        reason: 'dismissed',
      });
      await vi.advanceTimersByTimeAsync(0);
      const stop = action === 'pause' ? service.pause(cid) : service.endByUser(cid);
      await vi.advanceTimersByTimeAsync(2000);
      gate.resolve({ hash: 'dirty', files: 1 });
      await stop;
      expect(prompts.filter((p) => p.target === 'qa')).toHaveLength(1);
      expect(child()).toBeUndefined();
    }
  );

  it.each(['ack', 'nack', 'timeout'] as const)(
    'releases work arriving during direct-message %s, exactly once',
    async (ack) => {
      const worker = await launch();
      await service.onWorkerTurnEnd(worker, { finalText: 'first' });
      const send = runtime.promptWorker;
      const id = (await view()).swarmId;
      let directId = '';
      runtime.getLimits = () => ({ ...DEFAULT_SWARM_LIMITS, maxActiveWorkers: 1 });
      runtime.promptWorker = (who, text, turnId) => {
        if (turnId.startsWith('swarm-direct-')) {
          directId = turnId;
          return { ok: true };
        }
        return send(who, text, turnId);
      };
      vi.useFakeTimers();
      const dm = service.directMessage(cid, 'qa', 'solo', id);
      await service.handleToolInvoke(parent, {
        op: 'board_post',
        to: ['qa'],
        intent: 'question',
        text: 'concurrent',
      });
      expect(prompts.filter((p) => p.text.includes('concurrent'))).toHaveLength(0);
      if (ack === 'ack') {
        acknowledge(worker, directId, 'solo');
        expect((await dm).ok).toBe(true);
        await service.onWorkerTurnEnd(worker, { finalText: 'solo answer' });
      } else {
        if (ack === 'nack')
          service.observeWorkerEvent({
            type: 'delivery-rejected',
            identity: worker,
            deliveryId: directId,
            seq: 10,
          });
        else await vi.advanceTimersByTimeAsync(26000);
        expect((await dm).ok).toBe(false);
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(prompts.filter((p) => p.text.includes('concurrent'))).toHaveLength(1);
      expect((await view()).workers[0].state.kind).toBe('working');
    }
  );

  it('rolls back staged bindings if the spawn journal cannot be admitted', async () => {
    runtime.appendSwarmEvents = () => ({ ok: false, error: 'rejected' });
    expect(
      await service.handleToolInvoke(parent, {
        op: 'spawn',
        workers: [{ name: 'qa', kind: 'readonly', brief: 'test' }],
      })
    ).toMatchObject({ ok: false });
    expect(child()).toBeUndefined();
    expect(dismissed).toEqual(['qa']);
    expect(prompts).toEqual([]);
  });

  it('recreates an exited worker once, rejects DMs during backoff, and completes the existing work', async () => {
    const old = await launch();
    const id = (await view()).swarmId;
    vi.useFakeTimers();
    service.observeWorkerEvent({ type: 'child-ended', identity: old, seq: 7, reason: 'dismissed' });
    await vi.advanceTimersByTimeAsync(0);
    expect(child()).toBeUndefined();
    expect((await service.directMessage(cid, 'qa', 'lost', id)).ok).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(child()?.sessionId).toBeTruthy();
    expect(child().sessionId).not.toBe(old.sessionId);
    expect(prompts.filter((p) => p.target === 'qa')).toHaveLength(2);
    expect((await view()).workers[0].childConversationId).toBe(child().sessionId);
    await service.onWorkerTurnEnd(child(), { finalText: 'retry succeeded' });
    expect((await view()).workers[0].state.kind).toBe('idle');
    expect(rendererEvents.some((e) => e.type === 'swarm-worker-reply')).toBe(false);
  });

  it('spends only the retry budget when reattachment repeatedly fails', async () => {
    const old = await launch();
    vi.useFakeTimers();
    const spawn = vi.fn(async () => {
      throw new Error('failed restore');
    });
    runtime.spawnWorker = spawn;
    service.observeWorkerEvent({ type: 'child-ended', identity: old, seq: 7, reason: 'dismissed' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect((await view()).workers[0].state.kind).toBe('blocked');
    expect(prompts.filter((p) => p.target === 'qa')).toHaveLength(1);
  });

  it.each(['steer', 'prompt', 'settling', 'unready'] as const)(
    'does not commit a rejected %s as an active user request',
    async (mode) => {
      const worker = await launch(mode === 'settling' ? 'general' : 'readonly');
      const gate = Promise.withResolvers<{ hash: string; files: number }>();
      if (mode === 'settling') vi.spyOn(workingCopy, 'measure').mockReturnValueOnce(gate.promise);
      const settlement =
        mode === 'settling'
          ? service.onWorkerTurnEnd(worker, { finalText: 'first result' })
          : undefined;
      if (mode === 'unready') runtime.isWorkerReady = () => false;
      if (mode === 'prompt') await service.onWorkerTurnEnd(worker, { finalText: 'first result' });
      runtime.steerWorker = runtime.promptWorker = () => ({ ok: false, error: 'busy' });
      const count = persistedEvents.length;
      const dm = await service.directMessage(cid, 'qa', 'not sent', (await view()).swarmId);
      expect(dm.ok).toBe(false);
      expect(persistedEvents).toHaveLength(count);
      gate.resolve({ hash: 'initial', files: 0 });
      await settlement;
      expect(rendererEvents.some((e) => e.type === 'swarm-worker-reply')).toBe(false);
    }
  );

  it('rejects mutations of a cold parent, leaving history and projected state in sync', async () => {
    await launch();
    const before = await view();
    const count = persistedEvents.length;
    runtime.resolveParentIdentity = () => undefined;
    expect((await service.endByUser(cid)).ok).toBe(false);
    expect((await service.pause(cid)).ok).toBe(false);
    expect((await service.directMessage(cid, 'qa', 'not sent', before.swarmId)).ok).toBe(false);
    expect(await view()).toEqual(before);
    expect(persistedEvents).toHaveLength(count);
    expect(steers).toEqual([]);
    expect(dismissed).toEqual([]);
  });

  it('does not publish or dismiss when the host rejects the end event batch', async () => {
    const live = await launch();
    runtime.appendSwarmEvents = () => ({ ok: false, error: 'busy' });
    expect(await service.endByUser(cid)).toMatchObject({ ok: false });
    expect((await view()).phase).toBe('running');
    expect(child()).toEqual(live);
    expect(dismissed).toEqual([]);
  });

  it.each(['running', 'idle'] as const)(
    'waits for real delivery to a %s worker, not just host admission',
    async (mode) => {
      const identity = await launch();
      if (mode === 'idle') await service.onWorkerTurnEnd(identity, { finalText: 'finished' });
      const id = (await view()).swarmId;
      const before = persistedEvents.length;
      runtime.promptWorker = runtime.steerWorker = (_child, _text, deliveryId) => {
        queueMicrotask(() =>
          service.observeWorkerEvent({ type: 'delivery-rejected', identity, deliveryId, seq: 9 })
        );
        return { ok: true };
      };
      expect((await service.directMessage(cid, 'qa', 'rejected', id)).ok).toBe(false);
      expect(persistedEvents).toHaveLength(before);
      runtime.promptWorker = runtime.steerWorker = (target, text, deliveryId) => {
        acknowledge(target, deliveryId, text);
        return { ok: true };
      };
      expect((await service.directMessage(cid, 'qa', 'accepted', id)).ok).toBe(true);
      expect((await view()).workers[0].state.kind).toBe('working');
      await service.onWorkerTurnEnd(identity, { finalText: 'reply' });
      expect(rendererEvents.filter((e) => e.type === 'swarm-worker-reply')).toHaveLength(1);
    }
  );

  it('rejects a steer not consumed before the original turn finishes', async () => {
    const identity = await launch();
    const id = (await view()).swarmId;
    runtime.steerWorker = () => ({ ok: true });
    const sent = service.directMessage(cid, 'qa', 'missed', id);
    await service.onWorkerTurnEnd(identity, { finalText: 'original only' });
    expect((await sent).ok).toBe(false);
    expect(rendererEvents.some((e) => e.type === 'swarm-worker-reply')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'preserves unsupported links for a manual decision without waking a worker to overwrite them',
    async () => {
      const identity = await launch('general');
      const link = path.join(spawnedCwds.get('qa')!, 'link.ts');
      symlinkSync('app.ts', link);
      await service.onWorkerTurnEnd(identity, { finalText: 'added link' });
      await service.endByUser(cid);
      expect((await view()).workers[0].unlandedFiles).toBe(1);
      const result = await service.endByUser(cid, { action: 'land-all' });
      expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/link\.ts/) });
      expect((await view()).phase).toBe('ending');
      expect(prompts.filter((p) => p.target === 'qa')).toHaveLength(1);
      expect(existsSync(link)).toBe(true);
      expect(existsSync(path.join(repo, 'link.ts'))).toBe(false);
    }
  );

  it.each(['copy', 'shared'] as const)(
    'rolls back a failed %s batch before publishing any work and allows retry',
    async (workspace) => {
      const spawn = runtime.spawnWorker;
      runtime.spawnWorker = async (input) => {
        if (input.memberName === 'bad') throw new Error('unknown model');
        return spawn(input);
      };
      const request = {
        op: 'spawn',
        workspace,
        workers: [
          {
            name: 'good',
            kind: 'general',
            brief: 'task',
            ...(workspace === 'shared' ? { paths: ['src'] } : {}),
          },
          { name: 'bad', kind: 'readonly', brief: 'read' },
        ],
      } as const;
      expect(await service.handleToolInvoke(parent, request)).toMatchObject({ ok: false });
      expect(dismissed).toEqual(['good']);
      expect(service.isCoordinatorReadOnly(parent.sessionId)).toBe(false);
      expect(service.childIdentityFor(parent.sessionId, 'good')).toBeUndefined();
      expect(persistedEvents).toEqual([]);
      expect(prompts).toEqual([]);
      expect((await service.getView(parent.sessionId)).view).toBeNull();
      if (workspace === 'copy') expect(existsSync(spawnedCwds.get('good')!)).toBe(false);
      runtime.spawnWorker = spawn;
      expect((await service.handleToolInvoke(parent, request)).ok).toBe(true);
      expect(prompts.map((p) => p.target)).toEqual(['good', 'bad']);
    }
  );

  it.each(['stop', 'plan'] as const)(
    'does not prompt a staged child after %s during its handshake',
    async (reason) => {
      const spawn = runtime.spawnWorker;
      runtime.spawnWorker = async (input) => {
        const result = await spawn(input);
        if (reason === 'stop') {
          if (service.hasActiveSwarm(parent.sessionId)) await service.pause(parent.sessionId);
        } else runtime.isSwarmAllowedForConversation = () => false;
        return result;
      };
      expect(
        (
          await service.handleToolInvoke(parent, {
            op: 'spawn',
            workers: [{ name: 'a', kind: 'readonly', brief: 'read' }],
          })
        ).ok
      ).toBe(false);
      expect(prompts).toEqual([]);
      expect(dismissed).toEqual(['a']);
      expect(service.hasActiveSwarm(parent.sessionId)).toBe(false);
    }
  );

  it('aborts a batch when a ready child exits while another is starting', async () => {
    const spawn = runtime.spawnWorker;
    const live = new Set<string>();
    runtime.isWorkerReady = (child) => live.has(child.sessionId);
    let first: ChildSessionIdentity | undefined;
    runtime.spawnWorker = async (input) => {
      const result = await spawn(input);
      if (first) {
        live.delete(first.sessionId);
        service.observeWorkerEvent({
          type: 'child-ended',
          identity: first,
          seq: 2,
          reason: 'stopped',
        });
      } else first = result.identity;
      live.add(result.identity.sessionId);
      return result;
    };
    const response = await service.handleToolInvoke(parent, {
      op: 'spawn',
      workers: ['one', 'two'].map((name) => ({ name, kind: 'readonly', brief: 'read' })),
    });
    expect(response.ok).toBe(false);
    expect(dismissed).toContain('two');
    expect(prompts).toEqual([]);
    expect(persistedEvents).toEqual([]);
    expect(service.hasActiveSwarm(parent.sessionId)).toBe(false);
  });

  it('keeps a running swarm and concurrent progress intact when expansion fails', async () => {
    await service.handleToolInvoke(parent, {
      op: 'spawn',
      workers: [{ name: 'first', kind: 'readonly', brief: 'read' }],
    });
    const child = service.childIdentityFor(parent.sessionId, 'first')!;
    runtime.spawnWorker = async () => {
      await service.onWorkerTurnEnd(child, { finalText: 'original completed' });
      throw new Error('failed');
    };
    expect(
      await service.handleToolInvoke(parent, {
        op: 'spawn',
        workers: [{ name: 'extra', kind: 'readonly', brief: 'read' }],
      })
    ).toMatchObject({ ok: false });
    expect((await service.getView(parent.sessionId)).view?.workers.map((w) => w.name)).toEqual([
      'first',
    ]);
    expect((await service.readPosts(parent.sessionId)).posts.at(-1)).toMatchObject({
      text: 'original completed',
    });
    expect(service.isCoordinatorReadOnly(parent.sessionId)).toBe(true);
    expect(dismissed).toEqual([]);
  });

  it.each(['land-all', 'resolve-one'] as const)(
    'dismisses each resolved child and ignores previously discarded copies on %s',
    { timeout: 30000 },
    async (action) => {
      await service.handleToolInvoke(parent, {
        op: 'spawn',
        workers: ['a', 'b'].map((name) => ({ name, kind: 'general', brief: 'edit' })),
      });
      for (const name of ['a', 'b']) {
        writeFileSync(path.join(spawnedCwds.get(name)!, name), name);
        await service.onWorkerTurnEnd(service.childIdentityFor(parent.sessionId, name)!, {
          finalText: 'done',
        });
      }
      await service.endByUser(parent.sessionId);
      expect(
        (
          await service.endByUser(parent.sessionId, {
            action: 'resolve-one',
            worker: 'a',
            choice: 'discard',
          })
        ).ok
      ).toBe(true);
      expect(
        (
          await service.endByUser(
            parent.sessionId,
            action === 'land-all' ? { action } : { action, worker: 'b', choice: 'land' }
          )
        ).ok
      ).toBe(true);
      expect(dismissed).toEqual(['a', 'b']);
      expect(service.childIdentityFor(parent.sessionId, 'a')).toBeUndefined();
      expect(service.childIdentityFor(parent.sessionId, 'b')).toBeUndefined();
      expect((await service.getView(parent.sessionId)).view?.ended).toBe(true);
      expect(existsSync(path.join(repo, 'a'))).toBe(false);
      expect(readFileSync(path.join(repo, 'b'), 'utf8')).toBe('b');
    }
  );

  it('keeps the chosen coordinator binary without discarding independent worker files', {
    timeout: 30000,
  }, async () => {
    const image = 'image.bin';
    writeFileSync(path.join(repo, image), Buffer.from([0, 1]));
    await service.handleToolInvoke(parent, {
      op: 'spawn',
      workers: [{ name: 'coder', kind: 'general', brief: 'edit' }],
    });
    const child = service.childIdentityFor(parent.sessionId, 'coder')!;
    const copy = spawnedCwds.get('coder')!;
    writeFileSync(path.join(copy, image), Buffer.from([0, 2]));
    writeFileSync(path.join(copy, 'notes.txt'), 'keep notes');
    writeFileSync(path.join(repo, image), Buffer.from([0, 3]));
    await service.onWorkerTurnEnd(child, { finalText: 'done' });
    await service.endByUser(parent.sessionId);
    expect((await service.endByUser(parent.sessionId, { action: 'land-all' })).ok).toBe(false);
    await service.onWorkerTurnEnd(child, { finalText: 'keep main image' });
    const view = (await service.getView(parent.sessionId)).view!;
    const conflict = view.workers[0].wholeFileConflict;
    expect(conflict?.files).toEqual([image]);
    const choice = { action: 'resolve-one', worker: 'coder', choice: 'land' } as const;
    const keep = { swarmId: view.swarmId, seq: conflict!.seq, indices: [0] };
    for (const stale of [
      { ...keep, seq: keep.seq + 1 },
      { ...keep, swarmId: 'old' },
      { ...keep, indices: [9] },
    ]) {
      expect((await service.endByUser(parent.sessionId, { ...choice, keep: stale })).ok).toBe(
        false
      );
      expect(existsSync(path.join(repo, 'notes.txt'))).toBe(false);
    }
    expect((await service.endByUser(parent.sessionId, { ...choice, keep })).ok).toBe(true);
    expect(readFileSync(path.join(repo, image))).toEqual(Buffer.from([0, 3]));
    expect(readFileSync(path.join(repo, 'notes.txt'), 'utf8')).toBe('keep notes');
    expect((await service.getView(parent.sessionId)).view?.ended).toBe(true);
  });

  it('wakes the conflicted worker during ending, never lands a busy copy, and permits a resolved retry', {
    timeout: 30000,
  }, async () => {
    await service.handleToolInvoke(parent, {
      op: 'spawn',
      workers: [{ name: 'coder', kind: 'general', brief: 'edit' }],
    });
    const child = service.childIdentityFor(parent.sessionId, 'coder')!;
    const file = path.join(spawnedCwds.get('coder')!, 'app.ts');
    writeFileSync(file, 'worker\n');
    writeFileSync(path.join(repo, 'app.ts'), 'user\n');
    await service.onWorkerTurnEnd(child, { finalText: 'done' });
    await service.endByUser(parent.sessionId);
    prompts.length = 0;
    expect((await service.endByUser(parent.sessionId, { action: 'land-all' })).ok).toBe(false);
    expect(prompts).toEqual([{ target: 'coder', text: expect.stringContaining('app.ts') }]);
    writeFileSync(file, 'resolved\n');
    expect((await service.endByUser(parent.sessionId, { action: 'land-all' })).ok).toBe(false);
    expect(readFileSync(path.join(repo, 'app.ts'), 'utf8')).toBe('user\n');
    await service.onWorkerTurnEnd(child, { finalText: 'resolved' });
    expect((await service.endByUser(parent.sessionId, { action: 'land-all' })).ok).toBe(true);
    expect(readFileSync(path.join(repo, 'app.ts'), 'utf8')).toBe('resolved\n');
    expect(dismissed).toEqual(['coder']);
  });

  it('spawns workers into isolated copies, delivers auto-replies, lands cleanly, and unlocks coordinator on end', async () => {
    const res = await service.handleToolInvoke(parent, {
      op: 'spawn',
      toolCallId: 'tc-1',
      goal: 'Update app.ts',
      workers: [
        { name: 'coder', kind: 'general', agentType: 'worker', brief: 'Change v to 2 in app.ts' },
      ],
    });
    expect(res.ok).toBe(true);
    // Coordinator gate immediately locked read-only.
    expect(
      gates.some((g) => g.sessionId === parent.sessionId && g.coordinatorReadOnly === true)
    ).toBe(true);
    // Worker spawned into its own working copy cwd (not main repo).
    const coderCwd = spawnedCwds.get('coder');
    expect(coderCwd).toBeTruthy();
    expect(coderCwd).not.toBe(repo);
    // Worker was woken with its brief.
    expect(prompts.some((p) => p.target === 'coder' && p.text.includes('Change v to 2'))).toBe(
      true
    );

    // Coordinator finishes its turn.
    await service.onCoordinatorTurnEnd(parent.sessionId, 'Waiting for coder');

    // Coder edits its working copy and finishes its turn.
    writeFileSync(path.join(coderCwd!, 'app.ts'), 'export const v = 2;\n');
    const view1 = await service.getView(parent.sessionId);
    expect(view1.ok && view1.view?.workers[0]?.name).toBe('coder');

    const child = service.childIdentityFor(parent.sessionId, 'coder')!;
    await service.onWorkerTurnEnd(child, {
      finalText: 'Updated app.ts to v=2, ready to land.',
      usage: { input: 200, output: 80, cacheRead: 0, cacheWrite: 0, costTotal: 0.03 },
    });

    // Coordinator was automatically woken with roster + coder reply.
    expect(
      prompts.some(
        (p) =>
          p.target === 'coordinator' &&
          p.text.includes('<swarm_roster') &&
          p.text.includes('ready to land')
      )
    ).toBe(true);

    // Main repo is still v=1 until coordinator lands.
    expect(readFileSync(path.join(repo, 'app.ts'), 'utf8')).toBe('export const v = 1;\n');

    // Coordinator calls swarm_land.
    const landRes = await service.handleToolInvoke(parent, { op: 'land', worker: 'coder' });
    expect(landRes.ok).toBe(true);
    expect(readFileSync(path.join(repo, 'app.ts'), 'utf8')).toBe('export const v = 2;\n');

    // Landing diff preview is available via ID only.
    const viewAfterLand = (await service.getView(parent.sessionId)).view!;
    const landingId = viewAfterLand.landings[0]!.id;
    const diff = await service.readLandingFileDiff(parent.sessionId, landingId, 'app.ts');
    expect(diff).toEqual({
      ok: true,
      diff: { before: 'export const v = 1;\n', after: 'export const v = 2;\n', binary: false },
    });

    // Coordinator ends swarm -> child dismissed, coordinator gate unlocked, view stays readable as ended.
    const endRes = await service.handleToolInvoke(parent, { op: 'end', summary: 'All done.' });
    expect(endRes.ok).toBe(true);
    expect(dismissed).toContain('coder');
    expect(gates.at(-1)).toMatchObject({ sessionId: parent.sessionId, coordinatorReadOnly: false });

    const finalView = (await service.getView(parent.sessionId)).view!;
    expect(finalView.ended).toBe(true);
    expect(finalView.tasks.every((t) => t.status === 'done')).toBe(true);
  });

  it('binds an explicit verdict to the named copy version and rechecks the landed content', {
    timeout: 30000,
  }, async () => {
    await service.handleToolInvoke(parent, {
      op: 'spawn',
      workers: [
        { name: 'api', kind: 'general', brief: 'edit' },
        { name: 'api2', kind: 'general', brief: 'edit' },
        { name: 'qa', kind: 'verifier', brief: 'verify' },
      ],
    });
    for (const name of ['api', 'api2']) {
      writeFileSync(path.join(spawnedCwds.get(name)!, name), 'tested');
      await service.onWorkerTurnEnd(service.childIdentityFor(parent.sessionId, name)!, {
        finalText: 'ready',
      });
    }
    const qa = service.childIdentityFor(parent.sessionId, 'qa')!;
    const req = {
      op: 'board_post',
      intent: 'inform',
      to: ['coordinator'],
      text: '@api2 tests FAILED',
    } as const;
    const verified = () =>
      projectSwarmView(foldSwarmEvents(persistedEvents))!.workers.map((w) => w.verified);
    await service.handleToolInvoke(qa, req);
    expect(verified()).toEqual([false, false, false]);
    const pass = {
      ...req,
      text: 'tests passed',
      verdict: { worker: 'api2', result: 'passed' },
    } as const;
    expect((await service.handleToolInvoke(parent, pass)).ok).toBe(false);
    expect((await service.handleToolInvoke(qa, pass)).ok).toBe(true);
    expect(verified()).toEqual([false, true, false]);
    await service.handleToolInvoke(qa, { ...req, verdict: { worker: 'api2', result: 'failed' } });
    expect(verified()).toEqual([false, false, false]);
    await service.handleToolInvoke(qa, pass);
    await service.onWorkerTurnEnd(qa, { finalText: 'complete' });
    writeFileSync(path.join(spawnedCwds.get('api2')!, 'api2'), 'untested');
    await service.handleToolInvoke(parent, { op: 'land', worker: 'api2' });
    expect((await service.getView(parent.sessionId)).view?.landings[0]).toMatchObject({
      verified: false,
      verdictOutdated: true,
    });
  });

  it('resumes exactly once if a background command finishes during turn accounting', async () => {
    await service.handleToolInvoke(parent, {
      op: 'spawn',
      workers: [{ name: 'qa', kind: 'general', brief: 'check' }],
    });
    const identity = service.childIdentityFor(parent.sessionId, 'qa')!;
    const measure = Promise.withResolvers<{ hash: string; files: number }>();
    vi.spyOn(workingCopy, 'measure').mockReturnValueOnce(measure.promise);
    const task = {
      taskId: 'bg',
      command: 'test',
      status: 'running',
      startedAt: 1,
      tail: '',
    } as const;
    service.observeWorkerEvent({ type: 'task-started', identity, seq: 2, task });
    service.observeWorkerEvent({
      type: 'turn-completed',
      identity,
      seq: 3,
      turnId: turnIds.at(-1)!,
    });
    service.observeWorkerEvent({
      type: 'task-ended',
      identity,
      seq: 4,
      taskId: 'bg',
      status: 'done',
      exitCode: 0,
    });
    measure.resolve({ hash: 'updated', files: 1 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(prompts.filter((p) => p.target === 'qa')).toHaveLength(2);
    expect((await service.getView(parent.sessionId)).view!.workers[0].state.kind).toBe('working');
  });

  it('supports shared workspace write claims, dynamic swarm_claim, pause/restart recovery, and user direct message', async () => {
    const res = await service.handleToolInvoke(parent, {
      op: 'spawn',
      workspace: 'shared',
      goal: 'Docs',
      workers: [{ name: 'writer', kind: 'general', brief: 'Write docs', paths: ['docs/a.md'] }],
    });
    expect(res.ok).toBe(true);
    expect(spawnedCwds.get('writer')).toBe(repo);

    const writerChild = service.childIdentityFor(parent.sessionId, 'writer')!;
    // Worker claims another path dynamically -> gate synced with updated claims.
    const claimRes = await service.handleToolInvoke(writerChild, {
      op: 'claim',
      paths: ['docs/b.md'],
    });
    expect(claimRes.ok).toBe(true);
    expect(
      gates.some(
        (g) =>
          g.sessionId === writerChild.sessionId &&
          g.writeClaims?.includes('docs/a.md') &&
          g.writeClaims?.includes('docs/b.md')
      )
    ).toBe(true);

    // User direct message while worker is running steers worker and emits reply card on completion.
    const swarmId = (await service.getView(parent.sessionId)).view!.swarmId;
    const before = persistedEvents.length;
    expect((await service.directMessage(parent.sessionId, 'writer', 'stale', 'old-swarm')).ok).toBe(
      false
    );
    expect(persistedEvents).toHaveLength(before);
    expect(steers).toEqual([]);
    const dmRes = await service.directMessage(parent.sessionId, 'writer', 'Add examples', swarmId);
    expect(dmRes.ok).toBe(true);
    expect(steers).toEqual([{ target: 'writer', text: 'Add examples' }]);

    await service.onWorkerTurnEnd(writerChild, { finalText: 'Added examples!' });
    expect(
      rendererEvents.some(
        (ev) =>
          ev.type === 'swarm-worker-reply' &&
          ev.worker === 'writer' &&
          ev.text === 'Added examples!'
      )
    ).toBe(true);

    // Simulate restart recovery on a fresh SwarmService instance reading persisted JSONL events.
    const afterRestart = new SwarmService({
      runtime: {
        resolveCoordinatorCwd: () => repo,
        resolveParentIdentity: () => parent,
        isWorkerReady: () => true,
        isSwarmAllowedForConversation: () => true,
        getLimits: () => DEFAULT_SWARM_LIMITS,
        appendSwarmEvents: runtime.appendSwarmEvents,
        readPersistedSwarmEvents: () => [...persistedEvents],
        spawnWorker: vi.fn(),
        promptCoordinator: vi.fn(),
        promptWorker: vi.fn(),
        steerWorker: vi.fn(),
        withdrawSteer: vi.fn(),
        abortSession: vi.fn(),
        dismissWorker: vi.fn(),
        syncSwarmGates: vi.fn(),
        emitRendererEvent: vi.fn(),
      },
      workingCopy,
      now: () => 20_000,
    });
    await afterRestart.onParentReady(parent.sessionId);
    const restoredView = (await afterRestart.getView(parent.sessionId)).view!;
    expect(restoredView.paused).toBe(true);
    expect(restoredView.pauseReason).toBe('app-restart');
  });

  it('prompts user decision when ending with unlanded changes and supports discard-all or land-all', async () => {
    await service.handleToolInvoke(parent, {
      op: 'spawn',
      goal: 'Edit app',
      workers: [{ name: 'coder', kind: 'general', brief: 'Edit app.ts' }],
    });
    const coderCwd = spawnedCwds.get('coder')!;
    writeFileSync(path.join(coderCwd, 'app.ts'), 'export const v = 99;\n');
    await service.onWorkerTurnEnd(service.childIdentityFor(parent.sessionId, 'coder')!, {
      finalText: 'Edited',
    });

    const endRes = await service.endByUser(parent.sessionId);
    expect(endRes.ok).toBe(true);
    expect((await service.getView(parent.sessionId)).view?.phase).toBe('ending');

    // User clicks "Land all"
    const landAll = await service.endByUser(parent.sessionId, { action: 'land-all' });
    expect(landAll.ok).toBe(true);
    expect(readFileSync(path.join(repo, 'app.ts'), 'utf8')).toBe('export const v = 99;\n');
    expect((await service.getView(parent.sessionId)).view?.ended).toBe(true);
  });
});
