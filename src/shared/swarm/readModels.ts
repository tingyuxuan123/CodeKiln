import { isDeliverySwarmId } from './deliveryParse';
import { lowerBound } from './events';
import type {
  BlockReason,
  Member,
  Post,
  PostSeq,
  SwarmPhase,
  SwarmState,
  SwarmTask,
  SwarmUsage,
  SystemNotice,
  WaitReason,
  WorkerKind,
} from './model';
import { BOARD_READ_DEFAULT_LIMIT, BOARD_READ_MAX_LIMIT, COORDINATOR_CLIP_CHARS } from './model';
import type { MemberName, Participant } from './names';
import {
  hasUnlandedChanges,
  isVerified,
  liveMembers,
  membersAwaitingLanding,
  swarmUsage,
} from './queries';

export type VisibleState =
  | {
      readonly kind: 'working';
      readonly retry: { readonly used: number; readonly max: number } | null;
    }
  | { readonly kind: 'waiting'; readonly wait: WaitReason }
  | { readonly kind: 'idle' }
  | { readonly kind: 'queued' }
  | { readonly kind: 'blocked'; readonly reason: BlockReason }
  | { readonly kind: 'retired' }
  | { readonly kind: 'paused'; readonly unfinishedTurn: boolean };

export function userVisibleState(member: Member, phase: SwarmPhase): VisibleState {
  const activity = member.activity;
  if (activity.kind === 'retired') return { kind: 'retired' };
  if (phase.kind === 'paused') return { kind: 'paused', unfinishedTurn: member.unfinishedTurn };
  switch (activity.kind) {
    case 'working':
      return { kind: 'working', retry: activity.retry };
    case 'waiting':
      return { kind: 'waiting', wait: activity.wait };
    case 'blocked':
      return { kind: 'blocked', reason: activity.reason };
    case 'queued':
      return { kind: 'queued' };
    case 'idle':
      return { kind: 'idle' };
  }
}

export function hasWorkInProgress(state: SwarmState): boolean {
  if (state.swarm?.phase.kind !== 'running') return false;
  return [...state.members.values()].some(({ activity }) =>
    ['working', 'waiting', 'queued'].includes(activity.kind)
  );
}

export interface RosterLine {
  readonly name: MemberName;
  readonly kind: WorkerKind;
  readonly agentType: string | null;
  readonly title: string | null;
  readonly colorIndex: number;
  readonly hiveSlot: number;
  readonly state: VisibleState;
  readonly unlandedChanges: boolean;
  readonly verified: boolean;
  readonly todoProgress: Member['todoProgress'];
  readonly costTotal: number;
}

export function rosterLines(state: SwarmState): RosterLine[] {
  const phase = state.swarm?.phase;
  if (!phase) return [];
  return liveMembers(state).map((member) => ({
    name: member.name,
    kind: member.kind,
    agentType: member.agentType,
    title: member.title,
    colorIndex: member.colorIndex,
    hiveSlot: member.hiveSlot,
    state: userVisibleState(member, phase),
    unlandedChanges: hasUnlandedChanges(member),
    verified: isVerified(state, member),
    todoProgress: member.todoProgress,
    costTotal: member.usage.costTotal,
  }));
}

export interface SwarmSummary {
  readonly phase: SwarmPhase['kind'] | 'none';
  readonly workers: number;
  readonly busy: number;
  readonly blocked: number;
  readonly unlandedChanges: number;
  readonly usage: SwarmUsage;
}

export function swarmSummary(state: SwarmState): SwarmSummary {
  const live = liveMembers(state);
  return {
    phase: state.swarm?.phase.kind ?? 'none',
    workers: live.length,
    busy: live.filter((member) => member.activity.kind === 'working').length,
    blocked: live.filter((member) => member.activity.kind === 'blocked').length,
    unlandedChanges: membersAwaitingLanding(state).length,
    usage: swarmUsage(state),
  };
}

export const unlandedMembers = (state: SwarmState): MemberName[] =>
  membersAwaitingLanding(state).map((member) => member.name);

export interface BoardQuery {
  readonly from?: string;
  readonly mentions?: string;
  readonly afterSeq?: number;
  readonly beforeSeq?: number;
  readonly query?: string;
  readonly limit?: number;
}

export interface BoardPage {
  readonly posts: readonly Post[];
  readonly hasMore: boolean;
}

export type PostAuthor = Participant | 'system' | 'user';

export function postAuthor(post: Post): PostAuthor {
  if (post.source === 'system') return 'system';
  if (post.source === 'user-directive') return 'user';
  return post.author;
}

export function queryBoard(state: Pick<SwarmState, 'posts'>, query: BoardQuery): BoardPage {
  const limit = Math.min(
    BOARD_READ_MAX_LIMIT,
    Math.max(1, Math.trunc(query.limit ?? BOARD_READ_DEFAULT_LIMIT))
  );
  const from = query.from?.replace(/^@/, '');
  const mentions = query.mentions?.replace(/^@/, '');
  const needle = query.query?.toLowerCase();
  const matches = (post: Post) =>
    (from === undefined || postAuthor(post) === from) &&
    (mentions === undefined || (post.to as readonly string[]).includes(mentions)) &&
    (needle === undefined || postText(post).toLowerCase().includes(needle));

  const posts: Post[] = [];
  if (query.afterSeq !== undefined) {
    for (
      let index = lowerBound(state.posts, query.afterSeq + 1);
      index < state.posts.length;
      index += 1
    ) {
      const post = state.posts[index] as Post;
      if (!matches(post)) continue;
      if (posts.length === limit) return { posts, hasMore: true };
      posts.push(post);
    }
    return { posts, hasMore: false };
  }
  const end =
    query.beforeSeq === undefined ? state.posts.length : lowerBound(state.posts, query.beforeSeq);
  for (let index = end - 1; index >= 0; index -= 1) {
    const post = state.posts[index] as Post;
    if (!matches(post)) continue;
    if (posts.length === limit) return { posts: posts.reverse(), hasMore: true };
    posts.push(post);
  }
  return { posts: posts.reverse(), hasMore: false };
}

export function postText(post: Post): string {
  switch (post.source) {
    case 'model':
    case 'auto-reply':
      return post.text;
    case 'user-directive':
      return `The user messaged @${post.member} directly: "${post.excerpt}"`;
    case 'system':
      return noticeText(post.notice, post.to);
  }
}

function noticeText(notice: SystemNotice, to: readonly Participant[]): string {
  switch (notice.kind) {
    case 'all-idle':
      return 'Every worker is idle and nothing is waiting to be delivered. Decide what happens next, or end the swarm with swarm_end.';
    case 'long-command':
      return `@${notice.member}'s background command (${notice.label}) has been running for 30 minutes.`;
    case 'sync-conflict':
      if (to.includes('coordinator')) {
        return `@${notice.member} is retired and landing its restored changes hit conflicts in: ${notice.files.join(', ')}. Nothing reached your directory; the changes stay in its copy until the user decides at the end of the swarm.`;
      }
      return `Syncing your working copy with the coordinator's directory hit conflicts in: ${notice.files.join(', ')}. Resolve them in your copy, then reply.${notice.instructions ? `\n${notice.instructions}` : ''}`;
    case 'landed':
      return `@${notice.member}'s changes landed (${notice.files.length} files${notice.verified ? '' : ', not verified'}).`;
    case 'discarded':
      return `@${notice.member}'s changes were discarded; they can be restored from the landing record.`;
    case 'restored':
      return `@${notice.member}'s discarded changes were restored by the user. @${notice.member} stays retired; land them with swarm_land; if any are left when you end the swarm, the user decides.`;
    case 'retired':
      return `@${notice.member} was removed from the swarm.`;
  }
}

function intentLabel(post: Post): string {
  switch (post.source) {
    case 'model':
      return post.intent;
    case 'auto-reply':
      return post.outcome === 'done' ? 'reply' : 'failed';
    case 'system':
    case 'user-directive':
      return 'notice';
  }
}

function describeVisibleState(state: VisibleState, now: number): string {
  switch (state.kind) {
    case 'working':
      return state.retry ? `working (retry ${state.retry.used}/${state.retry.max})` : 'working';
    case 'waiting': {
      const minutes = Math.max(0, Math.floor((now - state.wait.since) / 60_000));
      const what =
        state.wait.kind === 'background-command'
          ? state.wait.label
          : `browser profile ${state.wait.profileId}`;
      return `waiting on ${what} for ${minutes} min`;
    }
    case 'blocked':
      return state.reason.kind === 'sync-conflict'
        ? `blocked: sync conflict in ${state.reason.files.length} files`
        : `blocked: request failed (${state.reason.message})`;
    case 'paused':
      return state.unfinishedTurn ? 'paused mid-turn' : 'paused';
    default:
      return state.kind;
  }
}

const clip = (text: string, max: number, seq: PostSeq) =>
  text.length <= max
    ? text
    : `${text.slice(0, max)}\n[Cut at ${max} characters. Read the full text with board_read for post #${seq}.]`;

function formatPost(post: Post, max: number | null): string {
  const text = postText(post);
  const author = postAuthor(post);
  const body = max === null ? text : clip(text, max, post.seq);
  return `<board_post seq="${post.seq}" from="${author === 'system' || author === 'user' ? author : `@${author}`}" intent="${intentLabel(post)}">\n${body}\n</board_post>`;
}

export function formatCoordinatorDelivery(
  state: SwarmState,
  posts: readonly Post[],
  options: { readonly now: number; readonly clipChars?: number }
): string {
  const lines = rosterLines(state).map((line) => {
    const facts = [describeVisibleState(line.state, options.now)];
    if (line.unlandedChanges) {
      facts.push(line.verified ? 'unlanded changes, verified' : 'unlanded changes, not verified');
    }
    facts.push(`$${line.costTotal.toFixed(2)}`);
    const role = line.agentType ? `${line.kind}/${line.agentType}` : line.kind;
    return `- @${line.name} (${role}): ${facts.join('; ')}`;
  });
  for (const member of membersAwaitingLanding(state)) {
    if (member.activity.kind !== 'retired') continue;
    lines.push(
      `- @${member.name} (${member.kind}): retired; restored changes wait to land, not verified`
    );
  }
  const cost = swarmUsage(state).costTotal;
  const phase = state.swarm?.phase.kind ?? 'none';
  const id = state.swarm?.id;
  const round = id && isDeliverySwarmId(id) ? ` swarmId="${id}"` : '';
  const roster = [
    `<swarm_roster phase="${phase}" spent="$${cost.toFixed(2)}"${round}>`,
    ...(lines.length ? lines : ['(no workers)']),
    '</swarm_roster>',
    ...taskLines(state),
  ].join('\n');
  const max = options.clipChars ?? COORDINATOR_CLIP_CHARS;
  return [roster, ...posts.map((post) => formatPost(post, max))].join('\n\n');
}

function taskLines(state: SwarmState): string[] {
  const swarm = state.swarm;
  if (!swarm || (swarm.goal === null && swarm.tasks.length === 0)) return [];
  return [
    '<swarm_plan>',
    ...(swarm.goal === null ? [] : [`Goal: ${swarm.goal}`]),
    ...formatTasks(swarm.tasks),
    '</swarm_plan>',
  ];
}

export function formatTasks(tasks: readonly SwarmTask[]): string[] {
  return tasks.map(
    (task) =>
      `- #${task.id} [${task.status}] ${task.title}${task.worker ? ` (@${task.worker})` : ''}`
  );
}

export function formatWorkerDelivery(
  posts: readonly Post[],
  directives: readonly string[]
): string {
  return [
    ...posts.map((post) => formatPost(post, null)),
    ...directives.map((text) => `<user_message>\n${text}\n</user_message>`),
  ].join('\n\n');
}
