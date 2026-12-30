import type {
  DesignGitConflictChoice,
  DesignGitPullPreview,
  DesignGitSyncError,
  DesignGitSyncFileChange,
  DesignGitSyncRequest,
  DesignGitSyncStatus,
} from '@shared/types/design';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { commitHistory } from '../vetta/src/history/history-client';
import { notifyHistoryChanged } from '../vetta/src/history/history-events';
import { getPluginCtx, notify } from '../vetta/src/plugin-context';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { designEnginePath } from './engine';
import { bindDesignContextOwner } from './owned-context';
import { translate as t } from './translation';

type SyncSession = Pick<
  DesignSession,
  'vetdPath' | 'dirPath' | 'waitForEdits' | 'reload' | 'pauseReconcile'
>;
type Choices = Record<string, DesignGitConflictChoice>;
export type GitSyncDialog =
  | { kind: 'publish'; changes: DesignGitSyncFileChange[] }
  | { kind: 'pull'; preview: DesignGitPullPreview };

export interface GitSyncView {
  status: DesignGitSyncStatus | null;
  dialog: GitSyncDialog | null;
  busy: boolean;
}

const initial: GitSyncView = { status: null, dialog: null, busy: false };
const FOCUS_INTERVAL = 30_000;

class SyncFailure extends Error {
  constructor(readonly code: DesignGitSyncError | 'backup' | 'reload') {
    super(code);
  }
}

async function request(input: DesignGitSyncRequest) {
  const result = await window.electronAPI.design.gitSync(input);
  if (!result.ok) throw new SyncFailure(result.error);
  return result;
}

function reportFailure(error: unknown) {
  const code = error instanceof SyncFailure ? error.code : 'git_error';
  notify({ variant: 'error', message: t(`gitSync.error.${code}`) });
}

export async function canSyncProject(projectId: string) {
  if (!window.electronAPI?.design?.gitSync) return false;
  try {
    const { status } = await request({ op: 'status', root: { kind: 'project', projectId } });
    return !!status && status.state !== 'unavailable';
  } catch {
    return false;
  }
}

export async function syncDesignProject(projectId: string) {
  try {
    await request({ op: 'pullProject', root: { kind: 'project', projectId } });
    notify({ variant: 'success', message: t('gitSync.projectDone') });
    return true;
  } catch (error) {
    reportFailure(error);
    return false;
  }
}

function updatedMessage(changes: DesignGitSyncFileChange[]) {
  const labels = new Set(changes.filter((item) => item.kind === 'frame').map((item) => item.label));
  if (!labels.size) return t('gitSync.done');
  const names = [...labels].slice(0, 3).join(t('gitSync.separator'));
  return labels.size > 3
    ? t('gitSync.moreUpdated', { names, count: labels.size })
    : t('gitSync.updated', { names });
}

/** This lifetime belongs to one canvas. A later root registration must never redirect its writes. */
export function startDesignGitSync(session: SyncSession, render: (next: GitSyncView) => void) {
  const target = designEnginePath(session.vetdPath);
  let view = initial;
  let disposed = false;
  let generation = 0;
  let fetching = false;
  let pendingLocal = false;
  let lastFetch = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = (patch: Partial<GitSyncView>) => {
    if (disposed) return;
    view = { ...view, ...patch };
    render(view);
  };
  const checkLive = () => {
    if (disposed) throw new SyncFailure('cancelled');
  };
  async function verifyOwner() {
    checkLive();
    const result = await window.electronAPI.design.resolveRoot(target.root);
    checkLive();
    if (
      !result.ok ||
      `${result.root.path.replace(/\/$/, '')}/${target.designRel}`.replace(/\/$/, '') !==
        session.dirPath
    ) {
      throw new SyncFailure('stale_preview');
    }
    return result.root;
  }

  async function check(fetch: boolean) {
    if (disposed || view.busy || view.dialog) return;
    if (fetching) {
      if (!fetch) pendingLocal = true;
      return;
    }
    const id = ++generation;
    fetching = fetch;
    if (fetch) lastFetch = Date.now();
    try {
      const { status } = await request({ op: 'status', ...target, fetch });
      if (id !== generation || !status) return;
      // Checking local edits cannot confirm that a previously offline remote is reachable.
      update({
        status:
          !fetch && view.status?.state === 'offline' && status.state !== 'unavailable'
            ? { ...status, state: 'offline', reason: view.status.reason }
            : status,
      });
    } catch {
      // Opening a local canvas must remain silent, including when the host is shutting down.
    } finally {
      if (id === generation) {
        fetching = false;
        if (pendingLocal) {
          pendingLocal = false;
          void check(false);
        }
      }
    }
  }
  const onFocus = () => {
    if (Date.now() - lastFetch >= FOCUS_INTERVAL) void check(true);
  };
  window.addEventListener('focus', onFocus);
  // StrictMode immediately disposes its first mount.
  queueMicrotask(() => void check(true));

  async function run(action: () => Promise<void>) {
    if (disposed || view.busy) return;
    ++generation;
    fetching = false;
    pendingLocal = false;
    clearTimeout(timer);
    update({ busy: true });
    try {
      await session.waitForEdits();
      checkLive();
      await action();
    } catch (error) {
      if (disposed) return;
      update({ dialog: null });
      reportFailure(error);
    } finally {
      update({ busy: false });
      void check(false);
    }
  }

  async function pull(preview: DesignGitPullPreview, choices: Choices, reloadAll: () => void) {
    checkLive();
    const resume = session.pauseReconcile();
    try {
      await session.waitForEdits();
      const root = await verifyOwner();
      const ctx = { ...getPluginCtx() };
      bindDesignContextOwner(ctx, {
        root,
        validate: async () => {
          await verifyOwner();
        },
      });
      const save = async (title: string) => {
        const commit = await commitHistory(ctx, session.dirPath, title, { allowEmpty: true });
        if (!commit) throw new SyncFailure('backup');
        notifyHistoryChanged(session.dirPath);
      };
      try {
        await save(t('gitSync.backup'));
      } catch {
        throw new SyncFailure('backup');
      }
      await verifyOwner();
      const { updated } = await request({
        op: 'applyPull',
        ...target,
        previewId: preview.previewId,
        ...(preview.conflicts.length ? { resolutions: choices } : {}),
      });
      checkLive();
      update({ dialog: null });
      // Keep editing locked until both finish. A slow history subprocess must not leave
      // the old raster visible after the working tree has already changed.
      const redraw = async () => {
        await verifyOwner();
        await session.reload();
        if (!disposed) reloadAll();
      };
      const [snapshot, refreshed] = await Promise.allSettled([save(t('gitSync.after')), redraw()]);
      if (refreshed.status === 'rejected') throw new SyncFailure('reload');
      if (!disposed) {
        notify(
          snapshot.status === 'fulfilled'
            ? { variant: 'success', message: updatedMessage(updated ?? preview.incoming) }
            : { variant: 'warning', message: t('gitSync.historyWarning') }
        );
      }
    } finally {
      resume();
    }
  }

  return {
    open(reloadAll: () => void) {
      return run(async () => {
        let status = view.status;
        if (status?.state !== 'behind' && status?.state !== 'diverged') {
          const result = await request({ op: 'status', ...target, fetch: true });
          checkLive();
          status = result.status ?? null;
          update({ status });
        }
        if (!status || status.state === 'offline' || status.state === 'unavailable') {
          throw new SyncFailure(status?.reason ?? 'network_error');
        }
        if (status.state === 'ahead') {
          update({ dialog: { kind: 'publish', changes: status.localChanges } });
          return;
        }
        if (status.state === 'synced') {
          notify({ variant: 'info', message: t('gitSync.synced') });
          return;
        }
        const { preview } = await request({ op: 'previewPull', ...target });
        checkLive();
        if (!preview) throw new SyncFailure('git_error');
        if (preview.mode === 'up_to_date') {
          notify({ variant: 'info', message: t('gitSync.synced') });
        } else if (status.state === 'diverged' || preview.mode === 'conflict') {
          update({ dialog: { kind: 'pull', preview } });
        } else {
          await pull(preview, {}, reloadAll);
        }
      });
    },
    apply(choices: Choices, reloadAll: () => void) {
      const dialog = view.dialog;
      if (dialog?.kind !== 'pull' || dialog.preview.conflicts.some(({ rel }) => !choices[rel]))
        return;
      return run(() => pull(dialog.preview, choices, reloadAll));
    },
    publish(message: string) {
      if (view.dialog?.kind !== 'publish') return;
      return run(async () => {
        await verifyOwner();
        await request({
          op: 'publish',
          ...target,
          ...(message.trim() ? { message: message.trim() } : {}),
        });
        checkLive();
        update({ dialog: null });
        notify({ variant: 'success', message: t('gitSync.published') });
      });
    },
    close() {
      if (view.busy) return;
      update({ dialog: null });
      void check(false);
    },
    filesChanged() {
      if (disposed || view.busy || view.dialog || view.status?.state === 'unavailable') return;
      clearTimeout(timer);
      timer = setTimeout(() => void check(false), 500);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
    },
  };
}

export function useDesignGitSync(session: SyncSession) {
  const [view, setView] = useState(initial);
  const sync = useRef<ReturnType<typeof startDesignGitSync> | null>(null);
  useLayoutEffect(() => {
    setView(initial);
    if (!window.electronAPI?.design?.gitSync) return;
    try {
      sync.current = startDesignGitSync(session, setView);
    } catch {
      // A design without a registered root has no synchronization authority.
      return;
    }
    return () => {
      sync.current?.dispose();
      sync.current = null;
    };
  }, [session]);
  const filesChanged = useCallback(() => sync.current?.filesChanged(), []);
  return {
    ...view,
    blockEdits: view.busy || !!view.dialog,
    filesChanged,
    open: (reloadAll: () => void) => void sync.current?.open(reloadAll),
    apply: (choices: Choices, reloadAll: () => void) =>
      void sync.current?.apply(choices, reloadAll),
    publish: (message: string) => void sync.current?.publish(message),
    close: () => sync.current?.close(),
  };
}
