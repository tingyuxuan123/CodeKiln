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
import type { CommittedPsHandoff, PsTargetProjectOption } from '../host/ps-import';
import { useTranslation } from '../host/translation';
import { notify } from '../vetta/src/plugin-context';
import { sanitizeDesignName } from '../vetta/src/vetd/scaffold';
import { DesignRoot } from './DesignRoot';

const PS_ALLOW_LAN_KEY = 'enso:design:ps-allow-lan';

const formatPsConnectionString = (url: string, token: string) => `${url}#${token}`;
const sanitizePsProjectName = (raw: string) =>
  sanitizeDesignName(raw).replace(/^\.+|\.+$/g, '') || 'Photoshop Design';

function readSavedAllowLan(): boolean {
  try {
    return window.localStorage.getItem(PS_ALLOW_LAN_KEY) === 'true';
  } catch {
    return false;
  }
}

function saveAllowLan(allowLan: boolean): void {
  try {
    window.localStorage.setItem(PS_ALLOW_LAN_KEY, allowLan ? 'true' : 'false');
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export interface PsImportTargetProject {
  projectId: string;
  name: string;
  cwd: string;
}

interface Props {
  initialPackage?: PsHandoffPackageSummary | null;
  targetProject?: PsImportTargetProject | null;
  onClose(): void;
  onCommitted(committed: CommittedPsHandoff): void;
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
  return pkg.boards.map((b) => b.id);
}

export function PsImportDialog({
  initialPackage = null,
  targetProject = null,
  onClose,
  onCommitted,
}: Props) {
  const { t, locale } = useTranslation();
  const [receiver, setReceiver] = useState<PsReceiverStatus | null>(null);
  const [pkg, setPkg] = useState<PsHandoffPackageSummary | null>(initialPackage);
  const [projectName, setProjectName] = useState(
    targetProject
      ? sanitizePsProjectName(targetProject.name)
      : initialPackage
        ? sanitizePsProjectName(initialPackage.name)
        : ''
  );
  const [targetMode, setTargetMode] = useState<'new' | 'existing'>(
    targetProject ? 'existing' : 'new'
  );
  const [projectOptions, setProjectOptions] = useState<PsTargetProjectOption[]>([]);
  const [targetProjectId, setTargetProjectId] = useState(targetProject?.projectId ?? '');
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
  const activePackageIdRef = useRef<string | null>(initialPackage?.packageId ?? null);
  const form = useId();

  const applyPackage = useCallback(
    (next: PsHandoffPackageSummary) => {
      const previous = activePackageIdRef.current;
      if (previous && previous !== next.packageId) {
        void window.electronAPI.design.ps({ op: 'discard', packageId: previous }).catch(() => {});
      }
      activePackageIdRef.current = next.packageId;
      setPkg(next);
      if (!targetProject) setProjectName(sanitizePsProjectName(next.name));
      setScale(next.scale);
      setSelectedIds(defaultSelection(next));
      setPreviewBoardId(null);
      setPreviewUrl(null);
      setError('');
    },
    [targetProject]
  );

  useEffect(() => {
    let cancelled = false;
    live.current = true;
    const unsubscribe = window.electronAPI.design.onPsIncoming((event) => {
      if (cancelled || !live.current) return;
      applyPackage(event.package);
    });
    void (async () => {
      const started = await window.electronAPI.design
        .ps({ op: 'start', allowLan: readSavedAllowLan() })
        .catch(() => null);
      if (cancelled || !live.current) return;
      if (started?.ok && 'status' in started) setReceiver(started.status);
    })();
    if (!targetProject) {
      void (async () => {
        try {
          const mod = await import('../host/ps-import');
          const targets =
            typeof mod.listPsTargetProjects === 'function' ? await mod.listPsTargetProjects() : [];
          if (cancelled || !live.current) return;
          setProjectOptions(targets);
          if (targets.length > 0) {
            setTargetProjectId((current) => current || targets[0].projectId);
          }
        } catch {
          // Ignore unavailable project list (e.g. partial test mocks or missing IPC)
        }
      })();
    }
    return () => {
      cancelled = true;
      live.current = false;
      unsubscribe();
      void window.electronAPI.design.ps({ op: 'stop' }).catch(() => {});
      // StrictMode 会同步重放 effect。等重挂结束再判断，避免误删拖入的暂存包。
      queueMicrotask(() => {
        const packageId = activePackageIdRef.current;
        if (!live.current && packageId) {
          void window.electronAPI.design.ps({ op: 'discard', packageId }).catch(() => {});
        }
      });
    };
  }, [applyPackage, targetProject]);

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
      if (result.ok && 'status' in result) {
        saveAllowLan(result.status.allowLan);
        setReceiver(result.status);
      } else if (!result.ok) {
        setError(t(psErrorKey(result.code)));
      }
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

  const effectiveTargetId = targetProject
    ? targetProject.projectId
    : targetMode === 'existing'
      ? targetProjectId
      : undefined;
  const effectiveProjectName = targetProject
    ? targetProject.name
    : effectiveTargetId
      ? (projectOptions.find((item) => item.projectId === effectiveTargetId)?.name ?? projectName)
      : projectName;

  const canCommit =
    !busy &&
    !!pkg &&
    selectedIds.length > 0 &&
    (effectiveTargetId
      ? effectiveTargetId.length > 0
      : sanitizePsProjectName(projectName).length > 0);

  const submit = async () => {
    if (!canCommit || !pkg) return;
    setBusy('commit');
    setError('');
    try {
      const { commitPsHandoff } = await import('../host/ps-import');
      if (!live.current) return;
      const committed = await commitPsHandoff({
        packageId: pkg.packageId,
        projectName: effectiveProjectName,
        boardIds: selectedIds,
        scale,
        locale,
        ...(effectiveTargetId ? { targetProjectId: effectiveTargetId } : {}),
      });
      activePackageIdRef.current = null;
      if (!live.current) return;
      notify({
        message: committed.updated
          ? t('gallery.ps.updatedDone', {
              replaced: committed.replacedBoardCount ?? 0,
              added: committed.addedBoardCount ?? 0,
              total: committed.boardCount,
            })
          : t('gallery.ps.done', {
              count: committed.boardCount,
              assets: committed.assetCount,
            }),
        durationMs: 5000,
      });
      onCommitted(committed);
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
            <DialogTitle>
              {targetProject ? t('gallery.ps.updateTitle') : t('gallery.ps.title')}
            </DialogTitle>
            <DialogDescription>
              {targetProject
                ? t('gallery.ps.updateDescription', { name: targetProject.name })
                : t('gallery.ps.description')}
            </DialogDescription>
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
                {!targetProject && projectOptions.length > 0 ? (
                  <div className="flex rounded-md border border-line bg-muted/50 p-0.5 text-xs">
                    {(['new', 'existing'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={targetMode === mode}
                        disabled={busy === 'commit'}
                        onClick={() => setTargetMode(mode)}
                        className={`h-7 flex-1 rounded px-2.5 transition-colors ${
                          targetMode === mode
                            ? 'bg-card font-medium text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {t(mode === 'new' ? 'gallery.ps.targetNew' : 'gallery.ps.targetExisting')}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="grid grid-cols-[1fr_auto] gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground">
                      {effectiveTargetId
                        ? t('gallery.ps.targetProject')
                        : t('gallery.ps.projectName')}
                    </label>
                    {targetProject ? (
                      <div
                        className="flex h-9 items-center truncate rounded-md border border-line bg-muted/40 px-2.5 text-xs font-medium text-foreground"
                        title={targetProject.cwd}
                      >
                        {targetProject.name}
                      </div>
                    ) : targetMode === 'existing' ? (
                      <select
                        aria-label={t('gallery.ps.targetProject')}
                        value={targetProjectId}
                        disabled={busy === 'commit'}
                        onChange={(e) => setTargetProjectId(e.target.value)}
                        className="h-9 w-full rounded-md border border-line bg-card px-2.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      >
                        {projectOptions.map((option) => (
                          <option key={option.projectId} value={option.projectId}>
                            {option.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <Input
                        aria-label={t('gallery.ps.projectName')}
                        value={projectName}
                        disabled={busy === 'commit'}
                        onChange={(e) => setProjectName(e.target.value)}
                      />
                    )}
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

                {effectiveTargetId ? (
                  <p className="text-[11px] text-muted-foreground">{t('gallery.ps.mergeHint')}</p>
                ) : null}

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
                  : effectiveTargetId
                    ? t('gallery.ps.updateAction', { count: selectedIds.length })
                    : t('gallery.ps.import', { count: selectedIds.length })}
              </Button>
            ) : null}
          </DialogFooter>
        </DesignRoot>
      </DialogPopup>
    </Dialog>
  );
}
