import type {
  DesignErrorCode,
  PsHandoffPackageSummary,
  PsHandoffScale,
  PsReceiverStatus,
} from '@shared/types/design';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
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
import type { CommittedPsHandoff } from '../host/ps-import';
import { useTranslation } from '../host/translation';
import { notify } from '../vetta/src/plugin-context';
import { sanitizeDesignName } from '../vetta/src/vetd/scaffold';
import { DesignRoot } from './DesignRoot';

const formatPsConnectionString = (url: string, token: string) => `${url}#${token}`;
const sanitizePsProjectName = (raw: string) =>
  sanitizeDesignName(raw).replace(/^\.+|\.+$/g, '') || 'Photoshop Design';

const RECOMMENDED_BATCH_SIZE = 6;
const DEFAULT_INITIAL_BATCH = 4;

interface Props {
  initialPackage?: PsHandoffPackageSummary | null;
  onClose(): void;
  onCommitted(committed: CommittedPsHandoff): Promise<void>;
}

function psErrorKey(code: DesignErrorCode): string {
  switch (code) {
    case 'TOO_LARGE':
      return 'gallery.ps.large';
    case 'NOT_FOUND':
      return 'gallery.ps.expired';
    case 'INVALID_ARGUMENT':
      return 'gallery.ps.invalid';
    default:
      return 'gallery.ps.failed';
  }
}

function defaultSelection(pkg: PsHandoffPackageSummary): string[] {
  if (pkg.boards.length <= RECOMMENDED_BATCH_SIZE) return pkg.boards.map((b) => b.id);
  return pkg.boards.slice(0, DEFAULT_INITIAL_BATCH).map((b) => b.id);
}

export function PsImportDialog({ initialPackage = null, onClose, onCommitted }: Props) {
  const { t, locale } = useTranslation();
  const [receiver, setReceiver] = useState<PsReceiverStatus | null>(null);
  const [pkg, setPkg] = useState<PsHandoffPackageSummary | null>(initialPackage);
  const [projectName, setProjectName] = useState(
    initialPackage ? sanitizePsProjectName(initialPackage.name) : ''
  );
  const [scale, setScale] = useState<PsHandoffScale>(initialPackage?.scale ?? 2);
  const [selectedIds, setSelectedIds] = useState<string[]>(
    initialPackage ? defaultSelection(initialPackage) : []
  );
  const [previewBoardId, setPreviewBoardId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'receiver' | 'pick' | 'commit' | null>(null);

  const live = useRef(true);
  const committedRef = useRef(false);
  const activePackageIdRef = useRef<string | null>(initialPackage?.packageId ?? null);
  const form = useId();

  const applyPackage = useCallback((next: PsHandoffPackageSummary) => {
    const previous = activePackageIdRef.current;
    if (previous && previous !== next.packageId) {
      void window.electronAPI.design.ps({ op: 'discard', packageId: previous }).catch(() => {});
    }
    activePackageIdRef.current = next.packageId;
    setPkg(next);
    setProjectName(sanitizePsProjectName(next.name));
    setScale(next.scale);
    setSelectedIds(defaultSelection(next));
    setPreviewBoardId(null);
    setPreviewUrl(null);
    setError('');
  }, []);

  useEffect(() => {
    let cancelled = false;
    live.current = true;
    const unsubscribe = window.electronAPI.design.onPsIncoming((event) => {
      if (cancelled || !live.current) return;
      applyPackage(event.package);
    });
    void (async () => {
      const started = await window.electronAPI.design
        .ps({ op: 'start', allowLan: false })
        .catch(() => null);
      if (cancelled || !live.current) return;
      if (started?.ok && 'status' in started) setReceiver(started.status);
    })();
    return () => {
      cancelled = true;
      live.current = false;
      unsubscribe();
      void window.electronAPI.design.ps({ op: 'stop' }).catch(() => {});
      if (!committedRef.current && activePackageIdRef.current) {
        void window.electronAPI.design
          .ps({ op: 'discard', packageId: activePackageIdRef.current })
          .catch(() => {});
      }
    };
  }, [applyPackage]);

  const close = () => {
    if (busy === 'commit') return;
    live.current = false;
    onClose();
  };

  const toggleLan = async (allowLan: boolean) => {
    if (busy) return;
    setBusy('receiver');
    setError('');
    try {
      const result = await window.electronAPI.design.ps({ op: 'start', allowLan });
      if (!live.current) return;
      if (result.ok && 'status' in result) setReceiver(result.status);
      else if (!result.ok) setError(t(psErrorKey(result.code)));
    } finally {
      if (live.current) setBusy(null);
    }
  };

  const rotateToken = async () => {
    if (busy) return;
    setBusy('receiver');
    try {
      const result = await window.electronAPI.design.ps({ op: 'rotateToken' });
      if (live.current && result.ok && 'status' in result) setReceiver(result.status);
    } finally {
      if (live.current) setBusy(null);
    }
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        if (live.current) setCopiedKey((current) => (current === key ? null : current));
      }, 1800);
    } catch {
      setError(t('gallery.ps.copyFailed'));
    }
  };

  const pickFile = async () => {
    if (busy) return;
    setBusy('pick');
    setError('');
    try {
      const result = await window.electronAPI.design.ps({ op: 'pickFile' });
      if (!live.current) return;
      if (!result.ok) {
        setError(t(psErrorKey(result.code)));
        return;
      }
      if ('package' in result) applyPackage(result.package);
    } catch {
      if (live.current) setError(t('gallery.ps.invalid'));
    } finally {
      if (live.current) setBusy(null);
    }
  };

  const togglePreview = async (boardId: string) => {
    if (!pkg) return;
    if (previewBoardId === boardId) {
      setPreviewBoardId(null);
      setPreviewUrl(null);
      return;
    }
    setPreviewBoardId(boardId);
    setPreviewUrl(null);
    const result = await window.electronAPI.design
      .ps({ op: 'preview', packageId: pkg.packageId, boardId })
      .catch(() => null);
    if (!live.current) return;
    if (result?.ok && 'dataUrl' in result) setPreviewUrl(result.dataUrl);
  };

  const resetPackage = () => {
    if (busy) return;
    if (activePackageIdRef.current) {
      void window.electronAPI.design
        .ps({ op: 'discard', packageId: activePackageIdRef.current })
        .catch(() => {});
      activePackageIdRef.current = null;
    }
    setPkg(null);
    setSelectedIds([]);
    setPreviewBoardId(null);
    setPreviewUrl(null);
    setError('');
  };

  const canCommit =
    !busy && !!pkg && selectedIds.length > 0 && sanitizePsProjectName(projectName).length > 0;

  const submit = async () => {
    if (!canCommit || !pkg) return;
    setBusy('commit');
    setError('');
    try {
      const { commitPsHandoff } = await import('../host/ps-import');
      if (!live.current) return;
      const committed = await commitPsHandoff({
        packageId: pkg.packageId,
        projectName,
        boardIds: selectedIds,
        scale,
        locale,
      });
      committedRef.current = true;
      activePackageIdRef.current = null;
      notify({
        message: t('gallery.ps.done', {
          count: committed.boardCount,
          assets: committed.assetCount,
        }),
        durationMs: 5000,
      });
      if (live.current) await onCommitted(committed);
    } catch {
      if (live.current) setError(t('gallery.ps.failed'));
    } finally {
      if (live.current) setBusy(null);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup
        className="max-w-[580px]"
        bottomStickOnMobile={false}
        showCloseButton={busy !== 'commit'}
      >
        <DesignRoot>
          <DialogHeader>
            <DialogTitle>{t('gallery.ps.title')}</DialogTitle>
            <DialogDescription>{t('gallery.ps.description')}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="max-h-[60vh]">
            {error && (
              <p role="alert" className="mb-3 text-xs text-destructive">
                {error}
              </p>
            )}

            {!pkg ? (
              <div className="space-y-4">
                <section className="rounded-lg border border-line bg-accent/30 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-foreground">
                      {t('gallery.ps.receiver.title')}
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      {receiver?.running
                        ? t('gallery.ps.receiver.listening')
                        : t('gallery.ps.receiver.starting')}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('gallery.ps.receiver.hint')}
                  </p>

                  {receiver?.running && receiver.token ? (
                    <div className="mt-3 space-y-2">
                      {receiver.urls.map((url, idx) => {
                        const conn = formatPsConnectionString(url, receiver.token!);
                        const key = `conn-${idx}`;
                        return (
                          <div
                            key={url}
                            className="flex items-center gap-2 rounded-md border border-line bg-card px-2.5 py-1.5"
                          >
                            <code className="min-w-0 flex-1 truncate text-[11px] text-foreground">
                              {conn}
                            </code>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-6 px-2 text-[11px]"
                              onClick={() => void copyText(key, conn)}
                            >
                              {copiedKey === key ? t('gallery.ps.copied') : t('gallery.ps.copy')}
                            </Button>
                          </div>
                        );
                      })}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                        <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
                          <input
                            type="checkbox"
                            className="size-3.5 accent-brand"
                            checked={receiver.allowLan}
                            disabled={busy === 'receiver'}
                            onChange={(e) => void toggleLan(e.target.checked)}
                          />
                          <span>{t('gallery.ps.receiver.allowLan')}</span>
                        </label>
                        <button
                          type="button"
                          className="text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50"
                          disabled={busy === 'receiver'}
                          onClick={() => void rotateToken()}
                        >
                          {t('gallery.ps.receiver.rotate')}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </section>

                <section className="flex items-center justify-between gap-3 rounded-lg border border-dashed border-line p-3.5">
                  <div>
                    <div className="text-xs font-medium text-foreground">
                      {t('gallery.ps.file.title')}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {t('gallery.ps.file.hint')}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!!busy}
                    onClick={() => void pickFile()}
                  >
                    {busy === 'pick' ? t('gallery.ps.loading') : t('gallery.ps.file.choose')}
                  </Button>
                </section>
              </div>
            ) : (
              <form
                id={form}
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                <div className="grid grid-cols-[1fr_auto] gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground">
                      {t('gallery.ps.projectName')}
                    </label>
                    <Input
                      aria-label={t('gallery.ps.projectName')}
                      value={projectName}
                      disabled={busy === 'commit'}
                      onChange={(e) => setProjectName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground">
                      {t('gallery.ps.scale')}
                    </label>
                    <div className="flex h-9 items-center gap-1 rounded-md border border-line bg-card p-1">
                      {([1, 2, 3] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          disabled={busy === 'commit'}
                          className={`rounded px-2 py-1 text-xs transition-colors ${
                            scale === s
                              ? 'bg-primary text-primary-foreground'
                              : 'text-muted-foreground hover:text-foreground'
                          }`}
                          onClick={() => setScale(s)}
                        >
                          @{s}x
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 border-b border-line pb-2 text-xs">
                  <span className="text-muted-foreground">
                    {t('gallery.ps.count', {
                      selected: selectedIds.length,
                      total: pkg.boards.length,
                      assets: pkg.assetCount,
                    })}
                  </span>
                  <button
                    type="button"
                    className="text-foreground hover:underline disabled:opacity-50"
                    disabled={busy === 'commit'}
                    onClick={() =>
                      setSelectedIds(
                        selectedIds.length === pkg.boards.length ? [] : pkg.boards.map((b) => b.id)
                      )
                    }
                  >
                    {t(
                      selectedIds.length === pkg.boards.length
                        ? 'gallery.moonvy.clear'
                        : 'gallery.moonvy.all'
                    )}
                  </button>
                </div>

                {pkg.boards.length > RECOMMENDED_BATCH_SIZE && (
                  <p className="text-[11px] text-muted-foreground">
                    {t('gallery.ps.batchHint', { count: RECOMMENDED_BATCH_SIZE })}
                  </p>
                )}

                <div className="space-y-1">
                  {pkg.boards.map((board) => {
                    const checked = selectedIds.includes(board.id);
                    const logicalW = Math.round(board.width / scale);
                    const logicalH = Math.round(board.height / scale);
                    const showingPreview = previewBoardId === board.id;
                    return (
                      <div
                        key={board.id}
                        className="rounded-md border border-transparent hover:bg-accent/50"
                      >
                        <div className="flex items-center gap-2.5 px-2 py-1.5 text-xs">
                          <input
                            aria-label={board.title}
                            type="checkbox"
                            className="size-3.5 shrink-0 accent-brand"
                            checked={checked}
                            disabled={busy === 'commit'}
                            onChange={() =>
                              setSelectedIds((prev) =>
                                checked ? prev.filter((id) => id !== board.id) : [...prev, board.id]
                              )
                            }
                          />
                          <span className="min-w-0 flex-1 truncate font-medium" title={board.title}>
                            {board.title}
                          </span>
                          <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
                            {logicalW}×{logicalH}
                          </span>
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            {t('gallery.ps.boardMeta', {
                              texts: board.textCount,
                              assets: board.assetCount,
                            })}
                          </span>
                          <button
                            type="button"
                            className="shrink-0 text-[11px] text-muted-foreground hover:text-foreground hover:underline"
                            onClick={() => void togglePreview(board.id)}
                          >
                            {showingPreview ? t('gallery.ps.hidePreview') : t('gallery.ps.preview')}
                          </button>
                        </div>
                        {showingPreview && previewUrl ? (
                          <div className="px-8 pb-2">
                            <img
                              src={previewUrl}
                              alt={board.title}
                              className="max-h-56 rounded border border-line object-contain"
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </form>
            )}
          </DialogPanel>
          <DialogFooter>
            {pkg ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mr-auto"
                disabled={busy === 'commit'}
                onClick={resetPackage}
              >
                {t('gallery.ps.back')}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" disabled={busy === 'commit'} onClick={close}>
              {t('gallery.action.cancel')}
            </Button>
            {pkg ? (
              <Button size="sm" type="submit" form={form} disabled={!canCommit}>
                {busy === 'commit'
                  ? t('gallery.ps.committing')
                  : t('gallery.ps.import', { count: selectedIds.length })}
              </Button>
            ) : null}
          </DialogFooter>
        </DesignRoot>
      </DialogPopup>
    </Dialog>
  );
}
