import { type DeliveryIntent, deliveryIntentFor, type WorkInProgress } from './deliveryIntent';
import type { Post, SwarmContext, SwarmState, VerificationVerdict, Work, WorkId } from './model';
import { DIRECTIVE_EXCERPT_CHARS, MAX_QUESTIONS_PER_WORK } from './model';
import type { MemberName, Participant, Recipient } from './names';
import { parseMemberName, parseRecipient } from './names';
import { liveMembers, worksOf } from './queries';
import { startNextTaskInto } from './tasks';
import { type SwarmResult, SwarmTx } from './transaction';

export interface PostInput {
  readonly author: Participant;
  readonly to: readonly string[];
  readonly intent: DeliveryIntent;
  readonly text: string;
  readonly verdict?: VerificationVerdict;
}

export type PostError =
  | { readonly kind: 'no-swarm' }
  | { readonly kind: 'author-not-in-swarm' }
  | { readonly kind: 'empty-text' }
  | { readonly kind: 'invalid-verdict' }
  | { readonly kind: 'invalid-recipient'; readonly name: string }
  | { readonly kind: 'unknown-recipient'; readonly name: string }
  | { readonly kind: 'retired-recipient'; readonly name: string }
  | { readonly kind: 'no-recipients' };

export type PostResult = SwarmResult<
  {
    readonly post: Post;
    readonly deliveries: readonly {
      readonly recipient: Participant;
      readonly intent: DeliveryIntent;
    }[];
  },
  PostError
>;

export function routePost(state: SwarmState, input: PostInput, ctx: SwarmContext): PostResult {
  const swarm = state.swarm;
  if (!swarm || swarm.phase.kind === 'ended') return { ok: false, error: { kind: 'no-swarm' } };
  if (input.author !== 'coordinator') {
    const activity = state.members.get(input.author)?.activity.kind;
    if (activity === undefined || activity === 'retired') {
      return { ok: false, error: { kind: 'author-not-in-swarm' } };
    }
  }
  if (input.text.trim() === '') return { ok: false, error: { kind: 'empty-text' } };

  let verdict: Extract<Post, { source: 'model' }>['verdict'];
  if (input.verdict) {
    const target = parseMemberName(input.verdict.worker);
    const member = target.ok ? state.members.get(target.name) : undefined;
    if (
      input.author === 'coordinator' ||
      state.members.get(input.author)?.kind !== 'verifier' ||
      input.intent !== 'inform' ||
      swarm.phase.kind !== 'running' ||
      member?.workingCopy?.kind !== 'copy' ||
      member.activity.kind === 'retired' ||
      member.activity.kind === 'working' ||
      member.activity.kind === 'waiting' ||
      member.activity.kind === 'queued'
    ) {
      return { ok: false, error: { kind: 'invalid-verdict' } };
    }
    verdict = {
      worker: member.name,
      result: input.verdict.result,
      copyHash: member.workingCopy.version.hash,
    };
  }

  const to: Recipient[] = [];
  for (const raw of input.to) {
    const parsed = parseRecipient(raw);
    if (!parsed.ok) return { ok: false, error: { kind: 'invalid-recipient', name: raw } };
    const recipient = parsed.recipient;
    if (recipient !== 'all' && recipient !== 'coordinator') {
      const member = state.members.get(recipient);
      if (!member) return { ok: false, error: { kind: 'unknown-recipient', name: recipient } };
      if (member.activity.kind === 'retired') {
        return { ok: false, error: { kind: 'retired-recipient', name: recipient } };
      }
    }
    if (!to.includes(recipient)) to.push(recipient);
  }
  const recipients = expandRecipients(state, input.author, to);
  if (recipients.length === 0) return { ok: false, error: { kind: 'no-recipients' } };

  const current = currentWork(state, input.author);
  const tx = new SwarmTx(state, ctx);
  const post = tx.post({
    source: 'model',
    author: input.author,
    to,
    intent: input.intent,
    text: input.text,
    ...(verdict ? { verdict } : {}),
  });
  const deliveries = recipients.map((recipient) => {
    const intent = current.inProgress.reduce<DeliveryIntent>(
      (acc, work) => deliveryIntentFor(acc, recipient, work),
      input.intent
    );
    tx.deliver(post.seq, recipient, intent === 'question');
    if (intent === 'question') {
      tx.addWork({
        assignee: recipient,
        asker: input.author,
        triggerSeq: post.seq,
        parents: current.ids,
      });
      tx.wake(recipient);
    }
    return { recipient, intent };
  });
  return { ok: true, ...tx.decision(), post, deliveries };
}

function expandRecipients(
  state: SwarmState,
  author: Participant,
  to: readonly Recipient[]
): Participant[] {
  const result = new Set<Participant>();
  for (const recipient of to) {
    if (recipient !== 'all') result.add(recipient);
    else {
      result.add('coordinator');
      for (const member of liveMembers(state)) result.add(member.name);
    }
  }
  result.delete(author);
  return [...result];
}

function currentWork(
  state: SwarmState,
  author: Participant
): { readonly inProgress: readonly WorkInProgress[]; readonly ids: readonly WorkId[] } {
  const activity =
    author === 'coordinator' ? state.swarm?.coordinator : state.members.get(author)?.activity;
  if (activity?.kind !== 'working') return { inProgress: [], ids: [] };
  const works = worksOf(state, author, 'active');
  const integratingRepliesFrom =
    author === 'coordinator'
      ? []
      : activity.integrating.filter((member) => !mayFollowUp(state, author, member, works));
  const inProgress: WorkInProgress[] = works.length
    ? works.map((work) => ({
        askedBy: work.asker === 'user' ? undefined : work.asker,
        integratingRepliesFrom,
      }))
    : [{ integratingRepliesFrom }];
  return { inProgress, ids: works.map((work) => work.id) };
}

function mayFollowUp(
  state: SwarmState,
  author: Participant,
  member: Participant,
  works: readonly Work[]
): boolean {
  if (works.length === 0) return false;
  let asked = 0;
  for (const other of state.works.values()) {
    if (other.asker !== author || other.assignee !== member) continue;
    if (works.some((work) => other.parents.includes(work.id))) asked += 1;
  }
  return asked < MAX_QUESTIONS_PER_WORK;
}

export type DirectMessageError =
  | { readonly kind: 'swarm-not-running' }
  | { readonly kind: 'unknown-member'; readonly name: string }
  | { readonly kind: 'retired-member'; readonly name: string };

export type DirectMessageResult = SwarmResult<
  { readonly steer: string | null },
  DirectMessageError
>;

export function directMessage(
  state: SwarmState,
  input: { readonly member: MemberName; readonly text: string; readonly startTurn?: boolean },
  ctx: SwarmContext
): DirectMessageResult {
  if (state.swarm?.phase.kind !== 'running') {
    return { ok: false, error: { kind: 'swarm-not-running' } };
  }
  const member = state.members.get(input.member);
  if (!member) return { ok: false, error: { kind: 'unknown-member', name: input.member } };
  if (member.activity.kind === 'retired') {
    return { ok: false, error: { kind: 'retired-member', name: input.member } };
  }

  const tx = new SwarmTx(state, ctx);
  const notice = tx.post({
    source: 'user-directive',
    to: ['coordinator'],
    member: member.name,
    excerpt: excerpt(input.text, DIRECTIVE_EXCERPT_CHARS),
  });
  tx.deliver(notice.seq, 'coordinator', false);
  const working = member.activity.kind === 'working';
  tx.addWork({
    assignee: member.name,
    asker: 'user',
    triggerSeq: notice.seq,
    directive: input.text,
    status: working || input.startTurn ? 'active' : 'pending',
  });
  // The prompt already reached the worker. Do not take board posts that arrived in transit.
  if (!working && input.startTurn) {
    tx.updateMember(member.name, (m) => ({
      ...m,
      activity: { kind: 'working', integrating: [], retry: null },
      unfinishedTurn: false,
    }));
    startNextTaskInto(tx, member.name);
  } else if (!working) tx.wake(member.name);
  return { ok: true, ...tx.decision(), steer: working ? input.text : null };
}

export function excerpt(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
