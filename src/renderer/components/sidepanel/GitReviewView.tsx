import type { GitFileDiffResult, GitRequest } from '@shared/types/git';
import type { GitAttribution, GitInspection, GitInspectRequest } from '@shared/types/gitTools';
import { ChevronDown, PanelLeft, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '@/components/ui/menu';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { GitDiffPreview } from './GitDiffPreview';
import { GitFileList, GitFileViewToggle } from './GitFileList';
import { GitFileRow } from './GitFileRow';
import type { AskGit, GitViewProps } from './gitWorkspace';

export function GitReviewView({ status, tab, request, ask, open, reload }: GitViewProps) {
  const { t } = useI18n();
  const files = useMemo(() => {
    const all = new Map(
      [...(status.worktreeChanges ?? []), ...status.staged, ...status.unstaged].map((file) => [
        file.path,
        file,
      ])
    );
    for (const file of status.worktreeChanges ?? []) all.set(file.path, file);
    return [...all.values()];
  }, [status]);
  const [path, setPath] = useState(tab.path ?? '');
  const [showFiles, setShowFiles] = useState(!tab.path);
  const [tree, setTree] = useState(false);
  const [unified, setUnified] = useState(false);
  const [scope, setScope] = useState<'worktree' | 'unstaged' | 'staged'>('worktree');
  const staged = status.staged.find((f) => f.path === path);
  const unstaged = status.unstaged.find((f) => f.path === path);
  const conflict = unstaged?.status === 'conflicted';
  const choose = (next: string) => {
    setScope('worktree');
    setPath(next);
  };
  const paths = useMemo(
    () => (path ? [path] : files.filter((f) => f.status !== 'conflicted').map((f) => f.path)),
    [files, path]
  );
  return (
    <div className="@container/review flex min-h-0 flex-1 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-1 border-b p-1.5">
        {tab.kind !== 'blame' && (
          <Button
            variant={showFiles ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-label={t('Changed files')}
            onClick={() => setShowFiles(!showFiles)}
          >
            <PanelLeft />
          </Button>
        )}
        <span title={path} className="min-w-16 flex-1 truncate px-1">
          {path || `${t('All changes')} · ${files.length}`}
        </span>
        {path && (
          <Button variant="ghost" size="xs" onClick={() => open({ kind: 'history', path })}>
            {t('History')}
          </Button>
        )}
        {tab.kind !== 'blame' && !conflict && (
          <>
            {path && unstaged?.status !== 'untracked' && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  open({
                    kind: 'blame',
                    path,
                    ...(unstaged?.status === 'deleted' && status.head ? { hash: status.head } : {}),
                  })
                }
              >
                {t('Blame')}
              </Button>
            )}
            {path && (staged?.status === 'modified' || unstaged?.status === 'modified') && (
              <Menu>
                <MenuTrigger
                  render={
                    <Button variant={scope === 'worktree' ? 'ghost' : 'secondary'} size="xs" />
                  }
                >
                  {t(
                    scope === 'worktree'
                      ? 'Select lines'
                      : scope === 'staged'
                        ? 'Staged'
                        : 'Unstaged'
                  )}
                  <ChevronDown />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => setScope('worktree')}>{t('Working tree diff')}</MenuItem>
                  {unstaged?.status === 'modified' && (
                    <MenuItem onClick={() => setScope('unstaged')}>{t('Unstaged')}</MenuItem>
                  )}
                  {staged?.status === 'modified' && (
                    <MenuItem onClick={() => setScope('staged')}>{t('Staged')}</MenuItem>
                  )}
                </MenuPopup>
              </Menu>
            )}
            {scope === 'worktree' && (
              <Button variant="ghost" size="xs" onClick={() => setUnified(!unified)}>
                {t(unified ? 'Split diff' : 'Unified diff')}
              </Button>
            )}
          </>
        )}
        <Button variant="ghost" size="icon-xs" aria-label={t('Refresh')} onClick={reload}>
          <RefreshCw />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col @min-[720px]/review:flex-row">
        {showFiles && tab.kind !== 'blame' && (
          <div className="max-h-[32%] shrink-0 overflow-auto border-b p-1 @min-[720px]/review:max-h-none @min-[720px]/review:w-[28%] @min-[720px]/review:border-b-0 @min-[720px]/review:border-r">
            <div className="flex items-center justify-between">
              <Button variant={!path ? 'secondary' : 'ghost'} size="xs" onClick={() => choose('')}>
                {t('All changes')}
              </Button>
              <GitFileViewToggle tree={tree} onToggle={() => setTree(!tree)} />
            </div>
            <GitFileList files={files} tree={tree}>
              {(file) => (
                <GitFileRow
                  file={file}
                  selected={file.path === path}
                  showDirectory={!tree}
                  onSelect={() => choose(file.path)}
                />
              )}
            </GitFileList>
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {tab.kind === 'blame' ? (
            <Blame
              request={request}
              path={path}
              hash={tab.hash}
              onCommit={(hash) => open({ kind: 'history', hash })}
            />
          ) : conflict || scope !== 'worktree' ? (
            <LineReview
              key={`${path}:${scope}`}
              request={request}
              path={path}
              scope={conflict ? 'conflict' : scope === 'staged' ? 'staged' : 'unstaged'}
              canCommit={!staged}
              ask={ask}
            />
          ) : (
            <AllDiff key={path} request={request} paths={paths} unified={unified} />
          )}
        </div>
      </div>
    </div>
  );
}

type Diff = Extract<GitFileDiffResult, { ok: true }>;
function AllDiff({
  request,
  paths,
  unified,
}: {
  request: GitRequest;
  paths: string[];
  unified: boolean;
}) {
  const { t } = useI18n();
  const [diffs, setDiffs] = useState<Diff[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [start, setStart] = useState(0);
  const [next, setNext] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setDiffs([]);
    setErrors([]);
    void (async () => {
      const list: Diff[] = [];
      const failures: string[] = [];
      let offset = start,
        chars = 0;
      // Bound both IPC concurrency and the total text held by a single CodeView.
      while (live && offset < paths.length && offset < start + 80 && chars < 12000000) {
        const batch = paths.slice(offset, offset + 3);
        const results = await Promise.all(
          batch.map((path) =>
            window.electronAPI.git
              .fileDiff({ ...request, path, comparison: 'worktree' })
              .catch(() => ({ ok: false as const, error: 'Could not load the diff.' }))
          )
        );
        if (!live) return;
        for (const r of results) {
          if (r.ok) {
            list.push(r);
            chars += r.oldText.length + r.newText.length;
          } else failures.push(`${paths[offset]} · ${t(r.error)}`);
          offset++;
        }
        if (offset === start + 3) setDiffs([...list]);
      }
      if (live) {
        setDiffs(list);
        setErrors(failures);
        setNext(offset);
        setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [request, paths, start, t]);
  return (
    <>
      {(loading || start > 0 || next < paths.length) && (
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
          {loading ? t('Loading...') : `${start + 1}–${next} / ${paths.length}`}
          {start > 0 && (
            <Button size="xs" variant="ghost" onClick={() => setStart(0)}>
              {t('First page')}
            </Button>
          )}
          {!loading && next < paths.length && (
            <Button size="xs" variant="ghost" onClick={() => setStart(next)}>
              {t('Next files')}
            </Button>
          )}
        </div>
      )}
      {!!errors.length && (
        <div
          role="alert"
          className="max-h-24 overflow-auto whitespace-pre-wrap break-words p-2 text-xs text-warning"
        >
          {errors.join('\n')}
        </div>
      )}
      {diffs.length ? (
        <GitDiffPreview result={diffs[0]} results={diffs} loading={false} unified={unified} />
      ) : (
        !loading &&
        !errors.length && (
          <p className="m-auto text-muted-foreground">{t('No changes to commit')}</p>
        )
      )}
    </>
  );
}

function LineReview({
  request,
  path,
  scope,
  ask,
  canCommit,
}: {
  request: GitRequest;
  path: string;
  scope: GitInspectRequest['scope'];
  ask: AskGit;
  canCommit: boolean;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<GitInspection>();
  const [error, setError] = useState('');
  const [lines, setLines] = useState(new Set<number>());
  const [message, setMessage] = useState('');
  const [choices, setChoices] = useState<Record<number, 'current' | 'incoming' | 'both'>>({});
  useEffect(() => {
    let live = true;
    void window.electronAPI.git
      .inspect({ ...request, path, scope })
      .then((r) => {
        if (live) {
          if (r.ok) setData(r);
          else setError(r.error);
        }
      })
      .catch(() => {
        if (live) setError('Could not load the diff.');
      });
    return () => {
      live = false;
    };
  }, [request, path, scope]);
  if (!data)
    return (
      <p role="status" className="m-auto p-3 text-muted-foreground">
        {t(error || 'Loading...')}
      </p>
    );
  if (scope === 'conflict')
    return (
      <>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {data.conflicts.map((block, i) => (
            <section key={block.offset} className="mb-4 space-y-1">
              <div className="flex items-center gap-1">
                <span className="mr-auto text-xs text-muted-foreground">
                  {i + 1} / {data.conflicts.length}
                </span>
                {(
                  [
                    ['current', 'Accept current'],
                    ['incoming', 'Accept incoming'],
                    ['both', 'Keep both'],
                  ] as const
                ).map(([choice, label]) => (
                  <Button
                    key={choice}
                    size="xs"
                    variant={choices[i] === choice ? 'secondary' : 'ghost'}
                    aria-pressed={choices[i] === choice}
                    onClick={() => setChoices({ ...choices, [i]: choice })}
                  >
                    {t(label)}
                  </Button>
                ))}
              </div>
              <div className="grid grid-cols-2 font-mono text-xs">
                <pre className="overflow-auto bg-info/10 p-2">{block.current}</pre>
                <pre className="overflow-auto bg-success/10 p-2">{block.incoming}</pre>
              </div>
              {choices[i] && (
                <pre className="overflow-auto bg-muted p-2 font-mono text-xs">
                  {choices[i] === 'both'
                    ? block.current + block.incoming
                    : block[choices[i] === 'current' ? 'current' : 'incoming']}
                </pre>
              )}
            </section>
          ))}
          {!data.conflicts.length && <p>{t('Check the file before marking it resolved.')}</p>}
        </div>
        <Button
          className="m-2"
          size="sm"
          disabled={Object.keys(choices).length !== data.conflicts.length}
          onClick={() =>
            ask(
              {
                kind: 'resolve',
                path,
                snapshot: data.snapshot,
                choices: data.conflicts.map((_, i) => choices[i]),
              },
              'Mark resolved',
              t('Save the selected resolutions and stage {{path}}.', { path }),
              true
            )
          }
        >
          {t('Mark resolved')}
        </Button>
      </>
    );
  const toggle = (ids: number[], add: boolean) => {
    const picked = new Set(lines);
    for (const id of ids) {
      if (add) picked.add(id);
      else picked.delete(id);
    }
    setLines(picked);
  };
  const submit = (mode: 'commit' | 'stage' | 'unstage' | 'discard', label: string) =>
    ask(
      {
        kind: 'lines',
        path,
        mode,
        lines: [...lines],
        snapshot: data.snapshot,
        ...(mode === 'commit' ? { message } : {}),
      },
      label,
      `${path} · ${t('{{count}} selected lines', { count: lines.size })}${mode === 'commit' ? ` · ${message}` : ''}`,
      mode === 'discard'
    );
  return (
    <>
      <div className="min-h-0 flex-1 overflow-auto font-mono text-xs">
        {data.hunks.map((hunk) => {
          const ids = hunk.map((line) => line.id);
          const all = ids.every((id) => lines.has(id));
          return (
            <section key={ids[0]} className="w-max min-w-full">
              <div className="flex items-center gap-3 bg-muted px-3 py-2 text-muted-foreground">
                <Checkbox
                  aria-label={t('Select hunk')}
                  checked={all}
                  indeterminate={!all && ids.some((id) => lines.has(id))}
                  onCheckedChange={(checked) => toggle(ids, checked)}
                />
                @@ {hunk[0].number} · {hunk.length}
              </div>
              {hunk.map((row) => (
                <label
                  key={row.id}
                  className={cn(
                    'flex items-center gap-3 px-3 py-0.5',
                    row.added ? 'bg-success/10' : 'bg-destructive/10'
                  )}
                >
                  <Checkbox
                    checked={lines.has(row.id)}
                    onCheckedChange={(value) => toggle([row.id], value)}
                  />
                  <span className="w-10 text-right text-muted-foreground">{row.number}</span>
                  <span className={row.added ? 'text-success' : 'text-destructive'}>
                    {row.added ? '+' : '−'}
                  </span>
                  <pre>{row.text.replace(/\r?\n$/, '') || ' '}</pre>
                </label>
              ))}
            </section>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t p-2">
        <span className="mr-auto text-xs text-muted-foreground">
          {t('{{count}} selected lines', { count: lines.size })}
        </span>
        {scope === 'staged' ? (
          <Button size="sm" disabled={!lines.size} onClick={() => submit('unstage', 'Unstage')}>
            {t('Unstage')}
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={!lines.size}
              onClick={() => submit('discard', 'Discard selected lines')}
            >
              {t('Discard selected lines')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!lines.size}
              onClick={() => submit('stage', 'Stage')}
            >
              {t('Stage')}
            </Button>
            {canCommit ? (
              <div className="flex w-full items-center gap-2">
                <Input
                  size="sm"
                  aria-label={t('Commit message')}
                  placeholder={t('Enter commit message…')}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <Button
                  size="sm"
                  disabled={!lines.size || !message.trim()}
                  onClick={() => submit('commit', 'Commit selected lines')}
                >
                  {t('Commit selected lines')}
                </Button>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">
                {t('Unstage this file before committing individual lines.')}
              </span>
            )}
          </>
        )}
      </div>
    </>
  );
}

function Blame({
  request,
  path,
  hash,
  onCommit,
}: {
  request: GitRequest;
  path: string;
  hash?: string;
  onCommit: (hash: string) => void;
}) {
  const { t } = useI18n();
  const [lines, setLines] = useState<GitAttribution[]>();
  const [error, setError] = useState('');
  const [count, setCount] = useState(500);
  useEffect(() => {
    let live = true;
    void window.electronAPI.git
      .blame({ ...request, path, ...(hash ? { hash } : {}) })
      .then((r) => {
        if (live) {
          if (r.ok) setLines(r.lines);
          else setError(r.error);
        }
      })
      .catch(() => {
        if (live) setError('Could not load Git history.');
      });
    return () => {
      live = false;
    };
  }, [request, path, hash]);
  if (!lines) return <p className="m-auto p-2 text-muted-foreground">{t(error || 'Loading...')}</p>;
  return (
    <div className="min-h-0 flex-1 overflow-auto py-2 font-mono text-xs">
      {lines.slice(0, count).map((row, i) => {
        const local = /^0+$/.test(row.hash);
        return (
          <div
            key={row.line}
            className="flex w-max min-w-full items-center gap-3 px-3 py-0.5 hover:bg-accent"
          >
            <button
              type="button"
              className="w-48 truncate text-left text-muted-foreground hover:text-info"
              title={`${row.subject}\n${row.author} · ${new Date(row.date).toLocaleString()}`}
              disabled={local}
              onClick={() => onCommit(row.hash)}
            >
              {local ? t('Uncommitted') : `${row.hash.slice(0, 8)} ${row.author}`}
            </button>
            <span className="w-10 text-right text-muted-foreground">{i + 1}</span>
            <pre className="select-text">{row.text}</pre>
          </div>
        );
      })}
      {lines.length > count && (
        <Button variant="ghost" size="sm" onClick={() => setCount(count + 500)}>
          {t('Load more')}
        </Button>
      )}
    </div>
  );
}
