import type { WorkspaceBranchesResult } from '@shared/types/worktree';
import { ChevronDown, GitBranch } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { WorkspaceBranchList } from '@/components/chat/WorkspaceBranchList';
import { workspaceBranchFeedback } from '@/components/chat/workspaceBranchFeedback';
import { Popover, PopoverPopup, PopoverTrigger } from '@/components/ui/popover';
import { useI18n } from '@/i18n';

export function GitBranchPicker({
  conversationId,
  label,
  disabled,
  onSwitch,
  onManage,
}: {
  conversationId: string;
  label: string;
  disabled: boolean;
  onSwitch: (branch: string) => void;
  onManage?: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<WorkspaceBranchesResult | null>(null);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Reopen/retry with a fresh authoritative snapshot; never poll from the branch picker.
    void revision;
    if (disabled) {
      setOpen(false);
      return;
    }
    if (!open) return;
    let active = true;
    void (async () => {
      try {
        const result = await window.electronAPI.worktree.branches(conversationId);
        if (active) setRead(result);
      } catch {
        if (active) setRead({ ok: false, code: 'git-error', error: '' });
      }
    })();
    return () => {
      active = false;
    };
  }, [open, disabled, conversationId, revision]);

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(next) => {
        if (next) {
          setRead(null);
          setQuery('');
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        aria-label={t('Switch branch')}
        title={label}
        className="flex h-[26px] min-w-0 items-center gap-1.5 rounded-[6px] border border-line/80 bg-muted/40 px-2 text-left text-[calc(12.5rem/14)] font-medium text-foreground/90 outline-none transition-colors hover:enabled:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{label}</span>
        {!disabled && <ChevronDown className="size-3 shrink-0 text-muted-foreground" />}
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        className="w-72 max-w-(--available-width) [&_[data-slot=popover-viewport]]:p-1"
        initialFocus={search}
      >
        <WorkspaceBranchList
          data={read?.ok ? read.value : null}
          loading={!read}
          error={read && !read.ok ? workspaceBranchFeedback(read.code, t) : null}
          disabled={disabled}
          query={query}
          searchRef={search}
          allowOpenWorktree={false}
          onQueryChange={setQuery}
          onCreate={
            onManage
              ? () => {
                  setOpen(false);
                  onManage();
                }
              : undefined
          }
          onSelect={(branch) => {
            if (!read?.ok || read.value.blockedReason || branch.occupied || disabled) return;
            setOpen(false);
            onSwitch(branch.name);
          }}
          onRetry={() => {
            setRead(null);
            setRevision((previous) => previous + 1);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}
