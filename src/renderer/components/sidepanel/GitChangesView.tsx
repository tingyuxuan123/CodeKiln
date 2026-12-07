import type {
  GitFile,
  GitFileDiffResult,
  GitOperationResult,
  GitStatusResult,
} from '@shared/types/git';
import { IPC_CHANNELS } from '@shared/types/ipc';
import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  Download,
  FileDiff,
  History,
  Loader2,
  RefreshCw,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ConfirmDialog } from '@/components/chat/ConfirmDialog';
import { workspaceBranchFeedback } from '@/components/chat/workspaceBranchFeedback';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSessionsStore } from '@/stores/sessions';
import { GitBranchPicker } from './GitBranchPicker';
import { GitDiffPreview } from './GitDiffPreview';
import { GitFileList, GitFileViewToggle } from './GitFileList';
import { GitFileRow, GitLineDelta } from './GitFileRow';
import { GitHistoryView } from './GitHistoryView';
import { DEFAULT_GIT_LIST_WIDTH, GitPanelLayout } from './GitPanelLayout';
import { GitWorktreeSection } from './GitWorktreeSection';

type Status = Extract<GitStatusResult, { ok: true }>;
const COMMIT_EXTRA_CHANNELS = [
  ['push', IPC_CHANNELS.GIT_COMMIT_AND_PUSH],
  ['generate', IPC_CHANNELS.GIT_GENERATE_COMMIT_MESSAGE],
] as const;
type CommitExtra = (typeof COMMIT_EXTRA_CHANNELS)[number][0];
const GIT_RESTART_HINT = 'Restart CodeKiln to load the new Git actions.';

export function GitChangesView({
  conversationId,
  projectId,
  disabled,
  unavailable,
  editWriteKey,
  workspaceRevision,
}: {
  conversationId: string;
  projectId: string;
  disabled: boolean;
  unavailable: boolean;
  editWriteKey: string;
  workspaceRevision: number;
}) {
  const { t, locale } = useI18n();
  const request = useMemo(() => ({ conversationId, projectId }), [conversationId, projectId]);
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [view, setView] = useState<'changes' | 'history'>('changes');
  const [listWidth, setListWidth] = useState(DEFAULT_GIT_LIST_WIDTH);
  const [tree, setTree] = useState(false);
  const [message, setMessage] = useState('');
  const [amend, setAmend] = useState<{
    head: string;
    branch: string | null;
    message: string;
  } | null>(null);
  const [confirmAmend, setConfirmAmend] = useState(false);
  const [commitAction, setCommitAction] = useState<{
    kind: CommitExtra;
    snapshot: string;
  } | null>(null);
  const [missingHandlers, setMissingHandlers] = useState<Partial<Record<CommitExtra, true>>>({});
  const [generating, setGenerating] = useState(false);
  const generatingRef = useRef(false);
  const draftVersion = useRef(0);
  const [query, setQuery] = useState('');
  const filterInput = useRef<HTMLInputElement>(null);
  // 勾选只是本次提交的 UI 状态；默认已跟踪勾选、未跟踪不勾选，用户显式切换后记在这里。
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [selected, setSelected] = useState<string | null>(null);
  const [discard, setDiscard] = useState<GitFile | null>(null);
  const [diff, setDiff] = useState<GitFileDiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const alive = useRef(false);
  const busyRef = useRef(false);
  const readSequence = useRef(0);
  const readInFlight = useRef(0);
  const branch = useRef<string | null | undefined>(undefined);
  const canSwitch = useSessionsStore((state) => {
    const session = state.conversations[conversationId];
    return Boolean(
      session && !session.parentId && !session.child && !session.archived && !session.historyOnly
    );
  });

  const refresh = useCallback(
    async (visible = false) => {
      if (disabled || unavailable || busyRef.current || (readInFlight.current !== 0 && !visible))
        return;
      const sequence = ++readSequence.current;
      readInFlight.current = sequence;
      if (visible) setLoading(true);
      try {
        const result = await window.electronAPI.git.status({
          ...request,
          includePanelDetails: view === 'changes',
        });
        if (!alive.current || sequence !== readSequence.current) return;
        if (result.ok) {
          // 分支变化后路径的默认勾选含义也变了；保留用户的选择只在同一分支/工作区内有效。
          if (branch.current !== result.branch) {
            branch.current = result.branch;
            setOverrides(new Map());
          }
          setStatus(result);
          setReadError(null);
        } else {
          setStatus(null);
          setReadError(result.error);
        }
      } catch {
        if (alive.current && sequence === readSequence.current) {
          setStatus(null);
          setReadError('Could not read Git status.');
        }
      } finally {
        if (readInFlight.current === sequence) readInFlight.current = 0;
        if (alive.current && sequence === readSequence.current) setLoading(false);
      }
    },
    [disabled, unavailable, request, view]
  );

  useEffect(() => {
    alive.current = true;
    const onFocus = () => {
      void refresh();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && document.hasFocus()) void refresh();
    }, 5000);
    window.addEventListener('focus', onFocus);
    return () => {
      alive.current = false;
      readSequence.current += 1;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  useEffect(() => {
    void editWriteKey;
    void workspaceRevision;
    void refresh(true);
  }, [refresh, editWriteKey, workspaceRevision]);

  useEffect(() => {
    // A branch switch can change the meaning of a selected path without changing cwd.
    void workspaceRevision;
    setOverrides(new Map());
    setSelected(null);
    setDiff(null);
    setDiffLoading(false);
    setDiscard(null);
  }, [workspaceRevision]);

  const worktreeChanges = status?.worktreeChanges;

  // 轮询时清掉已经消失的文件，保留仍在列表里的显式勾选。
  useEffect(() => {
    if (!worktreeChanges) return;
    const paths = new Set(worktreeChanges.map((file) => file.path));
    setOverrides((previous) => {
      if (previous.size === 0) return previous;
      let dropped = false;
      const next = new Map<string, boolean>();
      for (const [path, checked] of previous) {
        if (paths.has(path)) next.set(path, checked);
        else dropped = true;
      }
      return dropped ? next : previous;
    });
  }, [worktreeChanges]);

  useEffect(() => {
    if (!selected || !status) return;
    if (!status.worktreeChanges?.some((file) => file.path === selected)) {
      setSelected(null);
      setDiff(null);
      setDiffLoading(false);
    }
  }, [selected, status]);

  useEffect(() => {
    void historyVersion;
    if (!selected || disabled || unavailable || busy !== null || view !== 'changes') return;
    let active = true;
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await window.electronAPI.git.fileDiff({
          ...request,
          path: selected,
          comparison: 'worktree',
        });
        if (active) setDiff(result);
      } catch {
        if (active) setDiff({ ok: false, error: 'Could not load the diff.' });
      } finally {
        inFlight = false;
        if (active) setDiffLoading(false);
      }
    };
    void load();
    const onFocus = () => {
      void load();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && document.hasFocus()) void load();
    }, 5000);
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [request, selected, historyVersion, disabled, unavailable, view, busy]);

  // During dev HMR, the renderer, preload and Main may still be on different builds.
  const gitApi = window.electronAPI?.git;
  const pushNeedsRestart = missingHandlers.push || typeof gitApi?.commitAndPush !== 'function';
  const generationNeedsRestart =
    missingHandlers.generate || typeof gitApi?.generateCommitMessage !== 'function';
  const recordMissingHandler = (cause: unknown) => {
    if (!(cause instanceof Error)) return false;
    const missing = COMMIT_EXTRA_CHANNELS.find(([, channel]) =>
      cause.message.includes(`No handler registered for '${channel}'`)
    )?.[0];
    if (!missing) return false;
    setMissingHandlers((previous) => ({ ...previous, [missing]: true }));
    return true;
  };

  const perform = async (
    label: string,
    action: () => Promise<GitOperationResult>,
    onSuccess?: () => void
  ) => {
    if (busyRef.current || disabled || unavailable || loading || !status) return;
    busyRef.current = true;
    readSequence.current += 1;
    setBusy(label);
    setError(null);
    try {
      const result = await action();
      if (!alive.current) return;
      if (result.ok) {
        onSuccess?.();
      } else setError(result.error);
    } catch (cause) {
      if (alive.current && !recordMissingHandler(cause)) {
        setError('Could not complete the Git operation.');
      }
    } finally {
      busyRef.current = false;
      if (alive.current) {
        setBusy(null);
        setHistoryVersion((version) => version + 1);
        if (!useSessionsStore.getState().conversations[conversationId]?.workspaceMigrating) {
          void refresh(true);
        }
        void useSessionsStore
          .getState()
          .refreshWorktreeStatuses()
          .catch(() => {});
      }
    }
  };

  const blocked = disabled || unavailable || loading || busy !== null || !status;
  const amendOutdated =
    amend !== null && (amend.head !== status?.head || amend.branch !== status?.branch);
  const commitMessage = amend?.message ?? message;
  const commitLabel = t(amend ? 'Amend commit' : 'Commit');
  const files = worktreeChanges ?? [];
  const trackedFiles = files.filter(
    (file) => file.status !== 'untracked' && file.status !== 'conflicted'
  );
  const untrackedFiles = files.filter((file) => file.status === 'untracked');
  const conflictFiles = files.filter((file) => file.status === 'conflicted');
  const isChecked = (file: GitFile) => overrides.get(file.path) ?? file.status !== 'untracked';
  const commitPaths = files
    .filter((file) => file.status !== 'conflicted' && isChecked(file))
    .map((file) => file.path)
    .sort();
  const canCommit =
    !blocked &&
    conflictFiles.length === 0 &&
    Boolean(commitMessage.trim()) &&
    (amend ? !amendOutdated : commitPaths.length > 0);
  const selection = amend
    ? { head: amend.head, branch: amend.branch, paths: commitPaths }
    : { head: status?.head ?? null, branch: status?.branch ?? null, paths: commitPaths };
  const count = commitPaths.length;
  const commitButtonText =
    count === 0 || amend
      ? commitLabel
      : count === 1
        ? t('Commit 1 file')
        : t('Commit {{count}} files', { count });
  const pushUnavailable = pushNeedsRestart
    ? GIT_RESTART_HINT
    : !status?.upstream
      ? 'No upstream branch configured.'
      : status.behind > 0
        ? 'Integrate upstream changes before committing and pushing.'
        : null;
  const canPushCommit = canCommit && !amend && !pushUnavailable;
  const canGenerateMessage =
    !generationNeedsRestart &&
    !blocked &&
    !amendOutdated &&
    conflictFiles.length === 0 &&
    count > 0;
  const actionSnapshot = JSON.stringify([
    request,
    workspaceRevision,
    selection,
    view,
    status?.upstream,
    status?.ahead,
    status?.behind,
    commitMessage,
    Boolean(amend),
    blocked,
  ]);
  useLayoutEffect(() => {
    // A response can arrive after the selection, checkout or draft has changed.
    void actionSnapshot;
    draftVersion.current += 1;
  }, [actionSnapshot]);
  useEffect(() => {
    if (commitAction && commitAction.snapshot !== actionSnapshot) setCommitAction(null);
  }, [actionSnapshot, commitAction]);
  useEffect(() => {
    if (!canCommit) setConfirmAmend(false);
  }, [canCommit]);

  const toggleChecked = (paths: string[], checked: boolean) => {
    setOverrides((previous) => {
      const next = new Map(previous);
      for (const path of paths) next.set(path, checked);
      return next;
    });
  };
  const select = (file: GitFile) => {
    if (selected === file.path) return;
    setDiff(null);
    setDiffLoading(true);
    setSelected(file.path);
  };
  const groups = [
    { id: 'changes', selectable: true, title: t('Changes'), files: trackedFiles },
    { id: 'untracked', selectable: true, title: t('Untracked files'), files: untrackedFiles },
    { id: 'conflicts', selectable: false, title: t('Conflicts'), files: conflictFiles },
  ];
  const filter = query.trim().toLowerCase();
  const visibleGroups = groups.map((group) => {
    const groupFiles = group.files.filter((file) => file.path.toLowerCase().includes(filter));
    const totals = { added: 0, deleted: 0 };
    for (const file of groupFiles) {
      if (!file.lineCounts) continue;
      totals.added += file.lineCounts.added;
      totals.deleted += file.lineCounts.deleted;
    }
    const checkedCount = group.selectable ? groupFiles.filter((file) => isChecked(file)).length : 0;
    return {
      ...group,
      visibleFiles: groupFiles,
      totals,
      allChecked: groupFiles.length > 0 && checkedCount === groupFiles.length,
      someChecked: checkedCount > 0 && checkedCount < groupFiles.length,
    };
  });
  const visibleCount = visibleGroups.reduce((count, group) => count + group.visibleFiles.length, 0);
  const submitCommit = () => {
    if (!canCommit) return;
    void perform(
      amend ? 'Amend commit' : 'Commit',
      () =>
        window.electronAPI.git.commit({
          ...request,
          message: commitMessage,
          selection,
          ...(amend ? { amend: true } : {}),
        }),
      () => {
        if (amend) setAmend(null);
        else setMessage('');
      }
    );
  };
  const requestCommit = () => {
    if (!canCommit) return;
    if (amend) setConfirmAmend(true);
    else submitCommit();
  };

  const submitCommitAndPush = () => {
    if (!canPushCommit || !status?.upstream || commitAction?.snapshot !== actionSnapshot) return;
    const upstream = status.upstream;
    void perform('Commit and push', async () => {
      const result = await window.electronAPI.git.commitAndPush({
        ...request,
        message: commitMessage,
        selection,
        upstream,
      });
      if (result.ok || result.committed) {
        if (alive.current) setMessage('');
      }
      return !result.ok && result.committed
        ? {
            ...result,
            error: `${t('Committed locally, but push failed. Retry Push without committing again.')}\n${t(result.error)}`,
          }
        : result;
    });
  };

  const generateCommitMessage = async () => {
    if (!canGenerateMessage || generatingRef.current || commitAction?.snapshot !== actionSnapshot)
      return;
    const version = draftVersion.current;
    const stillCurrent = () => alive.current && draftVersion.current === version;
    generatingRef.current = true;
    setGenerating(true);
    setError(null);
    try {
      const result = await window.electronAPI.git.generateCommitMessage({
        ...request,
        selection,
        language: locale,
      });
      if (!stillCurrent()) return;
      if (!result.ok) setError(result.error);
      else if (amend) setAmend({ ...amend, message: result.message });
      else setMessage(result.message);
    } catch (cause) {
      if (alive.current && !recordMissingHandler(cause) && stillCurrent()) {
        setError('Could not generate a commit message. Check your model settings and try again.');
      }
    } finally {
      generatingRef.current = false;
      if (alive.current) setGenerating(false);
    }
  };

  const switchBranch = (next: string) => {
    if (!canSwitch || next === status?.branch) return;
    void perform('Switch branch', async () => {
      const result = await useSessionsStore.getState().switchWorkspaceBranch(conversationId, next);
      const changed = result.ok ? result.value : result.changed;
      if (changed && alive.current) {
        // A failed thaw can still mean Git switched. Do not show the previous branch in that case.
        setStatus(
          (previous) =>
            previous && {
              ...previous,
              branch: changed.currentBranch,
              head: changed.headCommit,
              headMessage: undefined,
              upstream: null,
              ahead: 0,
              behind: 0,
              staged: [],
              unstaged: [],
              worktreeChanges: [],
              worktrees: undefined,
            }
        );
      }
      if (result.ok) return { ok: true };
      const detail = workspaceBranchFeedback(result.code, t);
      return {
        ok: false,
        error:
          result.workspaceBlocked || changed?.blockedReason === 'busy'
            ? t('The workspace is blocked. Restart CodeKiln to resume.')
            : changed
              ? t('Branch switched, but workspace synchronization failed: {{detail}}', {
                  detail: result.error,
                })
              : result.code === 'git-error'
                ? `${detail}\n${result.error}`
                : detail,
      };
    });
  };

  const detailsMissing =
    view === 'changes' && status !== null && status.worktreeChanges === undefined;
  const confirmingPush = commitAction?.kind === 'push';
  const pushDescription = status?.upstream
    ? [
        t('Commit the selected files, then push to {{upstream}}.', { upstream: status.upstream }),
        status.ahead > 0
          ? t('This will push {{count}} commits, including existing local commits.', {
              count: status.ahead + 1,
            })
          : '',
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  const amendDescription = amend
    ? commitPaths.length > 0
      ? t(
          'Replace commit {{commit}} on {{branch}} with this message and {{count}} selected files? This does not push anything.',
          {
            commit: amend.head.slice(0, 7),
            branch: amend.branch ?? t('Detached HEAD'),
            count: commitPaths.length,
          }
        )
      : t(
          'Replace commit {{commit}} on {{branch}} with this message only? No file changes are included. This does not push anything.',
          {
            commit: amend.head.slice(0, 7),
            branch: amend.branch ?? t('Detached HEAD'),
          }
        )
    : '';

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 flex-col gap-0.5 border-b px-2 py-1">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <GitBranchPicker
            conversationId={conversationId}
            label={status?.branch ?? (status ? t('Detached HEAD') : t('Git'))}
            disabled={blocked || !canSwitch || !status?.head}
            onSwitch={switchBranch}
          />
          {status && (
            <span
              className="shrink-0 truncate text-[calc(11rem/14)] tabular-nums text-muted-foreground"
              title={status.upstream ?? t('No upstream branch configured.')}
            >
              {status.upstream ? `↓${status.behind} ↑${status.ahead}` : t('No upstream')}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-1">
          {status && !disabled && !unavailable && !readError && (
            <div
              className="flex shrink-0 items-center gap-1"
              role="tablist"
              aria-label={t('Git views')}
            >
              <Button
                role="tab"
                aria-selected={view === 'changes'}
                variant={view === 'changes' ? 'secondary' : 'ghost'}
                size="xs"
                onClick={() => setView('changes')}
              >
                <FileDiff className="size-3.5" />
                {t('Changes')}
              </Button>
              <Button
                role="tab"
                aria-selected={view === 'history'}
                variant={view === 'history' ? 'secondary' : 'ghost'}
                size="xs"
                onClick={() => setView('history')}
              >
                <History className="size-3.5" />
                {t('History')}
              </Button>
            </div>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <GitAction
              title={t('Fetch')}
              disabled={blocked}
              onClick={() => void perform('Fetch', () => window.electronAPI.git.fetch(request))}
            >
              <Download className="size-3.5" />
            </GitAction>
            <GitAction
              title={t('Pull')}
              disabled={blocked || !status?.upstream}
              onClick={() => void perform('Pull', () => window.electronAPI.git.pull(request))}
            >
              <ArrowDown className="size-3.5" />
            </GitAction>
            <GitAction
              title={t('Push')}
              disabled={blocked || !status?.upstream}
              onClick={() => void perform('Push', () => window.electronAPI.git.push(request))}
            >
              <ArrowUp className="size-3.5" />
            </GitAction>
            <GitAction
              title={t('Refresh')}
              disabled={disabled || unavailable || busy !== null || loading}
              onClick={() => {
                setHistoryVersion((version) => version + 1);
                void refresh(true);
              }}
            >
              <RefreshCw
                className={cn('size-3.5', loading && !unavailable && !disabled && 'animate-spin')}
              />
            </GitAction>
          </div>
        </div>
      </div>
      {busy && (
        <p
          role="status"
          className="flex shrink-0 items-center gap-2 px-3 py-1 text-[calc(11rem/14)] text-muted-foreground"
        >
          <Loader2 className="size-3 animate-spin" />
          {t(busy)}…
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="max-h-24 shrink-0 overflow-auto whitespace-pre-wrap break-words border-b px-3 py-2 text-[calc(11rem/14)] text-destructive"
        >
          {t(error)}
        </p>
      )}
      {unavailable || disabled || readError || !status || detailsMissing ? (
        <div
          role="status"
          className="m-3 flex min-h-0 flex-1 items-center justify-center rounded-md border border-dashed p-4 text-center text-[calc(11rem/14)] text-muted-foreground"
        >
          {t(
            unavailable
              ? 'Git diff is not available for this workspace.'
              : disabled
                ? 'Workspace is changing. Please wait.'
                : (readError ?? 'Loading...')
          )}
        </div>
      ) : view === 'history' ? (
        <GitHistoryView
          key={`${status.head}:${historyVersion}`}
          request={request}
          head={status.head}
          tree={tree}
          onToggleTree={() => setTree((value) => !value)}
          listWidth={listWidth}
          setListWidth={setListWidth}
        />
      ) : (
        <GitPanelLayout
          title={t('Changed files')}
          hasSelection={selected !== null}
          listWidth={listWidth}
          setListWidth={setListWidth}
          actions={<GitFileViewToggle tree={tree} onToggle={() => setTree((value) => !value)} />}
          navigation={
            <>
              <div className="shrink-0 px-2 pb-1.5">
                <InputGroup className="[&_input]:text-[calc(13rem/14)]">
                  <InputGroupInput
                    ref={filterInput}
                    size="sm"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t('Filter changed files…')}
                    aria-label={t('Filter changed files…')}
                  />
                  {query.length > 0 && (
                    <InputGroupAddon align="inline-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        title={t('Clear')}
                        aria-label={t('Clear')}
                        onClick={() => {
                          setQuery('');
                          filterInput.current?.focus();
                        }}
                      >
                        <X className="size-3.5" />
                      </Button>
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-1">
                {visibleGroups.map((group) =>
                  group.visibleFiles.length === 0 ? null : (
                    <section key={group.id} data-git-group={group.id} className="mb-2 last:mb-0">
                      <div className="flex min-w-0 items-center gap-1.5 px-2 py-1 text-[calc(12rem/14)] font-medium text-muted-foreground">
                        {group.selectable ? (
                          <Checkbox
                            checked={group.allChecked}
                            indeterminate={group.someChecked}
                            aria-label={t('Select all in {{group}}', { group: group.title })}
                            onCheckedChange={() =>
                              toggleChecked(
                                group.visibleFiles.map((file) => file.path),
                                !group.allChecked
                              )
                            }
                          />
                        ) : (
                          <CircleAlert
                            className="size-3.5 shrink-0 text-warning"
                            aria-hidden="true"
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate">
                          {group.title}{' '}
                          <span className="ml-1 font-normal">{group.visibleFiles.length}</span>
                        </span>
                        <GitLineDelta counts={group.totals} />
                      </div>
                      <GitFileList
                        key={`${group.id}:${filter}`}
                        files={group.visibleFiles}
                        tree={tree}
                      >
                        {(file) => (
                          <GitFileRow
                            file={file}
                            showDirectory={!tree}
                            selected={selected === file.path}
                            onSelect={() => select(file)}
                            checked={group.selectable ? isChecked(file) : undefined}
                            checkLabel={
                              group.selectable
                                ? t('Select {{path}}', { path: file.path })
                                : undefined
                            }
                            onCheckedChange={
                              group.selectable
                                ? (checked) => toggleChecked([file.path], checked)
                                : undefined
                            }
                            actions={
                              file.status === 'conflicted' ? undefined : (
                                <GitAction
                                  title={t(
                                    file.status === 'untracked'
                                      ? 'Delete untracked file'
                                      : 'Discard changes'
                                  )}
                                  disabled={blocked}
                                  onClick={() => setDiscard(file)}
                                >
                                  <Undo2 className="size-3.5" />
                                </GitAction>
                              )
                            }
                          />
                        )}
                      </GitFileList>
                    </section>
                  )
                )}
                {visibleCount === 0 && (
                  <p className="m-1 rounded-md border border-dashed px-2 py-5 text-center text-[calc(13rem/14)] text-muted-foreground">
                    {t(files.length === 0 ? 'Working tree clean.' : 'No matching files.')}
                  </p>
                )}
                {status.worktrees && status.worktrees.length > 1 && (
                  <GitWorktreeSection worktrees={status.worktrees} />
                )}
              </div>
              <div className="flex min-w-0 shrink-0 flex-col gap-1.5 border-t p-2">
                {(generationNeedsRestart || (!amend && pushNeedsRestart)) && (
                  <p role="status" className="text-[calc(12rem/14)] text-muted-foreground">
                    {t(GIT_RESTART_HINT)}
                  </p>
                )}
                {conflictFiles.length > 0 && (
                  <p role="status" className="text-[calc(12rem/14)] text-warning">
                    {t('Resolve Git conflicts before committing.')}
                  </p>
                )}
                <label
                  className="flex w-fit items-center gap-1.5 text-[calc(13rem/14)] text-muted-foreground has-data-checked:text-foreground has-data-disabled:opacity-60"
                  title={!status.head ? t('No commits yet') : undefined}
                >
                  <Checkbox
                    checked={amend !== null}
                    onCheckedChange={(checked) => {
                      if (!checked) {
                        setAmend(null);
                        setConfirmAmend(false);
                      } else if (status.head && status.headMessage !== undefined) {
                        setAmend({
                          head: status.head,
                          branch: status.branch,
                          message: status.headMessage,
                        });
                      }
                    }}
                    disabled={
                      blocked || (!amend && (!status.head || status.headMessage === undefined))
                    }
                  />
                  {t('Amend last commit')}
                </label>
                {amendOutdated && (
                  <p role="status" className="text-[calc(12rem/14)] text-warning">
                    {t('HEAD changed. Turn off Amend and select it again.')}
                  </p>
                )}
                <Textarea
                  size="sm"
                  rows={3}
                  value={commitMessage}
                  aria-label={t('Commit message')}
                  placeholder={t('Enter commit message…')}
                  className="w-full text-[calc(13rem/14)] [&_textarea]:max-h-[calc(6lh+0.5rem)] [&_textarea]:min-h-[calc(3lh+0.5rem)] [&_textarea]:resize-none [&_textarea]:overflow-auto"
                  disabled={busy !== null}
                  onChange={(event) => {
                    const input = event.target.value;
                    if (amend) setAmend({ ...amend, message: input });
                    else setMessage(input);
                  }}
                  onKeyDown={(event) => {
                    if (
                      (event.ctrlKey || event.metaKey) &&
                      event.key === 'Enter' &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      requestCommit();
                    }
                  }}
                />
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant={amend ? 'outline' : 'default'}
                    className="px-2 tabular-nums"
                    title={t('{{count}} selected files', { count })}
                    aria-label={commitLabel}
                    disabled={!canCommit}
                    onClick={requestCommit}
                  >
                    {commitButtonText}
                  </Button>
                  {!amend && (
                    <span title={t(pushUnavailable ?? 'Commit and push…')} className="inline-flex">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="px-2"
                        aria-label={t('Commit and push…')}
                        disabled={!canPushCommit}
                        onClick={() => setCommitAction({ kind: 'push', snapshot: actionSnapshot })}
                      >
                        {t('Commit and push…')}
                      </Button>
                    </span>
                  )}
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="ml-auto text-muted-foreground hover:text-foreground"
                    title={t(
                      generating ? 'Generating commit message…' : 'Generate commit message with AI'
                    )}
                    aria-label={t('Generate commit message')}
                    aria-busy={generating}
                    disabled={!canGenerateMessage || generating}
                    onClick={() => setCommitAction({ kind: 'generate', snapshot: actionSnapshot })}
                  >
                    {generating ? (
                      <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden />
                    ) : (
                      <Sparkles className="size-4" aria-hidden />
                    )}
                  </Button>
                </div>
              </div>
            </>
          }
        >
          {selected && (
            <div
              className="shrink-0 truncate border-b px-3 py-1 text-[calc(11rem/14)] text-muted-foreground"
              title={selected}
            >
              {t('Changes')} · {selected}
            </div>
          )}
          <GitDiffPreview result={diff} loading={selected !== null && diffLoading} />
        </GitPanelLayout>
      )}
      <ConfirmDialog
        open={Boolean(
          commitAction &&
            commitAction.snapshot === actionSnapshot &&
            (confirmingPush ? canPushCommit : canGenerateMessage && !generating)
        )}
        title={t(confirmingPush ? 'Commit and push?' : 'Generate commit message with AI')}
        description={
          confirmingPush
            ? pushDescription
            : [
                t(
                  'Send the selected changes to your configured model to draft a commit message? Nothing will be committed or pushed.'
                ),
                commitMessage.trim() ? t('This will replace the current draft.') : '',
              ]
                .filter(Boolean)
                .join(' ')
        }
        confirmLabel={t(confirmingPush ? 'Commit and push' : 'Generate message')}
        confirmVariant="default"
        onOpenChange={(open) => {
          if (!open) setCommitAction(null);
        }}
        onConfirm={confirmingPush ? submitCommitAndPush : () => void generateCommitMessage()}
      />
      <ConfirmDialog
        open={confirmAmend && canCommit && amend !== null}
        onOpenChange={setConfirmAmend}
        title={t('Amend last commit')}
        description={amendDescription}
        confirmLabel={t('Amend commit')}
        onConfirm={submitCommit}
      />
      <ConfirmDialog
        open={discard !== null && !blocked}
        onOpenChange={(open) => {
          if (!open) setDiscard(null);
        }}
        title={t(discard?.status === 'untracked' ? 'Delete untracked file' : 'Discard changes')}
        description={
          discard?.status === 'untracked'
            ? t('Delete untracked file {{path}} permanently?', { path: discard.path })
            : t('Restore {{path}} to its staged version? Unstaged changes will be lost.', {
                path: discard?.path ?? '',
              })
        }
        confirmLabel={t(discard?.status === 'untracked' ? 'Delete' : 'Discard')}
        onConfirm={() => {
          if (discard) {
            void perform('Discard', () =>
              window.electronAPI.git.discard({
                ...request,
                paths: [discard.path],
                confirmUntracked: discard.status === 'untracked',
              })
            );
          }
        }}
      />
    </div>
  );
}

function GitAction({
  title,
  disabled,
  onClick,
  children,
}: {
  title: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
