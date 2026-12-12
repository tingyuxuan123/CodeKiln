import type { GitWorktreeInfo } from '@shared/types/git';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

export function GitWorktreeSection({
  worktrees,
  picker,
}: {
  worktrees: GitWorktreeInfo[];
  picker?: ReactNode;
}) {
  const { t } = useI18n();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="max-h-[30%] shrink-0 overflow-auto border-t px-1 pb-1 pt-0.5">
      <div className="flex items-center">
        <button
          type="button"
          aria-label={t('Git worktrees')}
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((open) => !open)}
          className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[calc(13rem/14)] font-medium text-muted-foreground outline-none hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDown className={cn('size-3.5 shrink-0', !expanded && '-rotate-90')} />
          {t('Git worktrees')}
          <span className="ml-auto font-normal tabular-nums">{worktrees.length}</span>
        </button>
        {picker}
      </div>
      {expanded && (
        <ul id={id} aria-label={t('Git worktrees')}>
          {worktrees.map((worktree) => {
            const branch = worktree.branch ?? worktree.head?.slice(0, 7) ?? t('Detached HEAD');
            return (
              <li
                key={worktree.path}
                aria-current={worktree.current || undefined}
                className="flex min-w-0 items-center gap-2 px-2 py-1 text-[calc(12rem/14)]"
              >
                <span className="ml-6 min-w-0 flex-1" title={`${worktree.path}\n${branch}`}>
                  <span
                    className={cn(
                      'block truncate text-[calc(13rem/14)]',
                      worktree.current && 'font-medium',
                      worktree.missing && 'text-muted-foreground'
                    )}
                  >
                    {worktree.primary ? t('Main worktree') : worktree.name}
                    {worktree.current && (
                      <span className="ml-2 text-xs text-muted-foreground">{t('Current')}</span>
                    )}
                  </span>
                </span>
                {worktree.current ? (
                  <span className="max-w-[40%] truncate text-muted-foreground">{branch}</span>
                ) : worktree.missing ? (
                  <span className="shrink-0 text-muted-foreground">
                    {t('Directory no longer exists')}
                  </span>
                ) : worktree.merged ? (
                  <span
                    className="shrink-0 text-success"
                    title={t(
                      'Commits are included in the current branch. Local changes are not checked.'
                    )}
                  >
                    {t('Commits merged')}
                  </span>
                ) : (
                  <span className="max-w-[40%] truncate text-muted-foreground">{branch}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
