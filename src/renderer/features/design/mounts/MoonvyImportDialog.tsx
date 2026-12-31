import { MOONVY_CONVERTER_VERSION } from '@shared/design/moonvyLayers';
import {
  diffMoonvyBoards,
  hasMoonvyLayoutDrift,
  type MoonvyBoardDiffItem,
  type MoonvyDiffResult,
} from '@shared/design/moonvySync';
import {
  type DesignErrorCode,
  MOONVY_SELECTION_LIMIT,
  type MoonvyBoard,
} from '@shared/types/design';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { MoonvyUpdateContext, MoonvyUpdateSummary } from '../host/moonvy-import';
import { useTranslation } from '../host/translation';
import type { CreatedDesign } from '../vetta/src/gallery/gallery-actions';
import { notify } from '../vetta/src/plugin-context';
import { DesignRoot } from './DesignRoot';

export interface MoonvyUpdateTarget {
  cwd: string;
  vetdPath: string;
  name: string;
  engineId?: string;
}

interface Props {
  onClose(): void;
  onCreated?: (created: CreatedDesign) => Promise<void>;
  updateTarget?: MoonvyUpdateTarget;
  onUpdated?: (summary: MoonvyUpdateSummary) => Promise<void> | void;
}

function moonvyErrorKey(code: DesignErrorCode, converting: boolean) {
  switch (code) {
    case 'INVALID_ARGUMENT':
      return 'gallery.moonvy.invalid';
    case 'TOO_LARGE':
      return 'gallery.moonvy.large';
    case 'TIMEOUT':
      return 'gallery.moonvy.timeout';
    case 'PERMISSION_DENIED':
      return 'gallery.moonvy.denied';
    case 'NOT_FOUND':
      return converting ? 'gallery.moonvy.changed' : 'gallery.moonvy.unavailable';
    default:
      return converting ? 'gallery.moonvy.failed' : 'gallery.moonvy.unavailable';
  }
}

function diffBadge(item: MoonvyBoardDiffItem): { key: string; className: string } {
  if (item.status === 'new') {
    return { key: 'gallery.moonvy.status.new', className: 'bg-primary/10 text-primary' };
  }
  if (item.status === 'conflict') {
    return {
      key: 'gallery.moonvy.status.conflict',
      className: 'bg-destructive/10 text-destructive',
    };
  }
  if (item.status === 'changed') {
    if (item.reason === 'remote') {
      return { key: 'gallery.moonvy.status.remote', className: 'bg-primary/10 text-primary' };
    }
    return {
      key:
        item.reason === 'converter'
          ? 'gallery.moonvy.status.converter'
          : 'gallery.moonvy.status.initial',
      className: 'bg-accent text-foreground',
    };
  }
  return { key: 'gallery.moonvy.status.unchanged', className: 'text-muted-foreground' };
}

function sameSelection(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export function MoonvyImportDialog({ onClose, onCreated, updateTarget, onUpdated }: Props) {
  const { t } = useTranslation();
  const isUpdate = Boolean(updateTarget);
  const engineId = updateTarget?.engineId;
  const [url, setUrl] = useState('');
  const [folder, setFolder] = useState<{ name: string; boards: MoonvyBoard[] } | null>(null);
  const [diff, setDiff] = useState<MoonvyDiffResult | null>(null);
  const [updateCtx, setUpdateCtx] = useState<MoonvyUpdateContext | null>(null);
  const [loadingContext, setLoadingContext] = useState(isUpdate);
  const [ids, setIds] = useState<string[]>([]);
  const [syncLayout, setSyncLayout] = useState(true);
  const [removeOrphans, setRemoveOrphans] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'scan' | 'convert' | 'save' | null>(null);
  const live = useRef(true);
  const reading = useRef(false);
  const updateCtxRef = useRef<MoonvyUpdateContext | null>(null);
  const form = useId();

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (reading.current) void window.electronAPI.design.moonvy({ op: 'cancel' }).catch(() => {});
    };
  }, []);

  const runScan = useCallback(
    async (targetUrl: string, ctx: MoonvyUpdateContext | null) => {
      const trimmed = targetUrl.trim();
      if (!trimmed || reading.current) return;
      reading.current = true;
      setError('');
      setBusy('scan');
      try {
        const result = await window.electronAPI.design.moonvy({
          op: 'scan',
          url: trimmed,
          ...(engineId ? { engineId } : {}),
        });
        reading.current = false;
        if (!live.current) return;
        if (!result.ok) {
          setError(t(moonvyErrorKey(result.code, false)));
          return;
        }
        if ('cancelled' in result || !('boards' in result)) return;
        setFolder(result);
        if (ctx) {
          const nextDiff = diffMoonvyBoards({
            remoteBoards: result.boards,
            localFrames: ctx.manifest.frames,
            localSourceHashes: ctx.localSourceHashes,
            sync: ctx.sync,
            converterVersion: MOONVY_CONVERTER_VERSION,
          });
          setDiff(nextDiff);
          setIds(nextDiff.defaultSelectedIds);
          setRemoveOrphans(false);
        } else {
          setDiff(null);
          setIds(result.boards.length === 1 ? [result.boards[0].id] : []);
        }
      } catch {
        if (live.current) {
          setError(t(ctx ? 'gallery.moonvy.updateFailed' : 'gallery.import.failed'));
        }
      } finally {
        reading.current = false;
        if (live.current) setBusy(null);
      }
    },
    [t, engineId]
  );

  const updateVetdPath = updateTarget?.vetdPath;

  useEffect(() => {
    if (!updateVetdPath) {
      setLoadingContext(false);
      return;
    }
    let cancelled = false;
    setLoadingContext(true);
    setError('');
    setFolder(null);
    setDiff(null);
    setIds([]);
    void (async () => {
      try {
        const { readMoonvyUpdateContext } = await import('../host/moonvy-import');
        const ctx = await readMoonvyUpdateContext(updateVetdPath);
        if (cancelled || !live.current) return;
        updateCtxRef.current = ctx;
        setUpdateCtx(ctx);
        setLoadingContext(false);
        if (ctx.sync?.url) {
          setUrl(ctx.sync.url);
          await runScan(ctx.sync.url, ctx);
        }
      } catch {
        if (!cancelled && live.current) {
          setLoadingContext(false);
          setError(t('gallery.moonvy.updateContextFailed'));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [runScan, t, updateVetdPath]);

  const close = () => {
    if (busy === 'save') return;
    live.current = false;
    onClose();
  };

  const diffByBoardId = useMemo(
    () => new Map(diff?.items.map((item) => [item.board.id, item]) ?? []),
    [diff]
  );
  const selectedConflictCount = useMemo(
    () => ids.filter((id) => diffByBoardId.get(id)?.status === 'conflict').length,
    [diffByBoardId, ids]
  );
  const summaryParts = useMemo(() => {
    if (!diff) return [];
    const parts: string[] = [];
    if (diff.counts.new) parts.push(t('gallery.moonvy.summary.new', { count: diff.counts.new }));
    if (diff.counts.changed) {
      parts.push(t('gallery.moonvy.summary.changed', { count: diff.counts.changed }));
    }
    if (diff.counts.conflict) {
      parts.push(t('gallery.moonvy.summary.conflict', { count: diff.counts.conflict }));
    }
    if (diff.counts.unchanged) {
      parts.push(t('gallery.moonvy.summary.unchanged', { count: diff.counts.unchanged }));
    }
    return parts;
  }, [diff, t]);

  const layoutDrifted = useMemo(
    () =>
      Boolean(
        isUpdate &&
          folder &&
          updateCtx &&
          hasMoonvyLayoutDrift(folder.boards, updateCtx.manifest.frames, updateCtx.sync)
      ),
    [folder, isUpdate, updateCtx]
  );
  const canMaintenanceOnly = Boolean(
    isUpdate &&
      folder &&
      diff &&
      ((removeOrphans && diff.removed.length > 0) || (syncLayout && layoutDrifted))
  );

  const canSubmit =
    !loadingContext &&
    !busy &&
    !!url.trim() &&
    (!isUpdate || !!updateCtx) &&
    (!folder || ids.length > 0 || canMaintenanceOnly);

  const submit = async () => {
    if (!canSubmit || reading.current) return;
    if (!folder) {
      await runScan(url, isUpdate ? updateCtxRef.current : null);
      return;
    }
    const removeFrameIds =
      isUpdate && removeOrphans && diff ? diff.removed.map((entry) => entry.frameId) : [];
    if (isUpdate && updateCtxRef.current && diff && ids.length === 0 && canMaintenanceOnly) {
      reading.current = true;
      setError('');
      setBusy('save');
      try {
        const mod = await import('../host/moonvy-import');
        if (!live.current) return;
        const summary = await mod.updateMoonvyDesign(
          updateCtxRef.current,
          url.trim(),
          { name: folder.name, frames: [], assets: [] },
          diff,
          { syncLayout, remoteBoards: folder.boards, removeFrameIds }
        );
        notify({
          message: summary.removedCount
            ? t('gallery.moonvy.updateDoneRemoved', { removed: summary.removedCount })
            : t('gallery.moonvy.updateDoneSynced'),
          variant: 'success',
          durationMs: 5000,
        });
        if (live.current) await onUpdated?.(summary);
      } catch {
        if (live.current) setError(t('gallery.moonvy.updateFailed'));
      } finally {
        reading.current = false;
        if (live.current) setBusy(null);
      }
      return;
    }
    reading.current = true;
    setError('');
    setBusy('convert');
    try {
      const result = await window.electronAPI.design.moonvy({
        op: 'convert',
        url: url.trim(),
        ...(engineId ? { engineId } : {}),
        ids,
      });
      reading.current = false;
      if (!live.current) return;
      if (!result.ok) {
        const failed = folder.boards.find((b) => b.id === result.boardId && ids.includes(b.id));
        setError(
          failed && result.code === 'FAILED'
            ? t('gallery.moonvy.downloadFailed', { title: failed.title })
            : t(moonvyErrorKey(result.code, true))
        );
        return;
      }
      if ('cancelled' in result || 'boards' in result) return;
      const mod = await import('../host/moonvy-import');
      if (!live.current) return;
      setBusy('save');
      if (isUpdate && updateCtxRef.current && diff) {
        const summary = await mod.updateMoonvyDesign(
          updateCtxRef.current,
          url.trim(),
          result,
          diff,
          { syncLayout, remoteBoards: folder.boards, removeFrameIds }
        );
        const doneKey =
          summary.updatedCount > 0 && summary.addedCount > 0
            ? 'gallery.moonvy.updateDone'
            : summary.updatedCount > 0
              ? 'gallery.moonvy.updateDoneUpdated'
              : 'gallery.moonvy.updateDoneAdded';
        notify({
          message: t(doneKey, {
            updated: summary.updatedCount,
            added: summary.addedCount,
          }),
          variant: 'success',
          durationMs: 5000,
        });
        if (live.current) await onUpdated?.(summary);
        return;
      }
      const created = await mod.saveMoonvyDesign(result, url.trim());
      const plain = result.frames.filter((frame) => !frame.layerCount).length;
      const counts = {
        count: result.frames.length,
        plain,
        text: result.frames.reduce((sum, f) => sum + f.textCount, 0),
        slices: result.frames.reduce((sum, f) => sum + f.sliceCount, 0),
      };
      notify({
        message:
          t('gallery.moonvy.done', counts) + (plain ? t('gallery.moonvy.plain', counts) : ''),
        durationMs: 6000,
      });
      if (live.current) await onCreated?.(created);
    } catch {
      if (live.current) {
        setError(t(isUpdate ? 'gallery.moonvy.updateFailed' : 'gallery.import.failed'));
      }
    } finally {
      reading.current = false;
      if (live.current) setBusy(null);
    }
  };

  const title = isUpdate ? t('gallery.moonvy.updateTitle') : t('gallery.moonvy.title');
  const description = isUpdate
    ? updateCtx && !updateCtx.sync
      ? t('gallery.moonvy.updateBindDescription')
      : t('gallery.moonvy.updateDescription')
    : t('gallery.moonvy.description');

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup
        className="max-w-[560px]"
        bottomStickOnMobile={false}
        showCloseButton={busy !== 'save'}
      >
        <DesignRoot>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="max-h-[55vh]">
            <form
              id={form}
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <div className="flex items-center gap-2">
                <Input
                  aria-label={t('gallery.moonvy.url')}
                  type="url"
                  value={url}
                  readOnly={!!engineId}
                  disabled={loadingContext || !!busy}
                  placeholder="https://moonvy.com/project/…/…"
                  onChange={(event) => {
                    setUrl(event.target.value);
                    setError('');
                    setIds([]);
                    setFolder(null);
                    setDiff(null);
                  }}
                />
                {isUpdate && folder && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loadingContext || !!busy || !url.trim()}
                    onClick={() => void runScan(url, updateCtxRef.current)}
                  >
                    {t('gallery.moonvy.rescan')}
                  </Button>
                )}
              </div>
              {loadingContext && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t('gallery.moonvy.loadingLocal')}
                </p>
              )}
              {error && (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  {error}
                </p>
              )}
              {folder && (
                <>
                  <div className="mt-4 flex items-center justify-between gap-3 border-b border-line pb-2 text-xs">
                    <strong className="truncate font-medium">{folder.name}</strong>
                    <span className="ml-auto shrink-0 text-muted-foreground">
                      {t('gallery.moonvy.count', {
                        selected: ids.length,
                        total: folder.boards.length,
                      })}
                    </span>
                    {diff &&
                      diff.defaultSelectedIds.length > 0 &&
                      !sameSelection(ids, diff.defaultSelectedIds) && (
                        <button
                          type="button"
                          className="shrink-0 text-foreground hover:underline disabled:opacity-50"
                          disabled={!!busy}
                          onClick={() => setIds(diff.defaultSelectedIds)}
                        >
                          {t('gallery.moonvy.selectChanges')}
                        </button>
                      )}
                    {folder.boards.length <= MOONVY_SELECTION_LIMIT && (
                      <button
                        type="button"
                        className="shrink-0 text-foreground hover:underline disabled:opacity-50"
                        disabled={!!busy}
                        onClick={() =>
                          setIds(
                            ids.length === folder.boards.length
                              ? []
                              : folder.boards.map((b) => b.id)
                          )
                        }
                      >
                        {t(
                          ids.length === folder.boards.length
                            ? 'gallery.moonvy.clear'
                            : 'gallery.moonvy.all'
                        )}
                      </button>
                    )}
                  </div>
                  {diff && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {diff.counts.new + diff.counts.changed + diff.counts.conflict === 0
                        ? t('gallery.moonvy.upToDate')
                        : summaryParts.join(' · ')}
                    </p>
                  )}
                  {folder.boards.length > MOONVY_SELECTION_LIMIT && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {t('gallery.moonvy.limit', { count: MOONVY_SELECTION_LIMIT })}
                    </p>
                  )}
                  <div className="mt-1">
                    {folder.boards.map((b) => {
                      const checked = ids.includes(b.id);
                      const diffItem = diffByBoardId.get(b.id);
                      const badge = diffItem ? diffBadge(diffItem) : null;
                      return (
                        <label
                          key={b.id}
                          className="flex cursor-pointer items-center gap-2.5 rounded px-1 py-2 text-xs hover:bg-accent"
                        >
                          <input
                            aria-label={b.title}
                            data-board-id={b.id}
                            type="checkbox"
                            className="size-3.5 shrink-0 accent-brand"
                            checked={checked}
                            disabled={!!busy || (!checked && ids.length >= MOONVY_SELECTION_LIMIT)}
                            onChange={() =>
                              setIds((prev) =>
                                checked ? prev.filter((id) => id !== b.id) : [...prev, b.id]
                              )
                            }
                          />
                          <span className="truncate" title={b.title}>
                            {b.title}
                          </span>
                          {badge && (
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${badge.className}`}
                              title={
                                diffItem?.status === 'conflict'
                                  ? t('gallery.moonvy.conflictHint')
                                  : undefined
                              }
                            >
                              {t(badge.key)}
                            </span>
                          )}
                          <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                            {b.width} × {b.height}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  {selectedConflictCount > 0 && (
                    <p className="mt-2 text-xs text-destructive">
                      {t('gallery.moonvy.conflictSelected', { count: selectedConflictCount })}
                    </p>
                  )}
                  {isUpdate && diff && (
                    <div className="mt-3 space-y-1.5 border-t border-line pt-2.5 text-xs">
                      <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
                        <input
                          aria-label={t('gallery.moonvy.syncLayout')}
                          type="checkbox"
                          className="size-3.5 shrink-0 accent-brand"
                          checked={syncLayout}
                          disabled={!!busy}
                          onChange={(event) => setSyncLayout(event.target.checked)}
                        />
                        <span>{t('gallery.moonvy.syncLayout')}</span>
                      </label>
                      {diff.removed.length > 0 && (
                        <>
                          <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
                            <input
                              aria-label={t('gallery.moonvy.removeOrphans', {
                                count: diff.removed.length,
                              })}
                              type="checkbox"
                              className="size-3.5 shrink-0 accent-brand"
                              checked={removeOrphans}
                              disabled={!!busy}
                              onChange={(event) => setRemoveOrphans(event.target.checked)}
                            />
                            <span>
                              {t('gallery.moonvy.removeOrphans', { count: diff.removed.length })}
                            </span>
                          </label>
                          <p className="pl-5 text-[11px] text-muted-foreground">
                            {removeOrphans
                              ? diff.removed.map((entry) => entry.title).join('、')
                              : `${t('gallery.moonvy.removedHint', { count: diff.removed.length })}（${diff.removed.map((entry) => entry.title).join('、')}）`}
                          </p>
                        </>
                      )}
                    </div>
                  )}
                </>
              )}
            </form>
          </DialogPanel>
          <DialogFooter>
            {folder && (
              <span className="mr-auto self-center text-xs text-muted-foreground">
                {t(isUpdate ? 'gallery.moonvy.updateFooterHint' : 'gallery.moonvy.fallback')}
              </span>
            )}
            <Button variant="outline" size="sm" disabled={busy === 'save'} onClick={close}>
              {t('gallery.action.cancel')}
            </Button>
            <Button size="sm" type="submit" form={form} disabled={!canSubmit}>
              {loadingContext
                ? t('gallery.moonvy.loadingLocal')
                : busy
                  ? t(
                      busy === 'scan'
                        ? 'gallery.moonvy.scanning'
                        : isUpdate
                          ? 'gallery.moonvy.updating'
                          : 'gallery.moonvy.converting'
                    )
                  : folder
                    ? isUpdate && ids.length === 0 && canMaintenanceOnly
                      ? t('gallery.moonvy.applyMaintenance')
                      : t(isUpdate ? 'gallery.moonvy.updateAction' : 'gallery.moonvy.import', {
                          count: ids.length,
                        })
                    : t(isUpdate ? 'gallery.moonvy.updateScan' : 'gallery.moonvy.scan')}
            </Button>
          </DialogFooter>
        </DesignRoot>
      </DialogPopup>
    </Dialog>
  );
}
