import type { DeliveryIntent } from './deliveryIntent';
import type {
  Landing,
  MemberTodo,
  PauseReason,
  Post,
  SwarmModelSource,
  SwarmPhase,
  SwarmState,
  SwarmTask,
  SwarmWorkspace,
  SystemNotice,
  WorkerKind,
} from './model';
import {
  awaitsLanding,
  isVerdictOutdated,
  isVerified,
  mayExcludeExternalCost,
  membersAwaitingLanding,
  swarmUsage,
  unlandedFileCount,
  wholeFileConflict,
} from './queries';
import { userVisibleState, type VisibleState } from './readModels';

export interface SwarmCalloutView {
  readonly from: string;
  readonly to: string;
  readonly intent: DeliveryIntent;
  readonly seq: number;
}

export interface SwarmWorkerSnapshot {
  readonly id: string;
  readonly name: string;
  readonly kind: WorkerKind;
  readonly agentType: string | null;
  readonly title: string | null;
  readonly brief: string | null;
  readonly model: string | null;
  readonly modelSource?: SwarmModelSource;
  readonly dispatchIndex: number;
  readonly colorIndex: number;
  readonly hiveSlot: number;
  readonly state: VisibleState;
  readonly retired: boolean;
  readonly hasSession: boolean;
  readonly childConversationId: string | null;
  readonly unlandedFiles: number;
  readonly awaitsLanding: boolean;
  readonly wholeFileConflict?: { readonly seq: number; readonly files: readonly string[] };
  readonly verified: boolean;
  readonly verdictOutdated: boolean;
  readonly sharedPaths: readonly string[] | null;
  readonly todo: { readonly done: number; readonly total: number } | null;
  readonly todos: readonly MemberTodo[];
  readonly costUsd: number;
}

export interface SwarmLandingSnapshot {
  readonly id: string;
  readonly kind: 'landed' | 'discarded';
  readonly member: string;
  readonly memberColorIndex: number;
  readonly at: number;
  readonly files: readonly string[];
  readonly verified: boolean;
  readonly verdictOutdated: boolean;
  readonly status: 'applied' | 'undone' | 'discarded' | 'restored';
}

export interface SwarmEarlierSummary {
  readonly swarmId: string;
  readonly goal: string | null;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly workerCount: number;
}

export type SwarmPostSnapshot =
  | {
      readonly kind: 'message';
      readonly seq: number;
      readonly at: number;
      readonly from: string;
      readonly to: readonly string[];
      readonly intent: 'question' | 'inform' | 'reply' | 'failed';
      readonly text: string;
    }
  | {
      readonly kind: 'system';
      readonly seq: number;
      readonly at: number;
      readonly notice: SystemNotice;
    }
  | {
      readonly kind: 'user-directive';
      readonly seq: number;
      readonly at: number;
      readonly member: string;
      readonly excerpt: string;
    };

/** JSON 可序列化的蜂群完整视图快照（Worker / Main 冷读 / Renderer 共用单一契约）。 */
export interface SwarmViewSnapshot {
  readonly swarmId: string;
  readonly phase: SwarmPhase['kind'];
  readonly pauseReason: PauseReason | null;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly workspace: SwarmWorkspace;
  readonly originToolCallId: string | null;
  readonly goal: string | null;
  readonly tasks: readonly SwarmTask[];
  readonly coordinatorState: 'working' | 'idle';
  readonly workers: readonly SwarmWorkerSnapshot[];
  readonly landings: readonly SwarmLandingSnapshot[];
  readonly callouts: readonly SwarmCalloutView[];
  readonly unlandedFileCount: number;
  readonly unlandedMembers: readonly string[];
  readonly totalCostUsd: number;
  readonly mayExcludeExternalCost: boolean;
  readonly lastPostSeq: number;
  readonly earlierSwarms: readonly SwarmEarlierSummary[];
}

export function projectSwarmPost(post: Post): SwarmPostSnapshot {
  switch (post.source) {
    case 'model':
      return {
        kind: 'message',
        seq: post.seq,
        at: post.at,
        from: post.author,
        to: [...post.to],
        intent: post.intent,
        text: post.text,
      };
    case 'auto-reply':
      return {
        kind: 'message',
        seq: post.seq,
        at: post.at,
        from: post.author,
        to: [...post.to],
        intent: post.outcome === 'done' ? 'reply' : 'failed',
        text: post.text,
      };
    case 'system':
      return {
        kind: 'system',
        seq: post.seq,
        at: post.at,
        notice: post.notice,
      };
    case 'user-directive':
      return {
        kind: 'user-directive',
        seq: post.seq,
        at: post.at,
        member: post.member,
        excerpt: post.excerpt,
      };
  }
}

export function projectSwarmView(
  state: SwarmState,
  earlier: readonly SwarmState[] = [],
  options?: { readonly now?: number }
): SwarmViewSnapshot | null {
  const swarm = state.swarm;
  if (!swarm) return null;
  void options;

  // 每个工蜂的首条简报文本（coordinator → worker）
  const briefs = new Map<string, string>();
  for (const post of state.posts) {
    if (
      post.source === 'model' &&
      post.author === 'coordinator' &&
      post.to.length === 1 &&
      typeof post.to[0] === 'string' &&
      !briefs.has(post.to[0])
    ) {
      briefs.set(post.to[0], post.text);
    }
  }

  const colorByMember = new Map<string, number>();
  const workers: SwarmWorkerSnapshot[] = [];
  let idx = 0;
  for (const member of state.members.values()) {
    colorByMember.set(member.name, member.colorIndex);
    const pendingLanding = awaitsLanding(state, member);
    workers.push({
      id: member.name,
      name: member.name,
      kind: member.kind,
      agentType: member.agentType,
      title: member.title,
      brief: briefs.get(member.name) ?? null,
      model: member.model,
      ...(member.modelSource ? { modelSource: member.modelSource } : {}),
      dispatchIndex: idx,
      colorIndex: member.colorIndex,
      hiveSlot: member.hiveSlot,
      state: userVisibleState(member, swarm.phase),
      retired: member.activity.kind === 'retired',
      hasSession: member.session !== null,
      childConversationId: member.session?.id ?? null,
      unlandedFiles: pendingLanding ? unlandedFileCount(member) : 0,
      awaitsLanding: pendingLanding,
      ...(pendingLanding && swarm.phase.kind === 'ending'
        ? { wholeFileConflict: wholeFileConflict(state, member.name) }
        : {}),
      verified: isVerified(state, member),
      verdictOutdated: isVerdictOutdated(state, member),
      sharedPaths: member.workingCopy?.kind === 'claims' ? [...member.workingCopy.paths] : null,
      todo: member.todoProgress,
      todos: [...member.todos],
      costUsd: member.usage.costTotal,
    });
    idx += 1;
  }

  const landings: SwarmLandingSnapshot[] = [...state.landings.values()]
    .sort((a: Landing, b: Landing) => b.at - a.at)
    .map((landing) =>
      landing.kind === 'landed'
        ? {
            id: landing.id,
            kind: 'landed',
            member: landing.member,
            memberColorIndex: colorByMember.get(landing.member) ?? 0,
            at: landing.at,
            files: [...landing.files],
            verified: landing.verified,
            verdictOutdated: landing.verdictOutdated,
            status: landing.status,
          }
        : {
            id: landing.id,
            kind: 'discarded',
            member: landing.member,
            memberColorIndex: colorByMember.get(landing.member) ?? 0,
            at: landing.at,
            files: [],
            verified: false,
            verdictOutdated: false,
            status: landing.status,
          }
    );

  // 未投递的点名（用于蜂巢图闪框与流光连线）
  const callouts: SwarmCalloutView[] = [];
  if (swarm.phase.kind === 'running') {
    for (const delivery of state.deliveries.values()) {
      if (delivery.status !== 'pending') continue;
      const post = state.posts.find((p) => p.seq === delivery.seq);
      if (!post || (post.source !== 'model' && post.source !== 'auto-reply')) continue;
      callouts.push({
        from: post.author,
        to: delivery.recipient,
        intent: delivery.wakes ? 'question' : 'inform',
        seq: post.seq,
      });
    }
  }

  const awaiting = membersAwaitingLanding(state);
  const totalUnlandedFiles = awaiting.reduce((sum, m) => sum + unlandedFileCount(m), 0);

  const earlierSwarms: SwarmEarlierSummary[] = earlier
    .filter((item): item is SwarmState & { swarm: NonNullable<SwarmState['swarm']> } =>
      Boolean(item.swarm)
    )
    .map((item) => ({
      swarmId: item.swarm.id,
      goal: item.swarm.goal,
      startedAt: item.swarm.startedAt,
      endedAt: item.swarm.phase.kind === 'ended' ? item.swarm.phase.at : null,
      workerCount: item.members.size,
    }));

  return {
    swarmId: swarm.id,
    phase: swarm.phase.kind,
    pauseReason: swarm.phase.kind === 'paused' ? swarm.phase.reason : null,
    paused: swarm.phase.kind === 'paused',
    ended: swarm.phase.kind === 'ended',
    startedAt: swarm.startedAt,
    endedAt: swarm.phase.kind === 'ended' ? swarm.phase.at : null,
    workspace: swarm.workspace,
    originToolCallId: swarm.originToolCallId,
    goal: swarm.goal,
    tasks: [...swarm.tasks],
    coordinatorState: swarm.coordinator.kind,
    workers,
    landings,
    callouts,
    unlandedFileCount: totalUnlandedFiles,
    unlandedMembers: awaiting.map((m) => m.name),
    totalCostUsd: swarmUsage(state).costTotal,
    mayExcludeExternalCost: mayExcludeExternalCost(state),
    lastPostSeq: state.posts.at(-1)?.seq ?? 0,
    earlierSwarms,
  };
}
