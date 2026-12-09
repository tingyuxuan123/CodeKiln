import { isExternalFileOpenBlocked } from '@shared/fileOpening';
import type { OpenInApp } from '@shared/types';
import { ChevronDown, Code2, Copy, Ellipsis, FolderOpen, Globe } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from '@/components/ui/menu';
import { useI18n } from '@/i18n';
import { revealLabel } from './fileTreeMenu';

const PREFERRED_BROWSER_KEY = 'enso:files:preferred-browser';

function readPreferredBrowser(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(PREFERRED_BROWSER_KEY) : null;
  } catch {
    return null;
  }
}

function writePreferredBrowser(appId: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (appId) localStorage.setItem(PREFERRED_BROWSER_KEY, appId);
    else localStorage.removeItem(PREFERRED_BROWSER_KEY);
  } catch {
    // ignore storage failures in restricted environments
  }
}

export interface FileExternalOpenButtonProps {
  conversationId: string;
  projectId: string;
  rel: string;
  variant: 'split' | 'menu';
  onReveal?: () => void;
  onCopyPath?: () => void;
  onCopyRel?: () => void;
  onError?: (error?: string) => void;
}

export function FileExternalOpenButton({
  conversationId,
  projectId,
  rel,
  variant,
  onReveal,
  onCopyPath,
  onCopyRel,
  onError,
}: FileExternalOpenButtonProps) {
  const { t } = useI18n();
  const [apps, setApps] = useState<OpenInApp[]>([]);
  const [preferredBrowserId, setPreferredBrowserId] = useState<string | null>(() =>
    readPreferredBrowser()
  );

  const loadApps = useCallback(() => {
    const loader = window.electronAPI?.projects?.openInApps;
    if (!loader) return;
    loader()
      .then(setApps)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (variant === 'split') loadApps();
  }, [loadApps, variant]);

  const canOpenExternal = !isExternalFileOpenBlocked(rel);
  const browsers = apps.filter((app) => app.kind === 'browser');
  const editors = apps.filter((app) => app.kind === 'editor');
  const preferredBrowser = preferredBrowserId
    ? (browsers.find((app) => app.id === preferredBrowserId) ?? null)
    : null;

  const openExternal = async (appId?: string) => {
    const fn = window.electronAPI?.workspaceFiles?.openExternal;
    if (!fn) {
      onError?.('unavailable');
      return;
    }
    try {
      const result = await fn({
        conversationId,
        projectId,
        rel,
        ...(appId ? { appId } : {}),
      });
      if (!result.ok) onError?.(result.error);
    } catch {
      onError?.('unavailable');
    }
  };

  const hasPathActions = Boolean(onReveal || onCopyRel || onCopyPath);
  const showOpenItems = canOpenExternal;
  const showBrowsers = variant === 'split' && showOpenItems && browsers.length > 0;
  const showEditors = showOpenItems && editors.length > 0;

  const menuPopup = (
    <MenuPopup align="end" sideOffset={4} className="min-w-48">
      {showOpenItems && (
        <MenuItem
          onClick={() => {
            if (variant === 'split') {
              setPreferredBrowserId(null);
              writePreferredBrowser(null);
            }
            void openExternal();
          }}
        >
          <Globe />
          {t('Open with Default App')}
        </MenuItem>
      )}
      {showBrowsers && (
        <>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>{t('Browsers')}</MenuGroupLabel>
            {browsers.map((app) => (
              <MenuItem
                key={app.id}
                onClick={() => {
                  setPreferredBrowserId(app.id);
                  writePreferredBrowser(app.id);
                  void openExternal(app.id);
                }}
              >
                {app.icon ? (
                  <img src={app.icon} alt="" className="-mx-0.5 size-4 shrink-0" />
                ) : (
                  <Globe />
                )}
                {app.name}
              </MenuItem>
            ))}
          </MenuGroup>
        </>
      )}
      {showEditors && (
        <>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>{t('Editors')}</MenuGroupLabel>
            {editors.map((app) => (
              <MenuItem key={app.id} onClick={() => void openExternal(app.id)}>
                {app.icon ? (
                  <img src={app.icon} alt="" className="-mx-0.5 size-4 shrink-0" />
                ) : (
                  <Code2 />
                )}
                {app.name}
              </MenuItem>
            ))}
          </MenuGroup>
        </>
      )}
      {hasPathActions && (
        <>
          {showOpenItems && <MenuSeparator />}
          {onReveal && (
            <MenuItem onClick={onReveal}>
              <FolderOpen />
              {t(revealLabel())}
            </MenuItem>
          )}
          {onCopyRel && (
            <MenuItem onClick={onCopyRel}>
              <Copy />
              {t('Copy Relative Path')}
            </MenuItem>
          )}
          {onCopyPath && (
            <MenuItem onClick={onCopyPath}>
              <Copy />
              {t('Copy Path')}
            </MenuItem>
          )}
        </>
      )}
    </MenuPopup>
  );

  if (variant === 'menu') {
    return (
      <Menu onOpenChange={(next) => next && loadApps()}>
        <MenuTrigger
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 data-popup-open:bg-accent data-popup-open:text-foreground"
          aria-label={t('More actions')}
          title={t('More actions')}
          onPointerEnter={loadApps}
        >
          <Ellipsis className="size-3.5" />
        </MenuTrigger>
        {menuPopup}
      </Menu>
    );
  }

  return (
    <Menu onOpenChange={(next) => next && loadApps()}>
      <div
        className="inline-flex h-6 shrink-0 items-stretch overflow-hidden rounded-[6px] border border-border/70 bg-background text-[calc(11rem/14)]"
        onPointerEnter={loadApps}
      >
        <button
          type="button"
          disabled={!canOpenExternal}
          className="inline-flex cursor-pointer items-center gap-1.5 px-2 font-medium text-foreground transition-colors hover:bg-accent/60 disabled:pointer-events-none disabled:opacity-50"
          aria-label={t('Open in External Browser')}
          title={
            preferredBrowser
              ? `${t('Open in External Browser')} (${preferredBrowser.name})`
              : t('Open in External Browser')
          }
          onClick={() => void openExternal(preferredBrowser?.id)}
        >
          {preferredBrowser?.icon ? (
            <img src={preferredBrowser.icon} alt="" className="size-3.5 shrink-0" />
          ) : (
            <Globe className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span>{t('Open')}</span>
        </button>
        <span className="w-px self-stretch bg-border/70" aria-hidden />
        <MenuTrigger
          className="inline-flex cursor-pointer items-center justify-center px-1 text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 data-popup-open:bg-accent data-popup-open:text-foreground"
          aria-label={t('More actions')}
          title={t('More actions')}
        >
          <ChevronDown className="size-3.5" />
        </MenuTrigger>
      </div>
      {menuPopup}
    </Menu>
  );
}
