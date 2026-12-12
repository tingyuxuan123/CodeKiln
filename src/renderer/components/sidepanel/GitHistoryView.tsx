import type { GitFile, GitFileDiffResult, GitRequest } from '@shared/types/git';
import type { GitLogRow, GitRefs } from '@shared/types/gitTools';
import { ArrowLeft, ChevronDown, Copy, Ellipsis, Filter, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '@/components/ui/menu';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { GitDiffPreview } from './GitDiffPreview';
import { GitFileList, GitFileViewToggle } from './GitFileList';
import { GitFileRow } from './GitFileRow';
import { GitManageDialog, type GitSection } from './GitManageDialog';
import { gitGraph } from './gitGraph';
import type { GitViewProps } from './gitWorkspace';

const colors = [
  'var(--info)',
  'var(--success)',
  'var(--warning)',
  'var(--brand)',
  'var(--destructive)',
];
const x = (n: number) => 8 + n * 13;
function Graph({ row }: { row: ReturnType<typeof gitGraph>[number] }) {
  const stroke = (lane: number) => colors[lane % colors.length];
  return (
    <svg
      width={x(row.width)}
      height="38"
      className="shrink-0"
      aria-hidden="true"
      fill="none"
      strokeWidth="1.7"
    >
      {row.pass.map(([a, b]) => (
        <path key={a} stroke={stroke(a)} d={`M${x(a)} 0V17 C${x(a)} 30 ${x(b)} 24 ${x(b)} 38`} />
      ))}
      {row.incoming && <path stroke={stroke(row.lane)} d={`M${x(row.lane)} 0V19`} />}
      {row.out.map((n) => (
        <path
          key={n}
          stroke={stroke(n)}
          d={`M${x(row.lane)} 19 C${x(n)} 21 ${x(n)} 28 ${x(n)} 38`}
        />
      ))}
      <circle
        cx={x(row.lane)}
        cy="19"
        r="3.5"
        stroke={stroke(row.lane)}
        fill={row.out.length > 1 ? 'var(--background)' : stroke(row.lane)}
      />
    </svg>
  );
}

export function GitHistoryView(props: GitViewProps) {
  const { request, tab, reload } = props;
  const { t } = useI18n();
  const [refs, setRefs] = useState<GitRefs>();
  const [filters, setFilters] = useState({
    query: '',
    author: '',
    path: tab.path ?? '',
    since: '',
    until: '',
  });
  const [expanded, setExpanded] = useState(!!tab.path);
  const [ref, setRef] = useState<{ hash: string; name: string } | undefined>(
    tab.hash ? { hash: tab.hash, name: tab.hash.slice(0, 8) } : undefined
  );
  const [page, setPage] = useState(0);
  const [commits, setCommits] = useState<GitLogRow[]>([]);
  const [hasMore, setMore] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<GitLogRow>();
  const [base, setBase] = useState(tab.base);
  const [file, setFile] = useState('');
  const [section, setSection] = useState<GitSection>();
  const filtered = Object.values(filters).some(Boolean);
  const graph = useMemo(() => gitGraph(commits, filtered), [commits, filtered]);
  useEffect(() => {
    let live = true;
    void window.electronAPI.git
      .refs(request)
      .then((r) => {
        if (live && r.ok) setRefs(r);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [request]);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    if (!page) {
      setCommits([]);
      setSelected(undefined);
      setFile('');
    }
    const timer = setTimeout(
      async () => {
        const filter = {
          skip: page,
          ...(ref ? { ref: ref.hash } : {}),
          ...Object.fromEntries(Object.entries(filters).filter(([, v]) => !!v)),
        };
        try {
          const r = await window.electronAPI.git.log({ ...request, filter });
          if (!live) return;
          if (!r.ok) {
            setError(r.error);
            return;
          }
          setCommits((old) =>
            page
              ? [...old, ...r.commits.filter((c) => !old.some((o) => o.hash === c.hash))]
              : r.commits
          );
          setMore(r.hasMore);
          if (!page) setSelected(r.commits[0]);
        } catch {
          if (live) setError('Could not load Git history.');
        } finally {
          if (live) setLoading(false);
        }
      },
      page ? 0 : 160
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [request, ref, filters, page]);
  const go = (hash: string) => {
    const target = commits.find((c) => c.hash === hash);
    setFile('');
    if (target) setSelected(target);
    else props.open({ kind: 'history', hash });
  };
  const input = (key: keyof typeof filters, label: string) => (
    <Input
      size="sm"
      placeholder={t(label)}
      aria-label={t(label)}
      type={key === 'since' || key === 'until' ? 'date' : 'search'}
      value={filters[key]}
      onChange={(e) => {
        setPage(0);
        setBase(undefined);
        setFilters({ ...filters, [key]: e.target.value });
      }}
    />
  );
  const compare = base && base !== selected?.hash ? base : undefined;
  return (
    <div className="@container/log flex min-h-0 flex-1 flex-col">
      <div className="flex min-w-0 items-center gap-1.5 border-b p-2">
        <Menu>
          <MenuTrigger render={<Button className="max-w-[36%]" variant="ghost" size="xs" />}>
            <span className="truncate">{ref?.name ?? t('All branches')}</span>
            <ChevronDown />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuItem
              onClick={() => {
                setRef(undefined);
                setPage(0);
              }}
            >
              {t('All branches')}
            </MenuItem>
            {refs &&
              [...refs.branches, ...refs.remoteBranches, ...refs.tags].map((r) => (
                <MenuItem
                  key={r.name + r.hash}
                  onClick={() => {
                    setRef(r);
                    setPage(0);
                    setBase(undefined);
                  }}
                >
                  {r.name}
                </MenuItem>
              ))}
          </MenuPopup>
        </Menu>
        <div className="min-w-0 flex-1">{input('query', 'Message or commit hash')}</div>
        <Button
          variant={expanded ? 'secondary' : 'ghost'}
          size="icon-xs"
          title={t('Filters')}
          aria-label={t('Filters')}
          onClick={() => setExpanded(!expanded)}
        >
          <Filter />
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label={t('Refresh')} onClick={reload}>
          <RefreshCw className={cn(loading && 'animate-spin')} />
        </Button>
      </div>
      {expanded && (
        <div className="grid grid-cols-2 gap-1.5 border-b p-2 @min-[720px]/log:grid-cols-4">
          {input('author', 'Author')}
          {input('path', 'File or directory')}
          {input('since', 'Since')}
          {input('until', 'Until')}
        </div>
      )}
      {base && (
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-info">
          {t('Compare from')} {base.slice(0, 8)} →{' '}
          {compare ? selected?.hash.slice(0, 8) : t('Select another commit')}
          <Button size="xs" variant="ghost" onClick={() => setBase(undefined)}>
            {t('Clear')}
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col @min-[680px]/log:flex-row">
        <div
          className={cn(
            'min-h-0 overflow-auto',
            file ? 'hidden' : 'flex-1 @min-[680px]/log:border-r'
          )}
        >
          {commits.map((commit, i) => (
            <button
              type="button"
              key={commit.hash}
              className={cn(
                'flex h-[38px] w-full min-w-0 items-center gap-2 px-2 text-left',
                selected?.hash === commit.hash
                  ? 'bg-selection text-selection-foreground'
                  : 'hover:bg-accent'
              )}
              title={`${commit.message}\n${commit.hash}`}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) setBase(selected?.hash);
                setSelected(commit);
                setFile('');
              }}
            >
              <Graph row={graph[i]} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {commit.refs.map((r) => (
                    <span className="mr-1.5 rounded-sm bg-info/10 px-1 text-xs text-info" key={r}>
                      {r}
                    </span>
                  ))}
                  {commit.subject}
                </span>
                <span className="block truncate text-[calc(11rem/14)] text-muted-foreground">
                  <span className="font-mono">{commit.hash.slice(0, 8)}</span> · {commit.author} ·{' '}
                  {new Date(commit.date).toLocaleDateString()}
                </span>
              </span>
            </button>
          ))}
          {error ? (
            <p role="alert" className="p-4 text-destructive">
              {t(error)}
            </p>
          ) : loading ? (
            <p className="p-4 text-muted-foreground">{t('Loading...')}</p>
          ) : !commits.length ? (
            <p className="p-4 text-muted-foreground">{t('No matching commits')}</p>
          ) : (
            hasMore && (
              <Button
                variant="ghost"
                size="sm"
                className="w-full"
                onClick={() => setPage(page + 80)}
              >
                {t('Load more commits')}
              </Button>
            )
          )}
        </div>
        {selected && (
          <div
            className={cn(
              'flex min-h-0 min-w-0 flex-col',
              file
                ? 'flex-1'
                : 'h-[48%] border-t @min-[680px]/log:h-full @min-[680px]/log:w-[40%] @min-[680px]/log:border-0'
            )}
          >
            {file ? (
              <CommitPreview
                request={request}
                path={file}
                hash={selected.hash}
                base={compare}
                back={() => setFile('')}
                blame={() => props.open({ kind: 'blame', path: file, hash: selected.hash })}
              />
            ) : (
              <>
                <div className="max-h-[55%] shrink-0 space-y-1.5 overflow-auto border-b p-3">
                  <div className="flex items-center gap-1">
                    <span className="mr-auto font-mono text-xs text-info">
                      {selected.hash.slice(0, 10)}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title={t('Copy commit hash')}
                      aria-label={t('Copy commit hash')}
                      onClick={() => void navigator.clipboard.writeText(selected.hash)}
                    >
                      <Copy />
                    </Button>
                    <Button variant="ghost" size="xs" onClick={() => setBase(selected.hash)}>
                      {t('Compare')}
                    </Button>
                    <Menu>
                      <MenuTrigger
                        aria-label={t('More Git actions')}
                        render={<Button variant="ghost" size="icon-xs" />}
                      >
                        <Ellipsis />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem
                          onClick={() => void navigator.clipboard.writeText(selected.message)}
                        >
                          {t('Copy message')}
                        </MenuItem>
                        <MenuItem onClick={() => setSection('Branches')}>
                          {t('Create branch')}
                        </MenuItem>
                        <MenuItem onClick={() => setSection('Tags')}>{t('Create tag')}</MenuItem>
                        {(['cherry-pick', 'revert'] as const).map((kind) => (
                          <MenuItem
                            key={kind}
                            onClick={() =>
                              props.ask(
                                { kind, hash: selected.hash },
                                kind === 'revert' ? 'Revert commit' : 'Cherry-pick',
                                `${selected.hash.slice(0, 8)} · ${selected.subject} → ${props.status.branch}`
                              )
                            }
                          >
                            {t(kind === 'revert' ? 'Revert commit' : 'Cherry-pick')}
                          </MenuItem>
                        ))}
                        {(['soft', 'mixed', 'hard'] as const).map((mode) => (
                          <MenuItem
                            key={mode}
                            variant="destructive"
                            onClick={() =>
                              props.ask(
                                { kind: 'reset', hash: selected.hash, mode },
                                `Reset --${mode}`,
                                `${props.status.branch} → ${selected.hash.slice(0, 10)} · ${t(mode === 'hard' ? 'Tracked working changes and staged changes will be lost.' : mode === 'mixed' ? 'Move the branch and unstage all changes.' : 'Move the branch and keep the index.')}`,
                                true
                              )
                            }
                          >
                            Reset --{mode}
                          </MenuItem>
                        ))}
                      </MenuPopup>
                    </Menu>
                  </div>
                  <div className="select-text whitespace-pre-wrap break-words font-medium">
                    {selected.message}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {selected.author} · {new Date(selected.date).toLocaleString()}
                  </div>
                  {[
                    { label: 'Parents', ids: selected.parents },
                    {
                      label: 'Children',
                      ids: commits
                        .filter((c) => c.parents.includes(selected.hash))
                        .map((c) => c.hash),
                    },
                  ].map(
                    ({ label, ids }) =>
                      ids.length > 0 && (
                        <div
                          key={label}
                          className="flex flex-wrap gap-2 text-xs text-muted-foreground"
                        >
                          {t(label)}
                          {ids.map((id) => (
                            <button
                              type="button"
                              key={id}
                              onClick={() => go(id)}
                              className="font-mono text-info hover:underline"
                            >
                              {id.slice(0, 8)}
                            </button>
                          ))}
                        </div>
                      )
                  )}
                </div>
                <CommitFiles
                  key={`${selected.hash}:${compare}`}
                  request={request}
                  hash={selected.hash}
                  base={compare}
                  select={setFile}
                />
              </>
            )}
          </div>
        )}
      </div>
      {section && selected && (
        <GitManageDialog
          request={request}
          status={props.status}
          initial={section}
          commit={selected.hash}
          paths={[]}
          onClose={() => setSection(undefined)}
          onOpen={props.open}
          log={[]}
        />
      )}
    </div>
  );
}

type Pair = { request: GitRequest; hash: string; base?: string };
function CommitFiles({ request, hash, base, select }: Pair & { select: (path: string) => void }) {
  const { t } = useI18n();
  const [tree, setTree] = useState(false);
  const [files, setFiles] = useState<GitFile[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void window.electronAPI.git
      .commitFiles({ ...request, hash, base })
      .then((r) => {
        if (alive) {
          if (r.ok) setFiles(r.files);
          else setError(r.error);
        }
      })
      .catch(() => {
        if (alive) setError('Could not load the changed files.');
      });
    return () => {
      alive = false;
    };
  }, [request, hash, base]);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-1">
      <div className="flex items-center justify-between pl-2 text-xs text-muted-foreground">
        {error ? t(error) : files ? `${t('Changed files')} · ${files.length}` : t('Loading...')}
        <GitFileViewToggle tree={tree} onToggle={() => setTree(!tree)} />
      </div>
      {files && (
        <GitFileList files={files} tree={tree}>
          {(file) => (
            <GitFileRow
              file={file}
              showDirectory={!tree}
              selected={false}
              onSelect={() => select(file.path)}
            />
          )}
        </GitFileList>
      )}
    </div>
  );
}
function CommitPreview({
  request,
  hash,
  base,
  path,
  back,
  blame,
}: Pair & { path: string; back: () => void; blame: () => void }) {
  const { t } = useI18n();
  const [diff, setDiff] = useState<GitFileDiffResult | null>(null);
  const [unified, setUnified] = useState(false);
  useEffect(() => {
    let live = true;
    setDiff(null);
    void window.electronAPI.git
      .commitDiff({ ...request, hash, base, path })
      .then((r) => {
        if (live) setDiff(r);
      })
      .catch(() => {
        if (live) setDiff({ ok: false, error: 'Could not load the diff.' });
      });
    return () => {
      live = false;
    };
  }, [request, hash, base, path]);
  return (
    <>
      <div className="flex items-center gap-1 border-b p-1">
        <Button variant="ghost" size="xs" onClick={back}>
          <ArrowLeft />
          {t('History')}
        </Button>
        <span className="flex-1 truncate" title={path}>
          {path}
        </span>
        <Button variant="ghost" size="xs" onClick={blame}>
          {t('Blame')}
        </Button>
        <Button variant="ghost" size="xs" onClick={() => setUnified(!unified)}>
          {t(unified ? 'Split diff' : 'Unified diff')}
        </Button>
      </div>
      <GitDiffPreview result={diff} loading={!diff} unified={unified} />
    </>
  );
}
