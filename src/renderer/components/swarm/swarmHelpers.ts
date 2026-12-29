import type {
  SwarmViewSnapshot,
  SwarmWorkerSnapshot,
  SystemNotice,
  VisibleState,
} from '@shared/swarm';
import type { BeeState } from './pixelBeeData';

export function workerBeeState(worker: SwarmWorkerSnapshot, paused: boolean): BeeState {
  if (worker.retired || worker.state.kind === 'retired') return 'retired';
  if (paused || worker.state.kind === 'paused') return 'paused';
  return worker.state.kind;
}

export function coordinatorBeeState(view: SwarmViewSnapshot): BeeState {
  if (view.ended) return 'retired';
  if (view.paused) return 'paused';
  return view.coordinatorState === 'working' ? 'working' : 'idle';
}

export function describeVisibleState(state: VisibleState): {
  readonly label: string;
  readonly detail: string | null;
} {
  switch (state.kind) {
    case 'working':
      return {
        label: 'working',
        detail: state.retry ? `retry ${state.retry.used}/${state.retry.max}` : null,
      };
    case 'waiting':
      return {
        label: 'waiting',
        detail:
          state.wait.kind === 'background-command'
            ? state.wait.label
            : `browser: ${state.wait.profileId}`,
      };
    case 'blocked':
      return {
        label: 'blocked',
        detail:
          state.reason.kind === 'sync-conflict'
            ? `${state.reason.files.length} conflict(s)`
            : state.reason.message,
      };
    case 'paused':
      return {
        label: 'paused',
        detail: state.unfinishedTurn ? 'interrupted' : null,
      };
    case 'queued':
      return { label: 'queued', detail: null };
    case 'idle':
      return { label: 'standby', detail: null };
    case 'retired':
      return { label: 'retired', detail: null };
  }
}

export function formatSystemNotice(notice: SystemNotice): string {
  switch (notice.kind) {
    case 'all-idle':
      return 'All workers are idle.';
    case 'long-command':
      return `@${notice.member} is still running: ${notice.label}`;
    case 'sync-conflict':
      return `@${notice.member} hit conflict in ${notice.files.join(', ')}`;
    case 'landed':
      return `Landed ${notice.files.length} file(s) from @${notice.member}`;
    case 'discarded':
      return `Discarded unlanded changes from @${notice.member}`;
    case 'restored':
      return `Restored discarded changes from @${notice.member}`;
    case 'retired':
      return `@${notice.member} retired`;
  }
}

export function formatSwarmCost(costUsd: number): string {
  if (costUsd <= 0) return '';
  if (costUsd < 0.01) return '<$0.01';
  return `$${costUsd.toFixed(2)}`;
}

export function formatRelativeTime(at: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  return `${hr}h`;
}
