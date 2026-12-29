import type {
  ClaimsReason,
  Member,
  MemberTodo,
  PostSeq,
  SwarmContext,
  SwarmId,
  SwarmState,
  SwarmWorkspace,
  WorkerKind,
} from './model';
import { MAX_SPAWN_BATCH, ZERO_USAGE } from './model';
import type { MemberName, MemberNameError, Participant } from './names';
import { parseMemberName } from './names';
import { todoProgressOf } from './progress';
import { changeTasksInto, type TaskError, taskTitleFromBrief } from './tasks';
import { type SwarmResult, SwarmTx } from './transaction';

export const WORKER_PALETTE_SIZE = 16;

export interface SpawnCandidate {
  readonly name: string;
  readonly kind: WorkerKind;
  readonly paths?: readonly string[];
}

export type OpenedWorkingCopy =
  | {
      readonly kind: 'copy';
      readonly id: string;
      readonly copyKind: 'git-worktree' | 'clone';
      readonly path: string;
      readonly cwd: string;
      readonly hash: string;
    }
  | { readonly kind: 'claims'; readonly reason: ClaimsReason; readonly paths: readonly string[] };

interface SpawnFields {
  readonly name: string;
  readonly brief: string;
  readonly title?: string;
  readonly agentType?: string;
  readonly model?: string;
  readonly todos?: readonly string[];
}

export type SpawnWorkerInput =
  | (SpawnFields & { readonly kind: 'general'; readonly workingCopy: OpenedWorkingCopy })
  | (SpawnFields & { readonly kind: 'readonly' | 'verifier' });

export type SpawnError =
  | { readonly kind: 'not-coordinator' }
  | { readonly kind: 'batch-size'; readonly max: number }
  | { readonly kind: 'invalid-name'; readonly name: string; readonly reason: MemberNameError }
  | { readonly kind: 'duplicate-name'; readonly name: string }
  | { readonly kind: 'total-limit'; readonly limit: number; readonly spawned: number }
  | { readonly kind: 'swarm-not-running'; readonly phase: 'paused' | 'ending' }
  | { readonly kind: 'empty-brief'; readonly name: string }
  | { readonly kind: 'workspace-fixed'; readonly workspace: SwarmWorkspace }
  | { readonly kind: 'paths-required'; readonly name: string }
  | { readonly kind: 'paths-not-applicable'; readonly name: string }
  | TaskError;

export function checkSpawn(
  state: SwarmState,
  requestedBy: Participant,
  candidates: readonly SpawnCandidate[],
  ctx: SwarmContext,
  requestedWorkspace?: SwarmWorkspace
):
  | { readonly ok: true; readonly names: readonly MemberName[]; readonly workspace: SwarmWorkspace }
  | { readonly ok: false; readonly error: SpawnError } {
  if (requestedBy !== 'coordinator') return { ok: false, error: { kind: 'not-coordinator' } };
  if (candidates.length < 1 || candidates.length > MAX_SPAWN_BATCH) {
    return { ok: false, error: { kind: 'batch-size', max: MAX_SPAWN_BATCH } };
  }
  const phase = state.swarm?.phase.kind;
  if (phase === 'paused' || phase === 'ending') {
    return { ok: false, error: { kind: 'swarm-not-running', phase } };
  }
  const existing = phase === 'running' ? state.members : new Map();
  const fixed = phase === 'running' ? state.swarm?.workspace : undefined;
  if (fixed && requestedWorkspace && requestedWorkspace !== fixed) {
    return { ok: false, error: { kind: 'workspace-fixed', workspace: fixed } };
  }
  const workspace = fixed ?? requestedWorkspace ?? 'copy';
  const names: MemberName[] = [];
  for (const candidate of candidates) {
    const parsed = parseMemberName(candidate.name);
    if (!parsed.ok) {
      return {
        ok: false,
        error: { kind: 'invalid-name', name: candidate.name, reason: parsed.error },
      };
    }
    if (existing.has(parsed.name) || names.includes(parsed.name)) {
      return { ok: false, error: { kind: 'duplicate-name', name: parsed.name } };
    }
    const takesPaths = workspace === 'shared' && candidate.kind === 'general';
    if (Boolean(candidate.paths?.length) !== takesPaths) {
      return {
        ok: false,
        error: { kind: takesPaths ? 'paths-required' : 'paths-not-applicable', name: parsed.name },
      };
    }
    names.push(parsed.name);
  }
  const limit = ctx.limits.maxWorkersPerSwarm;
  if (existing.size + names.length > limit) {
    return { ok: false, error: { kind: 'total-limit', limit, spawned: existing.size } };
  }
  return { ok: true, names, workspace };
}

export interface SpawnInput {
  readonly requestedBy: Participant;
  readonly swarmId: SwarmId;
  readonly originToolCallId?: string;
  readonly workspace?: SwarmWorkspace;
  readonly goal?: string;
  readonly tasks?: readonly { readonly title: string; readonly worker?: string }[];
  readonly workers: readonly SpawnWorkerInput[];
}

export type SpawnResult = SwarmResult<
  { readonly spawned: readonly { readonly name: MemberName; readonly briefSeq: PostSeq }[] },
  SpawnError
>;

export function spawnWorkers(state: SwarmState, input: SpawnInput, ctx: SwarmContext): SpawnResult {
  const candidates = input.workers.map(
    (worker): SpawnCandidate => ({
      name: worker.name,
      kind: worker.kind,
      ...(worker.kind === 'general' &&
      worker.workingCopy.kind === 'claims' &&
      worker.workingCopy.reason === 'shared-workspace'
        ? { paths: worker.workingCopy.paths }
        : {}),
    })
  );
  const checked = checkSpawn(state, input.requestedBy, candidates, ctx, input.workspace);
  if (!checked.ok) return checked;
  const emptyBrief = input.workers.find((worker) => worker.brief.trim() === '');
  if (emptyBrief) return { ok: false, error: { kind: 'empty-brief', name: emptyBrief.name } };

  const tx = new SwarmTx(state, ctx);
  const goal = input.goal?.trim() || null;
  if (state.swarm?.phase.kind !== 'running') {
    tx.openSwarm(input.swarmId, input.originToolCallId ?? null, goal, checked.workspace);
  } else if (goal && goal !== state.swarm.goal) tx.updateSwarm({ goal });
  const spawned: { name: MemberName; briefSeq: PostSeq }[] = [];
  input.workers.forEach((worker, index) => {
    const name = checked.names[index] as MemberName;
    const order = tx.state.members.size;
    tx.addMember(newMember(name, order, worker, ctx.now));
    const brief = tx.post({
      source: 'model',
      author: 'coordinator',
      to: [name],
      intent: 'question',
      text: worker.brief,
    });
    tx.deliver(brief.seq, name, true);
    tx.addWork({ assignee: name, asker: 'coordinator', triggerSeq: brief.seq });
    tx.wake(name);
    spawned.push({ name, briefSeq: brief.seq });
  });
  const planned = input.tasks ?? [];
  const named = new Set(planned.map((task) => task.worker?.replace(/^@/, '')));
  const taskError = changeTasksInto(tx, [
    ...planned.map(({ title, worker }) => ({ title, ...(worker ? { worker } : {}) })),
    ...input.workers.flatMap((worker, index) => {
      const name = checked.names[index] as MemberName;
      return named.has(name)
        ? []
        : [{ title: taskTitleFromBrief(worker.title, worker.brief), worker: name }];
    }),
  ]);
  if (taskError) return { ok: false, error: taskError };
  return { ok: true, ...tx.decision(), spawned };
}

function newMember(name: MemberName, order: number, input: SpawnWorkerInput, now: number): Member {
  const todos: readonly MemberTodo[] = (input.todos ?? []).map((content) => ({
    content,
    status: 'pending',
  }));
  const base = {
    name,
    rev: 1,
    colorIndex: order % WORKER_PALETTE_SIZE,
    hiveSlot: order,
    spawnedAt: now,
    title: input.title ?? null,
    agentType: input.agentType ?? null,
    model: input.model ?? null,
    session: null,
    activity: { kind: 'queued' },
    usage: ZERO_USAGE,
    todoProgress: todoProgressOf(todos),
    todos,
    unfinishedTurn: false,
    ranBackgroundCommand: false,
  } as const;
  if (input.kind !== 'general') return { ...base, kind: input.kind, workingCopy: null };
  const copy = input.workingCopy;
  return {
    ...base,
    kind: 'general',
    workingCopy:
      copy.kind === 'claims'
        ? { kind: 'claims', reason: copy.reason, paths: copy.paths }
        : {
            kind: 'copy',
            id: copy.id,
            copyKind: copy.copyKind,
            path: copy.path,
            cwd: copy.cwd,
            version: { hash: copy.hash, files: 0, sinceSeq: 0 },
            cleanHash: copy.hash,
          },
  };
}
