import type { GitRequest } from '@shared/types/git';
import type { GitRefs } from '@shared/types/gitTools';
import { Archive, ChevronDown, Cloud, GitBranch, Radio, ScrollText, Tag } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '@/components/ui/menu';
import { useI18n } from '@/i18n';
import type { GitRecord, GitStatus, OpenGitTab } from './gitWorkspace';
import { useGitAction } from './gitWorkspace';

const sections = [
  ['Branches', GitBranch],
  ['Stashes', Archive],
  ['Tags', Tag],
  ['Remotes', Radio],
  ['Sync', Cloud],
  ['Git output', ScrollText],
] as const;
export type GitSection = (typeof sections)[number][0];

export function GitChoice({
  label,
  options,
  select,
}: {
  label: string;
  options: string[];
  select: (value: string) => void;
}) {
  return (
    <Menu>
      <MenuTrigger render={<Button variant="outline" size="sm" className="max-w-52" />}>
        <span className="truncate">{label}</span>
        <ChevronDown className="size-3" />
      </MenuTrigger>
      <MenuPopup align="start">
        {options.map((item) => (
          <MenuItem key={item} onClick={() => select(item)}>
            {item}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function GitManageDialog({
  initial,
  status,
  request,
  onOpen,
  onClose,
  log,
  paths,
  commit,
}: {
  initial: GitSection;
  status: GitStatus;
  request: GitRequest;
  onOpen: OpenGitTab;
  onClose: () => void;
  log: GitRecord[];
  paths: string[];
  commit?: string;
}) {
  const { t } = useI18n();
  const [section, setSection] = useState(initial);
  const [refs, setRefs] = useState<GitRefs | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [edit, setEdit] = useState('');
  const [remote, setRemote] = useState('');
  const [base, setBase] = useState(commit);
  const { ask, busy, feedback } = useGitAction(request, status, () => {
    clear();
    setVersion((v) => v + 1);
  });
  const clear = () => {
    setName('');
    setUrl('');
    setEdit('');
    setBase(commit);
  };
  useEffect(() => {
    void version;
    let alive = true;
    setError('');
    void window.electronAPI.git
      .refs(request)
      .then((r) => {
        if (!alive) return;
        if (r.ok) setRefs(r);
        else setError(r.error);
      })
      .catch(() => {
        if (alive) setError('Could not read Git status.');
      });
    return () => {
      alive = false;
    };
  }, [request, version]);
  const upstream = status.upstream;
  const current = status.branch;
  const hash = base ?? status.head;
  const target = refs?.remotes.find((r) => r.name === remote)?.name ?? refs?.remotes[0]?.name ?? '';
  const tracking = refs?.remoteBranches.find((b) => b.name === upstream);
  const open = (hash: string, base?: string) => {
    onClose();
    onOpen({ kind: 'history', hash, base });
  };
  const remotePicker = !!refs?.remotes.length && (
    <GitChoice label={target} options={refs.remotes.map((r) => r.name)} select={setRemote} />
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {status.repository ?? 'Git'} · {current ?? t('Detached HEAD')}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel className="space-y-3">
          <div className="flex flex-wrap gap-1">
            {sections.map(([key, Icon]) => (
              <Button
                key={key}
                size="xs"
                variant={section === key ? 'secondary' : 'ghost'}
                aria-pressed={section === key}
                onClick={() => {
                  clear();
                  setSection(key);
                }}
              >
                <Icon className="size-3.5" />
                {t(key)}
              </Button>
            ))}
          </div>
          {feedback}
          {section === 'Git output' ? (
            <div className="space-y-2 font-mono text-xs">
              {!log.length && t('No Git operations yet')}
              {log.map((row) => (
                <p
                  key={row.time}
                  className={
                    row.error
                      ? 'text-destructive'
                      : row.warning
                        ? 'text-warning'
                        : 'text-muted-foreground'
                  }
                >
                  {new Date(row.time).toLocaleTimeString()} · {t(row.label)} ·{' '}
                  {row.error ? t(row.error) : row.warning ? t(row.warning) : t('Done')}
                </p>
              ))}
            </div>
          ) : error ? (
            <p role="alert">{t(error)}</p>
          ) : !refs ? (
            <p>{t('Loading...')}</p>
          ) : (
            <fieldset disabled={busy} className="min-w-0 space-y-2 text-[calc(13rem/14)]">
              {section === 'Stashes' && (
                <>
                  <div className="flex items-center gap-2">
                    <Input
                      placeholder={t('Stash message')}
                      aria-label={t('Stash message')}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={!paths.length}
                      onClick={() =>
                        ask(
                          { kind: 'stash', message: name || 'WIP', paths },
                          'Stash selected',
                          paths.join(', ')
                        )
                      }
                    >
                      {t('Stash selected')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        ask(
                          { kind: 'stash', message: name || 'WIP' },
                          'Stash all',
                          t('Include untracked files and clear the working tree.')
                        )
                      }
                    >
                      {t('Stash all')}
                    </Button>
                  </div>
                  {!refs.stashes.length && <p>{t('No stashes')}</p>}
                  {refs.stashes.map((entry) => (
                    <div key={entry.hash} className="flex items-center gap-1">
                      <button
                        type="button"
                        className="flex-1 truncate text-left hover:underline"
                        onClick={() => open(entry.hash)}
                      >
                        {entry.name}
                      </button>
                      {(
                        [
                          ['apply', 'Apply'],
                          ['pop', 'Pop stash'],
                          ['drop', 'Delete stash'],
                        ] as const
                      ).map(([kind, label]) => (
                        <Button
                          key={kind}
                          variant="ghost"
                          size="xs"
                          onClick={() =>
                            ask(
                              { kind, hash: entry.hash },
                              label,
                              `${entry.name} · ${entry.hash.slice(0, 8)}`,
                              kind !== 'apply'
                            )
                          }
                        >
                          {t(label)}
                        </Button>
                      ))}
                    </div>
                  ))}
                </>
              )}
              {(section === 'Branches' || section === 'Tags') && (
                <>
                  <div className="flex items-center gap-2">
                    <Input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t(section === 'Tags' ? 'Tag name' : 'Branch name')}
                      aria-label={t('Name')}
                    />
                    {section === 'Tags' && remotePicker}
                    <Button
                      size="sm"
                      disabled={!hash || !name.trim()}
                      onClick={() => {
                        if (hash)
                          ask(
                            edit
                              ? { kind: 'rename', name: edit, next: name }
                              : { kind: section === 'Tags' ? 'tag' : 'branch', name, hash },
                            edit ? 'Rename' : section === 'Tags' ? 'Create tag' : 'Create branch',
                            `${edit || hash.slice(0, 8)} → ${name}`
                          );
                      }}
                    >
                      {t(edit ? 'Rename' : section === 'Tags' ? 'Create tag' : 'Create branch')}
                    </Button>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    {edit || `${t('Base commit')}: ${hash?.slice(0, 10) ?? '—'}`}
                    {(base || edit) && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          clear();
                          setBase(undefined);
                        }}
                      >
                        {t('Clear')}
                      </Button>
                    )}
                  </div>
                  {(section === 'Tags' ? [refs.tags] : [refs.branches, refs.remoteBranches]).map(
                    (group) =>
                      group.map((ref) => {
                        const { name, hash } = ref;
                        const local = group === refs.branches;
                        const tag = group === refs.tags;
                        return (
                          <div
                            key={`${local}:${name}`}
                            className="flex flex-wrap items-center gap-1 border-b py-1 last:border-0"
                          >
                            <button
                              type="button"
                              className="min-w-24 flex-1 truncate text-left hover:underline"
                              title={hash}
                              onClick={() => open(hash)}
                            >
                              {local && current === name ? '✓ ' : ''}
                              {name}
                            </button>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => {
                                setBase(hash);
                                setEdit('');
                              }}
                            >
                              {t('Use as base')}
                            </Button>
                            {status.head && status.head !== hash && (
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => open(status.head ?? hash, hash)}
                              >
                                {t('Compare')}
                              </Button>
                            )}
                            {!tag &&
                              (!local || name !== current) &&
                              (['merge', 'rebase'] as const).map((kind) => (
                                <Button
                                  key={kind}
                                  size="xs"
                                  variant="ghost"
                                  onClick={() =>
                                    ask(
                                      { kind, hash },
                                      kind === 'merge' ? 'Merge' : 'Rebase',
                                      kind === 'merge'
                                        ? t('Merge {{source}} into {{target}}.', {
                                            source: name,
                                            target: current ?? 'HEAD',
                                          })
                                        : t(
                                            'Replay {{source}} onto {{target}}. This rewrites history.',
                                            { source: current ?? 'HEAD', target: name }
                                          ),
                                      kind === 'rebase'
                                    )
                                  }
                                >
                                  {t(kind === 'merge' ? 'Merge' : 'Rebase')}
                                </Button>
                              ))}
                            {local && name !== current && (
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => {
                                  setEdit(name);
                                  setName(name);
                                }}
                              >
                                {t('Rename')}
                              </Button>
                            )}
                            {tag && target && (
                              <>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() =>
                                    ask(
                                      { kind: 'pushTag', name, remote: target },
                                      'Push tag',
                                      `${name} → ${target}`
                                    )
                                  }
                                >
                                  {t('Push tag')}
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onClick={() =>
                                    ask(
                                      { kind: 'deleteRemoteTag', name, remote: target },
                                      'Delete remote tag',
                                      `${target} / ${name}`,
                                      true
                                    )
                                  }
                                >
                                  {t('Delete remote tag')}
                                </Button>
                              </>
                            )}
                            {(tag || (local && current !== name)) && (
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() =>
                                  ask(
                                    { kind: tag ? 'deleteTag' : 'deleteBranch', name },
                                    tag ? 'Delete local tag' : 'Delete local branch',
                                    name,
                                    true
                                  )
                                }
                              >
                                {t('Delete')}
                              </Button>
                            )}
                          </div>
                        );
                      })
                  )}
                </>
              )}
              {section === 'Remotes' && (
                <>
                  <div className="flex items-center gap-2">
                    <Input
                      className="max-w-32"
                      placeholder="origin"
                      aria-label={t('Name')}
                      disabled={!!edit}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                    <Input
                      placeholder="https://example.com/repo.git"
                      aria-label={t('Remote URL')}
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={!name || !url}
                      onClick={() =>
                        ask(
                          { kind: edit ? 'editRemote' : 'addRemote', name, url },
                          edit ? 'Edit remote' : 'Add remote',
                          `${name} → ${url}`
                        )
                      }
                    >
                      {t(edit ? 'Save' : 'Add remote')}
                    </Button>
                  </div>
                  {refs.remotes.map((r) => (
                    <div key={r.name} className="flex items-center gap-2">
                      <span className="flex-1 truncate">
                        {r.name} · {r.url}
                      </span>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          setEdit(r.name);
                          setName(r.name);
                          setUrl(r.url);
                        }}
                      >
                        {t('Edit')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          ask({ kind: 'removeRemote', name: r.name }, 'Remove remote', r.name, true)
                        }
                      >
                        {t('Remove')}
                      </Button>
                    </div>
                  ))}
                </>
              )}
              {section === 'Sync' && (
                <>
                  <p>
                    {current} {upstream && `↔ ${upstream} · ↑${status.ahead} ↓${status.behind}`}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {upstream ? (
                      <>
                        {(
                          [
                            ['push', 'Push'],
                            ['pullMerge', 'Pull and merge'],
                            ['pullRebase', 'Pull and rebase'],
                            ['sync', 'Sync'],
                          ] as const
                        ).map(([kind, label]) => (
                          <Button
                            key={kind}
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              ask(
                                { kind, upstream },
                                label,
                                `${current} ↔ ${upstream} · ↑${status.ahead} ↓${status.behind}`
                              )
                            }
                          >
                            {t(label)}
                          </Button>
                        ))}
                        {tracking && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              ask(
                                { kind: 'lease', upstream, hash: tracking.hash },
                                'Force push with lease',
                                t(
                                  'Replace {{target}} at {{hash}} with local history. Remote commits may be lost.',
                                  { target: upstream, hash: tracking.hash.slice(0, 10) }
                                ),
                                true
                              )
                            }
                          >
                            {t('Force push with lease')}
                          </Button>
                        )}
                      </>
                    ) : current && target ? (
                      <>
                        {remotePicker}
                        <Button
                          size="sm"
                          onClick={() =>
                            ask(
                              { kind: 'publish', remote: target, name: current },
                              'Publish branch',
                              `${current} → ${target}/${current}`
                            )
                          }
                        >
                          {t('Publish branch')}
                        </Button>
                      </>
                    ) : (
                      <p>{t('No upstream branch configured.')}</p>
                    )}
                  </div>
                </>
              )}
            </fieldset>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button size="sm" variant="outline" disabled={busy} onClick={onClose}>
            {t('Close')}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
