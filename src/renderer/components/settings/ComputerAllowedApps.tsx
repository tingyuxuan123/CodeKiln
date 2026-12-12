import { appIdentityKey } from '@shared/computer/appIdentity';
import type { ComputerAllowedApp } from '@shared/computer/types';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';

/** Only Main can grant app access. Settings can list or revoke it. */
export function ComputerAllowedApps() {
  const [apps, setApps] = useState<ComputerAllowedApp[] | null>(null);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    void window.electronAPI.computer
      .allowedApps()
      .then((list) => {
        if (!cancelled) setApps(list);
      })
      .catch(() => {
        if (!cancelled) setError('Unable to load allowed apps.');
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const revoke = async (key: string) => {
    setPending(key);
    setError(undefined);
    try {
      const result = await window.electronAPI.computer.revokeApp(key);
      if (!result.ok) {
        setError('Could not revoke app access.');
        return;
      }
      setApps((current) => current?.filter((app) => appIdentityKey(app) !== key) ?? null);
      try {
        setApps(await window.electronAPI.computer.allowedApps());
      } catch {
        setError('Unable to load allowed apps.');
      }
    } catch {
      setError('Could not revoke app access.');
    } finally {
      setPending(undefined);
    }
  };
  return (
    <ComputerAllowedAppsList
      apps={apps}
      pending={pending}
      error={error}
      onRevoke={(key) => {
        void revoke(key);
      }}
    />
  );
}

export function ComputerAllowedAppsList({
  apps,
  pending,
  error,
  onRevoke,
}: {
  apps: ComputerAllowedApp[] | null;
  pending?: string;
  error?: string;
  onRevoke(key: string): void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2" data-settings-row="tools.computerApps">
      <h4 className="font-semibold text-[calc(15rem/14)]">{t('Apps the AI may control')}</h4>
      <p className="text-muted-foreground text-xs">
        {t(
          'The first time the AI clicks or types in an app, CodeKiln asks you. Apps you always allow are listed here; it can then read everything in their windows.'
        )}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {t(error)}
        </p>
      )}
      {!apps && !error && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('Loading…')}
        </p>
      )}
      {!error && apps?.length === 0 && (
        <p className="rounded-[9px] bg-muted/60 p-4 text-[calc(13rem/14)] text-muted-foreground">
          {t('No apps are always allowed yet.')}
        </p>
      )}
      {apps && apps.length > 0 && (
        <ul className="divide-y rounded-md border">
          {apps.map((app) => (
            <li
              key={appIdentityKey(app)}
              className="flex items-center justify-between gap-3 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm">{app.name}</p>
                <p className="truncate text-muted-foreground text-xs" title={app.path}>
                  {app.path}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                aria-label={`${t('Revoke')} ${app.name}`}
                disabled={pending !== undefined}
                onClick={() => onRevoke(appIdentityKey(app))}
              >
                {t('Revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
