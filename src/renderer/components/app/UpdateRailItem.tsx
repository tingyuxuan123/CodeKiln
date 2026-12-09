import type { UpdateStatus } from '@shared/types/updater';
import { X } from 'lucide-react';
import { useState } from 'react';
import { Popover, PopoverPopup, PopoverTrigger } from '@/components/ui/popover';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings';
import {
  UpdateAvailableIcon,
  UpdateDownloadingIcon,
  UpdateErrorIcon,
  UpdateReadyIcon,
} from './NavIcons';
import { ReleaseNotesDialog } from './ReleaseNotesDialog';
import { useUpdateStatus } from './UpdateBannerState';

const RAIL_BUTTON =
  'relative flex size-[36px] cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * 主窗口的更新入口：使用与标题栏/图标轨体量一致的定制圆形更新微标，下载中在圆环上推进进度。
 * 点开是同一套动作——更新日志、手动下载、重启以更新、关闭——日志仅来自当前订阅；
 * 关闭自动更新后仍可手动下载。状态见 `useUpdateStatus`。
 */
export function UpdateRailItem({ placement = 'rail' }: { placement?: 'rail' | 'title-bar' }) {
  const { t } = useI18n();
  const autoUpdate = useSettingsStore((state) => state.autoUpdate);
  const { status, notes, download, downloadPending, canShowNotes, showNotes, closeNotes } =
    useUpdateStatus();
  const [dismissed, setDismissed] = useState<UpdateStatus | null>(null);

  if (!status || status === dismissed) return null;
  if (
    status.status !== 'available' &&
    status.status !== 'downloaded' &&
    status.status !== 'downloading' &&
    status.status !== 'error'
  )
    return null;

  const version = status.info?.version;
  const isAvailable = status.status === 'available';
  const isDownloaded = status.status === 'downloaded';
  const isDownloading = status.status === 'downloading';
  const isError = status.status === 'error';
  const percent = Math.round(status.progress?.percent ?? 0);
  const label = isError
    ? `${t('Update failed')}${status.error ? `: ${status.error}` : ''}`
    : isDownloaded
      ? t('New version {{version}} is ready — restart to update.', { version: version ?? '' })
      : isAvailable
        ? t('New version {{version}} found', { version: version ?? '' })
        : t('Downloading update… {{percent}}%', { percent });

  const showDownloadAction = isAvailable && !autoUpdate;
  const hasActions = canShowNotes || showDownloadAction || isDownloaded;
  const triggerIconSize = placement === 'title-bar' ? 'size-4' : 'size-[19px]';

  return (
    <>
      <Popover>
        <PopoverTrigger
          data-slot="update-rail"
          aria-label={label}
          title={label}
          className={cn(
            RAIL_BUTTON,
            placement === 'title-bar' && 'size-[calc(28rem/14)]',
            isError ? 'text-destructive' : 'text-brand'
          )}
        >
          {isError ? (
            <UpdateErrorIcon className={triggerIconSize} />
          ) : isDownloaded ? (
            <UpdateReadyIcon className={triggerIconSize} />
          ) : isDownloading ? (
            <UpdateDownloadingIcon
              percent={percent}
              slot="update-progress"
              className={triggerIconSize}
            />
          ) : (
            <UpdateAvailableIcon className={triggerIconSize} />
          )}
        </PopoverTrigger>
        <PopoverPopup
          side={placement === 'title-bar' ? 'bottom' : 'right'}
          align="end"
          className="w-[300px] shadow-float [&_[data-slot=popover-viewport]]:p-3"
        >
          <div className="flex items-start gap-2.5 text-[calc(12rem/14)]">
            {isError ? (
              <UpdateErrorIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
            ) : isDownloaded ? (
              <UpdateReadyIcon className="mt-0.5 size-4 shrink-0 text-brand" />
            ) : isDownloading ? (
              <UpdateDownloadingIcon
                percent={percent}
                className="mt-0.5 size-4 shrink-0 text-brand"
              />
            ) : (
              <UpdateAvailableIcon className="mt-0.5 size-4 shrink-0 text-brand" />
            )}
            <span className="min-w-0 flex-1 break-words text-popover-foreground leading-snug">
              {label}
            </span>
            <button
              type="button"
              onClick={() => {
                closeNotes();
                setDismissed(status);
              }}
              title={t('Close')}
              aria-label={t('Close')}
              className="-mt-0.5 -mr-1 shrink-0 rounded-[5px] p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
          {hasActions && (
            <div data-slot="update-actions" className="mt-3 flex items-center justify-end gap-1.5">
              {canShowNotes && (
                <button
                  type="button"
                  onClick={showNotes}
                  className="shrink-0 rounded-[5px] border border-border/80 bg-transparent px-2.5 py-1 font-medium text-[calc(12rem/14)] text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
                >
                  {t('Release notes')}
                </button>
              )}
              {showDownloadAction && (
                <button
                  type="button"
                  disabled={downloadPending}
                  onClick={() => void download()}
                  className="shrink-0 rounded-[5px] bg-primary px-2.5 py-1 font-medium text-[calc(12rem/14)] text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {t('Download')}
                </button>
              )}
              {isDownloaded && (
                <button
                  type="button"
                  onClick={() => void window.electronAPI.updater.quitAndInstall()}
                  className="shrink-0 rounded-[5px] bg-primary px-2.5 py-1 font-medium text-[calc(12rem/14)] text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  {t('Restart to update')}
                </button>
              )}
            </div>
          )}
        </PopoverPopup>
      </Popover>
      <ReleaseNotesDialog info={isError ? null : notes} onClose={closeNotes} />
    </>
  );
}
