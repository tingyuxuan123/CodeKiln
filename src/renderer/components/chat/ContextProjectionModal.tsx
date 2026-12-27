import type { CompressionBlock } from '@shared/contextEngine';
import type { ContextProjectionMessageRow, ContextProjectionView } from '@shared/contextMemoryIpc';
import type { ContextOccupancy } from '@shared/types/agent';
import { CheckCircle2, Circle, Info, RotateCw, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Dialog, DialogPanel, DialogPopup, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { ContextProjectionTracks } from './ContextProjectionTracks';
import { formatTokenCount, pieceLabel } from './contextProjectionLayout';
import { effectiveContextLimit } from './usageSegments';

interface ContextProjectionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
  occupancy?: ContextOccupancy;
  initialBlockId?: string | null;
}

const PAGE_SIZE = 20;
const REMARK_PLUGINS = [remarkGfm];

const SUMMARY_MARKDOWN: Components = {
  img: ({ alt }) => <span>{alt}</span>,
  h1: ({ children }) => <h4 className="mt-3 mb-1 font-semibold text-foreground">{children}</h4>,
  h2: ({ children }) => <h4 className="mt-3 mb-1 font-semibold text-foreground">{children}</h4>,
  h3: ({ children }) => <h4 className="mt-3 mb-1 font-semibold text-foreground">{children}</h4>,
  p: ({ children }) => (
    <p className="my-1.5 text-[calc(12.5rem/14)] leading-relaxed text-foreground/90">{children}</p>
  ),
  ul: ({ children }) => (
    <ul className="my-1.5 list-disc space-y-0.5 pl-4 text-[calc(12.5rem/14)] text-foreground/90">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-1.5 list-decimal space-y-0.5 pl-4 text-[calc(12.5rem/14)] text-foreground/90">
      {children}
    </ol>
  ),
  code: ({ children }) => (
    <code className="rounded bg-muted px-1 py-0.5 font-mono text-[calc(11.5rem/14)]">
      {children}
    </code>
  ),
};

const ROLE_LABEL: Record<string, string> = {
  user: 'User',
  assistant: 'Assistant role',
  toolResult: 'Tool',
  tool: 'Tool',
  system: 'System',
  custom: 'Custom',
};

const TODO_ICON = {
  open: Circle,
  done: CheckCircle2,
  dropped: XCircle,
} as const;

const TODO_ICON_CLASS = {
  open: 'text-info',
  done: 'text-success',
  dropped: 'text-muted-foreground',
} as const;

const CONTEXT_CHANGE = {
  compacted: 'Compacted by Pi',
  deleted: 'Removed from context',
  replaced: 'Edited in context',
} as const;
const REF_LINK =
  'inline-flex min-w-0 max-w-full items-center gap-1 rounded-[6px] px-1 py-0.5 text-foreground/85 tabular-nums hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

function BlockEvidence({
  projection,
  block,
  jump,
  openBlock,
}: {
  projection: ContextProjectionView;
  block: CompressionBlock;
  jump: (ref: string) => void;
  openBlock: (id: string) => void;
}) {
  const { t } = useI18n();
  const commit = projection.blockStats.find((stat) => stat.blockId === block.id)?.commit;
  const related = (label: string, ids: string[]) =>
    ids.length > 0 && (
      <div className="flex min-w-0 items-baseline gap-2">
        <dt className="shrink-0 text-muted-foreground">{label}</dt>
        <dd className="flex min-w-0 flex-wrap items-baseline gap-1">
          {ids.map((id) => {
            const active = projection.blocks.find((item) => item.id === id);
            const target = active ?? projection.supersededBlocks.find((item) => item.id === id);
            if (!target) return null;
            return (
              <button
                type="button"
                key={id}
                data-projection-block={id}
                title={target.topic}
                className={REF_LINK}
                onClick={() => openBlock(id)}
              >
                {id}
                <span className="max-w-36 truncate text-muted-foreground">{target.topic}</span>
                {!active && (
                  <span className="shrink-0 text-muted-foreground">{t('Superseded')}</span>
                )}
              </button>
            );
          })}
        </dd>
      </div>
    );
  return (
    <dl className="mt-1.5 flex flex-wrap gap-x-6 gap-y-1 text-[calc(12rem/14)]">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <dt className="text-muted-foreground">{t('Source')}</dt>
        {commit ? (
          <dd className="flex flex-wrap gap-x-1">
            <button
              type="button"
              className={REF_LINK}
              title={commit.callId}
              data-projection-jump={commit.callRef}
              onClick={() => jump(commit.callRef)}
            >
              {t('Tool call')} {commit.callRef}
            </button>
            <button
              type="button"
              className={REF_LINK}
              data-projection-jump={commit.resultRef}
              onClick={() => jump(commit.resultRef)}
            >
              {t('Result')} {commit.resultRef}
            </button>
          </dd>
        ) : (
          <dd title={t('No matching commit receipt')}>{t('Unknown')}</dd>
        )}
      </div>
      {commit &&
        related(
          t('Same batch'),
          commit.batch.filter((id) => id !== block.id)
        )}
      {related(t('Directly replaced'), block.supersedes)}
    </dl>
  );
}

export function ContextProjectionModal({
  open,
  onOpenChange,
  conversationId,
  occupancy,
  initialBlockId = null,
}: ContextProjectionModalProps) {
  const { t } = useI18n();
  const [projection, setProjection] = useState<ContextProjectionView | null>(null);
  const [selectedPieceIdx, setSelectedPieceIdx] = useState<number>(-1);
  const [detailMessage, setDetailMessage] = useState<ContextProjectionMessageRow | null>(null);
  const [olderBlockId, setOlderBlockId] = useState<string | null>(null);
  const focusedRow = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const [showWorkingState, setShowWorkingState] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!conversationId) return;
    const current = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const result = await window.electronAPI.contextEngine.projection(conversationId);
      if (current !== request.current) return;
      setDetailMessage(null);
      setOlderBlockId(null);
      if (!result.ok) {
        if (result.error === 'Conversation not found') {
          setError(null);
          setProjection(null);
        } else {
          setError(result.error);
          setProjection(null);
        }
      } else {
        setProjection(result.projection);
      }
    } catch (err) {
      if (current !== request.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setProjection(null);
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => {
    if (!open) return;
    setProjection(null);
    setPageIndex(0);
    void load();
    return () => {
      request.current++;
    };
  }, [open, load]);

  useEffect(() => {
    if (detailMessage) focusedRow.current?.scrollIntoView?.({ block: 'nearest' });
  }, [detailMessage]);

  // Select initial block (or first compressed piece, or first piece) when data arrives.
  useEffect(() => {
    if (!projection || projection.pieces.length === 0) {
      setSelectedPieceIdx(-1);
      return;
    }
    if (initialBlockId) {
      const idx = projection.pieces.findIndex((piece) => piece.blockId === initialBlockId);
      if (idx >= 0) {
        setSelectedPieceIdx(idx);
        setPageIndex(0);
        setDetailMessage(null);
        return;
      }
    }
    setSelectedPieceIdx((prev) => {
      if (prev >= 0 && prev < projection.pieces.length) return prev;
      const firstCompressed = projection.pieces.findIndex((piece) => piece.blockId !== null);
      return firstCompressed >= 0 ? firstCompressed : 0;
    });
  }, [projection, initialBlockId]);

  const selectedPiece =
    projection && selectedPieceIdx >= 0 ? projection.pieces[selectedPieceIdx] : undefined;
  const selectedBlock = useMemo(() => {
    if (!projection || !selectedPiece?.blockId) return undefined;
    return projection.blocks.find((block) => block.id === selectedPiece.blockId);
  }, [projection, selectedPiece]);
  const selectedBlockStat = useMemo(() => {
    if (!projection || !selectedBlock) return undefined;
    return projection.blockStats.find((stat) => stat.blockId === selectedBlock.id);
  }, [projection, selectedBlock]);
  const olderBlock = projection?.supersededBlocks.find((block) => block.id === olderBlockId);
  const detailBlock = olderBlock ?? selectedBlock;
  const detailStat = olderBlock
    ? projection?.blockStats.find((stat) => stat.blockId === olderBlock.id)
    : selectedBlockStat;

  const memberMessages = useMemo(() => {
    if (!projection || !selectedPiece) return [];
    if (selectedBlock) {
      return projection.messages.filter((msg) => msg.blockId === selectedBlock.id);
    }
    return projection.messages.slice(selectedPiece.startIndex, selectedPiece.endIndex + 1);
  }, [projection, selectedPiece, selectedBlock]);

  const pageCount = Math.max(1, Math.ceil(memberMessages.length / PAGE_SIZE));
  const clampedPage = Math.min(pageIndex, pageCount - 1);
  const pageMessages = memberMessages.slice(clampedPage * PAGE_SIZE, (clampedPage + 1) * PAGE_SIZE);

  const handleSelectPiece = (index: number) => {
    setSelectedPieceIdx(index);
    setPageIndex(0);
    setDetailMessage(null);
    setOlderBlockId(null);
  };

  const openBlock = (id: string) => {
    if (!projection) return;
    const index = projection.pieces.findIndex((piece) => piece.blockId === id);
    if (index >= 0) handleSelectPiece(index);
    else {
      setDetailMessage(null);
      setOlderBlockId(id);
    }
  };

  const jump = (ref: string) => {
    if (!projection) return;
    const index = projection.messages.findIndex((msg) => msg.ref === ref);
    const piece = projection.pieces.find((p) => p.startIndex <= index && index <= p.endIndex);
    if (!piece) return;
    const offset = piece.blockId
      ? projection.messages.slice(0, index).filter((msg) => msg.blockId === piece.blockId).length
      : index - piece.startIndex;
    setSelectedPieceIdx(piece.index);
    setPageIndex(Math.floor(offset / PAGE_SIZE));
    setOlderBlockId(null);
    setDetailMessage(projection.messages[index]);
  };

  const scopeNote = t(
    'Two tracks show conversation history only; the full request also includes system rules, tool definitions, memory, and runtime wrappers.'
  );

  const requestLimit = effectiveContextLimit(occupancy);
  const requestPill =
    occupancy && requestLimit > 0
      ? `${t('Request')} ${formatTokenCount(occupancy.used)} / ${formatTokenCount(requestLimit)}`
      : projection
        ? projection.calibration.calibrated
          ? `${t('Calibrated')} · ${t('Samples')} ${projection.calibration.sampleCount}`
          : t('Uncalibrated')
        : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        showCloseButton={false}
        className="max-h-[88vh] min-h-[520px] w-[94vw] max-w-[1120px] gap-0 overflow-hidden rounded-[10px] bg-background p-0"
      >
        {/* Minimal top bar matching ruagent ContextPage */}
        <header className="flex h-12 shrink-0 items-center gap-2 border-line border-b px-5">
          <DialogTitle className="font-semibold text-[calc(15rem/14)] text-foreground">
            {t('Context')}
          </DialogTitle>
          <span
            role="img"
            aria-label={scopeNote}
            title={scopeNote}
            className="inline-flex size-5 items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <Info className="size-3.5" />
          </span>
          <span className="flex-1" />
          {projection && (
            <button
              type="button"
              data-projection-working-toggle=""
              onClick={() => setShowWorkingState((prev) => !prev)}
              className={cn(
                'inline-flex h-7 shrink-0 items-center rounded-[5px] px-2.5 text-[calc(12rem/14)] transition-colors',
                showWorkingState
                  ? 'bg-selection font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              {t('Working state')}
              {projection.workingState.todos.length > 0 && (
                <span className="ml-1 tabular-nums">({projection.workingState.todos.length})</span>
              )}
            </button>
          )}
          <button
            type="button"
            aria-label={t('Refresh')}
            title={t('Refresh')}
            disabled={loading}
            onClick={() => void load()}
            className="inline-flex size-7 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            <RotateCw className={cn('size-3.5', loading && 'animate-spin')} />
          </button>
          <button
            type="button"
            aria-label={t('Close')}
            title={t('Close')}
            onClick={() => onOpenChange(false)}
            className="inline-flex size-7 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </header>

        <DialogPanel className="px-6 py-5">
          <div className="mx-auto flex w-full max-w-[1100px] flex-col">
            {loading && !projection && (
              <p className="py-16 text-center text-[calc(12.5rem/14)] text-muted-foreground">
                {t('Loading…')}
              </p>
            )}
            {error && (
              <div
                role="alert"
                className="rounded-lg bg-destructive/10 px-4 py-3 text-[calc(12.5rem/14)] text-destructive"
              >
                {error}
              </div>
            )}
            {!loading && !error && !projection && (
              <p className="py-16 text-center text-[calc(12.5rem/14)] text-muted-foreground">
                {t('No context projection available for this conversation yet.')}
              </p>
            )}

            {projection && (
              <>
                {/* Typographic KPI row — calm numbers directly on canvas, zero heavy borders */}
                <dl
                  className="flex flex-wrap items-end gap-x-10 gap-y-3"
                  data-slot="projection-summary"
                >
                  <div>
                    <dt className="text-[calc(11.5rem/14)] text-muted-foreground">
                      {t('Projected history')}
                    </dt>
                    <dd className="mt-1 font-semibold text-[calc(28rem/14)] leading-none tracking-tight text-foreground tabular-nums">
                      {formatTokenCount(projection.projectedTokens)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[calc(11.5rem/14)] text-muted-foreground">
                      {t('Raw history')}
                    </dt>
                    <dd className="mt-1 font-medium text-[calc(20rem/14)] leading-none text-foreground/80 tabular-nums">
                      {formatTokenCount(projection.rawTokens)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[calc(11.5rem/14)] text-muted-foreground">
                      {t('Message count')}
                    </dt>
                    <dd className="mt-1 font-medium text-[calc(20rem/14)] leading-none text-foreground/80 tabular-nums">
                      {projection.rawCount}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[calc(11.5rem/14)] text-muted-foreground">
                      {t('Compression blocks')}
                    </dt>
                    <dd className="mt-1 font-medium text-[calc(20rem/14)] leading-none text-foreground/80 tabular-nums">
                      {projection.activeBlockCount}
                    </dd>
                  </div>
                  <div className="ml-auto flex flex-wrap items-center gap-2 self-center">
                    {projection.pendingCalls > 0 && (
                      <span className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full bg-warning/10 px-2.5 text-[calc(11.5rem/14)] text-foreground tabular-nums">
                        <i className="size-1.5 rounded-full bg-warning" />
                        {t('Pending tool calls')} {projection.pendingCalls}
                      </span>
                    )}
                    {requestPill && (
                      <span className="inline-flex h-6 items-center rounded-full bg-muted px-2.5 text-[calc(11.5rem/14)] text-muted-foreground tabular-nums">
                        {requestPill}
                      </span>
                    )}
                  </div>
                </dl>

                {/* Optional Working state drawer (goal / notes / todos) */}
                {showWorkingState && (
                  <section
                    data-slot="projection-working-state"
                    className="mt-4 space-y-3 rounded-lg bg-muted/40 p-4 text-[calc(12.5rem/14)]"
                  >
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <div className="flex items-center gap-2 text-[calc(11rem/14)] text-muted-foreground">
                          <span>{t('Goal')}</span>
                          <span className="font-mono">r{projection.workingState.revision}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-foreground">
                          {projection.workingState.goal || t('No goal set')}
                        </p>
                      </div>
                      <div>
                        <div className="text-[calc(11rem/14)] text-muted-foreground">
                          {t('Notes')}
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-foreground">
                          {projection.workingState.notes || t('No notes')}
                        </p>
                      </div>
                    </div>
                    {projection.workingState.todos.length > 0 && (
                      <ul className="divide-y divide-line border-line border-t pt-2">
                        {projection.workingState.todos.map((todo) => {
                          const Icon = TODO_ICON[todo.status];
                          return (
                            <li key={todo.id} className="flex items-center gap-2 py-1.5">
                              <Icon
                                className={cn('size-3.5 shrink-0', TODO_ICON_CLASS[todo.status])}
                              />
                              <span
                                className={cn(
                                  'min-w-0 flex-1 text-foreground',
                                  todo.status === 'dropped' && 'text-muted-foreground line-through'
                                )}
                              >
                                {todo.body}
                              </span>
                              {todo.before_delivery && (
                                <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[calc(10.5rem/14)] text-warning-foreground">
                                  {t('before_delivery')}
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                )}

                {/* Dual-track Sankey SVG canvas */}
                {projection.pieces.length > 0 ? (
                  <ContextProjectionTracks
                    pieces={projection.pieces}
                    blocks={projection.blocks}
                    selectedIndex={selectedPieceIdx}
                    onSelectPiece={handleSelectPiece}
                  />
                ) : (
                  <p className="py-12 text-center text-[calc(13rem/14)] text-muted-foreground">
                    {t('No raw messages recorded.')}
                  </p>
                )}

                {/* Master-detail inspection area */}
                {selectedPiece?.nativeSummary && (
                  <section className="mt-7 space-y-1.5 text-[calc(12rem/14)] text-muted-foreground">
                    <h3 className="font-semibold text-[calc(15rem/14)] text-foreground tabular-nums">
                      {pieceLabel(selectedPiece, t)} ·{' '}
                      {formatTokenCount(selectedPiece.projectedTokens)} tokens
                    </h3>
                    <p>
                      {t(
                        'Pi added this summary to the projected history. It has no corresponding raw message.'
                      )}
                    </p>
                  </section>
                )}
                {selectedPiece && !selectedPiece.nativeSummary && (
                  <div className="mt-7 grid grid-cols-1 items-start gap-x-6 gap-y-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,380px)]">
                    {/* Left column: Scope header + Member messages */}
                    <div className="min-w-0 space-y-4">
                      {selectedBlock ? (
                        <div>
                          <div className="flex items-center gap-2.5">
                            <span
                              className="inline-flex h-6 shrink-0 items-center rounded-[5px] px-2 font-medium text-[calc(11.5rem/14)] text-background tabular-nums"
                              style={{ background: 'var(--cp-map-history)' }}
                            >
                              {selectedBlock.id}
                            </span>
                            <h3 className="min-w-0 flex-1 truncate font-semibold text-[calc(15rem/14)] text-foreground">
                              {selectedBlock.topic}
                            </h3>
                          </div>
                          <dl className="mt-2.5 flex flex-wrap gap-x-7 gap-y-1.5 text-[calc(12rem/14)]">
                            <div className="flex items-baseline gap-2">
                              <dt className="text-muted-foreground">{t('Compression')}</dt>
                              <dd className="text-foreground/85 tabular-nums">
                                {formatTokenCount(
                                  selectedBlockStat?.rawTokens ?? selectedPiece.rawTokens
                                )}{' '}
                                →{' '}
                                {formatTokenCount(
                                  selectedBlockStat?.summaryTokens ?? selectedPiece.projectedTokens
                                )}
                              </dd>
                            </div>
                            <div className="flex items-baseline gap-2">
                              <dt className="text-muted-foreground">{t('Members')}</dt>
                              <dd className="text-foreground/85 tabular-nums">
                                {memberMessages.length}
                              </dd>
                            </div>
                            <div className="flex items-baseline gap-2">
                              <dt className="text-muted-foreground">{t('Original')}</dt>
                              <dd className="text-foreground/85">{t('Archived')}</dd>
                            </div>
                          </dl>
                          <BlockEvidence
                            projection={projection}
                            block={selectedBlock}
                            openBlock={openBlock}
                            jump={jump}
                          />
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                          <h3 className="font-semibold text-[calc(15rem/14)] text-foreground tabular-nums">
                            {pieceLabel(selectedPiece, t)}
                          </h3>
                          <span className="text-[calc(12rem/14)] text-muted-foreground tabular-nums">
                            {formatTokenCount(selectedPiece.rawTokens)}
                            {selectedPiece.rawTokens !== selectedPiece.projectedTokens &&
                              ` → ${formatTokenCount(selectedPiece.projectedTokens)}`}{' '}
                            tokens
                          </span>
                          {selectedPiece.protectedRef && (
                            <span className="text-xs text-muted-foreground">
                              {t('Latest user message protected')} · {selectedPiece.protectedRef}
                            </span>
                          )}
                          {selectedPiece.pendingCalls > 0 && (
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {t('Pending tool calls')} {selectedPiece.pendingCalls}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Member message list tile */}
                      <section className="overflow-hidden rounded-lg bg-muted/35">
                        <div className="flex flex-wrap items-center justify-between gap-y-1 border-line border-b px-4 py-2 text-[calc(12rem/14)]">
                          <span className="text-muted-foreground tabular-nums">
                            {t('Member messages')} {memberMessages.length}
                          </span>
                          {pageCount > 1 && (
                            <div className="flex items-center gap-2 text-[calc(11.5rem/14)]">
                              <button
                                type="button"
                                disabled={clampedPage === 0}
                                onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                                className="text-muted-foreground hover:text-foreground disabled:opacity-40"
                              >
                                {t('Previous page')}
                              </button>
                              <span className="text-muted-foreground tabular-nums">
                                {clampedPage + 1}/{pageCount}
                              </span>
                              <button
                                type="button"
                                disabled={clampedPage >= pageCount - 1}
                                onClick={() => setPageIndex((p) => Math.min(pageCount - 1, p + 1))}
                                className="text-muted-foreground hover:text-foreground disabled:opacity-40"
                              >
                                {t('Next page')}
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="divide-y divide-line">
                          {pageMessages.map((msg) => {
                            const focused = detailMessage?.ref === msg.ref;
                            return (
                              <div
                                key={msg.ref}
                                ref={focused ? focusedRow : undefined}
                                className={cn(
                                  'flex flex-col gap-1 px-4 py-2.5 text-[calc(12rem/14)] transition-colors',
                                  focused && 'bg-selection/60'
                                )}
                              >
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                  <span className="shrink-0 font-mono text-[calc(11rem/14)] text-muted-foreground">
                                    {msg.ref}
                                  </span>
                                  <span className="shrink-0 text-muted-foreground">
                                    {t(ROLE_LABEL[msg.role] ?? msg.role)}
                                  </span>
                                  {msg.archived && (
                                    <span className="shrink-0 rounded bg-muted px-1.5 text-[calc(10.5rem/14)] leading-[calc(18rem/14)] text-muted-foreground">
                                      {t('Hidden')}
                                    </span>
                                  )}
                                  {msg.summaryBefore && (
                                    <span className="shrink-0 rounded bg-muted px-1.5 text-[calc(10.5rem/14)] leading-[calc(18rem/14)] text-foreground/80">
                                      {t('Summary')}
                                    </span>
                                  )}
                                  <span className="min-w-0 flex-1 truncate text-foreground/85 max-sm:order-last max-sm:basis-full">
                                    {msg.preview ||
                                      (msg.contextChange === 'deleted'
                                        ? t('Removed from context')
                                        : t('Empty message'))}
                                  </span>
                                  <span className="shrink-0 whitespace-nowrap text-[calc(11rem/14)] text-muted-foreground tabular-nums">
                                    {msg.rawTokens === msg.projectedTokens
                                      ? formatTokenCount(msg.rawTokens)
                                      : `${formatTokenCount(msg.rawTokens)} → ${formatTokenCount(msg.projectedTokens)}`}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setDetailMessage(msg)}
                                    className="shrink-0 text-muted-foreground hover:text-foreground"
                                  >
                                    {t('Expand')}
                                  </button>
                                </div>
                                {(msg.protected ||
                                  (msg.contextChange && msg.contextChange !== 'deleted')) && (
                                  <div className="flex flex-wrap gap-x-2 text-[calc(11rem/14)] text-muted-foreground sm:pl-14">
                                    {msg.protected && (
                                      <span>{t('Latest user message protected')}</span>
                                    )}
                                    {msg.contextChange && (
                                      <span>{t(CONTEXT_CHANGE[msg.contextChange])}</span>
                                    )}
                                  </div>
                                )}
                                {((msg.calls && msg.calls.length > 0) ||
                                  (msg.results && msg.results.length > 0)) && (
                                  <div className="flex flex-col gap-0.5 text-[calc(11rem/14)] text-muted-foreground sm:pl-14">
                                    {msg.calls?.map((call) => (
                                      <div
                                        key={call.callId}
                                        className="flex flex-wrap items-baseline gap-x-2"
                                      >
                                        <span className="truncate font-mono" title={call.callId}>
                                          → {call.name} · {call.callId}
                                        </span>
                                        {call.inputOmitted && <span>{t('Input omitted')}</span>}
                                        {call.pending && <span>{t('Awaiting result')}</span>}
                                        {call.isError && (
                                          <span className="text-destructive">{t('Error')}</span>
                                        )}
                                        {call.resultRef && (
                                          <button
                                            type="button"
                                            className={REF_LINK}
                                            data-projection-jump={call.resultRef}
                                            onClick={() => jump(call.resultRef!)}
                                          >
                                            {t('Result')} {call.resultRef}
                                          </button>
                                        )}
                                      </div>
                                    ))}
                                    {msg.results?.map((result) => (
                                      <div
                                        key={result.callId}
                                        className={cn(
                                          'flex flex-wrap items-baseline gap-x-2',
                                          result.isError && 'text-destructive'
                                        )}
                                      >
                                        <span className="truncate font-mono" title={result.callId}>
                                          ← {result.callId}
                                        </span>
                                        {result.isError ? ` (${t('Error')})` : ''}
                                        {result.callRef && (
                                          <button
                                            type="button"
                                            className={REF_LINK}
                                            data-projection-jump={result.callRef}
                                            onClick={() => jump(result.callRef!)}
                                          >
                                            {t('Tool call')} {result.callRef}
                                          </button>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    </div>

                    {/* Right column: Sticky Summary / Message Detail */}
                    <aside
                      data-slot="projection-detail"
                      className="min-w-0 rounded-lg bg-muted/40 p-4 [overflow-wrap:anywhere] lg:sticky lg:top-0"
                    >
                      {detailMessage ? (
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[calc(12rem/14)] text-muted-foreground">
                              {detailMessage.ref} ·{' '}
                              {t(ROLE_LABEL[detailMessage.role] ?? detailMessage.role)}
                            </span>
                            <button
                              type="button"
                              aria-label={t('Close')}
                              onClick={() => setDetailMessage(null)}
                              className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <X className="size-3.5" />
                            </button>
                          </div>
                          <pre className="max-h-[420px] overflow-y-auto whitespace-pre-wrap break-words font-mono text-[calc(11.5rem/14)] leading-relaxed text-foreground/90">
                            {detailMessage.fullText ||
                              detailMessage.preview ||
                              (detailMessage.contextChange === 'deleted'
                                ? t('Removed from context')
                                : t('Empty message'))}
                          </pre>
                        </div>
                      ) : detailBlock ? (
                        <div className="space-y-3" key={detailBlock.id}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[calc(12rem/14)] text-muted-foreground">
                              {t('Summary')}
                            </span>
                            {olderBlock && (
                              <button
                                type="button"
                                aria-label={t('Close')}
                                className={REF_LINK}
                                onClick={() => setOlderBlockId(null)}
                              >
                                <X className="size-3.5" />
                              </button>
                            )}
                          </div>
                          <div className="space-y-1.5">
                            <span
                              className="inline-flex h-5 items-center rounded-[4px] px-1.5 font-medium text-[calc(11rem/14)] text-background tabular-nums"
                              style={{ background: 'var(--cp-map-history)' }}
                            >
                              {detailBlock.id}
                            </span>
                            <h4 className="font-semibold text-[calc(13.5rem/14)] leading-snug text-foreground">
                              {detailBlock.topic}
                            </h4>
                            <p className="text-[calc(11.5rem/14)] text-muted-foreground">
                              {t('{{count}} messages', {
                                count: detailStat?.messageCount ?? memberMessages.length,
                              })}{' '}
                              ·{' '}
                              <span className="text-foreground/80">
                                {olderBlock ? t('Superseded') : t('In effect')}
                              </span>
                            </p>
                            {olderBlock && (
                              <BlockEvidence
                                projection={projection}
                                block={olderBlock}
                                openBlock={openBlock}
                                jump={jump}
                              />
                            )}
                          </div>
                          <div className="max-h-[380px] overflow-y-auto border-line border-t pt-2.5">
                            <ReactMarkdown
                              remarkPlugins={REMARK_PLUGINS}
                              components={SUMMARY_MARKDOWN}
                            >
                              {detailBlock.summary}
                            </ReactMarkdown>
                          </div>
                        </div>
                      ) : (
                        <div className="flex h-36 items-center justify-center text-[calc(12.5rem/14)] text-muted-foreground">
                          {t('Expand a message to inspect its content')}
                        </div>
                      )}
                    </aside>
                  </div>
                )}
              </>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
