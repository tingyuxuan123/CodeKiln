import type { SwarmViewSnapshot } from '@shared/swarm';
import { ChevronRight } from 'lucide-react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { PixelBee } from './PixelBee';
import { SWARM_COORDINATOR_COLOR, swarmWorkerColor } from './pixelBeeData';
import { SwarmTaskCell } from './SwarmTaskCell';
import { coordinatorBeeState, formatSwarmCost, workerBeeState } from './swarmHelpers';
import './swarm.css';

export interface SwarmSummaryCardProps {
  readonly view: SwarmViewSnapshot;
  readonly onOpenPanel: () => void;
  readonly className?: string;
}

const MAX_VISIBLE_TASKS = 5;

export function SwarmSummaryCard({ view, onOpenPanel, className }: SwarmSummaryCardProps) {
  const { t } = useI18n();
  const paused = view.paused;
  const ended = view.ended;
  const workerByName = new Map(view.workers.map((w) => [w.name, w]));
  const visibleTasks = view.tasks.filter((task) => task.status !== 'cancelled');
  const shownTasks = visibleTasks.slice(0, MAX_VISIBLE_TASKS);
  const hiddenCount = Math.max(0, visibleTasks.length - shownTasks.length);
  const doneCount = visibleTasks.filter((task) => task.status === 'done').length;

  const phaseLabel =
    view.phase === 'running'
      ? t('Swarm running')
      : view.phase === 'paused'
        ? t('Swarm paused')
        : view.phase === 'ending'
          ? t('Awaiting landing decision')
          : t('Swarm finished');

  let workingCount = 0;
  let waitingCount = 0;
  let blockedCount = 0;
  let idleCount = 0;
  for (const w of view.workers) {
    if (w.retired) continue;
    if (w.state.kind === 'working') workingCount += 1;
    else if (w.state.kind === 'waiting') waitingCount += 1;
    else if (w.state.kind === 'blocked') blockedCount += 1;
    else if (w.state.kind === 'idle') idleCount += 1;
  }

  const statusChips: string[] = [];
  if (workingCount > 0) statusChips.push(`${workingCount} ${t('working')}`);
  if (waitingCount > 0) statusChips.push(`${waitingCount} ${t('waiting')}`);
  if (blockedCount > 0) statusChips.push(`${blockedCount} ${t('blocked')}`);
  if (idleCount > 0 && !ended) statusChips.push(`${idleCount} ${t('standby')}`);
  if (ended) statusChips.push(`${view.workers.length} ${t('workers')}`);
  const costLabel = formatSwarmCost(view.totalCostUsd);

  return (
    <div
      className={cn(
        'swarm-surface swarm-summary-card group relative my-2 rounded-xl border border-border bg-card text-card-foreground transition-colors hover:border-border/90',
        (paused || ended) && 'swarm-motion-paused',
        className
      )}
    >
      <button
        type="button"
        data-swarm-summary-card
        onClick={onOpenPanel}
        className="flex w-full flex-col gap-2.5 p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex items-start gap-2.5">
          <PixelBee
            kind="queen"
            color={SWARM_COORDINATOR_COLOR}
            state={coordinatorBeeState(view)}
            size={36}
            className="-mt-0.5"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate font-semibold text-[calc(13rem/14)] text-foreground">
                {view.goal ?? t('Swarm workspace')}
              </span>
              <span className="shrink-0 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                {phaseLabel}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-muted-foreground">
              {statusChips.length > 0 && <span>{statusChips.join(' · ')}</span>}
              {visibleTasks.length > 0 && (
                <span className="tabular-nums">
                  {doneCount}/{visibleTasks.length} {t('tasks')}
                </span>
              )}
              {costLabel && <span className="tabular-nums">{costLabel}</span>}
            </div>
          </div>
          <span className="flex shrink-0 items-center gap-0.5 self-center text-[12px] text-muted-foreground transition-colors group-hover:text-foreground">
            {t('Open Hive')}
            <ChevronRight className="h-3.5 w-3.5" />
          </span>
        </div>

        {shownTasks.length > 0 && (
          <ul className="flex flex-col gap-1 border-t border-border/60 pt-2">
            {shownTasks.map((task) => {
              const owner = task.worker ? workerByName.get(task.worker) : undefined;
              const color = owner ? swarmWorkerColor(owner.colorIndex) : SWARM_COORDINATOR_COLOR;
              return (
                <li
                  key={task.id}
                  className="flex items-center gap-2 text-[calc(12.5rem/14)] text-foreground"
                >
                  <SwarmTaskCell
                    status={task.status}
                    color={color}
                    className="h-4 w-4 text-muted-foreground"
                  />
                  <span
                    className={cn(
                      'min-w-0 flex-1 truncate',
                      task.status === 'done' && 'text-muted-foreground line-through'
                    )}
                  >
                    {task.title}
                  </span>
                  {owner && (
                    <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground">
                      <PixelBee
                        kind="worker"
                        color={color}
                        state={workerBeeState(owner, paused)}
                        size={18}
                      />
                      @{owner.name}
                    </span>
                  )}
                </li>
              );
            })}
            {hiddenCount > 0 && (
              <li className="pl-6 text-[11px] text-muted-foreground">
                +{hiddenCount} {t('more tasks')}
              </li>
            )}
          </ul>
        )}
      </button>
    </div>
  );
}
