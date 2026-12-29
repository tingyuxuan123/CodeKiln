import type { SwarmLandingSnapshot, SwarmPostSnapshot, SwarmViewSnapshot } from '@shared/swarm';
import type { GitFileDiffResult } from '@shared/types/git';
import { ArrowLeft, Pause, Play, RotateCcw, Square, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Markdown } from '@/components/chat/Markdown';
import { GitDiffPreview } from '@/components/sidepanel/GitDiffPreview';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { addSidePanelSubagent } from '@/lib/sidePanelDock';
import { cn } from '@/lib/utils';
import { useSwarmStore } from '@/stores/swarm';
import { hexPath } from './hiveGeometry';
import { PixelBee } from './PixelBee';
import { beeTextColor, SWARM_COORDINATOR_COLOR, swarmWorkerColor } from './pixelBeeData';
import { SwarmHiveView } from './SwarmHiveView';
import { SwarmTaskCell } from './SwarmTaskCell';
import { SwarmWorkerModel } from './SwarmWorkerModel';
import {
  coordinatorBeeState,
  describeVisibleState,
  formatRelativeTime,
  formatSwarmCost,
  formatSystemNotice,
  workerBeeState,
} from './swarmHelpers';
import './swarm.css';

type SwarmTabMode = 'overview' | 'board' | 'hive' | 'landings';

const GOAL_COMB = [0, 1, 2, 3].flatMap((col) =>
  [0, 1, 2].map((row) => hexPath(20 + col * 36 + (row % 2) * 18, 18 + row * 31, 19, 3))
);

export interface SwarmSidePanelProps {
  readonly conversationId: string;
  readonly visible?: boolean;
}

export function SwarmSidePanel({ conversationId, visible = true }: SwarmSidePanelProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<SwarmTabMode>('overview');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [diffSelection, setDiffSelection] = useState<{
    landingId: string;
    relPath: string;
    loading: boolean;
    result: GitFileDiffResult | null;
  } | null>(null);

  const currentView = useSwarmStore((s) => s.viewByConversation[conversationId] ?? null);
  const currentPosts = useSwarmStore((s) => s.postsByConversation[conversationId] ?? []);
  const hasMorePosts = useSwarmStore((s) => s.hasMorePostsByConversation[conversationId] ?? false);
  const selectedEarlierId = useSwarmStore(
    (s) => s.selectedEarlierIdByConversation[conversationId] ?? null
  );
  const earlierCache = useSwarmStore((s) =>
    selectedEarlierId ? s.earlierByConversation[conversationId]?.[selectedEarlierId] : undefined
  );
  const loadConversation = useSwarmStore((s) => s.loadConversation);
  const loadMorePosts = useSwarmStore((s) => s.loadMorePosts);
  const selectEarlierSwarm = useSwarmStore((s) => s.selectEarlierSwarm);

  useEffect(() => {
    void loadConversation(conversationId);
  }, [conversationId, loadConversation]);

  const activeView = selectedEarlierId && earlierCache ? earlierCache.view : currentView;
  const activePosts = selectedEarlierId && earlierCache ? earlierCache.posts : currentPosts;
  const viewingHistory = Boolean(selectedEarlierId);

  if (!activeView) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
        <PixelBee kind="queen" color={SWARM_COORDINATOR_COLOR} staticIcon size={40} />
        <p className="font-medium text-[13px] text-foreground">{t('No active swarm')}</p>
        <p className="max-w-[260px] text-[12px]">
          {t('Invoke /skill:swarm in chat to coordinate parallel workers in isolated copies.')}
        </p>
      </div>
    );
  }

  const paused = activeView.paused;
  const ended = activeView.ended;
  const colorByMember = new Map(
    activeView.workers.map((w) => [w.name, swarmWorkerColor(w.colorIndex)])
  );
  const activeCount = activeView.workers.filter((w) => !w.retired).length;
  const costLabel = formatSwarmCost(activeView.totalCostUsd);

  const openMemberSession = (memberId: string) => {
    if (memberId === 'coordinator') return;
    const worker = activeView.workers.find((w) => w.name === memberId);
    if (!worker?.childConversationId) return;
    addSidePanelSubagent({
      parentConversationId: conversationId,
      childConversationId: worker.childConversationId,
      title: `@${worker.name}`,
    });
  };

  const runAction = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await fn();
      if (!res.ok) setActionError(res.error ?? t('Action failed'));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const openLandingDiff = async (landingId: string, relPath: string) => {
    setDiffSelection({ landingId, relPath, loading: true, result: null });
    try {
      const res = await window.electronAPI.swarm.readLandingDiff(
        conversationId,
        landingId,
        relPath
      );
      if (!res.ok || !res.diff) {
        setDiffSelection({
          landingId,
          relPath,
          loading: false,
          result: { ok: false, error: res.error ?? 'Diff unavailable' },
        });
        return;
      }
      if (res.diff.binary) {
        setDiffSelection({
          landingId,
          relPath,
          loading: false,
          result: { ok: false, error: t('Binary file preview is unavailable') },
        });
        return;
      }
      setDiffSelection({
        landingId,
        relPath,
        loading: false,
        result: {
          ok: true,
          path: relPath,
          oldText: res.diff.before ?? '',
          newText: res.diff.after ?? '',
        },
      });
    } catch (err) {
      setDiffSelection({
        landingId,
        relPath,
        loading: false,
        result: { ok: false, error: err instanceof Error ? err.message : String(err) },
      });
    }
  };

  const modes: readonly { id: SwarmTabMode; label: string; count?: number }[] = [
    { id: 'overview', label: t('Overview') },
    { id: 'board', label: t('Board'), count: activePosts.length },
    { id: 'hive', label: t('Hive') },
    { id: 'landings', label: t('Landings'), count: activeView.landings.length },
  ];

  return (
    <div
      data-swarm-panel={conversationId}
      className={cn(
        'swarm-surface flex h-full min-h-0 flex-col bg-panel text-foreground',
        (!visible || paused || ended) && 'swarm-motion-paused'
      )}
    >
      {/* Top mode switcher + earlier swarm selector */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <div role="tablist" className="flex items-center gap-1 rounded-lg bg-muted/70 p-0.5">
          {modes.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={mode === tab.id}
              onClick={() => {
                setMode(tab.id);
                setDiffSelection(null);
              }}
              className={cn(
                'flex items-center gap-1 rounded-md px-2.5 py-1 font-medium text-[12px] transition-colors',
                mode === tab.id
                  ? 'bg-background text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && tab.count > 0 && (
                <span className="text-[10px] opacity-70 tabular-nums">{tab.count}</span>
              )}
            </button>
          ))}
        </div>

        {currentView && currentView.earlierSwarms.length > 0 && (
          <select
            aria-label={t('Earlier swarms')}
            value={selectedEarlierId ?? ''}
            onChange={(e) => {
              const next = e.target.value || null;
              void selectEarlierSwarm(conversationId, next);
            }}
            className="h-7 max-w-[140px] truncate rounded-md border border-border bg-background px-2 text-[11px] text-foreground"
          >
            <option value="">{t('Current swarm')}</option>
            {currentView.earlierSwarms.map((item, idx) => (
              <option key={item.swarmId} value={item.swarmId}>
                #{idx + 1} {item.goal ?? item.swarmId.slice(0, 8)}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {mode === 'overview' && (
          <OverviewTab
            view={activeView}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onOpenSession={openMemberSession}
          />
        )}
        {mode === 'board' && (
          <BoardTab
            posts={activePosts}
            hasMore={!viewingHistory && hasMorePosts}
            colorByMember={colorByMember}
            onLoadMore={() => void loadMorePosts(conversationId)}
            onOpenMember={openMemberSession}
          />
        )}
        {mode === 'hive' && (
          <SwarmHiveView
            view={activeView}
            posts={activePosts}
            selectedId={selectedId}
            onSelectMember={setSelectedId}
            onOpenMember={openMemberSession}
          />
        )}
        {mode === 'landings' &&
          (diffSelection ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2 text-[12px]">
                <Button size="xs" variant="ghost" onClick={() => setDiffSelection(null)}>
                  <ArrowLeft className="mr-1 h-3.5 w-3.5" />
                  {t('Back')}
                </Button>
                <span className="truncate font-mono text-foreground">{diffSelection.relPath}</span>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                <GitDiffPreview
                  result={diffSelection.result}
                  loading={diffSelection.loading}
                  unified
                />
              </div>
            </div>
          ) : (
            <LandingsTab
              view={activeView}
              readOnly={viewingHistory || ended}
              busy={actionBusy}
              onInspectFile={(landingId, relPath) => void openLandingDiff(landingId, relPath)}
              onUndo={(landingId, force) =>
                void runAction(() =>
                  window.electronAPI.swarm.undoLanding(conversationId, landingId, force)
                )
              }
              onRestore={(landingId) =>
                void runAction(() =>
                  window.electronAPI.swarm.restoreDiscard(conversationId, landingId)
                )
              }
            />
          ))}
      </div>

      {/* Bottom status & control bar */}
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-border/70 px-3 py-2">
        {actionError && <div className="text-[11px] text-destructive">{actionError}</div>}
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <div className="min-w-0 truncate tabular-nums">
            {activeCount} {t('active')}
            {costLabel ? ` · ${costLabel}` : ''}
          </div>
          {!viewingHistory && !ended && (
            <div className="flex shrink-0 items-center gap-1.5">
              {paused ? (
                <Button
                  size="xs"
                  disabled={actionBusy}
                  onClick={() =>
                    void runAction(() =>
                      window.electronAPI.swarm.resume(conversationId, 'continue')
                    )
                  }
                >
                  <Play className="mr-1 h-3 w-3" />
                  {t('Resume')}
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={actionBusy}
                  onClick={() =>
                    void runAction(() => window.electronAPI.swarm.pause(conversationId))
                  }
                >
                  <Pause className="mr-1 h-3 w-3" />
                  {t('Pause')}
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={actionBusy}
                onClick={() => void runAction(() => window.electronAPI.swarm.end(conversationId))}
              >
                <Square className="mr-1 h-3 w-3" />
                {t('End')}
              </Button>
            </div>
          )}
        </div>
        {activeView.workspace === 'copy' && (
          <p className="text-[11px] leading-snug text-muted-foreground/80">
            {t(
              'Working copies isolate file tools; shell commands still run locally under your approval settings.'
            )}
          </p>
        )}
      </div>
    </div>
  );
}

function OverviewTab({
  view,
  selectedId,
  onSelect,
  onOpenSession,
}: {
  readonly view: SwarmViewSnapshot;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onOpenSession: (id: string) => void;
}) {
  const { t } = useI18n();
  const paused = view.paused;
  const selectedWorker = selectedId
    ? (view.workers.find((w) => w.name === selectedId) ?? null)
    : null;
  const workerByName = new Map(view.workers.map((w) => [w.name, w]));
  const activeTasks = view.tasks.filter((task) => task.status !== 'cancelled');
  const selectedStatus = selectedWorker ? describeVisibleState(selectedWorker.state) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-3">
      {selectedWorker ? (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <div className="swarm-bee-tile flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border/60">
              <PixelBee
                kind="worker"
                color={swarmWorkerColor(selectedWorker.colorIndex)}
                state={workerBeeState(selectedWorker, paused)}
                size={34}
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                <span
                  className="truncate font-mono font-semibold text-[14px]"
                  style={{ color: beeTextColor(swarmWorkerColor(selectedWorker.colorIndex)) }}
                >
                  @{selectedWorker.name}
                </span>
                <SwarmWorkerModel worker={selectedWorker} />
              </div>
              <div className="truncate text-[12px] text-muted-foreground">
                {selectedWorker.agentType ?? selectedWorker.kind} ·{' '}
                {t(selectedStatus?.label ?? 'standby')}
                {selectedStatus?.detail ? ` · ${selectedStatus.detail}` : ''}
              </div>
            </div>
            {selectedWorker.childConversationId && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => onOpenSession(selectedWorker.name)}
              >
                {t('Open session')}
              </Button>
            )}
          </div>

          {selectedWorker.title && (
            <section>
              <h4 className="mb-1 font-medium text-[11px] text-muted-foreground">{t('Role')}</h4>
              <p className="font-medium text-[13px] text-foreground">{selectedWorker.title}</p>
            </section>
          )}

          {selectedWorker.brief && (
            <section>
              <h4 className="mb-1 font-medium text-[11px] text-muted-foreground">{t('Goal')}</h4>
              <div className="text-[13px] leading-relaxed">
                <Markdown text={selectedWorker.brief} />
              </div>
            </section>
          )}

          {selectedWorker.sharedPaths && selectedWorker.sharedPaths.length > 0 && (
            <section>
              <h4 className="mb-1 font-medium text-[11px] text-muted-foreground">
                {t('Owned paths')}
              </h4>
              <ul className="flex flex-col gap-0.5 font-mono text-[12px] text-foreground">
                {selectedWorker.sharedPaths.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </section>
          )}

          {selectedWorker.todos.length > 0 && (
            <section>
              <h4 className="mb-1.5 font-medium text-[11px] text-muted-foreground">
                {t('Steps')} ({selectedWorker.todo?.done ?? 0}/
                {selectedWorker.todo?.total ?? selectedWorker.todos.length})
              </h4>
              <ul className="flex flex-col gap-1">
                {selectedWorker.todos.map((todo) => (
                  <li
                    key={`${todo.status}:${todo.content}`}
                    className="flex items-center gap-2 text-[12px]"
                  >
                    <SwarmTaskCell
                      status={todo.status}
                      color={swarmWorkerColor(selectedWorker.colorIndex)}
                      className="h-4 w-4 text-muted-foreground"
                    />
                    <span
                      className={cn(
                        'min-w-0 flex-1',
                        todo.status === 'done' && 'text-muted-foreground line-through'
                      )}
                    >
                      {todo.content}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : (
        <>
          <section className="swarm-goal-card relative shrink-0 overflow-hidden border px-4 py-3.5">
            <svg
              aria-hidden
              viewBox="0 0 150 100"
              className="pointer-events-none absolute -right-4 -bottom-5 h-[100px] w-[150px]"
            >
              {GOAL_COMB.map((d) => (
                <path key={d} d={d} fill="var(--swarm-goal-watermark)" />
              ))}
            </svg>
            <div className="relative flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="font-medium text-[11px] text-muted-foreground">{t('Goal')}</h3>
                <p
                  data-swarm-goal
                  className="mt-1 break-words font-semibold text-[16px] leading-snug text-foreground"
                >
                  {view.goal ?? t('Swarm coordination in progress')}
                </p>
              </div>
              <PixelBee
                kind="queen"
                color={SWARM_COORDINATOR_COLOR}
                state={coordinatorBeeState(view)}
                size={40}
                className="shrink-0"
              />
            </div>
            {activeTasks.length > 0 && (
              <div aria-hidden className="relative mt-3 flex flex-wrap gap-1">
                {activeTasks.map((task) => {
                  const owner = task.worker ? workerByName.get(task.worker) : undefined;
                  const color = owner
                    ? swarmWorkerColor(owner.colorIndex)
                    : SWARM_COORDINATOR_COLOR;
                  return (
                    <SwarmTaskCell
                      key={task.id}
                      status={task.status}
                      color={color}
                      className="h-[18px] w-[18px] text-muted-foreground"
                    />
                  );
                })}
              </div>
            )}
          </section>

          <section>
            <div className="mb-2 flex items-baseline justify-between">
              <h4 className="font-medium text-[12px] text-muted-foreground">{t('Tasks')}</h4>
              {activeTasks.length > 0 && (
                <span className="text-[12px] text-muted-foreground tabular-nums">
                  <strong className="font-semibold text-foreground">
                    {activeTasks.filter((task) => task.status === 'done').length}
                  </strong>{' '}
                  / {activeTasks.length}
                </span>
              )}
            </div>
            {view.tasks.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">{t('No tasks planned yet.')}</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {view.tasks.map((task) => {
                  const owner = task.worker ? workerByName.get(task.worker) : undefined;
                  const color = owner
                    ? swarmWorkerColor(owner.colorIndex)
                    : SWARM_COORDINATOR_COLOR;
                  return (
                    <li
                      key={task.id}
                      className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-muted/50"
                    >
                      <SwarmTaskCell
                        status={task.status}
                        color={color}
                        className="h-4 w-4 text-muted-foreground"
                      />
                      <span
                        className={cn(
                          'min-w-0 flex-1 break-words',
                          task.status === 'done' && 'text-muted-foreground line-through',
                          task.status === 'cancelled' && 'text-muted-foreground/60 line-through'
                        )}
                      >
                        {task.title}
                      </span>
                      {owner && (
                        <button
                          type="button"
                          onClick={() => onSelect(owner.name)}
                          className="shrink-0 font-mono text-[11px] hover:underline"
                          style={{ color: beeTextColor(color) }}
                        >
                          @{owner.name}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}

      <section className="mt-auto border-t border-border/60 pt-3">
        <h4 className="mb-2 font-medium text-[12px] text-muted-foreground">{t('Team')}</h4>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={selectedId === null}
            onClick={() => onSelect(null)}
            className={cn(
              'flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[12px] transition-colors',
              selectedId === null
                ? 'border-foreground/30 bg-card text-foreground'
                : 'border-border/60 bg-transparent text-muted-foreground hover:bg-muted/50'
            )}
          >
            <PixelBee
              kind="queen"
              color={SWARM_COORDINATOR_COLOR}
              state={coordinatorBeeState(view)}
              size={18}
            />
            <span>{t('Overview')}</span>
          </button>
          {view.workers.map((worker) => {
            const color = swarmWorkerColor(worker.colorIndex);
            const active = selectedId === worker.name;
            return (
              <button
                key={worker.name}
                type="button"
                aria-pressed={active}
                onClick={() => onSelect(active ? null : worker.name)}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[12px] transition-colors',
                  active
                    ? 'border-foreground/30 bg-card text-foreground'
                    : 'border-border/60 bg-transparent text-muted-foreground hover:bg-muted/50'
                )}
              >
                <PixelBee
                  kind="worker"
                  color={color}
                  state={workerBeeState(worker, paused)}
                  size={18}
                />
                <span>@{worker.name}</span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function BoardTab({
  posts,
  hasMore,
  colorByMember,
  onLoadMore,
  onOpenMember,
}: {
  readonly posts: readonly SwarmPostSnapshot[];
  readonly hasMore: boolean;
  readonly colorByMember: ReadonlyMap<string, string>;
  readonly onLoadMore: () => void;
  readonly onOpenMember: (id: string) => void;
}) {
  const { t } = useI18n();
  const [expandedSeqs, setExpandedSeqs] = useState<Set<number>>(() => new Set());

  const toggleFold = (seq: number) => {
    setExpandedSeqs((prev) => {
      const next = new Set(prev);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });
  };

  if (posts.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-[12px] text-muted-foreground">
        {t('No board posts yet.')}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-3">
      {hasMore && (
        <Button size="xs" variant="ghost" className="self-center" onClick={onLoadMore}>
          {t('Load earlier posts')}
        </Button>
      )}
      {posts.map((post) => {
        if (post.kind === 'system') {
          return (
            <div
              key={post.seq}
              className="flex items-center gap-2 px-2 py-1 text-[11px] text-muted-foreground"
            >
              <span className="h-px flex-1 bg-border/60" />
              <span>{formatSystemNotice(post.notice)}</span>
              <span className="tabular-nums opacity-70">{formatRelativeTime(post.at)}</span>
              <span className="h-px flex-1 bg-border/60" />
            </div>
          );
        }

        if (post.kind === 'user-directive') {
          const targetColor = colorByMember.get(post.member) ?? SWARM_COORDINATOR_COLOR;
          return (
            <article
              key={post.seq}
              data-swarm-post={post.seq}
              className="rounded-xl border border-border/70 bg-card/80 p-3 text-card-foreground"
            >
              <header className="mb-1 flex items-center gap-1.5 text-[12px]">
                <span className="font-semibold text-foreground">{t('You')}</span>
                <span
                  className="font-mono text-[11px]"
                  style={{ color: beeTextColor(targetColor) }}
                >
                  → @{post.member}
                </span>
                <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
                  {formatRelativeTime(post.at)}
                </span>
              </header>
              <p className="text-[13px] text-foreground">{post.excerpt}</p>
            </article>
          );
        }

        const authorColor =
          post.from === 'coordinator'
            ? SWARM_COORDINATOR_COLOR
            : (colorByMember.get(post.from) ?? SWARM_COORDINATOR_COLOR);
        const expanded = expandedSeqs.has(post.seq);
        const longText = post.text.length > 360 || post.text.split('\n').length > 6;

        return (
          <article
            key={post.seq}
            data-swarm-post={post.seq}
            className="rounded-xl border border-border/70 bg-card p-3 text-card-foreground"
          >
            <header className="mb-1.5 flex items-center gap-1.5 text-[12px]">
              <button
                type="button"
                onClick={() => onOpenMember(post.from)}
                className="flex items-center gap-1.5 font-mono font-semibold hover:underline"
                style={{ color: beeTextColor(authorColor) }}
              >
                {post.from !== 'user' && (
                  <PixelBee
                    kind={post.from === 'coordinator' ? 'queen' : 'worker'}
                    color={authorColor}
                    staticIcon
                    size={16}
                  />
                )}
                <span>
                  {post.from === 'coordinator'
                    ? t('Coordinator')
                    : post.from === 'user'
                      ? t('You')
                      : `@${post.from}`}
                </span>
              </button>
              {post.to.length > 0 && (
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  →{' '}
                  {post.to
                    .map((r) =>
                      r === 'coordinator' ? t('Coordinator') : r === 'user' ? t('You') : `@${r}`
                    )
                    .join(', ')}
                </span>
              )}
              {post.intent === 'question' && (
                <span className="rounded-full bg-muted px-1.5 py-0.5 font-medium text-[10px] text-foreground">
                  {t('Question')}
                </span>
              )}
              <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
                {formatRelativeTime(post.at)}
              </span>
            </header>
            <div
              className={cn(
                'text-[13px] leading-relaxed',
                longText && !expanded && 'swarm-markdown--folded'
              )}
            >
              <Markdown text={post.text} />
            </div>
            {longText && (
              <button
                type="button"
                onClick={() => toggleFold(post.seq)}
                className="mt-1 font-medium text-[11px] text-muted-foreground hover:text-foreground"
              >
                {expanded ? t('Show less') : t('Show more')}
              </button>
            )}
          </article>
        );
      })}
    </div>
  );
}

function LandingsTab({
  view,
  readOnly,
  busy,
  onInspectFile,
  onUndo,
  onRestore,
}: {
  readonly view: SwarmViewSnapshot;
  readonly readOnly: boolean;
  readonly busy: boolean;
  readonly onInspectFile: (landingId: string, relPath: string) => void;
  readonly onUndo: (landingId: string, force: boolean) => void;
  readonly onRestore: (landingId: string) => void;
}) {
  const { t } = useI18n();
  if (view.landings.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-[12px] text-muted-foreground">
        {t('No landings or discards recorded yet.')}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-3">
      {view.landings.map((item: SwarmLandingSnapshot) => {
        const color = swarmWorkerColor(item.memberColorIndex);
        return (
          <div
            key={item.id}
            data-swarm-landing={item.id}
            className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card p-3"
          >
            <div className="flex items-center gap-2">
              <PixelBee kind="worker" color={color} staticIcon size={18} />
              <span
                className="font-mono font-semibold text-[12px]"
                style={{ color: beeTextColor(color) }}
              >
                @{item.member}
              </span>
              <span className="rounded-full bg-muted px-2 py-0.5 font-medium text-[10px] text-muted-foreground">
                {item.status}
              </span>
              {(item.verified || item.verdictOutdated) && (
                <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                  {item.verdictOutdated ? t('Verification outdated') : t('Verified by')}
                </span>
              )}
              <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
                {formatRelativeTime(item.at)}
              </span>
            </div>

            {item.files.length > 0 && (
              <ul className="flex flex-col gap-0.5">
                {item.files.map((file) => (
                  <li key={file}>
                    {item.kind === 'landed' ? (
                      <button
                        type="button"
                        onClick={() => onInspectFile(item.id, file)}
                        className="w-full truncate rounded px-1.5 py-0.5 text-left font-mono text-[11px] text-foreground hover:bg-muted"
                      >
                        {file}
                      </button>
                    ) : (
                      <span className="block truncate px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {file}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {!readOnly && (
              <div className="flex items-center justify-end gap-1.5 pt-1">
                {item.kind === 'landed' && item.status === 'applied' && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onUndo(item.id, false)}
                  >
                    <Undo2 className="mr-1 h-3 w-3" />
                    {t('Undo landing')}
                  </Button>
                )}
                {item.kind === 'discarded' && item.status === 'discarded' && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onRestore(item.id)}
                  >
                    <RotateCcw className="mr-1 h-3 w-3" />
                    {t('Restore changes')}
                  </Button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
