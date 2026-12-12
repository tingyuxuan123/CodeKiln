import { computerPermissionGuideKind } from '@shared/computer/permissionGuide';
import type { ComputerCapabilities, ComputerPermissionState } from '@shared/computer/types';
import { ArrowUpRight, CircleCheck, CircleHelp, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n';
import { useSettingsStore } from '@/stores/settings';
import { ComputerAllowedApps } from './ComputerAllowedApps';
import { SettingsPageHeader, SettingsRow, SettingsSection } from './SettingsLayout';

function PermissionStatus({ state }: { state: ComputerPermissionState }) {
  const { t } = useI18n();
  const granted = state === 'granted';
  const Icon = granted ? CircleCheck : state === 'denied' ? TriangleAlert : CircleHelp;
  return (
    <span className="inline-flex items-center gap-1.5 text-[calc(12rem/14)]">
      <Icon
        aria-hidden
        className={
          granted
            ? 'size-4 text-success'
            : state === 'denied'
              ? 'size-4 text-warning'
              : 'size-4 text-muted-foreground'
        }
      />
      {t(
        granted
          ? 'Permission granted'
          : state === 'denied'
            ? 'Not granted'
            : state === 'unsupported'
              ? 'Unavailable'
              : 'Status unknown'
      )}
    </span>
  );
}

export function ComputerSettings() {
  const { t } = useI18n();
  const enabled = useSettingsStore((s) => !s.disabledBuiltinTools.includes('computer'));
  const toggle = useSettingsStore((s) => s.toggleBuiltinTool);
  const [guideOpen, setGuideOpen] = useState(false);
  const [capabilities, setCapabilities] = useState<ComputerCapabilities | null>(null);
  const [failed, setFailed] = useState(false);
  const retry = useRef<(() => void) | null>(null);
  const [openError, setOpenError] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setCapabilities(null);
      setGuideOpen(false);
      setFailed(false);
      setOpenError(false);
      return;
    }
    let disposed = false;
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const result = await window.electronAPI.computer.capabilities();
        if (!disposed) {
          setCapabilities(result.ok ? result.capabilities : null);
          setFailed(!result.ok);
        }
      } catch {
        if (!disposed) {
          setCapabilities(null);
          setFailed(true);
        }
      } finally {
        pending = false;
      }
    };
    retry.current = load;
    void load();
    window.addEventListener('focus', load);
    const timer = guideOpen ? window.setInterval(load, 2000) : undefined;
    return () => {
      disposed = true;
      retry.current = null;
      window.removeEventListener('focus', load);
      window.clearInterval(timer);
    };
  }, [enabled, guideOpen]);
  const openPermissions = async (kind: 'screen' | 'accessibility') => {
    try {
      const result = await window.electronAPI.computer.openPermissions(kind);
      setOpenError(!result.ok);
    } catch {
      setOpenError(true);
    }
  };
  const mac = capabilities?.platform === 'darwin';
  const unsupported = capabilities && computerPermissionGuideKind(capabilities) === 'unsupported';
  const permissionRows = capabilities
    ? [
        {
          kind: 'screen' as const,
          title: t('Screen Recording'),
          description: t('Capture app windows'),
          state: capabilities.capturePermission,
        },
        {
          kind: 'accessibility' as const,
          title: t(mac ? 'Accessibility' : 'Mouse and keyboard'),
          description: t('Inspect controls and send mouse and keyboard input'),
          state: mac ? capabilities.axPermission : capabilities.inputPermission,
        },
      ]
    : [];
  return (
    <div className="space-y-[24px]" data-slot="settings-page">
      <SettingsPageHeader
        rowId="tools.computer"
        title={t('Computer control')}
        description={t('Allow agents to capture windows and operate approved desktop apps.')}
        actions={
          <Switch
            aria-label={t('Allow agents to control this computer')}
            checked={enabled}
            onCheckedChange={(value) => {
              toggle('computer', value);
              setGuideOpen(value);
            }}
          />
        }
      />
      <SettingsSection
        title={t('System permissions')}
        rowId="tools.computerPermissions"
        actions={
          enabled &&
          !unsupported && (
            <Button variant="outline" size="sm" onClick={() => setGuideOpen(true)}>
              {t('Show permission guide')}
            </Button>
          )
        }
      >
        {!enabled ? (
          <p className="rounded-[9px] bg-muted/60 p-4 text-[calc(13rem/14)] text-muted-foreground">
            {t('Turn on computer control to check system permissions.')}
          </p>
        ) : failed ? (
          <div
            role="alert"
            className="flex items-center justify-between text-[calc(13rem/14)] text-destructive"
          >
            {t('Unable to check system permissions.')}
            <Button size="sm" variant="outline" onClick={() => retry.current?.()}>
              {t('Retry')}
            </Button>
          </div>
        ) : !capabilities ? (
          <p role="status">{t('Loading…')}</p>
        ) : unsupported ? (
          <p className="text-sm text-muted-foreground">
            {t('This platform cannot operate the desktop yet.')}
          </p>
        ) : (
          <div className="divide-y divide-border/60">
            {permissionRows.map(({ kind, title, description, state }) => (
              <SettingsRow
                key={kind}
                title={title}
                description={description}
                control={
                  <>
                    <PermissionStatus state={state} />
                    {mac && (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={t(
                          kind === 'screen'
                            ? 'Open Screen Recording settings'
                            : 'Open Accessibility settings'
                        )}
                        onClick={() => void openPermissions(kind)}
                      >
                        {t('Open settings')}
                        <ArrowUpRight className="size-3.5" />
                      </Button>
                    )}
                  </>
                }
              />
            ))}
          </div>
        )}
        {openError && (
          <p role="alert" className="text-destructive text-xs">
            {t('Unable to open system settings.')}
          </p>
        )}
      </SettingsSection>
      {(mac ||
        (!capabilities &&
          typeof window !== 'undefined' &&
          window.electronAPI?.env?.platform === 'darwin')) && <ComputerAllowedApps />}
      <p className="border-t border-border/60 pt-4 text-[calc(12rem/14)] leading-relaxed text-muted-foreground">
        {t(
          'Open sessions apply tool changes when the current turn finishes. Running tools and agents are not stopped.'
        )}
      </p>
      <ComputerPermissionGuideDialog
        open={enabled && guideOpen}
        capabilities={capabilities}
        failed={failed}
        openPermissions={openPermissions}
        openError={openError}
        onOpenChange={setGuideOpen}
      />
    </div>
  );
}

function ComputerPermissionGuideDialog({
  open,
  failed,
  openPermissions,
  openError,
  capabilities,
  onOpenChange,
}: {
  open: boolean;
  failed: boolean;
  openError: boolean;
  openPermissions(kind: 'screen' | 'accessibility'): Promise<void>;
  capabilities: ComputerCapabilities | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const kind = capabilities ? computerPermissionGuideKind(capabilities) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" zIndexLevel="nested">
        <DialogHeader>
          <DialogTitle>{t('Grant Computer permissions')}</DialogTitle>
          <DialogDescription>
            {failed
              ? t('Unable to check system permissions.')
              : !kind
                ? t('Loading…')
                : kind === 'unsupported'
                  ? t('This platform cannot operate the desktop yet.')
                  : kind === 'ready'
                    ? t(
                        'Computer is ready. Open sessions can use it after the current turn finishes.'
                      )
                    : t(
                        'The agent can screenshot windows and control the mouse and keyboard. Grant Screen Recording and Accessibility to CodeKiln, then restart.'
                      )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3">
          {capabilities?.platform === 'darwin' && kind !== 'unsupported' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3 text-sm">
                {t('Screen Recording')}
                <PermissionStatus state={capabilities.capturePermission} />
              </div>
              <div className="flex items-center justify-between gap-3 text-sm">
                {t('Accessibility')}
                <PermissionStatus state={capabilities.axPermission} />
              </div>
              {capabilities.detail && (
                <p className="text-xs text-muted-foreground">{capabilities.detail}</p>
              )}
              {openError && (
                <p role="alert" className="text-xs text-destructive">
                  {t('Unable to open system settings.')}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => void openPermissions('screen')}>
                  {t('Open Screen Recording settings')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void openPermissions('accessibility')}
                >
                  {t('Open Accessibility settings')}
                </Button>
              </div>
            </div>
          )}
        </DialogPanel>
        <DialogFooter className="sm:justify-end">
          <Button size="sm" onClick={() => onOpenChange(false)}>
            {t('Done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
