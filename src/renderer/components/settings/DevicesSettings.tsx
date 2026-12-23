import type { ChromeCompanionStatus } from '@shared/chromeCompanion/protocol';
import { formatRttMs } from '@shared/pair/rtt';
import type { RemoteActionResult, RemoteDeviceStatus, RemoteStatus } from '@shared/types';
import { Check, Copy, Globe, Loader2, Pencil, RefreshCw, Smartphone, Trash2 } from 'lucide-react';
import QRCode from 'qrcode';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { SettingsPageHeader, SettingsRow, SettingsSection } from './SettingsLayout';

function relayStateText(status: RemoteStatus | null, t: (key: string) => string): string {
  const state = status?.relay.state;
  if (state === 'ready') return t('Connected');
  if (state === 'connecting') return t('Connecting…');
  if (state === 'replaced') return t('Host identity conflict');
  return t('Disconnected');
}

function relayStateDot(state: RemoteStatus['relay']['state'] | undefined): string {
  if (state === 'ready') return 'bg-success';
  if (state === 'connecting') return 'bg-warning';
  if (state === 'replaced') return 'bg-destructive';
  return 'bg-muted-foreground/40';
}

/** Host settings only. The removed desktop Guest protocol is not exposed here. */
export function DevicesSettings() {
  const { t } = useI18n();
  const [status, setStatus] = React.useState<RemoteStatus | null>(null);
  const [relayLink, setRelayLink] = React.useState('');
  const [port, setPort] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [qr, setQr] = React.useState('');
  const [remaining, setRemaining] = React.useState(0);
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    let mounted = true;
    void window.electronAPI.remote
      .status()
      .then((next) => {
        if (mounted) setStatus(next);
      })
      .catch((e) => {
        if (mounted) setError(String(e));
      });
    const stop = window.electronAPI.remote.onStatusChanged(setStatus);
    return () => {
      mounted = false;
      stop();
    };
  }, []);
  const invite = status?.pairing?.inviteUri;
  React.useEffect(() => {
    let stale = false;
    setQr('');
    if (invite)
      void QRCode.toDataURL(invite, { width: 320, margin: 1 })
        .then((url) => {
          if (!stale) setQr(url);
        })
        .catch(() => {
          if (!stale) setError(t('Failed to render pairing code'));
        });
    return () => {
      stale = true;
    };
  }, [invite, t]);
  const expiresAt = status?.pairing?.expiresAt;
  React.useEffect(() => {
    if (!expiresAt) return;
    const update = () => setRemaining(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  const run = async (action: () => Promise<RemoteActionResult>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.error ?? t('Action rejected'));
        return false;
      }
      setStatus(await window.electronAPI.remote.status());
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite);
      setCopied(true);
    } catch {
      setError(t('Could not copy pairing link'));
    }
  };
  const unavailable = busy || !status?.secureStorage;
  return (
    <div className="space-y-[24px]" data-slot="settings-page">
      <SettingsPageHeader title={t('Devices')} description={status?.name || t('This computer')} />
      <SettingsSection
        title={t('Self-hosted relay')}
        description={t('The relay only forwards encrypted frames and cannot read your messages.')}
        actions={
          <span className="flex items-center gap-[6px] text-[calc(12rem/14)] text-muted-foreground tabular-nums">
            <span className={cn('size-[6px] rounded-full', relayStateDot(status?.relay.state))} />
            {relayStateText(status, t)}
            {status?.relay.rttMs !== undefined ? ` · ${formatRttMs(status.relay.rttMs)}` : ''}
          </span>
        }
        card
      >
        <div className="space-y-[10px] py-[12px]">
          <div className="flex gap-2">
            <Input
              type="password"
              autoComplete="off"
              aria-label={t('Relay link')}
              value={relayLink}
              onChange={(e) => setRelayLink(e.target.value)}
              placeholder={t('Paste the full kettu-relay link')}
              className="min-w-0 font-mono text-[calc(12rem/14)]"
            />
            <Button
              variant="outline"
              size="sm"
              disabled={unavailable || !relayLink.trim()}
              onClick={() => {
                const link = relayLink;
                setRelayLink('');
                void run(() => window.electronAPI.remote.setRelay(link));
              }}
            >
              {t('Save')}
            </Button>
            {status?.relay.origin && (
              <Button
                variant="ghost"
                size="sm"
                disabled={unavailable}
                onClick={() => void run(() => window.electronAPI.remote.setRelay(''))}
              >
                {t('Remove')}
              </Button>
            )}
          </div>
          {status?.relay.origin && (
            <p className="break-all font-mono text-[calc(12rem/14)] text-muted-foreground">
              {status.relay.origin}
              {status.relay.pinned ? ` · ${t('Certificate pinned')}` : ''}
            </p>
          )}
        </div>
      </SettingsSection>
      <SettingsSection
        title={t('Local network direct connection')}
        description={t('Encrypted TCP on LAN or VPN; relay stays ready as backup.')}
        card
      >
        <SettingsRow
          title={t('Enabled')}
          control={
            <Switch
              aria-label={t('Enabled')}
              checked={status?.direct.enabled ?? false}
              disabled={unavailable}
              onCheckedChange={(enabled) =>
                void run(() =>
                  window.electronAPI.remote.setDirect(
                    enabled,
                    Number(port || status?.direct.port || 8799)
                  )
                )
              }
            />
          }
        />
        <SettingsRow
          title={t('Port')}
          control={
            <>
              <Input
                id="remote-direct-port"
                type="number"
                min={1}
                max={65535}
                aria-label={t('Port')}
                value={port || String(status?.direct.port ?? 8799)}
                onChange={(e) => setPort(e.target.value)}
                className="h-8 w-28 font-mono"
              />
              <Button
                variant="outline"
                size="sm"
                disabled={unavailable || !port}
                onClick={() =>
                  void run(() =>
                    window.electronAPI.remote.setDirect(
                      status?.direct.enabled ?? false,
                      Number(port)
                    )
                  ).then((ok) => {
                    if (ok) setPort('');
                  })
                }
              >
                {t('Save')}
              </Button>
            </>
          }
        />
        <div className="py-[10px]">
          <p className="font-medium text-[calc(13rem/14)] leading-[calc(19rem/14)] text-foreground">
            {t('Direct addresses')}
          </p>
          {status?.direct.addresses.length ? (
            <ul className="mt-[2px] space-y-1 [overflow-wrap:anywhere] font-mono text-[calc(12rem/14)] text-muted-foreground">
              {status.direct.addresses.map((address) => (
                <li key={address}>{address}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-[2px] text-[calc(12rem/14)] text-muted-foreground">
              {t('No direct addresses available')}
            </p>
          )}
        </div>
      </SettingsSection>
      <SettingsSection
        title={t('Add device')}
        description={t('Scan in the Android app, then compare the six-digit code on both devices.')}
        actions={
          status?.pairing ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void run(() => window.electronAPI.remote.cancel())}
            >
              {t('Cancel pairing')}
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={unavailable}
              onClick={() => {
                setCopied(false);
                void run(() => window.electronAPI.remote.start());
              }}
            >
              {busy ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Smartphone className="mr-1.5 h-4 w-4" />
              )}
              {t('Generate pairing code')}
            </Button>
          )
        }
      >
        {!status?.secureStorage && status && (
          <p className="text-[calc(13rem/14)] text-destructive" role="alert">
            {t(
              'Secure storage is unavailable. Remote access is disabled; no plaintext keys are saved.'
            )}
          </p>
        )}
        {(error || status?.error) && (
          <p className="text-[calc(13rem/14)] text-destructive" role="alert">
            {error || status?.error}
          </p>
        )}
        {status?.pending ? (
          <div className="space-y-4 rounded-lg bg-muted/50 p-5">
            <p className="font-medium">
              {status.pending.name}{' '}
              <span className="font-normal text-muted-foreground">· {status.pending.model}</span>
            </p>
            <p
              className="font-mono text-4xl tracking-[0.2em] tabular-nums"
              role="status"
              aria-label={t('Verification code')}
            >
              {status.pending.code}
            </p>
            <p className="text-[calc(13rem/14)] text-muted-foreground">
              {t('Only allow if the code matches. New devices are view-only by default.')}
            </p>
            <div className="flex gap-2">
              <Button
                disabled={busy}
                onClick={() => {
                  const id = status.pending?.id;
                  if (id) void run(() => window.electronAPI.remote.confirm(id, true));
                }}
              >
                {t('Allow')}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  const id = status.pending?.id;
                  if (id) void run(() => window.electronAPI.remote.confirm(id, false));
                }}
              >
                {t('Deny')}
              </Button>
            </div>
          </div>
        ) : (
          invite && (
            <div className="flex flex-wrap items-start gap-5 rounded-lg bg-muted/40 p-4">
              {qr ? (
                <img src={qr} alt={t('Pairing QR code')} className="h-44 w-44 shrink-0 rounded" />
              ) : (
                <Loader2 className="h-8 w-8 animate-spin" />
              )}
              <div className="min-w-0 flex-1 space-y-3 pt-1">
                <p className="font-medium">{t('Scan with the CodeKiln Android app')}</p>
                <p className="text-[calc(13rem/14)] text-muted-foreground tabular-nums">
                  {t('Expires in {{seconds}}s · single use', { seconds: remaining })}
                </p>
                <p className="text-[calc(12rem/14)] text-muted-foreground">
                  {t('The link contains a one-time secret. Share it only with your device.')}
                </p>
                <Button variant="outline" size="sm" onClick={() => void copy()}>
                  {copied ? (
                    <Check className="mr-1.5 h-3.5 w-3.5" />
                  ) : (
                    <Copy className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {copied ? t('Copied') : t('Copy pairing link')}
                </Button>
              </div>
            </div>
          )
        )}
      </SettingsSection>
      <SettingsSection
        title={t('Paired devices')}
        count={status?.devices.length || undefined}
        card={Boolean(status?.devices.length)}
      >
        {!status?.devices.length ? (
          <p className="py-4 text-[calc(13rem/14)] text-muted-foreground">
            {t('No paired devices')}
          </p>
        ) : (
          status.devices.map((device) => (
            <DeviceRow key={device.id} device={device} busy={busy} run={run} />
          ))
        )}
      </SettingsSection>
      <ChromeCompanionSection />
    </div>
  );
}

function ChromeCompanionSection() {
  const { t } = useI18n();
  const [companion, setCompanion] = React.useState<ChromeCompanionStatus | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [rotating, setRotating] = React.useState(false);
  const copyTimer = React.useRef<number | undefined>(undefined);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    let mounted = true;
    const api = window.electronAPI.chromeCompanion;
    if (!api) return undefined;
    let received = false;
    void api
      .status()
      .then((next) => {
        if (mounted && !received) setCompanion(next);
      })
      .catch((e) => {
        if (mounted) setError(String(e));
      });
    const stop = api.onStatusChanged((next) => {
      received = true;
      if (mounted) setCompanion(next);
    });
    return () => {
      mounted = false;
      window.clearTimeout(copyTimer.current);
      stop();
    };
  }, []);

  const copyToken = async () => {
    if (!companion?.listening) return;
    try {
      if (!(await window.electronAPI.chromeCompanion.copyToken()).ok) throw new Error('copy');
      setError('');
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError(t('Could not copy pairing token'));
    }
  };

  const regenerate = async () => {
    setRotating(true);
    setCopied(false);
    setError('');
    try {
      const res = await window.electronAPI.chromeCompanion.regenerateToken();
      if (!res.ok) {
        setError(res.error ?? t('Action rejected'));
      } else if (res.status) {
        setCompanion(res.status);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRotating(false);
    }
  };

  const maskedToken = companion?.listening ? '••••••••' : '—';

  return (
    <SettingsSection
      title={t('Chrome Side Panel Companion')}
      description={t(
        'Chat with CodeKiln directly in the Chrome side panel and collaborate inside a dedicated tab group.'
      )}
      actions={
        <span className="flex items-center gap-[6px] text-[calc(12rem/14)] text-muted-foreground tabular-nums">
          <span
            className={cn(
              'size-[6px] rounded-full',
              companion?.connected ? 'bg-success' : 'bg-muted-foreground/40'
            )}
          />
          {companion?.connected
            ? t('Connected · {{count}} tabs', { count: companion.activeTabs })
            : companion?.listening
              ? t('Waiting for extension')
              : t('Offline')}
        </span>
      }
      card
    >
      <SettingsRow
        title={t('Local loopback bridge')}
        description={t('Only accepts connections from Chrome extensions on 127.0.0.1.')}
        control={
          <span className="font-mono text-[calc(12rem/14)] text-muted-foreground tabular-nums">
            {companion?.port ? `ws://127.0.0.1:${companion.port}` : t('Not listening')}
          </span>
        }
      />
      <SettingsRow
        title={t('Pairing token')}
        description={t('Paste this token into the Chrome extension to link it with CodeKiln.')}
        control={
          <div className="flex items-center gap-2">
            <code className="rounded bg-muted px-2 py-1 font-mono text-[calc(12rem/14)] text-muted-foreground">
              {maskedToken}
            </code>
            <Button
              variant="outline"
              size="sm"
              disabled={!companion?.listening || rotating}
              onClick={() => void copyToken()}
            >
              {copied ? (
                <Check className="mr-1.5 h-3.5 w-3.5" />
              ) : (
                <Copy className="mr-1.5 h-3.5 w-3.5" />
              )}
              {copied ? t('Copied') : t('Copy token')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={rotating || !companion?.listening}
              onClick={() => void regenerate()}
            >
              <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', rotating && 'animate-spin')} />
              {t('Reset token')}
            </Button>
          </div>
        }
      />
      <SettingsRow
        title={t('Extension bundle')}
        description={t(
          'Run pnpm chrome:build and load packages/chrome-companion/dist as an unpacked extension in chrome://extensions.'
        )}
        control={
          <span className="inline-flex items-center gap-1.5 text-[calc(12rem/14)] text-muted-foreground">
            <Globe className="h-3.5 w-3.5" />
            <code className="font-mono">packages/chrome-companion/dist</code>
          </span>
        }
      />
      {error && <p className="px-4 pb-3 text-[calc(12rem/14)] text-destructive">{error}</p>}
    </SettingsSection>
  );
}
function DeviceRow({
  device,
  busy,
  run,
}: {
  device: RemoteDeviceStatus;
  busy: boolean;
  run: (action: () => Promise<RemoteActionResult>) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [name, setName] = React.useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3 py-[12px]">
      <Smartphone className="h-5 w-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        {name === null ? (
          <p className="truncate font-medium text-[calc(13rem/14)]">
            {device.name}{' '}
            <span className="font-normal text-muted-foreground">· {device.model}</span>
          </p>
        ) : (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => window.electronAPI.remote.rename(device.id, name)).then((ok) => {
                if (ok) setName(null);
              });
            }}
          >
            <Input
              aria-label={t('Device name')}
              value={name}
              maxLength={128}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              className="h-8"
            />
            <Button size="sm" disabled={busy || !name.trim()}>
              {t('Save')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setName(null)}>
              {t('Cancel')}
            </Button>
          </form>
        )}
        <p className="mt-0.5 text-[calc(12rem/14)] text-muted-foreground tabular-nums">
          {device.online ? t('Online') : t('Offline')}
          {device.online
            ? ` · ${device.transport === 'direct' ? t('Direct TCP') : t('Via relay')}`
            : ''}
          {device.standby ? ` · ${t('Standby ready')}` : ''}
          {device.rttMs !== undefined ? ` · ${formatRttMs(device.rttMs)}` : ''}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        title={t('View-only devices cannot send, approve or stop.')}
        onClick={() =>
          void run(() =>
            window.electronAPI.remote.setScope(
              device.id,
              device.scope === 'read' ? 'operate' : 'read'
            )
          )
        }
      >
        {device.scope === 'read' ? t('View only') : t('Can operate')}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8"
        title={t('Rename')}
        aria-label={t('Rename')}
        disabled={busy}
        onClick={() => setName(device.name)}
      >
        <Pencil className="h-3.5 w-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8 text-muted-foreground hover:text-destructive"
        title={t('Unpair')}
        aria-label={t('Unpair')}
        disabled={busy}
        onClick={() => void run(() => window.electronAPI.remote.revoke(device.id))}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
