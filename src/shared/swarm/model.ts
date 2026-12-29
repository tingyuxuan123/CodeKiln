import type { AgentControlThinkingLevel, SubagentModelOption } from '../types/agent';
import type { DeliveryIntent } from './deliveryIntent';
import type { Asker, MemberName, Participant, Recipient } from './names';
import type { RetryBudget } from './retryBudget';

declare const swarmIdBrand: unique symbol;
declare const postSeqBrand: unique symbol;
declare const workIdBrand: unique symbol;

export type SwarmId = string & { readonly [swarmIdBrand]: true };
export type PostSeq = number & { readonly [postSeqBrand]: true };
export type WorkId = number & { readonly [workIdBrand]: true };

export const swarmId = (value: string) => value as SwarmId;
export const postSeq = (value: number) => value as PostSeq;
export const workId = (value: number) => value as WorkId;

export interface SwarmLimits {
  readonly maxActiveWorkers: number;
  readonly maxWorkersPerSwarm: number;
}

export const DEFAULT_SWARM_LIMITS: SwarmLimits = {
  maxActiveWorkers: 5,
  maxWorkersPerSwarm: 16,
};
export const MAX_ACTIVE_WORKERS_RANGE = { min: 1, max: 8 } as const;
export const MAX_WORKERS_PER_SWARM_RANGE = { min: 1, max: 64 } as const;
export const MAX_SPAWN_BATCH = 8;
export const COORDINATOR_CLIP_CHARS = 4096;
export const LONG_COMMAND_REMINDER_MS = 30 * 60 * 1000;
export const DIRECTIVE_EXCERPT_CHARS = 80;
export const MAX_QUESTIONS_PER_WORK = 3;
export const BOARD_READ_DEFAULT_LIMIT = 20;
export const BOARD_READ_MAX_LIMIT = 100;

export function normalizeSwarmLimits(raw: Partial<SwarmLimits> | undefined): SwarmLimits {
  const clamp = (
    value: number | undefined,
    range: { min: number; max: number },
    fallback: number
  ) =>
    value === undefined || !Number.isFinite(value)
      ? fallback
      : Math.min(range.max, Math.max(range.min, Math.trunc(value)));
  return {
    maxActiveWorkers: clamp(
      raw?.maxActiveWorkers,
      MAX_ACTIVE_WORKERS_RANGE,
      DEFAULT_SWARM_LIMITS.maxActiveWorkers
    ),
    maxWorkersPerSwarm: clamp(
      raw?.maxWorkersPerSwarm,
      MAX_WORKERS_PER_SWARM_RANGE,
      DEFAULT_SWARM_LIMITS.maxWorkersPerSwarm
    ),
  };
}

export interface SwarmContext {
  readonly now: number;
  readonly limits: SwarmLimits;
}

export type PauseReason = 'user-stop' | 'app-restart';

export type SwarmPhase =
  | { readonly kind: 'running' }
  | { readonly kind: 'paused'; readonly reason: PauseReason; readonly at: number }
  | { readonly kind: 'ending'; readonly at: number }
  | { readonly kind: 'ended'; readonly at: number };

export type SwarmWorkspace = 'copy' | 'shared';

export type CoordinatorActivity =
  | { readonly kind: 'idle' }
  | { readonly kind: 'working'; readonly integrating: readonly Participant[] };

export type SwarmTaskStatus = 'pending' | 'in_progress' | 'done' | 'cancelled';

export interface SwarmTask {
  readonly id: number;
  readonly title: string;
  readonly worker: MemberName | null;
  readonly status: SwarmTaskStatus;
}

export interface SwarmRecord {
  readonly id: SwarmId;
  readonly rev: number;
  readonly startedAt: number;
  readonly phase: SwarmPhase;
  readonly coordinator: CoordinatorActivity;
  readonly originToolCallId: string | null;
  readonly workspace: SwarmWorkspace;
  readonly goal: string | null;
  readonly tasks: readonly SwarmTask[];
}

export type WorkerKind = 'general' | 'readonly' | 'verifier';

export interface VerificationVerdict {
  readonly worker: string;
  readonly result: 'passed' | 'failed' | 'inconclusive';
}

export function isVerificationVerdict(value: unknown): value is VerificationVerdict {
  return (
    typeof value === 'object' &&
    value !== null &&
    'worker' in value &&
    typeof value.worker === 'string' &&
    value.worker.trim().length > 0 &&
    'result' in value &&
    (value.result === 'passed' || value.result === 'failed' || value.result === 'inconclusive')
  );
}

export type WaitReason =
  | {
      readonly kind: 'background-command';
      readonly label: string;
      readonly since: number;
      readonly reminded: boolean;
    }
  | { readonly kind: 'browser-profile'; readonly profileId: string; readonly since: number };

export type BlockReason =
  | { readonly kind: 'sync-conflict'; readonly files: readonly string[] }
  | { readonly kind: 'retry-exhausted'; readonly message: string };

export type MemberActivity =
  | { readonly kind: 'queued' }
  | {
      readonly kind: 'working';
      readonly integrating: readonly Participant[];
      readonly retry: { readonly used: number; readonly max: number } | null;
    }
  | { readonly kind: 'idle' }
  | { readonly kind: 'waiting'; readonly wait: WaitReason }
  | { readonly kind: 'blocked'; readonly reason: BlockReason }
  | { readonly kind: 'retired'; readonly at: number };

export type UseClaimsReason =
  | 'no-cheap-clone'
  | 'git-unavailable'
  | 'unborn-repository'
  | 'copies-inside-directory';

export type ClaimsReason = UseClaimsReason | 'shared-workspace';

export interface CopyContent {
  readonly hash: string;
  readonly files: number;
}

export interface CopyVersion extends CopyContent {
  readonly sinceSeq: PostSeq | 0;
}

export type WorkingCopyState =
  | {
      readonly kind: 'copy';
      readonly id: string;
      readonly copyKind: 'git-worktree' | 'clone';
      readonly path: string;
      readonly cwd: string;
      readonly version: CopyVersion;
      readonly cleanHash: string | null;
    }
  | { readonly kind: 'claims'; readonly reason: ClaimsReason; readonly paths: readonly string[] };

export interface SwarmUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly costTotal: number;
}

export const ZERO_USAGE: SwarmUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  costTotal: 0,
};

export interface MemberTodo {
  readonly content: string;
  readonly status: 'pending' | 'in_progress' | 'done';
}

export const SWARM_MODEL_SOURCES = [
  'explicit',
  'restored',
  'agent-type',
  'role-default',
  'coordinator',
] as const;
export type SwarmModelSource = (typeof SWARM_MODEL_SOURCES)[number];

interface MemberBase {
  readonly name: MemberName;
  readonly rev: number;
  readonly colorIndex: number;
  readonly hiveSlot: number;
  readonly spawnedAt: number;
  readonly title: string | null;
  /** CodeKiln 专家子代理类型名（如 worker / scout / reviewer / tester / designer 或自定义名）。 */
  readonly agentType: string | null;
  readonly model: string | null;
  /** Missing on legacy records, whose model could be a display name rather than a verified ref. */
  readonly modelSource?: SwarmModelSource;
  /** 所选池条目的原始会话预设。开关和深度分别继承，不能折算为派发档位。 */
  readonly modelPreset?: SubagentModelOption['preset'];
  /** 已确认模型对应的派发档位；缺省代表没有额外覆盖，不按当前角色设置反推。 */
  readonly thinking?: AgentControlThinkingLevel;
  readonly session: { readonly id: string; readonly file: string } | null;
  readonly activity: MemberActivity;
  readonly usage: SwarmUsage;
  readonly todoProgress: { readonly done: number; readonly total: number } | null;
  readonly todos: readonly MemberTodo[];
  readonly unfinishedTurn: boolean;
  readonly ranBackgroundCommand: boolean;
}

export type Member =
  | (MemberBase & {
      readonly kind: 'general';
      readonly workingCopy: Extract<WorkingCopyState, { kind: 'copy' | 'claims' }>;
    })
  | (MemberBase & { readonly kind: 'readonly' | 'verifier'; readonly workingCopy: null });

export type CopyState = Extract<WorkingCopyState, { kind: 'copy' }>;

export function withCopy(member: Member, update: (copy: CopyState) => CopyState): Member {
  if (member.kind !== 'general' || member.workingCopy.kind !== 'copy') return member;
  return { ...member, workingCopy: update(member.workingCopy) };
}

export type SystemNotice =
  | { readonly kind: 'all-idle' }
  | {
      readonly kind: 'long-command';
      readonly member: MemberName;
      readonly label: string;
      readonly since: number;
    }
  | {
      readonly kind: 'sync-conflict';
      readonly member: MemberName;
      readonly files: readonly string[];
      readonly instructions?: string;
      readonly wholeFiles?: readonly string[];
    }
  | {
      readonly kind: 'landed';
      readonly member: MemberName;
      readonly landingId: string;
      readonly files: readonly string[];
      readonly verified: boolean;
      readonly verdictOutdated: boolean;
    }
  | { readonly kind: 'discarded'; readonly member: MemberName; readonly landingId: string }
  | { readonly kind: 'restored'; readonly member: MemberName; readonly landingId: string }
  | { readonly kind: 'retired'; readonly member: MemberName };

interface PostBase {
  readonly seq: PostSeq;
  readonly at: number;
}

export type Post =
  | (PostBase & {
      readonly source: 'model';
      readonly author: Participant;
      readonly to: readonly Recipient[];
      readonly intent: DeliveryIntent;
      readonly text: string;
      readonly verdict?: VerificationVerdict & { readonly copyHash: string };
    })
  | (PostBase & {
      readonly source: 'auto-reply';
      readonly author: Participant;
      readonly to: readonly Asker[];
      readonly workIds: readonly WorkId[];
      readonly outcome: 'done' | 'failed';
      readonly text: string;
    })
  | (PostBase & {
      readonly source: 'system';
      readonly to: readonly Participant[];
      readonly notice: SystemNotice;
    })
  | (PostBase & {
      readonly source: 'user-directive';
      readonly to: readonly ['coordinator'];
      readonly member: MemberName;
      readonly excerpt: string;
    });

export interface Delivery {
  readonly seq: PostSeq;
  readonly recipient: Participant;
  readonly rev: number;
  readonly status: 'pending' | 'delivered' | 'void';
  readonly wakes: boolean;
}

export interface Work {
  readonly id: WorkId;
  readonly rev: number;
  readonly assignee: Participant;
  readonly asker: Asker;
  readonly triggerSeq: PostSeq;
  readonly parents: readonly WorkId[];
  readonly directive: string | null;
  readonly retry: RetryBudget;
  readonly status: 'pending' | 'active' | 'done' | 'failed' | 'void';
}

export type Landing =
  | {
      readonly kind: 'landed';
      readonly id: string;
      readonly rev: number;
      readonly member: MemberName;
      readonly files: readonly string[];
      readonly verified: boolean;
      readonly verdictOutdated: boolean;
      readonly at: number;
      readonly status: 'applied' | 'undone';
    }
  | {
      readonly kind: 'discarded';
      readonly id: string;
      readonly rev: number;
      readonly member: MemberName;
      readonly snapshotRef: string;
      readonly at: number;
      readonly status: 'discarded' | 'restored';
    };

export interface SwarmState {
  readonly swarm: SwarmRecord | undefined;
  readonly members: ReadonlyMap<MemberName, Member>;
  readonly posts: readonly Post[];
  readonly works: ReadonlyMap<WorkId, Work>;
  readonly deliveries: ReadonlyMap<string, Delivery>;
  readonly landings: ReadonlyMap<string, Landing>;
}

export const deliveryKey = (seq: PostSeq, recipient: Participant) => `${seq}:${recipient}`;

export const EMPTY_SWARM_STATE: SwarmState = {
  swarm: undefined,
  members: new Map(),
  posts: [],
  works: new Map(),
  deliveries: new Map(),
  landings: new Map(),
};
