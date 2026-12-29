import type { CopyContent, Member, PauseReason, SwarmContext, SwarmState } from './model';
import { withCopy } from './model';
import type { MemberName, Participant } from './names';
import {
  awaitsLanding,
  hasUnlandedChanges,
  isOpenWork,
  isVerdictOutdated,
  isVerified,
  liveMembers,
  membersAwaitingLanding,
  needsTurn,
} from './queries';
import { type SwarmDecision, type SwarmResult, SwarmTx } from './transaction';
import { replyToAskers, wakeQueued } from './turns';

/** 只要存在未退役工蜂（或待落地恢复副本），协调者即处于只读态。 */
export function isCoordinatorReadOnly(state: SwarmState): boolean {
  return liveMembers(state).length > 0 || membersAwaitingLanding(state).length > 0;
}

export function pauseSwarm(
  state: SwarmState,
  reason: PauseReason,
  ctx: SwarmContext
): SwarmDecision {
  const tx = new SwarmTx(state, ctx);
  pauseInto(tx, reason);
  return tx.decision();
}

export function pauseInto(tx: SwarmTx, reason: PauseReason): void {
  if (tx.state.swarm?.phase.kind !== 'running') return;
  tx.updateSwarm({ phase: { kind: 'paused', reason, at: tx.ctx.now } });
  standDown(tx);
}

function standDown(tx: SwarmTx, coordinator: 'interrupt' | 'leave-running' = 'interrupt'): void {
  if (coordinator === 'interrupt' && tx.swarm.coordinator.kind === 'working') {
    tx.interrupt('coordinator');
    tx.updateSwarm({ coordinator: { kind: 'idle' } });
  }
  for (const member of liveMembers(tx.state)) {
    const kind = member.activity.kind;
    if (kind === 'idle' || kind === 'blocked') continue;
    const cutShort = kind === 'working' || kind === 'waiting';
    if (cutShort) tx.interrupt(member.name);
    tx.updateMember(member.name, (m) => ({
      ...m,
      activity: { kind: 'idle' },
      unfinishedTurn: m.unfinishedTurn || cutShort,
    }));
  }
}

export function recoverAfterRestart(state: SwarmState, ctx: SwarmContext): SwarmDecision {
  const tx = new SwarmTx(state, ctx);
  const phase = state.swarm?.phase.kind;
  if (phase === undefined || phase === 'ended') return tx.decision();
  if (phase === 'running') {
    tx.updateSwarm({ phase: { kind: 'paused', reason: 'app-restart', at: ctx.now } });
  }
  standDown(tx);
  return { ...tx.decision(), interrupt: [] };
}

export type ResumeMode = 'continue' | 'redirect';

export function resumeSwarm(state: SwarmState, mode: ResumeMode, ctx: SwarmContext): SwarmDecision {
  const tx = new SwarmTx(state, ctx);
  if (state.swarm?.phase.kind !== 'paused') return tx.decision();
  tx.updateSwarm({ phase: { kind: 'running' } });
  if (mode === 'redirect') {
    for (const delivery of state.deliveries.values()) {
      if (delivery.status === 'pending') tx.settleDelivery(delivery, 'void');
    }
    for (const work of state.works.values()) {
      if (isOpenWork(work)) tx.updateWork(work, { status: 'void' });
    }
    return tx.decision();
  }
  if (needsTurn(tx.state, 'coordinator')) tx.wake('coordinator');
  for (const member of liveMembers(tx.state)) {
    if (needsTurn(tx.state, member.name)) tx.wake(member.name);
  }
  return tx.decision();
}

export type LandingError =
  | { readonly kind: 'not-coordinator' }
  | { readonly kind: 'unknown-member'; readonly name: string }
  | { readonly kind: 'retired-member'; readonly name: string }
  | { readonly kind: 'no-working-copy'; readonly name: string }
  | { readonly kind: 'worker-busy'; readonly name: string };

export function prepareLanding(
  state: SwarmState,
  input: { readonly requestedBy: Participant; readonly member: MemberName }
):
  | { readonly ok: true; readonly copyId: string }
  | { readonly ok: false; readonly error: LandingError } {
  if (input.requestedBy !== 'coordinator') {
    return { ok: false, error: { kind: 'not-coordinator' } };
  }
  const member = state.members.get(input.member);
  if (!member) return { ok: false, error: { kind: 'unknown-member', name: input.member } };
  if (member.activity.kind === 'retired' && !awaitsLanding(state, member)) {
    return { ok: false, error: { kind: 'retired-member', name: member.name } };
  }
  if (member.workingCopy?.kind !== 'copy') {
    return { ok: false, error: { kind: 'no-working-copy', name: member.name } };
  }
  if (
    member.activity.kind === 'working' ||
    member.activity.kind === 'queued' ||
    member.activity.kind === 'waiting'
  ) {
    return { ok: false, error: { kind: 'worker-busy', name: member.name } };
  }
  return { ok: true, copyId: member.workingCopy.id };
}

export type LandingOutcome =
  | {
      readonly status: 'landed';
      readonly files: readonly string[];
      readonly landingId: string | null;
      readonly copyHash: string;
      readonly sourceHash?: string;
    }
  | {
      readonly status: 'conflicted';
      readonly files: readonly string[];
      readonly instructions?: string;
      readonly wholeFiles?: readonly string[];
    }
  | { readonly status: 'retry'; readonly files: readonly string[] };

export function recordLandingOutcome(
  state: SwarmState,
  input: { readonly member: MemberName; readonly outcome: LandingOutcome },
  ctx: SwarmContext
): SwarmDecision {
  const tx = new SwarmTx(state, ctx);
  const member = state.members.get(input.member);
  const copy = member?.workingCopy;
  if (!member || copy?.kind !== 'copy') return tx.decision();
  const { outcome } = input;
  if (outcome.status === 'retry') return tx.decision();

  if (outcome.status === 'conflicted' && member.activity.kind === 'retired') {
    const notice = tx.post({
      source: 'system',
      to: ['coordinator'],
      notice: {
        kind: 'sync-conflict',
        member: member.name,
        files: outcome.files,
        wholeFiles: outcome.wholeFiles,
      },
    });
    tx.deliver(notice.seq, 'coordinator', false);
    return tx.decision();
  }

  if (outcome.status === 'conflicted') {
    if (state.swarm?.phase.kind === 'ending') {
      for (const work of state.works.values()) {
        if (work.assignee === member.name && isOpenWork(work))
          tx.updateWork(work, { status: 'void' });
      }
      for (const delivery of state.deliveries.values()) {
        if (delivery.recipient === member.name && delivery.status === 'pending')
          tx.settleDelivery(delivery, 'void');
      }
    }
    const notice = tx.post({
      source: 'system',
      to: [member.name],
      notice: {
        kind: 'sync-conflict',
        member: member.name,
        files: outcome.files,
        wholeFiles: outcome.wholeFiles,
        ...(outcome.instructions ? { instructions: outcome.instructions } : {}),
      },
    });
    tx.deliver(notice.seq, member.name, true);
    tx.addWork({ assignee: member.name, asker: 'coordinator', triggerSeq: notice.seq });
    tx.updateMember(member.name, (m) =>
      m.activity.kind === 'retired'
        ? m
        : {
            ...m,
            activity: { kind: 'blocked', reason: { kind: 'sync-conflict', files: outcome.files } },
          }
    );
    tx.wake(member.name);
    return tx.decision();
  }

  if (outcome.landingId !== null) {
    const passed = isVerified(state, member);
    const verified = passed && outcome.sourceHash === copy.version.hash;
    const verdictOutdated = (passed && !verified) || isVerdictOutdated(state, member);
    tx.putLanding({
      kind: 'landed',
      id: outcome.landingId,
      rev: 1,
      member: member.name,
      files: outcome.files,
      verified,
      verdictOutdated,
      at: ctx.now,
      status: 'applied',
    });
    const notice = tx.post({
      source: 'system',
      to: ['coordinator'],
      notice: {
        kind: 'landed',
        member: member.name,
        landingId: outcome.landingId,
        files: outcome.files,
        verified,
        verdictOutdated,
      },
    });
    tx.deliver(notice.seq, 'coordinator', false);
  }
  tx.updateMember(member.name, (m) =>
    withCopy(m, (current) => ({
      ...current,
      version: { ...current.version, hash: outcome.copyHash, files: 0 },
      cleanHash: outcome.copyHash,
    }))
  );
  return tx.decision();
}

export function recordLandingUndone(
  state: SwarmState,
  landingId: string,
  ctx: SwarmContext,
  copy?: CopyContent
): SwarmDecision {
  const tx = new SwarmTx(state, ctx);
  const landing = state.landings.get(landingId);
  if (landing?.kind !== 'landed' || landing.status !== 'applied') return tx.decision();
  tx.putLanding({ ...landing, status: 'undone', rev: landing.rev + 1 });
  if (state.members.has(landing.member)) {
    tx.updateMember(landing.member, (m) =>
      withCopy(m, (current) => ({
        ...current,
        version: {
          ...current.version,
          hash: copy?.hash ?? current.version.hash,
          files: copy?.files ?? Math.max(current.version.files, landing.files.length),
        },
        cleanHash: null,
      }))
    );
  }
  return tx.decision();
}

export function recordDiscardRestored(
  state: SwarmState,
  landingId: string,
  ctx: SwarmContext
): SwarmDecision {
  const tx = new SwarmTx(state, ctx);
  const landing = state.landings.get(landingId);
  if (landing?.kind !== 'discarded' || landing.status !== 'discarded') return tx.decision();
  tx.putLanding({ ...landing, status: 'restored', rev: landing.rev + 1 });
  const notice = tx.post({
    source: 'system',
    to: ['coordinator'],
    notice: { kind: 'restored', member: landing.member, landingId },
  });
  tx.deliver(notice.seq, 'coordinator', false);
  return tx.decision();
}

export type RemovalError =
  | { readonly kind: 'not-coordinator' }
  | { readonly kind: 'unknown-member'; readonly name: string }
  | { readonly kind: 'retired-member'; readonly name: string }
  | { readonly kind: 'changes-need-decision'; readonly name: string };

export type RemovalPlan = SwarmResult<
  { readonly copyAction: 'land' | 'discard' | 'none' },
  RemovalError
>;

export function prepareRemoval(
  state: SwarmState,
  input: {
    readonly requestedBy: Participant;
    readonly member: MemberName;
    readonly changes?: 'land' | 'discard';
  },
  ctx: SwarmContext
): RemovalPlan {
  if (input.requestedBy !== 'coordinator') {
    return { ok: false, error: { kind: 'not-coordinator' } };
  }
  const member = state.members.get(input.member);
  if (!member) return { ok: false, error: { kind: 'unknown-member', name: input.member } };
  if (member.activity.kind === 'retired') {
    return { ok: false, error: { kind: 'retired-member', name: member.name } };
  }
  const unlanded = hasUnlandedChanges(member);
  if (unlanded && !input.changes) {
    return { ok: false, error: { kind: 'changes-need-decision', name: member.name } };
  }

  const tx = new SwarmTx(state, ctx);
  const kind = member.activity.kind;
  if (kind === 'working' || kind === 'waiting' || kind === 'queued') {
    if (kind !== 'queued') tx.interrupt(member.name);
    tx.updateMember(member.name, (m) => ({
      ...m,
      activity: { kind: 'idle' },
      unfinishedTurn: kind !== 'queued',
    }));
    wakeQueued(tx);
  }
  return { ok: true, ...tx.decision(), copyAction: unlanded ? (input.changes ?? 'none') : 'none' };
}

export type RetireDisposition =
  | { readonly kind: 'clean' }
  | { readonly kind: 'discarded'; readonly landingId: string; readonly snapshotRef: string };

export type RetireError =
  | { readonly kind: 'unknown-member'; readonly name: string }
  | { readonly kind: 'unlanded-changes'; readonly name: string }
  | { readonly kind: 'no-snapshot' };

export function retireWorker(
  state: SwarmState,
  input: { readonly member: MemberName; readonly disposition: RetireDisposition },
  ctx: SwarmContext
): SwarmResult<{ readonly swarmEnded: boolean }, RetireError> {
  const member = state.members.get(input.member);
  if (!member) return { ok: false, error: { kind: 'unknown-member', name: input.member } };
  const tx = new SwarmTx(state, ctx);
  const { disposition } = input;
  const restored = member.activity.kind === 'retired' && awaitsLanding(state, member);
  if (member.activity.kind === 'retired' && !restored) {
    const done =
      tx.swarm.phase.kind === 'ending' &&
      liveMembers(state).length === 0 &&
      membersAwaitingLanding(state).length === 0;
    if (done) endNow(tx);
    return { ok: true, ...tx.decision(), swarmEnded: done };
  }
  if (disposition.kind === 'clean' && hasUnlandedChanges(member)) {
    return { ok: false, error: { kind: 'unlanded-changes', name: member.name } };
  }
  if (
    disposition.kind === 'discarded' &&
    (member.workingCopy?.kind !== 'copy' || !disposition.snapshotRef)
  ) {
    return { ok: false, error: { kind: 'no-snapshot' } };
  }
  if (restored) discardRestored(tx, member, disposition);
  else retire(tx, member, disposition);
  const swarmEnded =
    liveMembers(tx.state).length === 0 && membersAwaitingLanding(tx.state).length === 0;
  if (swarmEnded) endNow(tx);
  return { ok: true, ...tx.decision(), swarmEnded };
}

function discardRestored(tx: SwarmTx, member: Member, disposition: RetireDisposition): void {
  if (disposition.kind !== 'discarded') return;
  for (const landing of tx.state.landings.values()) {
    if (
      landing.kind === 'discarded' &&
      landing.member === member.name &&
      landing.status === 'restored'
    ) {
      tx.putLanding({
        ...landing,
        status: 'discarded',
        rev: landing.rev + 1,
        snapshotRef: disposition.snapshotRef,
      });
    }
  }
}

function retire(tx: SwarmTx, member: Member, disposition: RetireDisposition): void {
  const ending = tx.swarm.phase.kind === 'ending';
  if (member.activity.kind === 'working' || member.activity.kind === 'waiting') {
    tx.interrupt(member.name);
  }
  for (const delivery of tx.state.deliveries.values()) {
    if (delivery.recipient === member.name && delivery.status === 'pending') {
      tx.settleDelivery(delivery, 'void');
    }
  }
  const open = [...tx.state.works.values()].filter(
    (work) => work.assignee === member.name && isOpenWork(work)
  );
  const owedToOthers = ending ? [] : open.filter((work) => work.asker !== 'coordinator');
  for (const work of open)
    if (!owedToOthers.includes(work)) tx.updateWork(work, { status: 'void' });
  replyToAskers(
    tx,
    member.name,
    owedToOthers,
    'failed',
    `@${member.name} was removed from the swarm.`
  );

  if (disposition.kind === 'discarded') {
    tx.putLanding({
      kind: 'discarded',
      id: disposition.landingId,
      rev: 1,
      member: member.name,
      snapshotRef: disposition.snapshotRef,
      at: tx.ctx.now,
      status: 'discarded',
    });
    const notice = tx.post({
      source: 'system',
      to: ['coordinator'],
      notice: { kind: 'discarded', member: member.name, landingId: disposition.landingId },
    });
    tx.deliver(notice.seq, 'coordinator', false);
  }
  tx.updateMember(member.name, (m) => {
    const retired = { ...m, activity: { kind: 'retired', at: tx.ctx.now } } as const;
    return retired.kind === 'general' && retired.workingCopy.kind === 'claims'
      ? { ...retired, workingCopy: { ...retired.workingCopy, paths: [] } }
      : retired;
  });
  if (!ending) {
    const notice = tx.post({
      source: 'system',
      to: ['coordinator'],
      notice: { kind: 'retired', member: member.name },
    });
    tx.deliver(notice.seq, 'coordinator', false);
  }
}

function endNow(tx: SwarmTx): void {
  for (const delivery of tx.state.deliveries.values()) {
    if (delivery.status === 'pending') tx.settleDelivery(delivery, 'void');
  }
  for (const work of tx.state.works.values()) {
    if (isOpenWork(work)) tx.updateWork(work, { status: 'void' });
  }
  tx.updateSwarm({ phase: { kind: 'ended', at: tx.ctx.now }, coordinator: { kind: 'idle' } });
}

export type EndError = { readonly kind: 'no-swarm' };

export type EndResult = SwarmResult<
  | { readonly outcome: 'ended' }
  | { readonly outcome: 'needs-user-choice'; readonly unlanded: readonly MemberName[] },
  EndError
>;

export function endSwarm(state: SwarmState, ctx: SwarmContext): EndResult {
  const phase = state.swarm?.phase.kind;
  if (phase === undefined || phase === 'ended') return { ok: false, error: { kind: 'no-swarm' } };
  const tx = new SwarmTx(state, ctx);
  if (phase !== 'ending') tx.updateSwarm({ phase: { kind: 'ending', at: ctx.now } });
  standDown(tx, 'leave-running');
  const unlanded: MemberName[] = [];
  for (const member of liveMembers(tx.state)) {
    if (hasUnlandedChanges(member)) unlanded.push(member.name);
    else retire(tx, member, { kind: 'clean' });
  }
  for (const member of membersAwaitingLanding(tx.state)) {
    if (member.activity.kind === 'retired') unlanded.push(member.name);
  }
  if (unlanded.length === 0) {
    endNow(tx);
    return { ok: true, ...tx.decision(), outcome: 'ended' };
  }
  return { ok: true, ...tx.decision(), outcome: 'needs-user-choice', unlanded };
}
