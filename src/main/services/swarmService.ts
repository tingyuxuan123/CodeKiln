import { randomUUID } from 'node:crypto';
import {
  type ChildSessionIdentity,
  isSameChildSessionIdentity,
  type SessionIdentity,
} from '@shared/builtinAgents';
import {
  beginTurn,
  checkSpawn,
  checkStuck,
  completeTurn,
  directMessage as directMessageKernel,
  EMPTY_SWARM_STATE,
  endSwarm,
  failTurn,
  finishWaiting,
  formatCoordinatorDelivery,
  formatTasks,
  formatWorkerDelivery,
  groupSwarmEventsBySwarm,
  isCoordinatorReadOnly,
  type Member,
  type MemberName,
  type MemberTodo,
  membersAwaitingLanding,
  needsTurn,
  type OpenedWorkingCopy,
  type Participant,
  type PauseReason,
  parseMemberName,
  pauseSwarm,
  prepareLanding,
  prepareRemoval,
  projectSwarmPost,
  projectSwarmView,
  queryBoard,
  type ResumeMode,
  recordCopyContent,
  recordDiscardRestored,
  recordLandingOutcome,
  recordLandingUndone,
  recordMemberProgress,
  recoverAfterRestart,
  resumeSwarm,
  retireWorker,
  routePost,
  type SpawnWorkerInput,
  type SwarmActionResult,
  type SwarmChildConfig,
  type SwarmConflictChoice,
  type SwarmContext,
  type SwarmDecision,
  type SwarmEvent,
  type SwarmGetViewResult,
  type SwarmLandingDiffResult,
  type SwarmLimits,
  type SwarmModelSource,
  type SwarmPostSnapshot,
  type SwarmReadEarlierResult,
  type SwarmReadPostsResult,
  type SwarmRendererEvent,
  type SwarmState,
  type SwarmToolRequest,
  type SwarmToolResponse,
  type SwarmUsage,
  settleTasksAtEnd,
  spawnWorkers,
  swarmId,
  updateSwarmTasks,
  type WaitReason,
  type WorkerKind,
  WriteClaims,
  wholeFileConflict,
  workingWorkerCount,
} from '@shared/swarm';
import type { AgentWorkerEvent, ProjectedMessage, TokenUsage } from '@shared/types/agent';
import type { WorkingCopyPort } from './workingCopy';

export interface SwarmSpawnWorkerRequest {
  readonly parentConversationId: string;
  readonly swarmId: string;
  readonly memberName: MemberName;
  readonly kind: WorkerKind;
  readonly cwd: string;
  readonly agentType?: string;
  readonly model?: string;
  readonly preferredModel?: string;
  readonly preferredModelPreset?: Member['modelPreset'];
  readonly preferredThinking?: Member['thinking'];
  readonly thinking?: string;
  readonly swarmChild: SwarmChildConfig;
  readonly resumeFile?: string;
}

export interface SwarmGatePatch {
  readonly coordinatorReadOnly?: boolean;
  readonly writeClaims?: readonly string[];
  readonly allowedCopyPaths?: readonly string[];
}

export interface SwarmServiceRuntime {
  resolveCoordinatorCwd(conversationId: string): string | undefined;
  resolveParentIdentity(conversationId: string): SessionIdentity | undefined;
  isWorkerReady(identity: ChildSessionIdentity): boolean;
  isSwarmAllowedForConversation(conversationId: string): boolean;
  getLimits(): SwarmLimits;
  appendSwarmEvents(
    parentIdentity: SessionIdentity,
    events: readonly SwarmEvent[]
  ): SwarmActionResult;
  readPersistedSwarmEvents(conversationId: string): readonly SwarmEvent[];
  spawnWorker(input: SwarmSpawnWorkerRequest): Promise<{
    readonly identity: ChildSessionIdentity;
    readonly sessionFile?: string;
    readonly model?: string;
    readonly modelSource?: SwarmModelSource;
    readonly modelPreset?: Member['modelPreset'];
    readonly thinking?: Member['thinking'];
  }>;
  promptCoordinator(parentIdentity: SessionIdentity, text: string): SwarmActionResult;
  promptWorker(child: ChildSessionIdentity, text: string, turnId: string): SwarmActionResult;
  steerWorker(child: ChildSessionIdentity, text: string, deliveryId: string): SwarmActionResult;
  withdrawSteer(child: ChildSessionIdentity, deliveryId: string): void;
  abortSession(identity: SessionIdentity | ChildSessionIdentity): void;
  dismissWorker(parent: SessionIdentity, child: ChildSessionIdentity): void;
  syncSwarmGates(identity: SessionIdentity | ChildSessionIdentity, patch: SwarmGatePatch): void;
  emitRendererEvent(event: SwarmRendererEvent): void;
}

export interface SwarmServiceOptions {
  readonly runtime: SwarmServiceRuntime;
  readonly workingCopy: WorkingCopyPort;
  readonly now?: () => number;
  readonly randomUuid?: () => string;
}

export type SwarmEndDecision =
  | { readonly action: 'land-all' }
  | { readonly action: 'discard-all' }
  | {
      readonly action: 'resolve-one';
      readonly worker: string;
      readonly choice: 'land' | 'discard';
      readonly keep?: SwarmConflictChoice;
    };

interface SessionSwarm {
  readonly conversationId: string;
  state: SwarmState;
  earlier: SwarmState[];
  claims: WriteClaims;
  spawning?: 'preparing' | 'cancelled';
  stopping?: boolean;
  parentGeneration?: string;
  readonly childByMember: Map<MemberName, ChildSessionIdentity>;
  readonly restoring: Map<MemberName, Promise<ChildSessionIdentity>>;
  recovery?: SwarmDecision;
  readonly retryTimers: Map<MemberName, ReturnType<typeof setTimeout>>;
  lastCoordinatorReadOnly: boolean;
  emitSeq: number;
  lastBroadcastPostSeq: number;
}

interface WorkerBinding {
  readonly conversationId: string;
  readonly member: MemberName;
  readonly identity: ChildSessionIdentity;
  turnId?: string;
  direct?: { id: string; startTurn: boolean; settle: (accepted: boolean, error?: string) => void };
}

const COLD_PARENT = 'The coordinator is not ready. Activate this conversation and try again.';
const STALE_WORKER = 'Swarm or worker changed during delivery.';

function failure(error: unknown): { ok: false; error: string } {
  return { ok: false, error: error instanceof Error ? error.message : String(error) };
}

interface SessionObservation {
  lastAssistantText: string;
  usageByMessage: Map<number, TokenUsage>;
  latestTodos?: readonly MemberTodo[];
  runningTasks: Map<string, string>;
}

export class SwarmService {
  private readonly sessions = new Map<string, SessionSwarm>();
  private readonly memberByChildId = new Map<string, WorkerBinding>();
  private readonly observations = new Map<string, SessionObservation>();
  private readonly now: () => number;
  private readonly randomUuid: () => string;

  constructor(private readonly options: SwarmServiceOptions) {
    this.now = options.now ?? Date.now;
    this.randomUuid = options.randomUuid ?? randomUUID;
  }

  private ctx(): SwarmContext {
    return { now: this.now(), limits: this.options.runtime.getLimits() };
  }

  private ensureSession(conversationId: string): SessionSwarm {
    let entry = this.sessions.get(conversationId);
    if (entry) return entry;
    const events = this.options.runtime.readPersistedSwarmEvents(conversationId);
    const grouped = groupSwarmEventsBySwarm(events);
    const claims = new WriteClaims();
    for (const member of grouped.current.members.values()) {
      if (
        member.activity.kind !== 'retired' &&
        member.workingCopy?.kind === 'claims' &&
        member.workingCopy.paths.length > 0
      ) {
        claims.claim(member.name, member.workingCopy.paths);
      }
    }
    entry = {
      conversationId,
      state: grouped.current,
      earlier: [...grouped.earlier],
      claims,
      childByMember: new Map(),
      restoring: new Map(),
      retryTimers: new Map(),
      lastCoordinatorReadOnly: isCoordinatorReadOnly(grouped.current),
      emitSeq: 0,
      lastBroadcastPostSeq: grouped.current.posts.at(-1)?.seq ?? 0,
    };
    this.sessions.set(conversationId, entry);
    return entry;
  }

  isSwarmChild(sessionId: string): boolean {
    return this.memberByChildId.has(sessionId);
  }

  private bindingFor(child: ChildSessionIdentity): WorkerBinding | undefined {
    const binding = this.memberByChildId.get(child.sessionId);
    return binding && isSameChildSessionIdentity(binding.identity, child) ? binding : undefined;
  }

  private bind(entry: SessionSwarm, member: MemberName, identity: ChildSessionIdentity): void {
    entry.childByMember.set(member, identity);
    this.memberByChildId.set(identity.sessionId, {
      conversationId: entry.conversationId,
      member,
      identity,
    });
  }

  private unbind(entry: SessionSwarm, child: ChildSessionIdentity): void {
    const binding = this.bindingFor(child);
    if (!binding) return;
    binding.direct?.settle(false);
    entry.childByMember.delete(binding.member);
    this.memberByChildId.delete(child.sessionId);
    this.observations.delete(child.sessionId);
  }

  private disconnect(entry: SessionSwarm): void {
    delete entry.parentGeneration;
    if (entry.spawning) entry.spawning = 'cancelled';
    this.clearRetryTimers(entry);
    entry.restoring.clear();
    for (const child of entry.childByMember.values()) this.unbind(entry, child);
    this.observations.delete(entry.conversationId);
    const phase = entry.state.swarm?.phase.kind;
    if (phase !== 'running' && phase !== 'ending') return;
    // No live parent can append. Keep the push sequence and persist on the next parent-ready.
    const decision = recoverAfterRestart(entry.state, this.ctx());
    entry.state = decision.state;
    if (decision.events.length) entry.recovery = decision;
    this.emitView(entry);
  }

  hasActiveSwarm(conversationId: string): boolean {
    const entry = this.sessions.get(conversationId);
    const phase = entry?.state.swarm?.phase.kind;
    return (
      entry?.spawning === 'preparing' ||
      phase === 'running' ||
      phase === 'paused' ||
      phase === 'ending'
    );
  }

  /** 订阅 AgentWorkerEvent 流：提取工蜂/协调者的文本、用量、todos 与后台任务状态驱动蜂群状态机。 */
  observeWorkerEvent(event: AgentWorkerEvent | { type: 'worker-exited' }): void {
    if (event.type === 'worker-exited') {
      for (const entry of this.sessions.values()) this.disconnect(entry);
      this.observations.clear();
      return;
    }
    if (!('identity' in event)) return;
    const { identity } = event;
    const isChild = 'parent' in identity;
    if (!isChild) {
      const entry = this.sessions.get(identity.sessionId);
      if (event.type === 'parent-ended' || event.type === 'parent-rejected') {
        if (entry?.parentGeneration === identity.generation) this.disconnect(entry);
        return;
      }
      if (
        this.options.runtime.resolveParentIdentity(identity.sessionId)?.generation !==
        identity.generation
      )
        return;
    }
    if (isChild) {
      const binding = this.bindingFor(identity);
      if (!binding) return;
      if (binding.direct && 'deliveryId' in event && event.deliveryId === binding.direct.id) {
        if (event.type === 'message-upsert' && event.message.role === 'user') {
          binding.direct.settle(true);
        } else if (
          event.type === 'delivery-rejected' ||
          event.type === 'delivery-withdrawn' ||
          event.type === 'delivery-settled'
        ) {
          // A hook may settle a delivery without producing a user message.
          binding.direct.settle(false);
        }
      }
    }

    if (event.type === 'parent-ready' && !isChild) {
      void this.onParentReady(identity.sessionId).catch(() => {});
      return;
    }

    if (event.type === 'status') {
      if (!isChild && event.status === 'running') {
        this.getObservation(identity.sessionId).lastAssistantText = '';
        void this.onCoordinatorTurnStart(identity.sessionId).catch(() => {});
      } else if (
        isChild &&
        event.status === 'running' &&
        this.memberByChildId.has(identity.sessionId)
      ) {
        this.getObservation(identity.sessionId).lastAssistantText = '';
      }
      return;
    }

    if (event.type === 'child-ready' && isChild) {
      const binding = this.memberByChildId.get(identity.sessionId);
      if (binding && event.sessionFile) {
        const entry = this.sessions.get(binding.conversationId);
        if (entry) {
          const decision = recordMemberProgress(
            entry.state,
            {
              member: binding.member,
              session: { id: identity.sessionId, file: event.sessionFile },
            },
            this.ctx()
          );
          void this.commit(entry, decision, { runWake: false }).catch(() => {});
        }
      }
      return;
    }

    if (event.type === 'message-upsert') {
      const trackParent = !isChild && this.hasActiveSwarm(identity.sessionId);
      const binding = isChild ? this.memberByChildId.get(identity.sessionId) : undefined;
      if (!trackParent && !binding) return;
      const obs = this.getObservation(identity.sessionId);
      const text = extractAssistantText(event.message);
      if (text !== undefined) obs.lastAssistantText = text;
      if (binding && event.message.usage) {
        obs.usageByMessage.set(event.index, event.message.usage);
      }
      if (binding && Array.isArray(event.message.todos) && event.message.todos.length > 0) {
        const todos: MemberTodo[] = event.message.todos.map((item) => ({
          content: item.content,
          status: item.status === 'completed' ? 'done' : item.status,
        }));
        obs.latestTodos = todos;
        const entry = this.sessions.get(binding.conversationId);
        if (entry) {
          const decision = recordMemberProgress(
            entry.state,
            { member: binding.member, todos },
            this.ctx()
          );
          void this.commit(entry, decision, { runWake: false }).catch(() => {});
        }
      }
      return;
    }

    if (event.type === 'task-started' && isChild && this.memberByChildId.has(identity.sessionId)) {
      const obs = this.getObservation(identity.sessionId);
      obs.runningTasks.set(event.task.taskId, event.task.command);
      void this.onWorkerBackgroundCommandStarted(identity).catch(() => {});
      return;
    }

    if (event.type === 'task-ended' && isChild && this.memberByChildId.has(identity.sessionId)) {
      const obs = this.getObservation(identity.sessionId);
      obs.runningTasks.delete(event.taskId);
      if (obs.runningTasks.size === 0) {
        void this.onWorkerBackgroundCommandEnded(identity).catch(() => {});
      }
      return;
    }

    if (
      event.type === 'background-tasks-level' &&
      isChild &&
      this.memberByChildId.has(identity.sessionId)
    ) {
      const obs = this.getObservation(identity.sessionId);
      const hadRunning = obs.runningTasks.size > 0;
      obs.runningTasks.clear();
      for (const task of event.tasks) {
        if (task.status === 'running') obs.runningTasks.set(task.taskId, task.command);
      }
      if (hadRunning && obs.runningTasks.size === 0) {
        void this.onWorkerBackgroundCommandEnded(identity).catch(() => {});
      }
      return;
    }

    if (event.type === 'turn-completed' || event.type === 'turn-failed') {
      if (!isChild) {
        if (!this.hasActiveSwarm(identity.sessionId)) return;
        const obs = this.observations.get(identity.sessionId);
        const finalText = obs?.lastAssistantText ?? '';
        if (obs) obs.lastAssistantText = '';
        void this.onCoordinatorTurnEnd(identity.sessionId, finalText).catch(() => {});
        return;
      }
      const binding = this.bindingFor(identity);
      if (!binding || binding.turnId !== event.turnId) return;
      const obs = this.observations.get(identity.sessionId);
      const finalText = obs?.lastAssistantText ?? '';
      if (obs) obs.lastAssistantText = '';
      const usage = obs ? sumTokenUsage(obs.usageByMessage) : undefined;
      const firstRunning = obs ? [...obs.runningTasks.values()][0] : undefined;
      const waiting: WaitReason | undefined =
        event.type === 'turn-completed' && firstRunning !== undefined
          ? {
              kind: 'background-command',
              label: firstRunning,
              since: this.now(),
              reminded: false,
            }
          : undefined;
      void this.onWorkerTurnEnd(identity, {
        finalText,
        ...(usage ? { usage } : {}),
        ...(obs?.latestTodos ? { todos: obs.latestTodos } : {}),
        ...(waiting ? { waiting } : {}),
        ...(event.type === 'turn-failed' ? { error: event.error } : {}),
      })
        .then(() => {
          // task-ended can arrive while measure()/progress is still settling this turn.
          if (waiting && obs?.runningTasks.size === 0)
            return this.onWorkerBackgroundCommandEnded(identity);
        })
        .catch(() => {});
      return;
    }

    if ((event.type === 'child-ended' || event.type === 'child-rejected') && isChild) {
      const binding = this.memberByChildId.get(identity.sessionId);
      if (!binding) return;
      const entry = this.sessions.get(binding.conversationId);
      const member = entry?.state.members.get(binding.member);
      if (!entry) return;
      this.unbind(entry, identity);
      if (member?.activity.kind === 'working' && !entry.retryTimers.has(binding.member)) {
        void this.failWorker(
          entry,
          binding.member,
          event.reason || 'Worker session ended unexpectedly.'
        ).catch(() => {});
      } else if (member?.activity.kind === 'waiting') {
        void this.commit(entry, finishWaiting(entry.state, binding.member, this.ctx())).catch(
          () => {}
        );
      }
    }
  }

  private getObservation(sessionId: string): SessionObservation {
    let obs = this.observations.get(sessionId);
    if (!obs) {
      obs = { lastAssistantText: '', usageByMessage: new Map(), runningTasks: new Map() };
      this.observations.set(sessionId, obs);
    }
    return obs;
  }

  childIdentityFor(conversationId: string, memberName: string): ChildSessionIdentity | undefined {
    const parsed = parseMemberName(memberName);
    if (!parsed.ok) return undefined;
    return this.sessions.get(conversationId)?.childByMember.get(parsed.name);
  }

  isCoordinatorReadOnly(conversationId: string): boolean {
    const entry = this.sessions.get(conversationId);
    return entry ? isCoordinatorReadOnly(entry.state) : false;
  }

  /** 父会话就绪/重启恢复时调用：运行中的蜂群自动转为 paused(app-restart)，不静默烧费。 */
  async onParentReady(conversationId: string): Promise<void> {
    const parent = this.options.runtime.resolveParentIdentity(conversationId);
    if (!parent) return;
    const entry = this.ensureSession(conversationId);
    if (entry.parentGeneration === parent.generation) return;
    if (entry.parentGeneration) this.disconnect(entry);
    entry.parentGeneration = parent.generation;
    try {
      if (entry.recovery) {
        await this.commit(entry, entry.recovery, { runWake: false });
        delete entry.recovery;
      } else if (
        entry.state.swarm?.phase.kind === 'running' ||
        entry.state.swarm?.phase.kind === 'ending'
      ) {
        const decision = recoverAfterRestart(entry.state, this.ctx());
        await this.commit(entry, decision, { runWake: false });
      }
    } catch (error) {
      if (entry.parentGeneration === parent.generation) delete entry.parentGeneration;
      throw error;
    }
    this.syncGates(entry, true);
    this.emitView(entry);
  }

  async getView(conversationId: string): Promise<SwarmGetViewResult> {
    const entry = this.ensureSession(conversationId);
    return { ok: true, view: projectSwarmView(entry.state, entry.earlier, { now: this.now() }) };
  }

  async readPosts(
    conversationId: string,
    query: {
      readonly swarmId?: string;
      readonly afterSeq?: number;
      readonly beforeSeq?: number;
      readonly limit?: number;
    } = {}
  ): Promise<SwarmReadPostsResult> {
    const entry = this.ensureSession(conversationId);
    const target = this.stateBySwarmId(entry, query.swarmId);
    if (!target) return { ok: true, posts: [], hasMore: false };
    const page = queryBoard(target, {
      ...(query.afterSeq !== undefined ? { afterSeq: query.afterSeq } : {}),
      ...(query.beforeSeq !== undefined ? { beforeSeq: query.beforeSeq } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
    });
    return { ok: true, posts: page.posts.map(projectSwarmPost), hasMore: page.hasMore };
  }

  async readEarlier(
    conversationId: string,
    targetSwarmId: string
  ): Promise<SwarmReadEarlierResult> {
    const entry = this.ensureSession(conversationId);
    const target = entry.earlier.find((item) => item.swarm?.id === targetSwarmId);
    if (!target) return { ok: false, view: null, posts: [], error: 'Swarm history not found.' };
    return {
      ok: true,
      view: projectSwarmView(target, [], { now: this.now() }),
      posts: target.posts.map(projectSwarmPost),
    };
  }

  async readLandingFileDiff(
    conversationId: string,
    landingId: string,
    relPath: string
  ): Promise<SwarmLandingDiffResult> {
    const entry = this.ensureSession(conversationId);
    const landing =
      entry.state.landings.get(landingId) ??
      entry.earlier.map((item) => item.landings.get(landingId)).find(Boolean);
    if (landing?.kind !== 'landed') {
      return { ok: false, error: 'Landing record not found.' };
    }
    const ownerState = entry.state.landings.has(landingId)
      ? entry.state
      : entry.earlier.find((item) => item.landings.has(landingId));
    const member = ownerState?.members.get(landing.member);
    if (member?.workingCopy?.kind !== 'copy') {
      return { ok: false, error: 'Working copy unavailable for diff preview.' };
    }
    const diff = await this.options.workingCopy.readLandingFileDiff(
      member.workingCopy.id,
      landingId,
      relPath
    );
    if (!diff) return { ok: false, error: 'File diff not found in landing record.' };
    return { ok: true, diff };
  }

  async handleToolInvoke(
    caller: SessionIdentity | ChildSessionIdentity,
    request: SwarmToolRequest
  ): Promise<SwarmToolResponse> {
    const childBinding = this.memberByChildId.get(caller.sessionId);
    if ('parent' in caller && !this.bindingFor(caller)) return failure(STALE_WORKER);
    const conversationId = childBinding ? childBinding.conversationId : caller.sessionId;
    const actor: Participant = childBinding ? childBinding.member : 'coordinator';
    const entry = this.ensureSession(conversationId);

    if (
      request.op !== 'board_read' &&
      this.options.runtime.resolveParentIdentity(conversationId)?.generation !==
        ('parent' in caller ? caller.parent.generation : caller.generation)
    )
      return failure(COLD_PARENT);

    switch (request.op) {
      case 'spawn': {
        if (entry.spawning) return { ok: false, error: 'Another swarm batch is still starting.' };
        entry.spawning = 'preparing';
        try {
          return await this.handleSpawn(entry, actor, request);
        } finally {
          delete entry.spawning;
        }
      }
      case 'tasks':
        return this.handleTasks(entry, actor, request);
      case 'land':
        return this.handleLand(entry, actor, request.worker, request.acceptCoordinator);
      case 'remove':
        return this.handleRemove(entry, actor, request.worker, request.changes);
      case 'end':
        return this.handleEndTool(entry, actor, request.summary, request.unfinished);
      case 'board_post':
        return this.handleBoardPost(entry, actor, request);
      case 'board_read':
        return this.handleBoardRead(entry, request);
      case 'claim':
        return this.handleClaim(entry, actor, request.paths, request.release === true);
    }
  }

  async onCoordinatorTurnStart(conversationId: string): Promise<void> {
    const entry = this.sessions.get(conversationId);
    if (!entry?.state.swarm || entry.state.swarm.phase.kind === 'ended') return;
    if (entry.state.swarm.coordinator.kind === 'working') return;
    const res = beginTurn(entry.state, 'coordinator', this.ctx());
    await this.commit(entry, res, { runWake: false });
  }

  async onCoordinatorUserMessage(conversationId: string): Promise<void> {
    const entry = this.sessions.get(conversationId);
    if (!entry?.state.swarm) return;
    if (entry.state.swarm.phase.kind === 'paused') {
      const resumed = resumeSwarm(entry.state, 'redirect', this.ctx());
      await this.commit(entry, resumed, { runWake: false });
    }
  }

  async onCoordinatorTurnEnd(conversationId: string, finalText: string): Promise<void> {
    const entry = this.sessions.get(conversationId);
    if (!entry?.state.swarm || entry.state.swarm.phase.kind === 'ended') return;
    const decision = completeTurn(
      entry.state,
      { participant: 'coordinator', finalText },
      this.ctx()
    );
    await this.commit(entry, decision);
  }

  async onWorkerTurnEnd(
    child: ChildSessionIdentity,
    input: {
      readonly finalText: string;
      readonly usage?: SwarmUsage;
      readonly todos?: readonly MemberTodo[];
      readonly waiting?: WaitReason;
      readonly error?: string;
    }
  ): Promise<void> {
    const binding = this.bindingFor(child);
    if (!binding?.turnId) return;
    binding.direct?.settle(false);
    delete binding.turnId;
    const entry = this.sessions.get(binding.conversationId);
    if (!entry) return;
    const member = entry.state.members.get(binding.member);
    if (member?.activity.kind !== 'working') return;
    const current = () =>
      this.bindingFor(child) === binding &&
      entry.state.members.get(binding.member)?.activity === member.activity;

    if (input.usage || input.todos) {
      const progress = recordMemberProgress(
        entry.state,
        {
          member: binding.member,
          ...(input.usage ? { usage: input.usage } : {}),
          ...(input.todos ? { todos: input.todos } : {}),
        },
        this.ctx()
      );
      await this.commit(entry, progress, { runWake: false });
      if (!current()) return;
    }

    if (input.error) {
      return this.failWorker(entry, binding.member, input.error);
    }

    let copyContent: { hash: string; files: number } | undefined;
    if (member.workingCopy?.kind === 'copy') {
      try {
        copyContent = await this.options.workingCopy.measure(member.workingCopy.id);
      } catch {
        // Best-effort measure; leave previous version hash on transient error.
      }
    }
    // If a verifier ran tests inside another worker's copy, refresh every live copy hash.
    if (member.kind === 'verifier') {
      await this.refreshAllCopies(entry, current);
    }
    if (!current()) return;
    const decision = completeTurn(
      entry.state,
      {
        participant: binding.member,
        finalText: input.finalText,
        ...(input.waiting ? { waiting: input.waiting } : {}),
        ...(copyContent ? { copy: copyContent } : {}),
      },
      this.ctx()
    );
    await this.commit(entry, decision);
    if (this.bindingFor(child) !== binding || entry.state.swarm?.id !== decision.state.swarm?.id)
      return;

    // A conflict may be resolved by accepting the coordinator version (no diff left).
    if (
      entry.state.swarm?.phase.kind === 'ending' &&
      entry.state.members.get(binding.member)?.activity.kind === 'idle' &&
      !input.waiting &&
      copyContent?.files === 0
    ) {
      const retired = retireWorker(
        entry.state,
        { member: binding.member, disposition: { kind: 'clean' } },
        this.ctx()
      );
      if (retired.ok) await this.commit(entry, retired, { runWake: false });
    }

    // Emit direct user reply card if an auto-reply targeted 'user'.
    for (const event of decision.events) {
      if (event.type !== 'swarm_post_v1') continue;
      const post = event.post;
      if (post.source === 'auto-reply' && post.to.includes('user')) {
        this.options.runtime.emitRendererEvent({
          type: 'swarm-worker-reply',
          conversationId: entry.conversationId,
          swarmId: event.swarmId,
          worker: post.author,
          text: post.text,
          at: post.at,
        });
      }
    }
  }

  async onWorkerBackgroundCommandStarted(child: ChildSessionIdentity): Promise<void> {
    const binding = this.bindingFor(child);
    if (!binding) return;
    const entry = this.sessions.get(binding.conversationId);
    if (!entry) return;
    const decision = recordMemberProgress(
      entry.state,
      { member: binding.member, ranBackgroundCommand: true },
      this.ctx()
    );
    await this.commit(entry, decision, { runWake: false });
  }

  async onWorkerBackgroundCommandEnded(child: ChildSessionIdentity): Promise<void> {
    const binding = this.bindingFor(child);
    if (!binding) return;
    const entry = this.sessions.get(binding.conversationId);
    if (!entry) return;
    const decision = finishWaiting(entry.state, binding.member, this.ctx());
    await this.commit(entry, decision);
  }

  async pause(
    conversationId: string,
    reason: PauseReason = 'user-stop'
  ): Promise<SwarmActionResult> {
    const entry = this.ensureSession(conversationId);
    if (!this.options.runtime.resolveParentIdentity(conversationId)) return failure(COLD_PARENT);
    if (entry.spawning) {
      entry.spawning = 'cancelled';
      if (entry.state.swarm?.phase.kind !== 'running') return { ok: true };
    }
    if (entry.state.swarm?.phase.kind !== 'running') {
      return { ok: false, error: 'Swarm is not running.' };
    }
    return this.stopDispatch(entry, async () => {
      const decision = pauseSwarm(entry.state, reason, this.ctx());
      await this.commit(entry, decision, { runWake: false });
      return { ok: true };
    });
  }

  /** Freeze dispatch before the first disk await, not only after all copies have been measured. */
  private async stopDispatch<T extends SwarmActionResult>(
    entry: SessionSwarm,
    finish: () => Promise<T>
  ): Promise<T | { ok: false; error: string }> {
    if (entry.stopping) return failure('A stop is already in progress.');
    const parent = this.options.runtime.resolveParentIdentity(entry.conversationId);
    if (!parent) return failure(COLD_PARENT);
    const phase = entry.state.swarm?.phase;
    const current = () =>
      this.sessions.get(entry.conversationId) === entry &&
      entry.state.swarm?.phase === phase &&
      this.options.runtime.resolveParentIdentity(entry.conversationId)?.generation ===
        parent.generation;
    entry.stopping = true;
    if (entry.spawning) entry.spawning = 'cancelled';
    const retries = [...entry.retryTimers.keys()];
    this.clearRetryTimers(entry);
    try {
      await this.refreshAllCopies(entry, current);
      if (!current()) return failure(STALE_WORKER);
      return await finish();
    } catch (error) {
      return failure(error);
    } finally {
      delete entry.stopping;
      if (current() && phase?.kind === 'running') {
        for (const member of retries) this.scheduleRetry(entry, member, 1000);
      }
    }
  }

  async resume(conversationId: string, mode: ResumeMode = 'continue'): Promise<SwarmActionResult> {
    const entry = this.ensureSession(conversationId);
    if (!this.options.runtime.resolveParentIdentity(conversationId)) return failure(COLD_PARENT);
    if (entry.stopping || !this.options.runtime.isSwarmAllowedForConversation(conversationId))
      return failure('Swarm is unavailable in this session.');
    if (entry.state.swarm?.phase.kind !== 'paused') {
      return { ok: false, error: 'Swarm is not paused.' };
    }
    const decision = resumeSwarm(entry.state, mode, this.ctx());
    return this.commit(entry, decision).then(() => ({ ok: true }), failure);
  }

  async directMessage(
    conversationId: string,
    memberRaw: string,
    text: string,
    swarmId: string
  ): Promise<SwarmActionResult> {
    const parsed = parseMemberName(memberRaw);
    if (!parsed.ok) return { ok: false, error: `Invalid worker name "${memberRaw}".` };
    if (!text.trim()) return { ok: false, error: 'Message text is empty.' };
    const entry = this.ensureSession(conversationId);
    if (entry.state.swarm?.id !== swarmId)
      return { ok: false, error: 'This worker belongs to a different swarm.' };
    const name = parsed.name;
    const member = entry.state.members.get(name);
    const parent = this.options.runtime.resolveParentIdentity(conversationId);
    if (!parent) return failure(COLD_PARENT);
    if (
      !member ||
      entry.stopping ||
      member.activity.kind === 'retired' ||
      entry.state.swarm.phase.kind !== 'running' ||
      !this.options.runtime.isSwarmAllowedForConversation(conversationId) ||
      entry.restoring.has(name)
    ) {
      return failure(`Cannot message @${name} right now.`);
    }
    const startTurn = member.activity.kind !== 'working';
    let child = entry.childByMember.get(name);
    if (!child && startTurn) {
      try {
        child = await this.ensureWorkerLive(entry, name);
      } catch (error) {
        return failure(error);
      }
    }
    const binding = child && this.bindingFor(child);
    if (
      !binding ||
      !child ||
      !this.canDispatch(entry, child) ||
      binding.direct ||
      entry.state.swarm?.id !== swarmId ||
      entry.state.members.get(name)?.activity !== member.activity ||
      (startTurn ? this.availableSlots(entry) < 1 : !binding.turnId)
    ) {
      return failure(`@${name} is not ready. Please try again.`);
    }
    const id = `swarm-direct-${this.randomUuid()}`;
    const target = child;
    // Host admission only means postMessage succeeded. Commit synchronously on the matching
    // user upsert, so a terminal event cannot claim work the worker never saw.
    return new Promise<SwarmActionResult>((resolve) => {
      const timeout = setTimeout(() => {
        if (!startTurn) this.options.runtime.withdrawSteer(target, id);
        else this.options.runtime.abortSession(target);
        binding.direct?.settle(
          false,
          'Message delivery could not be confirmed. Check the worker before retrying.'
        );
      }, 25_000);
      timeout.unref?.();
      const settle = (accepted: boolean, error?: string) => {
        if (binding.direct?.id !== id) return;
        clearTimeout(timeout);
        delete binding.direct;
        if (
          !accepted ||
          this.bindingFor(target) !== binding ||
          entry.state.swarm?.id !== swarmId ||
          entry.state.members.get(name)?.activity !== member.activity
        ) {
          resolve(failure(error ?? `@${name} did not accept the message.`));
          if (startTurn) this.rescheduleAfterRejection(entry, name, swarmId);
          return;
        }
        const result = directMessageKernel(
          entry.state,
          { member: name, text, startTurn },
          this.ctx()
        );
        if (!result.ok) return resolve(failure(STALE_WORKER));
        if (startTurn) binding.turnId = id;
        resolve(this.commit(entry, result, { runWake: false }).then(() => ({ ok: true }), failure));
      };
      binding.direct = { id, startTurn, settle };
      try {
        const sent = startTurn
          ? this.options.runtime.promptWorker(target, formatWorkerDelivery([], [text]), id)
          : this.options.runtime.steerWorker(target, text, id);
        if (!sent.ok) settle(false, sent.error);
      } catch (error) {
        settle(false, failure(error).error);
      }
    });
  }

  private rescheduleAfterRejection(entry: SessionSwarm, name: MemberName, swarmId: string): void {
    // Defer until any concurrent child-ended/retirement has removed the old binding.
    queueMicrotask(() => {
      if (
        entry.stopping ||
        this.sessions.get(entry.conversationId) !== entry ||
        entry.state.swarm?.id !== swarmId ||
        entry.state.swarm.phase.kind !== 'running'
      )
        return;
      const pending = [...entry.state.members.values()].filter(
        (member) =>
          member.activity.kind === 'queued' ||
          (member.name === name && needsTurn(entry.state, name))
      );
      if (pending.length)
        void this.executeWakes(
          entry,
          pending.map((m) => m.name)
        ).catch(() => {});
    });
  }

  async undoLanding(
    conversationId: string,
    landingId: string,
    force = false
  ): Promise<SwarmActionResult> {
    const entry = this.ensureSession(conversationId);
    if (!this.options.runtime.resolveParentIdentity(conversationId)) return failure(COLD_PARENT);
    if (entry.state.swarm?.phase.kind === 'ended') {
      return { ok: false, error: 'Ended swarm landings are read-only.' };
    }
    const landing = entry.state.landings.get(landingId);
    if (landing?.kind !== 'landed' || landing.status !== 'applied') {
      return { ok: false, error: 'Landing cannot be undone.' };
    }
    const member = entry.state.members.get(landing.member);
    if (member?.workingCopy?.kind !== 'copy') {
      return { ok: false, error: 'Working copy is unavailable.' };
    }
    const undone = await this.options.workingCopy.undo(member.workingCopy.id, landingId, { force });
    if (undone.status === 'unavailable') return { ok: false, error: 'Undo snapshot unavailable.' };
    if (undone.status === 'changed') {
      return {
        ok: false,
        error: `Files changed since landing: ${undone.files.join(', ')}. Retry with force to overwrite.`,
      };
    }
    const measured = await this.options.workingCopy
      .measure(member.workingCopy.id)
      .catch(() => undefined);
    const decision = recordLandingUndone(entry.state, landingId, this.ctx(), measured);
    await this.commit(entry, decision, { runWake: false });
    return { ok: true };
  }

  async restoreDiscard(conversationId: string, landingId: string): Promise<SwarmActionResult> {
    const entry = this.ensureSession(conversationId);
    if (!this.options.runtime.resolveParentIdentity(conversationId)) return failure(COLD_PARENT);
    if (!entry.state.swarm || entry.state.swarm.phase.kind === 'ended') {
      return { ok: false, error: 'Cannot restore discarded changes after swarm ended.' };
    }
    const landing = entry.state.landings.get(landingId);
    if (landing?.kind !== 'discarded' || landing.status !== 'discarded') {
      return { ok: false, error: 'Discard snapshot not found or already restored.' };
    }
    await this.options.workingCopy.restore(landing.snapshotRef);
    const decision = recordDiscardRestored(entry.state, landingId, this.ctx());
    await this.commit(entry, decision, { runWake: false });
    return { ok: true };
  }

  async endByUser(conversationId: string, decision?: SwarmEndDecision): Promise<SwarmActionResult> {
    const entry = this.ensureSession(conversationId);
    if (!this.options.runtime.resolveParentIdentity(conversationId)) return failure(COLD_PARENT);
    const phase = entry.state.swarm?.phase.kind;
    if (!phase || phase === 'ended') return { ok: false, error: 'No active swarm.' };
    if (decision && phase !== 'ending')
      return { ok: false, error: 'Swarm is not awaiting an end decision.' };
    if (
      phase === 'ending' &&
      [...entry.state.members.values()].some(
        (m) =>
          (decision?.action !== 'resolve-one' || decision.worker.replace(/^@/, '') === m.name) &&
          (m.activity.kind === 'working' ||
            m.activity.kind === 'queued' ||
            m.activity.kind === 'waiting')
      )
    ) {
      return { ok: false, error: 'A worker is still resolving conflicts. Wait for it to finish.' };
    }
    if (!decision) {
      return this.stopDispatch(entry, async () => {
        const ended = endSwarm(entry.state, this.ctx());
        if (!ended.ok) return failure('No active swarm.');
        await this.commit(entry, ended, { runWake: false });
        return { ok: true };
      });
    }

    await this.refreshAllCopies(entry);

    if (decision.action === 'resolve-one') {
      const parsed = parseMemberName(decision.worker);
      if (!parsed.ok) return { ok: false, error: 'Invalid worker name.' };
      if (decision.keep) {
        const conflict = wholeFileConflict(entry.state, parsed.name);
        const { swarmId, seq, indices } = decision.keep;
        if (
          decision.choice !== 'land' ||
          swarmId !== entry.state.swarm?.id ||
          !conflict ||
          seq !== conflict.seq ||
          indices.some((i) => !conflict.files[i])
        ) {
          return { ok: false, error: 'This conflict has changed. Review the latest files.' };
        }
        return this.resolveEndingMember(
          entry,
          parsed.name,
          'land',
          indices.map((i) => conflict.files[i])
        );
      }
      return this.resolveEndingMember(entry, parsed.name, decision.choice);
    }

    const targets = membersAwaitingLanding(entry.state).map((m) => m.name);
    for (const memberName of targets) {
      const step = await this.resolveEndingMember(
        entry,
        memberName,
        decision.action === 'land-all' ? 'land' : 'discard'
      );
      if (!step.ok) return step;
    }
    const finish = endSwarm(entry.state, this.ctx());
    if (finish.ok) await this.commit(entry, finish, { runWake: false });
    return { ok: true };
  }

  async onConversationDeleted(conversationId: string): Promise<void> {
    const entry = this.sessions.get(conversationId);
    if (entry) {
      this.clearRetryTimers(entry);
      for (const child of entry.childByMember.values()) this.unbind(entry, child);
      this.observations.delete(conversationId);
      this.sessions.delete(conversationId);
    }
    await this.options.workingCopy.forgetByOwner(conversationId);
  }

  async checkStuckAll(): Promise<void> {
    for (const entry of this.sessions.values()) {
      if (entry.state.swarm?.phase.kind !== 'running') continue;
      const decision = checkStuck(entry.state, this.ctx());
      if (decision.events.length > 0 || decision.wake.length > 0) {
        await this.commit(entry, decision);
      }
    }
  }

  private async handleSpawn(
    entry: SessionSwarm,
    actor: Participant,
    request: Extract<SwarmToolRequest, { op: 'spawn' }>
  ): Promise<SwarmToolResponse> {
    if (
      entry.stopping ||
      !this.options.runtime.isSwarmAllowedForConversation(entry.conversationId)
    ) {
      return { ok: false, error: 'Swarm mode is disabled or unavailable for this session.' };
    }
    const cwd = this.options.runtime.resolveCoordinatorCwd(entry.conversationId);
    if (!cwd) return { ok: false, error: 'Conversation workspace is unavailable.' };

    if (
      request.workers.some(
        (w) => w.model !== undefined && (typeof w.model !== 'string' || !w.model.trim())
      )
    ) {
      return failure('An explicit worker model must be a non-empty string.');
    }

    const candidates = request.workers.map((w) => ({
      name: w.name,
      kind: w.kind,
      ...(w.paths ? { paths: w.paths } : {}),
    }));
    const checked = checkSpawn(entry.state, actor, candidates, this.ctx(), request.workspace);
    if (!checked.ok) return { ok: false, error: formatSpawnError(checked.error) };

    // Keep the current view, log and bindings intact until every child is ready.
    const previous = entry.state.swarm;
    const replacing = previous?.phase.kind === 'ended';
    const claims = replacing ? new WriteClaims() : entry.claims;
    const parent = this.options.runtime.resolveParentIdentity(entry.conversationId);
    if (!parent) return { ok: false, error: 'Coordinator is not available.' };

    const activeSwarmId =
      entry.state.swarm?.phase.kind === 'running'
        ? entry.state.swarm.id
        : swarmId(`swarm-${this.randomUuid()}`);

    // Reserve shared write claims atomically before opening anything.
    const claimedOwners: MemberName[] = [];
    if (checked.workspace === 'shared') {
      for (let i = 0; i < request.workers.length; i += 1) {
        const w = request.workers[i]!;
        const memberName = checked.names[i]!;
        if (w.kind !== 'general') continue;
        const result = claims.claim(memberName, w.paths ?? []);
        if (result.status !== 'claimed') {
          for (const rollback of claimedOwners) claims.release(rollback);
          return {
            ok: false,
            error:
              result.status === 'outside'
                ? `Path "${result.path}" for @${memberName} is outside workspace.`
                : `Path "${result.path}" for @${memberName} overlaps with @${result.heldBy.owner}'s claim "${result.heldBy.path}".`,
          };
        }
        claimedOwners.push(memberName);
      }
    }

    // Open working copies for general workers when workspace === 'copy'.
    const openedCopyIds: string[] = [];
    const spawnInputs: SpawnWorkerInput[] = [];
    const children = new Map<MemberName, Awaited<ReturnType<SwarmServiceRuntime['spawnWorker']>>>();
    const rollback = async (error: string): Promise<SwarmToolResponse> => {
      for (const { identity } of children.values())
        this.options.runtime.dismissWorker(identity.parent, identity);
      for (const owner of claimedOwners) claims.release(owner);
      for (const id of openedCopyIds) await this.options.workingCopy.forget(id).catch(() => {});
      return { ok: false, error };
    };
    try {
      for (let i = 0; i < request.workers.length; i += 1) {
        const w = request.workers[i]!;
        const memberName = checked.names[i]!;
        if (w.kind !== 'general') {
          spawnInputs.push({
            name: memberName,
            kind: w.kind,
            brief: w.brief,
            ...(w.title ? { title: w.title } : {}),
            ...(w.agentType ? { agentType: w.agentType } : {}),
            ...(w.todos ? { todos: w.todos } : {}),
          });
          continue;
        }
        let openedCopy: OpenedWorkingCopy;
        if (checked.workspace === 'shared') {
          openedCopy = {
            kind: 'claims',
            reason: 'shared-workspace',
            paths: claims.pathsOf(memberName),
          };
        } else {
          const copyId = `${activeSwarmId}-${memberName}`;
          const openRes = await this.options.workingCopy.open({
            id: copyId,
            dir: cwd,
            ownerId: entry.conversationId,
          });
          if (openRes.kind === 'copy') {
            openedCopyIds.push(copyId);
            const measured = await this.options.workingCopy.measure(copyId);
            openedCopy = {
              kind: 'copy',
              id: openRes.copy.id,
              copyKind: openRes.copy.kind,
              path: openRes.copy.path,
              cwd: openRes.copy.cwd,
              hash: measured.hash,
            };
          } else {
            openedCopy = { kind: 'claims', reason: openRes.reason, paths: [] };
          }
        }
        spawnInputs.push({
          name: memberName,
          kind: 'general',
          brief: w.brief,
          workingCopy: openedCopy,
          ...(w.title ? { title: w.title } : {}),
          ...(w.agentType ? { agentType: w.agentType } : {}),
          ...(w.todos ? { todos: w.todos } : {}),
        });
      }
    } catch (error) {
      return rollback(
        `Failed to prepare working copy: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const prepare = () =>
      spawnWorkers(
        replacing ? EMPTY_SWARM_STATE : entry.state,
        {
          requestedBy: actor,
          swarmId: activeSwarmId,
          ...(request.toolCallId ? { originToolCallId: request.toolCallId } : {}),
          workspace: checked.workspace,
          ...(request.goal ? { goal: request.goal } : {}),
          ...(request.tasks ? { tasks: request.tasks } : {}),
          workers: spawnInputs,
        },
        this.ctx()
      );
    const current = () =>
      entry.spawning === 'preparing' &&
      this.sessions.get(entry.conversationId) === entry &&
      this.options.runtime.resolveParentIdentity(entry.conversationId)?.generation ===
        parent.generation &&
      entry.state.swarm?.id === previous?.id &&
      entry.state.swarm?.phase.kind === previous?.phase.kind;
    if (!current()) return rollback('Swarm changed during preparation.');
    const initial = prepare();
    if (!initial.ok) return rollback(formatSpawnError(initial.error));
    const copyPaths = this.allActiveCopyPaths(initial.state);
    try {
      for (const [i, w] of request.workers.entries()) {
        const memberName = checked.names[i]!;
        const member = initial.state.members.get(memberName)!;
        const copy = member.workingCopy;
        const childRes = await this.options.runtime.spawnWorker({
          parentConversationId: entry.conversationId,
          swarmId: activeSwarmId,
          memberName,
          kind: member.kind,
          cwd: copy?.kind === 'copy' ? copy.cwd : cwd,
          ...(w.agentType ? { agentType: w.agentType } : {}),
          ...(w.model ? { model: w.model } : {}),
          ...(w.thinking ? { thinking: w.thinking } : {}),
          swarmChild: {
            swarmId: activeSwarmId,
            memberName,
            kind: member.kind,
            ...(copy?.kind === 'claims' ? { writeClaims: copy.paths } : {}),
            ...(member.kind === 'verifier' ? { allowedCopyPaths: copyPaths } : {}),
          },
        });
        children.set(memberName, childRes);
        if (!current() || childRes.identity.parent.generation !== parent.generation) {
          return rollback('Swarm changed during worker startup.');
        }
      }
    } catch (error) {
      return rollback(
        `Failed to start swarm workers: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    if (!this.options.runtime.isSwarmAllowedForConversation(entry.conversationId)) {
      return rollback('Swarm permissions changed during worker startup.');
    }
    // Earlier handshakes can go stale while awaiting the rest of the batch.
    for (const [name, child] of children) {
      if (!this.options.runtime.isWorkerReady(child.identity))
        return rollback(`@${name} exited during worker startup.`);
    }
    // Existing workers may have completed while we awaited child-ready. Rebase before publishing.
    const spawned = prepare();
    if (!spawned.ok) return rollback(formatSpawnError(spawned.error));
    let state = spawned.state;
    const events = [...spawned.events];
    for (const [memberName, childRes] of children) {
      const progress = recordMemberProgress(
        state,
        {
          member: memberName,
          session: { id: childRes.identity.sessionId, file: childRes.sessionFile ?? '' },
          model: childRes.model,
          modelSource: childRes.modelSource,
          modelPreset: childRes.modelPreset,
          thinking: childRes.thinking,
        },
        this.ctx()
      );
      state = progress.state;
      events.push(...progress.events);
    }
    const recorded = this.options.runtime.appendSwarmEvents(parent, events);
    if (!recorded.ok) return rollback(recorded.error ?? 'Could not record Swarm workers.');
    if (replacing) {
      entry.earlier.push(entry.state);
      entry.claims = claims;
      entry.lastBroadcastPostSeq = 0;
    }
    entry.parentGeneration = parent.generation;
    for (const [name, child] of children) this.bind(entry, name, child.identity);
    await this.commit(entry, { ...spawned, state, events: [] }, { runWake: false });
    // Update existing verifiers with any newly opened copy paths.
    this.syncVerifierPaths(entry);
    // Execute queued wakes from spawn.
    try {
      await this.executeWakes(entry, spawned.wake);
    } catch (error) {
      return failure(error);
    }

    const summaryLines = spawned.spawned.map(({ name, briefSeq }) => {
      const m = entry.state.members.get(name)!;
      const ws =
        m.workingCopy?.kind === 'copy'
          ? `${m.workingCopy.copyKind} (${m.workingCopy.cwd})`
          : m.workingCopy?.kind === 'claims'
            ? `claims (${m.workingCopy.reason})`
            : 'read-only';
      return `- @${name} [${m.kind}${m.agentType ? `/${m.agentType}` : ''}] status=${m.activity.kind} workspace=${ws} brief=#${briefSeq}`;
    });
    return {
      ok: true,
      text: `Spawned ${spawned.spawned.length} worker(s) in swarm ${activeSwarmId}:\n${summaryLines.join('\n')}`,
      details: { swarmId: activeSwarmId, spawned: spawned.spawned },
    };
  }

  private async handleTasks(
    entry: SessionSwarm,
    actor: Participant,
    request: Extract<SwarmToolRequest, { op: 'tasks' }>
  ): Promise<SwarmToolResponse> {
    if (actor !== 'coordinator')
      return { ok: false, error: 'Only coordinator can manage swarm tasks.' };
    const updated = updateSwarmTasks(entry.state, request.tasks, this.ctx());
    if (!updated.ok) return { ok: false, error: `Failed to update tasks: ${updated.error.kind}` };
    await this.commit(entry, updated, { runWake: false });
    return {
      ok: true,
      text: formatTasks(updated.tasks).join('\n') || '(no tasks)',
      details: { tasks: updated.tasks },
    };
  }

  private async handleLand(
    entry: SessionSwarm,
    actor: Participant,
    workerRaw: string,
    acceptCoordinator?: readonly string[]
  ): Promise<SwarmToolResponse> {
    const parsed = parseMemberName(workerRaw);
    if (!parsed.ok) return { ok: false, error: `Invalid worker name "${workerRaw}".` };
    const prep = prepareLanding(entry.state, { requestedBy: actor, member: parsed.name });
    if (!prep.ok) return { ok: false, error: `Cannot land @${parsed.name}: ${prep.error.kind}` };

    const landed = await this.options.workingCopy.land(
      prep.copyId,
      acceptCoordinator?.length ? { acceptCoordinator } : undefined
    );
    if (landed.status === 'retry') {
      return {
        ok: true,
        text: `Landing @${parsed.name} needs retry: coordinator files changed during sync (${landed.files.join(', ')}). Call swarm_land again.`,
        details: landed,
      };
    }
    if (landed.status === 'conflicted') {
      const files = landed.conflicts.map((c) => c.path);
      if (landed.conflicts.some((c) => c.kind === 'unsupported')) {
        return failure(
          `Cannot automatically merge symbolic links or submodules: ${files.join(', ')}. Both versions were preserved. Resolve these changes manually before retrying.`
        );
      }
      const wholeFiles = landed.conflicts.filter((c) => c.kind === 'whole-file').map((c) => c.path);
      const instructions = landed.conflicts
        .flatMap((c) => {
          if (c.kind === 'obstructed')
            return [
              `${c.path}: the coordinator has an existing local file or incompatible path. Rename or remove your new file in your copy only.`,
            ];
          if (c.kind !== 'whole-file') return [];
          const original = c.copyVersion
            ? `your original version is saved at ${JSON.stringify(c.copyVersion)}`
            : 'your version deleted this file';
          return [
            `${c.path}: ${original}. The copy now has the coordinator version. Restore your version or write the resolved contents in your copy. To keep the coordinator version, leave this path unchanged and report that choice explicitly.`,
          ];
        })
        .join('\n');
      const decision = recordLandingOutcome(
        entry.state,
        { member: parsed.name, outcome: { status: 'conflicted', files, instructions, wholeFiles } },
        this.ctx()
      );
      await this.commit(entry, decision);
      return {
        ok: true,
        text: `Syncing @${parsed.name} hit conflicts in: ${files.join(', ')}. ${decision.wake.includes(parsed.name) ? `@${parsed.name} has been asked to resolve them in the copy.` : 'The worker is retired; the restored copy needs manual resolution.'}${wholeFiles.length ? ` Whole-file conflicts: ${JSON.stringify(wholeFiles)}. To keep coordinator versions, confirm those files with accept_coordinator on swarm_land or in the end decision.` : ''}`,
        details: landed,
      };
    }

    const measured = await this.options.workingCopy.measure(prep.copyId);
    const decision = recordLandingOutcome(
      entry.state,
      {
        member: parsed.name,
        outcome: {
          status: 'landed',
          files: landed.files,
          landingId: landed.landingId,
          copyHash: measured.hash,
          sourceHash: landed.sourceHash,
        },
      },
      this.ctx()
    );
    await this.commit(entry, decision);
    const record = landed.landingId ? entry.state.landings.get(landed.landingId) : undefined;
    const verNote =
      record?.kind === 'landed'
        ? record.verified
          ? 'verified'
          : record.verdictOutdated
            ? 'verdict outdated'
            : 'unverified'
        : 'no changes';
    return {
      ok: true,
      text:
        landed.files.length === 0
          ? `@${parsed.name} had no changes to land.`
          : `Landed ${landed.files.length} file(s) from @${parsed.name} (${verNote}, id=${landed.landingId}): ${landed.files.join(', ')}`,
      details: landed,
    };
  }

  private async handleRemove(
    entry: SessionSwarm,
    actor: Participant,
    workerRaw: string,
    changes?: 'land' | 'discard'
  ): Promise<SwarmToolResponse> {
    const parsed = parseMemberName(workerRaw);
    if (!parsed.ok) return { ok: false, error: `Invalid worker name "${workerRaw}".` };
    await this.refreshCopy(entry, parsed.name);
    const plan = prepareRemoval(
      entry.state,
      { requestedBy: actor, member: parsed.name, ...(changes ? { changes } : {}) },
      this.ctx()
    );
    if (!plan.ok) {
      return { ok: false, error: `Cannot remove @${parsed.name}: ${plan.error.kind}` };
    }
    await this.commit(entry, plan);

    const member = entry.state.members.get(parsed.name)!;
    let disposition:
      | { readonly kind: 'clean' }
      | { readonly kind: 'discarded'; readonly landingId: string; readonly snapshotRef: string } = {
      kind: 'clean',
    };
    if (plan.copyAction === 'land') {
      const landRes = await this.handleLand(entry, actor, parsed.name);
      if (!landRes.ok) return landRes;
      if (
        landRes.details &&
        typeof landRes.details === 'object' &&
        'status' in landRes.details &&
        landRes.details.status !== 'landed'
      ) {
        return landRes;
      }
    } else if (plan.copyAction === 'discard' && member.workingCopy?.kind === 'copy') {
      await this.options.workingCopy.discard(member.workingCopy.id);
      disposition = {
        kind: 'discarded',
        landingId: `disc-${this.randomUuid()}`,
        snapshotRef: member.workingCopy.id,
      };
    }

    const retired = retireWorker(entry.state, { member: parsed.name, disposition }, this.ctx());
    if (!retired.ok) {
      return { ok: false, error: `Failed to retire @${parsed.name}: ${retired.error.kind}` };
    }
    await this.commit(entry, retired);
    return {
      ok: true,
      text: retired.swarmEnded
        ? `@${parsed.name} retired. All workers are retired and the swarm has ended.`
        : `@${parsed.name} retired.`,
      details: { swarmEnded: retired.swarmEnded },
    };
  }

  private async handleEndTool(
    entry: SessionSwarm,
    actor: Participant,
    summary: string,
    unfinished?: readonly number[]
  ): Promise<SwarmToolResponse> {
    if (actor !== 'coordinator') return { ok: false, error: 'Only coordinator can end the swarm.' };
    return this.stopDispatch<SwarmToolResponse>(entry, async () => {
      const settled = settleTasksAtEnd(entry.state, unfinished ?? [], this.ctx());
      if (settled.events.length > 0) await this.commit(entry, settled, { runWake: false });
      const ended = endSwarm(entry.state, this.ctx());
      if (!ended.ok) return { ok: false, error: 'No active swarm.' };
      await this.commit(entry, ended, { runWake: false });
      if (ended.outcome === 'needs-user-choice') {
        return {
          ok: true,
          text: `Swarm is ending. Waiting for the user to land or discard unlanded changes from: ${ended.unlanded.map((n) => `@${n}`).join(', ')}.\n\nSummary:\n${summary}`,
          details: { outcome: 'needs-user-choice', unlanded: ended.unlanded },
        };
      }
      return {
        ok: true,
        text: `Swarm ended. All workers retired.\n\nSummary:\n${summary}`,
        details: { outcome: 'ended' },
      };
    });
  }

  private async handleBoardPost(
    entry: SessionSwarm,
    actor: Participant,
    request: Extract<SwarmToolRequest, { op: 'board_post' }>
  ): Promise<SwarmToolResponse> {
    if (request.verdict) {
      if (actor === 'coordinator' || entry.state.members.get(actor)?.kind !== 'verifier')
        return { ok: false, error: 'Only a verifier may report a verdict.' };
      const target = parseMemberName(request.verdict.worker);
      const copy = target.ok ? entry.state.members.get(target.name)?.workingCopy : undefined;
      if (!target.ok || copy?.kind !== 'copy')
        return { ok: false, error: 'Verdict target needs a working copy.' };
      const content = await this.options.workingCopy.measure(copy.id);
      if (entry.state.members.get(target.name)?.workingCopy !== copy)
        return { ok: false, error: 'Copy changed during verification.' };
      const refreshed = recordCopyContent(
        entry.state,
        { member: target.name, content },
        this.ctx()
      );
      if (refreshed.events.length) await this.commit(entry, refreshed, { runWake: false });
    }
    const res = routePost(
      entry.state,
      {
        author: actor,
        to: request.to,
        intent: request.intent,
        text: request.text,
        verdict: request.verdict,
      },
      this.ctx()
    );
    if (!res.ok) return { ok: false, error: `Board post failed: ${res.error.kind}` };
    await this.commit(entry, res);
    const summary = res.deliveries.map((d) => `@${d.recipient} (${d.intent})`).join(', ');
    return {
      ok: true,
      text: `Posted #${res.post.seq} to ${summary}.`,
      details: { seq: res.post.seq, deliveries: res.deliveries },
    };
  }

  private handleBoardRead(
    entry: SessionSwarm,
    request: Extract<SwarmToolRequest, { op: 'board_read' }>
  ): SwarmToolResponse {
    const page = queryBoard(entry.state, request);
    const formatted = page.posts
      .map((post) => {
        const snap = projectSwarmPost(post);
        if (snap.kind === 'message') {
          return `#${snap.seq} [${snap.intent}] @${snap.from} -> ${snap.to.map((t) => `@${t}`).join(', ')}\n${snap.text}`;
        }
        if (snap.kind === 'user-directive') {
          return `#${snap.seq} [user-directive] -> @${snap.member}: ${snap.excerpt}`;
        }
        return `#${snap.seq} [system] ${JSON.stringify(snap.notice)}`;
      })
      .join('\n\n---\n\n');
    return {
      ok: true,
      text: formatted || '(no matching posts)',
      details: { count: page.posts.length, hasMore: page.hasMore },
    };
  }

  private async handleClaim(
    entry: SessionSwarm,
    actor: Participant,
    paths: readonly string[],
    release: boolean
  ): Promise<SwarmToolResponse> {
    if (actor === 'coordinator')
      return { ok: false, error: 'Coordinator cannot claim write paths.' };
    const member = entry.state.members.get(actor);
    if (member?.kind !== 'general' || member.workingCopy.kind !== 'claims') {
      return { ok: false, error: 'swarm_claim is only available in shared/write-claims mode.' };
    }
    if (release) {
      entry.claims.release(actor, paths);
    } else {
      const res = entry.claims.claim(actor, paths);
      if (res.status === 'outside') {
        return { ok: false, error: `Path "${res.path}" is outside workspace.` };
      }
      if (res.status === 'taken') {
        return {
          ok: false,
          error: `Path "${res.path}" overlaps with @${res.heldBy.owner}'s claim "${res.heldBy.path}".`,
        };
      }
    }
    const nextPaths = entry.claims.pathsOf(actor);
    const decision = recordMemberProgress(
      entry.state,
      { member: actor, claimedPaths: nextPaths },
      this.ctx()
    );
    await this.commit(entry, decision, { runWake: false });
    const child = entry.childByMember.get(actor);
    if (child) this.options.runtime.syncSwarmGates(child, { writeClaims: nextPaths });
    return {
      ok: true,
      text: `Active write claims for @${actor}: ${nextPaths.length ? nextPaths.join(', ') : '(none)'}`,
      details: { paths: nextPaths },
    };
  }

  private async resolveEndingMember(
    entry: SessionSwarm,
    memberName: MemberName,
    choice: 'land' | 'discard',
    acceptCoordinator?: readonly string[]
  ): Promise<SwarmActionResult> {
    const member = entry.state.members.get(memberName);
    if (
      member?.workingCopy?.kind !== 'copy' ||
      !membersAwaitingLanding(entry.state).includes(member)
    )
      return { ok: false, error: 'Worker has no pending changes.' };
    if (choice === 'land') {
      const landRes = await this.handleLand(entry, 'coordinator', memberName, acceptCoordinator);
      if (!landRes.ok) return { ok: false, error: landRes.error };
      if (
        landRes.details &&
        typeof landRes.details === 'object' &&
        'status' in landRes.details &&
        landRes.details.status !== 'landed'
      ) {
        return { ok: false, error: landRes.text };
      }
      const retired = retireWorker(
        entry.state,
        { member: memberName, disposition: { kind: 'clean' } },
        this.ctx()
      );
      if (!retired.ok)
        return { ok: false, error: `Cannot retire @${memberName}: ${retired.error.kind}` };
      await this.commit(entry, retired, { runWake: false });
      return { ok: true };
    }
    await this.options.workingCopy.discard(member.workingCopy.id);
    const retired = retireWorker(
      entry.state,
      {
        member: memberName,
        disposition: {
          kind: 'discarded',
          landingId: `disc-${this.randomUuid()}`,
          snapshotRef: member.workingCopy.id,
        },
      },
      this.ctx()
    );
    if (!retired.ok) return { ok: false, error: `Discard failed: ${retired.error.kind}` };
    await this.commit(entry, retired, { runWake: false });
    return { ok: true };
  }

  private async commit(
    entry: SessionSwarm,
    decision: SwarmDecision,
    options: { readonly runWake?: boolean } = {}
  ): Promise<void> {
    if (this.sessions.get(entry.conversationId) !== entry) throw new Error(STALE_WORKER);
    const parent = this.options.runtime.resolveParentIdentity(entry.conversationId);
    if (decision.events.length > 0) {
      if (!parent) throw new Error(COLD_PARENT);
      const sent = this.options.runtime.appendSwarmEvents(parent, decision.events);
      if (!sent.ok) throw new Error(sent.error ?? 'Cannot record Swarm events.');
    }
    const previous = entry.state.swarm;
    entry.state = decision.state;
    if (previous?.phase !== entry.state.swarm?.phase) {
      this.clearRetryTimers(entry);
      entry.restoring.clear();
      for (const child of entry.childByMember.values()) {
        const direct = this.bindingFor(child)?.direct;
        if (direct?.startTurn) this.options.runtime.abortSession(child);
        direct?.settle(false);
      }
    }
    for (const target of decision.interrupt) {
      if (target === 'coordinator') {
        if (parent) this.options.runtime.abortSession(parent);
      } else {
        const child = entry.childByMember.get(target);
        if (child) {
          const binding = this.bindingFor(child);
          if (binding) {
            binding.direct?.settle(false);
            delete binding.turnId;
          }
          this.options.runtime.abortSession(child);
        }
      }
    }
    for (const event of decision.events) {
      if (event.type === 'swarm_member_v1' && event.member.activity.kind === 'retired')
        this.dismissRetiredChild(entry, event.member.name);
    }
    this.syncGates(entry, false);
    this.emitDeltaPosts(entry);
    this.emitView(entry);
    if (options.runWake !== false && decision.wake.length > 0) {
      await this.executeWakes(entry, decision.wake);
    }
  }

  private async executeWakes(
    entry: SessionSwarm,
    participants: readonly Participant[]
  ): Promise<void> {
    const parent = this.options.runtime.resolveParentIdentity(entry.conversationId);
    const phase = entry.state.swarm?.phase;
    const current = () =>
      parent &&
      !entry.stopping &&
      this.sessions.get(entry.conversationId) === entry &&
      this.options.runtime.resolveParentIdentity(entry.conversationId)?.generation ===
        parent.generation &&
      entry.state.swarm?.phase === phase;
    for (const participant of participants) {
      if (!parent || !current()) throw new Error(STALE_WORKER);
      if (participant !== 'coordinator') {
        const existing = entry.childByMember.get(participant);
        if (existing && this.bindingFor(existing)?.direct) continue;
      }
      let started = this.planTurn(entry, participant);
      try {
        if (started.turn.kind === 'started' && participant !== 'coordinator') {
          const child = await this.ensureWorkerLive(entry, participant);
          if (!current() || !this.canDispatch(entry, child)) throw new Error(STALE_WORKER);
          if (this.bindingFor(child)?.direct) continue;
          // Other workers can finish, enqueue posts or take the last slot during the handshake.
          started = this.planTurn(entry, participant);
          if (started.turn.kind === 'started') {
            const delivery = formatWorkerDelivery(started.turn.posts, started.turn.directives);
            this.promptWorker(
              child,
              delivery ||
                (started.turn.resumesUnfinishedTurn
                  ? 'Continue your previous unfinished work.'
                  : 'Proceed with your assigned work.')
            );
          }
        } else if (started.turn.kind === 'started') {
          const text = formatCoordinatorDelivery(started.state, started.turn.posts, {
            now: this.now(),
          });
          const sent = this.options.runtime.promptCoordinator(parent, text);
          if (!sent.ok) throw new Error(sent.error ?? 'Could not wake the coordinator.');
        }
        if (started.events.length) await this.commit(entry, started, { runWake: false });
      } catch (error) {
        // No turn was consumed on a failed handshake. Leave pending work resumable.
        if (
          current() &&
          phase?.kind === 'running' &&
          (participant === 'coordinator' ||
            entry.state.members.get(participant)?.activity.kind !== 'retired')
        ) {
          await this.commit(entry, pauseSwarm(entry.state, 'user-stop', this.ctx()), {
            runWake: false,
          });
        }
        throw error;
      }
    }
  }

  private availableSlots(entry: SessionSwarm): number {
    let slots = this.ctx().limits.maxActiveWorkers - workingWorkerCount(entry.state);
    for (const child of entry.childByMember.values()) {
      if (this.bindingFor(child)?.direct?.startTurn) slots--;
    }
    return slots;
  }

  private planTurn(entry: SessionSwarm, participant: Participant) {
    const ctx = this.ctx();
    const maxActiveWorkers = workingWorkerCount(entry.state) + this.availableSlots(entry);
    return beginTurn(entry.state, participant, {
      ...ctx,
      limits: { ...ctx.limits, maxActiveWorkers },
    });
  }

  private canDispatch(entry: SessionSwarm, child: ChildSessionIdentity): boolean {
    return (
      !entry.stopping &&
      this.sessions.get(entry.conversationId) === entry &&
      child.parent.sessionId === entry.conversationId &&
      this.options.runtime.resolveParentIdentity(entry.conversationId)?.generation ===
        child.parent.generation &&
      this.options.runtime.isSwarmAllowedForConversation(entry.conversationId) &&
      this.options.runtime.isWorkerReady(child)
    );
  }

  private promptWorker(child: ChildSessionIdentity, text: string): void {
    const binding = this.bindingFor(child);
    if (!binding) throw new Error(STALE_WORKER);
    const id = `swarm-${this.randomUuid()}`;
    const result = this.options.runtime.promptWorker(child, text, id);
    if (!result.ok) throw new Error(result.error ?? 'Worker rejected the prompt.');
    binding.turnId = id;
  }

  private async ensureWorkerLive(
    entry: SessionSwarm,
    memberName: MemberName
  ): Promise<ChildSessionIdentity> {
    if (entry.stopping) throw new Error(STALE_WORKER);
    const existing = entry.childByMember.get(memberName);
    if (existing && this.canDispatch(entry, existing)) return existing;
    const pending = entry.restoring.get(memberName);
    if (pending) return pending;
    if (!this.options.runtime.isSwarmAllowedForConversation(entry.conversationId))
      throw new Error(STALE_WORKER);
    if (existing) {
      this.unbind(entry, existing);
      this.options.runtime.dismissWorker(existing.parent, existing);
    }
    const restoring = this.restoreWorker(entry, memberName);
    entry.restoring.set(memberName, restoring);
    try {
      return await restoring;
    } finally {
      if (entry.restoring.get(memberName) === restoring) entry.restoring.delete(memberName);
    }
  }

  private async restoreWorker(
    entry: SessionSwarm,
    memberName: MemberName
  ): Promise<ChildSessionIdentity> {
    const member = entry.state.members.get(memberName);
    const swarm = entry.state.swarm;
    const parent = this.options.runtime.resolveParentIdentity(entry.conversationId);
    if (!member || !swarm || member.activity.kind === 'retired' || !parent)
      throw new Error(STALE_WORKER);
    const coordCwd = this.options.runtime.resolveCoordinatorCwd(entry.conversationId);
    if (!coordCwd) throw new Error('Conversation workspace is unavailable.');
    const cwd = member.workingCopy?.kind === 'copy' ? member.workingCopy.cwd : coordCwd;
    const spawned = await this.options.runtime.spawnWorker({
      parentConversationId: entry.conversationId,
      swarmId: swarm.id,
      memberName,
      kind: member.kind,
      cwd,
      ...(member.agentType ? { agentType: member.agentType } : {}),
      ...(member.model ? { preferredModel: member.model } : {}),
      ...(member.modelPreset ? { preferredModelPreset: member.modelPreset } : {}),
      ...(member.thinking ? { preferredThinking: member.thinking } : {}),
      ...(member.session?.file ? { resumeFile: member.session.file } : {}),
      swarmChild: {
        swarmId: swarm.id,
        memberName,
        kind: member.kind,
        ...(member.workingCopy?.kind === 'claims' ? { writeClaims: member.workingCopy.paths } : {}),
        ...(member.kind === 'verifier'
          ? { allowedCopyPaths: this.allActiveCopyPaths(entry.state) }
          : {}),
      },
    });
    const child = spawned.identity;
    try {
      if (
        entry.state.swarm?.id !== swarm.id ||
        entry.state.swarm.phase !== swarm.phase ||
        entry.state.members.get(memberName)?.activity !== member.activity ||
        child.parent.generation !== parent.generation ||
        !this.canDispatch(entry, child)
      ) {
        throw new Error(STALE_WORKER);
      }
      const session = {
        id: child.sessionId,
        file: spawned.sessionFile || member.session?.file || '',
      };
      this.bind(entry, memberName, child);
      await this.commit(
        entry,
        recordMemberProgress(
          entry.state,
          {
            member: memberName,
            session,
            model: spawned.model,
            modelSource: spawned.modelSource,
            modelPreset: spawned.modelPreset,
            thinking: spawned.thinking,
          },
          this.ctx()
        ),
        { runWake: false }
      );
      return child;
    } catch (error) {
      this.unbind(entry, child);
      this.options.runtime.dismissWorker(child.parent, child);
      throw error;
    }
  }

  private syncGates(entry: SessionSwarm, force: boolean): void {
    const readOnly = isCoordinatorReadOnly(entry.state);
    if (!force && readOnly === entry.lastCoordinatorReadOnly) return;
    entry.lastCoordinatorReadOnly = readOnly;
    const parent = this.options.runtime.resolveParentIdentity(entry.conversationId);
    if (parent) {
      this.options.runtime.syncSwarmGates(parent, { coordinatorReadOnly: readOnly });
    }
  }

  private allActiveCopyPaths(state: SwarmState): string[] {
    const paths: string[] = [];
    for (const member of state.members.values()) {
      if (member.activity.kind !== 'retired' && member.workingCopy?.kind === 'copy') {
        paths.push(member.workingCopy.path);
      }
    }
    return paths;
  }

  private syncVerifierPaths(entry: SessionSwarm): void {
    const paths = this.allActiveCopyPaths(entry.state);
    for (const member of entry.state.members.values()) {
      if (member.kind !== 'verifier' || member.activity.kind === 'retired') continue;
      const child = entry.childByMember.get(member.name);
      if (child) this.options.runtime.syncSwarmGates(child, { allowedCopyPaths: paths });
    }
  }

  private async refreshCopy(
    entry: SessionSwarm,
    memberName: MemberName,
    current?: () => boolean
  ): Promise<void> {
    const member = entry.state.members.get(memberName);
    if (member?.workingCopy?.kind !== 'copy' || member.activity.kind === 'retired') return;
    try {
      const content = await this.options.workingCopy.measure(member.workingCopy.id);
      if (
        (current && !current()) ||
        entry.state.members.get(memberName)?.workingCopy !== member.workingCopy
      )
        return;
      const decision = recordCopyContent(entry.state, { member: memberName, content }, this.ctx());
      if (decision.events.length > 0) await this.commit(entry, decision, { runWake: false });
    } catch {
      // Best-effort measure.
    }
  }

  private async refreshAllCopies(entry: SessionSwarm, current?: () => boolean): Promise<void> {
    for (const member of entry.state.members.values()) {
      if (current && !current()) return;
      await this.refreshCopy(entry, member.name, current);
    }
  }

  private dismissRetiredChild(entry: SessionSwarm, memberName: MemberName): void {
    entry.claims.release(memberName);
    const timer = entry.retryTimers.get(memberName);
    if (timer) clearTimeout(timer);
    entry.retryTimers.delete(memberName);
    const child = entry.childByMember.get(memberName);
    if (!child) return;
    this.unbind(entry, child);
    this.options.runtime.dismissWorker(child.parent, child);
  }

  private async failWorker(
    entry: SessionSwarm,
    member: MemberName,
    message: string
  ): Promise<void> {
    const failed = failTurn(entry.state, { member, message }, this.ctx());
    await this.commit(entry, failed);
    if (
      failed.retryAfterMs !== null &&
      entry.state.members.get(member)?.activity === failed.state.members.get(member)?.activity
    ) {
      this.scheduleRetry(entry, member, failed.retryAfterMs);
    }
  }

  private scheduleRetry(entry: SessionSwarm, memberName: MemberName, delayMs: number): void {
    const existing = entry.retryTimers.get(memberName);
    if (existing) clearTimeout(existing);
    const activity = entry.state.members.get(memberName)?.activity;
    const phase = entry.state.swarm?.phase;
    const parent = this.options.runtime.resolveParentIdentity(entry.conversationId);
    const current = () =>
      parent &&
      !entry.stopping &&
      this.sessions.get(entry.conversationId) === entry &&
      this.options.runtime.resolveParentIdentity(entry.conversationId)?.generation ===
        parent.generation &&
      entry.state.swarm?.phase === phase &&
      entry.state.members.get(memberName)?.activity === activity;
    const timer = setTimeout(async () => {
      if (entry.retryTimers.get(memberName) !== timer) return;
      entry.retryTimers.delete(memberName);
      if (!current() || phase?.kind !== 'running' || activity?.kind !== 'working') return;
      try {
        const child = await this.ensureWorkerLive(entry, memberName);
        if (!current()) return;
        if (!this.canDispatch(entry, child)) throw new Error(STALE_WORKER);
        this.promptWorker(child, 'Retry your previous interrupted request.');
      } catch (error) {
        if (current())
          await this.failWorker(entry, memberName, failure(error).error).catch(() => {});
      }
    }, delayMs);
    timer.unref?.();
    entry.retryTimers.set(memberName, timer);
  }

  private clearRetryTimers(entry: SessionSwarm): void {
    for (const timer of entry.retryTimers.values()) clearTimeout(timer);
    entry.retryTimers.clear();
  }

  private emitView(entry: SessionSwarm): void {
    entry.emitSeq += 1;
    this.options.runtime.emitRendererEvent({
      type: 'swarm-view',
      conversationId: entry.conversationId,
      seq: entry.emitSeq,
      view: projectSwarmView(entry.state, entry.earlier, { now: this.now() }),
    });
  }

  private emitDeltaPosts(entry: SessionSwarm): void {
    const swarm = entry.state.swarm;
    if (!swarm) return;
    const fresh: SwarmPostSnapshot[] = [];
    for (const post of entry.state.posts) {
      if (post.seq > entry.lastBroadcastPostSeq) fresh.push(projectSwarmPost(post));
    }
    if (fresh.length === 0) return;
    entry.lastBroadcastPostSeq = fresh.at(-1)!.seq;
    entry.emitSeq += 1;
    this.options.runtime.emitRendererEvent({
      type: 'swarm-posts',
      conversationId: entry.conversationId,
      swarmId: swarm.id,
      seq: entry.emitSeq,
      posts: fresh,
    });
  }

  private stateBySwarmId(entry: SessionSwarm, targetId?: string): SwarmState | undefined {
    if (!targetId || entry.state.swarm?.id === targetId) return entry.state;
    return entry.earlier.find((item) => item.swarm?.id === targetId);
  }
}

function formatSpawnError(error: { readonly kind: string; [key: string]: unknown }): string {
  switch (error.kind) {
    case 'not-coordinator':
      return 'Only the coordinator can spawn workers.';
    case 'duplicate-name':
      return `Worker name "@${String(error.name)}" is already used in this swarm.`;
    case 'invalid-name':
      return `Invalid worker name "${String(error.name)}" (${String(error.reason)}).`;
    case 'total-limit':
      return `Swarm worker limit reached (${String(error.spawned)}/${String(error.limit)}). Reuse an existing standby worker or end the swarm.`;
    case 'workspace-fixed':
      return `Workspace mode is fixed to "${String(error.workspace)}" for this swarm. End the swarm to switch.`;
    case 'paths-required':
      return `General worker "@${String(error.name)}" requires non-empty paths in shared workspace mode.`;
    case 'paths-not-applicable':
      return `Worker "@${String(error.name)}" does not take paths in this workspace mode.`;
    default:
      return `Cannot spawn workers: ${error.kind}`;
  }
}

function extractAssistantText(message: ProjectedMessage): string | undefined {
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return undefined;
  const parts: string[] = [];
  for (const part of message.content) {
    if (part && part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.length > 0 ? parts.join('') : undefined;
}

function sumTokenUsage(byMessage: ReadonlyMap<number, TokenUsage>): SwarmUsage | undefined {
  if (byMessage.size === 0) return undefined;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  for (const u of byMessage.values()) {
    input += u.input ?? 0;
    output += u.output ?? 0;
    cacheRead += u.cacheRead ?? 0;
    cacheWrite += u.cacheWrite ?? 0;
  }
  return { input, output, cacheRead, cacheWrite, costTotal: 0 };
}
