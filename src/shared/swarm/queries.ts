import { lowerBound } from './events';
import type { Delivery, Member, Post, PostSeq, SwarmState, SwarmUsage, Work } from './model';
import { ZERO_USAGE } from './model';
import type { MemberName, Participant } from './names';

export const isOpenWork = (work: Work) => work.status === 'pending' || work.status === 'active';

export function worksOf(state: SwarmState, assignee: Participant, status?: Work['status']): Work[] {
  const result: Work[] = [];
  for (const work of state.works.values()) {
    if (work.assignee === assignee && (status ? work.status === status : isOpenWork(work))) {
      result.push(work);
    }
  }
  return result;
}

export function hasOpenChild(state: SwarmState, work: Work): boolean {
  for (const other of state.works.values()) {
    if (isOpenWork(other) && other.parents.includes(work.id)) return true;
  }
  return false;
}

export function pendingDeliveries(state: SwarmState, recipient: Participant): Delivery[] {
  const result: Delivery[] = [];
  for (const delivery of state.deliveries.values()) {
    if (delivery.recipient === recipient && delivery.status === 'pending') result.push(delivery);
  }
  return result.sort((a, b) => a.seq - b.seq);
}

export function needsTurn(state: SwarmState, participant: Participant): boolean {
  if (pendingDeliveries(state, participant).some((delivery) => delivery.wakes)) return true;
  const member = participant === 'coordinator' ? undefined : state.members.get(participant);
  if (member?.activity.kind === 'waiting') return worksOf(state, participant, 'pending').length > 0;
  return worksOf(state, participant).some(
    (work) => work.status === 'pending' || !hasOpenChild(state, work)
  );
}

export function findPost(state: SwarmState, seq: PostSeq): Post | undefined {
  const post = state.posts[lowerBound(state.posts, seq)];
  return post?.seq === seq ? post : undefined;
}

export const lastSeq = (state: SwarmState): PostSeq | 0 => state.posts.at(-1)?.seq ?? 0;

/** 收尾时只允许冲突处理任务继续，不重新唤醒已停止的普通工作。 */
export function resolvingConflict(state: SwarmState, participant: Participant): boolean {
  return (
    state.swarm?.phase.kind === 'ending' &&
    participant !== 'coordinator' &&
    worksOf(state, participant).some((work) => {
      const post = findPost(state, work.triggerSeq);
      return (
        post?.source === 'system' &&
        post.notice.kind === 'sync-conflict' &&
        post.notice.member === participant
      );
    })
  );
}

export const liveMembers = (state: SwarmState): Member[] =>
  [...state.members.values()].filter((member) => member.activity.kind !== 'retired');

export const workingWorkerCount = (state: SwarmState): number =>
  [...state.members.values()].filter((member) => member.activity.kind === 'working').length;

export function hasUnlandedChanges(member: Member): boolean {
  return (
    member.workingCopy?.kind === 'copy' &&
    member.workingCopy.version.hash !== member.workingCopy.cleanHash
  );
}

export function restoredMembers(state: SwarmState): ReadonlySet<MemberName> {
  const names = new Set<MemberName>();
  for (const landing of state.landings.values()) {
    if (landing.kind === 'discarded' && landing.status === 'restored') names.add(landing.member);
  }
  return names;
}

export function awaitsLanding(state: SwarmState, member: Member): boolean {
  if (!hasUnlandedChanges(member)) return false;
  return member.activity.kind !== 'retired' || restoredMembers(state).has(member.name);
}

export function membersAwaitingLanding(state: SwarmState): Member[] {
  const restored = restoredMembers(state);
  return [...state.members.values()].filter(
    (member) =>
      hasUnlandedChanges(member) &&
      (member.activity.kind !== 'retired' || restored.has(member.name))
  );
}

export function unlandedFileCount(member: Member): number {
  if (!hasUnlandedChanges(member) || member.workingCopy?.kind !== 'copy') return 0;
  return Math.max(1, member.workingCopy.version.files);
}

export function wholeFileConflict(state: SwarmState, member: MemberName) {
  for (let i = state.posts.length - 1; i >= 0; i--) {
    const post = state.posts[i];
    if (post.source !== 'system') continue;
    const notice = post.notice;
    if (notice.kind === 'landed' && notice.member === member) return;
    if (notice.kind === 'sync-conflict' && notice.member === member) {
      const files = notice.wholeFiles;
      if (
        !Array.isArray(files) ||
        !files.length ||
        !files.every((file) => typeof file === 'string')
      )
        return;
      return { seq: post.seq, files };
    }
  }
}

export const mayExcludeExternalCost = (state: SwarmState): boolean =>
  [...state.members.values()].some((member) => member.ranBackgroundCommand);

/** Only the latest explicit decision for this worker since its last landing counts. */
function verification(state: SwarmState, member: Member): 'passed' | 'outdated' | undefined {
  const copy = member.workingCopy;
  if (copy?.kind !== 'copy') return;
  for (let index = state.posts.length - 1; index >= 0; index -= 1) {
    const post = state.posts[index] as Post;
    if (
      post.source === 'system' &&
      post.notice.kind === 'landed' &&
      post.notice.member === member.name
    ) {
      return;
    }
    if (
      post.source !== 'model' ||
      post.verdict?.worker !== member.name ||
      post.author === 'coordinator' ||
      state.members.get(post.author)?.kind !== 'verifier'
    )
      continue;
    if (post.verdict.result !== 'passed') return;
    return post.seq > copy.version.sinceSeq && post.verdict.copyHash === copy.version.hash
      ? 'passed'
      : 'outdated';
  }
}

export function isVerified(state: SwarmState, member: Member): boolean {
  return verification(state, member) === 'passed';
}

export function isVerdictOutdated(state: SwarmState, member: Member): boolean {
  return verification(state, member) === 'outdated';
}

export function addUsage(a: SwarmUsage, b: SwarmUsage): SwarmUsage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    costTotal: a.costTotal + b.costTotal,
  };
}

export const swarmUsage = (state: SwarmState): SwarmUsage =>
  [...state.members.values()].reduce((total, member) => addUsage(total, member.usage), ZERO_USAGE);

export const memberOrThrow = (state: SwarmState, name: MemberName): Member => {
  const member = state.members.get(name);
  if (!member) throw new Error(`Unknown swarm member ${name}`);
  return member;
};
