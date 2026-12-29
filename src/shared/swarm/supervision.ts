import type { SwarmContext, SwarmState } from './model';
import { LONG_COMMAND_REMINDER_MS } from './model';
import { liveMembers, needsTurn, pendingDeliveries } from './queries';
import { type SwarmDecision, SwarmTx } from './transaction';

export function checkStuck(state: SwarmState, ctx: SwarmContext): SwarmDecision {
  const tx = new SwarmTx(state, ctx);
  superviseInto(tx);
  return tx.decision();
}

export function superviseInto(tx: SwarmTx): void {
  const swarm = tx.state.swarm;
  if (swarm?.phase.kind !== 'running') return;
  remindLongCommands(tx);
  if (isAllIdle(tx.state) && workSinceLastIdleNotice(tx.state)) {
    const notice = tx.post({ source: 'system', to: ['coordinator'], notice: { kind: 'all-idle' } });
    tx.deliver(notice.seq, 'coordinator', true);
    tx.wake('coordinator');
  }
}

function remindLongCommands(tx: SwarmTx): void {
  for (const member of liveMembers(tx.state)) {
    const activity = member.activity;
    if (activity.kind !== 'waiting') continue;
    const wait = activity.wait;
    if (wait.kind !== 'background-command' || wait.reminded) continue;
    if (tx.ctx.now - wait.since < LONG_COMMAND_REMINDER_MS) continue;
    const notice = tx.post({
      source: 'system',
      to: ['coordinator'],
      notice: { kind: 'long-command', member: member.name, label: wait.label, since: wait.since },
    });
    tx.deliver(notice.seq, 'coordinator', false);
    tx.updateMember(member.name, (m) => ({
      ...m,
      activity: { kind: 'waiting', wait: { ...wait, reminded: true } },
    }));
  }
}

function isAllIdle(state: SwarmState): boolean {
  if (state.swarm?.coordinator.kind !== 'idle') return false;
  const members = liveMembers(state);
  if (members.length === 0) return false;
  for (const member of members) {
    if (member.activity.kind !== 'idle' && member.activity.kind !== 'blocked') return false;
    if (needsTurn(state, member.name)) return false;
  }
  return !pendingDeliveries(state, 'coordinator').some((delivery) => delivery.wakes);
}

function workSinceLastIdleNotice(state: SwarmState): boolean {
  let noticeSeq = 0;
  for (let index = state.posts.length - 1; index >= 0; index -= 1) {
    const post = state.posts[index];
    if (post?.source === 'system' && post.notice.kind === 'all-idle') {
      noticeSeq = post.seq;
      break;
    }
  }
  if (noticeSeq === 0) return true;
  for (const work of state.works.values()) if (work.triggerSeq > noticeSeq) return true;
  return false;
}
