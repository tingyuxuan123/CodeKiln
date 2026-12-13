import type { GitFile, GitLineCounts } from '@shared/types/git';
import type { ReactNode } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { FileTypeIcon } from './fileIcons';

const STATUS = {
  added: { label: 'A', color: 'text-success' },
  modified: { label: 'M', color: 'text-info' },
  deleted: { label: 'D', color: 'text-destructive' },
  untracked: { label: '?', color: 'text-success' },
  conflicted: { label: '!', color: 'text-warning' },
} as const;

export function GitLineDelta({
  counts,
  className,
}: {
  counts?: GitLineCounts;
  className?: string;
}) {
  const { t } = useI18n();
  if (!counts || (!counts.added && !counts.deleted)) return null;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 gap-1 font-mono text-[calc(11.5rem/14)] tabular-nums',
        className
      )}
      title={t('Counted text changes: +{{added}} −{{deleted}}', { ...counts })}
    >
      {counts.added > 0 && <span className="text-success">+{counts.added}</span>}
      {counts.deleted > 0 && <span className="text-destructive">−{counts.deleted}</span>}
    </span>
  );
}

export function GitFileRow({
  file,
  selected,
  onSelect,
  actions,
  showDirectory = true,
  checked,
  checkLabel,
  onCheckedChange,
}: {
  file: GitFile;
  selected: boolean;
  onSelect: () => void;
  actions?: ReactNode;
  showDirectory?: boolean;
  checked?: boolean;
  checkLabel?: string;
  onCheckedChange?: (checked: boolean) => void;
}) {
  const { t } = useI18n();
  const separator = file.path.lastIndexOf('/');
  const name = file.path.slice(separator + 1);
  const directory = file.path.slice(0, Math.max(0, separator));
  const status = STATUS[file.status];

  return (
    <div
      data-git-file={file.path}
      className={cn(
        'group flex min-w-0 items-center rounded-[6px] pr-2 transition-colors',
        selected ? 'bg-selection text-selection-foreground' : 'hover:bg-accent/55'
      )}
    >
      {onCheckedChange && (
        <div className="shrink-0 pl-2 pr-0.5">
          <Checkbox
            checked={checked ?? false}
            aria-label={checkLabel}
            onCheckedChange={(next) => onCheckedChange(next)}
          />
        </div>
      )}
      <button
        type="button"
        className="flex min-h-[28px] min-w-0 flex-1 items-center gap-2 rounded-[6px] px-1.5 py-[4px] text-left text-[calc(13rem/14)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        title={file.path}
        aria-pressed={selected}
        onClick={onSelect}
      >
        {/* 类型图标用 Material Icon Theme 自带的配色；状态由后面的字母与颜色表达。 */}
        <FileTypeIcon name={file.path} className="size-3.5 shrink-0" />
        <span
          className={cn(
            'truncate font-medium text-foreground/95',
            showDirectory && directory ? 'max-w-[68%] shrink-0' : 'min-w-0 flex-1'
          )}
        >
          {name}
        </span>
        {showDirectory && directory && (
          <span className="min-w-0 flex-1 truncate text-[calc(11.5rem/14)] text-muted-foreground/75">
            {directory}
          </span>
        )}
        {/* `sr-only` 绝对定位；锚在徽标内，避免越过列表撑高 Dock 的滚动区。 */}
        <span
          className={cn(
            'relative w-[14px] shrink-0 text-center font-mono text-[calc(11.5rem/14)] font-semibold',
            status.color
          )}
          title={t(file.status === 'untracked' ? 'New file (not tracked by Git)' : file.status)}
        >
          <span aria-hidden="true">{status.label}</span>
          <span className="sr-only">{t(file.status)}</span>
        </span>
      </button>
      <div className="grid shrink-0 items-center justify-items-end">
        <GitLineDelta
          counts={file.lineCounts}
          className={cn(
            'col-start-1 row-start-1',
            actions &&
              'group-focus-within:opacity-0 group-hover:opacity-0 [@media(hover:none)]:opacity-0'
          )}
        />
        {actions && (
          <div className="col-start-1 row-start-1 flex items-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}
