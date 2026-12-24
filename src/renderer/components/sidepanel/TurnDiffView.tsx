import type { IDockviewPanelProps } from 'dockview-react';
import { FileCode2, PanelLeft } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTurnDiffFiles } from '@/components/chat/useTurnDiffFiles';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { openSidePanelFile, type TurnDiffPanelParams } from '@/lib/sidePanelDock';
import { cn } from '@/lib/utils';
import { FileTypeIcon } from './fileIcons';
import { GitDiffPreview } from './GitDiffPreview';

export function TurnDiffPanel({
  params,
}: Pick<IDockviewPanelProps<TurnDiffPanelParams>, 'params'>) {
  return <TurnDiffView key={params.requestId} {...params} />;
}

function TurnDiffView({ conversationId, files, selectedPath }: TurnDiffPanelParams) {
  const { t } = useI18n();
  const [path, setPath] = useState(selectedPath);
  const [showFiles, setShowFiles] = useState(true);
  const [unified, setUnified] = useState(false);
  const selection = useMemo(
    () => (path ? files.filter((file) => file.path === path) : files),
    [files, path]
  );
  const { files: loaded, loading } = useTurnDiffFiles(conversationId, selection, 'review');
  const selected = path ? loaded[0] : undefined;
  const results = useMemo(
    () =>
      loaded.flatMap((file) =>
        file.snapshot && file.snapshot.oldText !== file.snapshot.newText
          ? [
              {
                ok: true as const,
                path: file.path,
                ...file.snapshot,
                rewrite:
                  file.largeRewrite && file.firstChangedLine
                    ? {
                        firstChangedLine: file.firstChangedLine,
                        added: file.added,
                        removed: file.removed,
                      }
                    : undefined,
              },
            ]
          : []
      ),
    [loaded]
  );
  const missing = loaded.some((file) => !file.snapshot);
  const title = path ?? t('Turn Diff · {{count}} files', { count: files.length });
  return (
    <div className="@container/turn flex h-full min-w-0 flex-col text-[calc(12rem/14)]">
      <div className="flex min-w-0 items-center gap-1 border-b p-1.5">
        <Button
          size="icon-xs"
          variant={showFiles ? 'secondary' : 'ghost'}
          aria-label={t('Changed files')}
          aria-expanded={showFiles}
          onClick={() => setShowFiles(!showFiles)}
        >
          <PanelLeft />
        </Button>
        <span className="min-w-0 flex-1 truncate px-1 font-medium" title={title}>
          {title}
        </span>
        {selected && (
          <Button
            size="icon-xs"
            variant="ghost"
            title={t('Open in Files')}
            aria-label={t('Open in Files')}
            disabled={loading && (selected.partialTurn || (selected.refs?.length ?? 0) > 1)}
            onClick={() =>
              openSidePanelFile(conversationId, selected.path, selected.firstChangedLine)
            }
          >
            <FileCode2 />
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => setUnified(!unified)}>
          {t(unified ? 'Split diff' : 'Unified diff')}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col @min-[720px]/turn:flex-row">
        {showFiles && (
          <nav
            aria-label={t('Changed files')}
            className="max-h-[32%] shrink-0 overflow-auto border-b p-1 @min-[720px]/turn:max-h-none @min-[720px]/turn:w-[28%] @min-[720px]/turn:border-r @min-[720px]/turn:border-b-0"
          >
            <Button
              size="xs"
              variant={!path ? 'secondary' : 'ghost'}
              aria-pressed={!path}
              onClick={() => setPath(null)}
            >
              {t('All files')}
            </Button>
            {files.map((file) => (
              <button
                key={file.path}
                type="button"
                title={file.path}
                aria-label={file.path}
                aria-pressed={path === file.path}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  path === file.path && 'bg-selection text-selection-foreground'
                )}
                onClick={() => setPath(file.path)}
              >
                <FileTypeIcon name={file.path} className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate" dir="rtl">
                  <bdi>{file.path}</bdi>
                </span>
                <span className="shrink-0 space-x-1 tabular-nums">
                  {file.added > 0 && <span className="text-success">+{file.added}</span>}
                  {file.removed > 0 && <span className="text-destructive">-{file.removed}</span>}
                </span>
              </button>
            ))}
          </nav>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!loading && results.some((file) => file.rewrite) && (
            <p className="px-3 py-2 text-muted-foreground">
              {t('Large rewrites are shown as a single replacement.')}
            </p>
          )}
          {!loading && missing && results.length > 0 && (
            <p role="status" className="px-3 py-2 text-muted-foreground">
              {t('Some file snapshots are unavailable.')}
            </p>
          )}
          {loading || !results.length ? (
            <p role="status" className="m-auto px-4 py-8 text-center text-muted-foreground">
              {loading
                ? t('Loading...')
                : missing
                  ? t('The file snapshot for this turn is unavailable.')
                  : t('No text changes to display.')}
            </p>
          ) : (
            <GitDiffPreview
              key={path ?? ''}
              result={results[0]}
              results={results}
              loading={false}
              unified={unified}
            />
          )}
        </div>
      </div>
    </div>
  );
}
