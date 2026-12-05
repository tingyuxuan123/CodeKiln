import { formatRttMs } from '@shared/pair/rtt';
import type { RemoteActionResult, RemoteDeviceStatus, RemoteStatus } from '@shared/types';
import { Check, Copy, Loader2, Pencil, Smartphone, Trash2 } from 'lucide-react';
import QRCode from 'qrcode';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n';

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
    <div className="space-y-7" data-slot="settings-page">
      <div>
        <h3 className="text-[calc(20rem/14)] font-semibold leading-7 tracking-tight">
          {t('Devices')}
        </h3>
        <p className="mt-1 text-[calc(13rem/14)] text-muted-foreground">
          {status?.name || t('This computer')}
        </p>
      </div>
      <section className="space-y-3" aria-label={t('Self-hosted relay')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-medium">{t('Self-hosted relay')}</h4>
          <span className="text-[calc(12rem/14)] text-muted-foreground tabular-nums">
            {status?.relay.state === 'ready'
              ? t('Connected')
              : status?.relay.state === 'connecting'
                ? t('Connecting…')
                : status?.relay.state === 'replaced'
                  ? t('Host identity conflict')
                  : t('Disconnected')}
            {status?.relay.rttMs !== undefined ? ` · ${formatRttMs(status.relay.rttMs)}` : ''}
          </span>
        </div>
        <p className="text-[calc(13rem/14)] text-muted-foreground">
          {t('The relay only forwards encrypted frames and cannot read your messages.')}
        </p>
        {status?.relay.origin && (
          <p className="break-all font-mono text-[calc(12rem/14)]">
            {status.relay.origin}
            {status.relay.pinned ? ` · ${t('Certificate pinned')}` : ''}
          </p>
        )}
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
      </section>
      <section className="space-y-3" aria-label={t('Local network direct connection')}>
        <div className="flex items-center justify-between gap-4">
          <div>
            <h4 className="font-medium">{t('Local network direct connection')}</h4>
            <p className="mt-1 text-[calc(13rem/14)] text-muted-foreground">
              {t('Encrypted TCP on LAN or VPN; relay stays ready as backup.')}
            </p>
          </div>
          <label className="flex shrink-0 items-center gap-2 text-[calc(13rem/14)]">
            <input
              type="checkbox"
              checked={status?.direct.enabled ?? false}
              disabled={unavailable}
              onChange={(e) =>
                void run(() =>
                  window.electronAPI.remote.setDirect(
                    e.target.checked,
                    Number(port || status?.direct.port || 8799)
                  )
                )
              }
            />
            {t('Enabled')}
          </label>
        </div>
        <div className="flex items-center gap-2">
          <label
            htmlFor="remote-direct-port"
            className="text-[calc(13rem/14)] text-muted-foreground"
          >
            {t('Port')}
          </label>
          <Input
            id="remote-direct-port"
            type="number"
            min={1}
            max={65535}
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
                window.electronAPI.remote.setDirect(status?.direct.enabled ?? false, Number(port))
              ).then((ok) => {
                if (ok) setPort('');
              })
            }
          >
            {t('Save')}
          </Button>
        </div>
        {status?.direct.addresses.length ? (
          <ul className="space-y-1 font-mono text-[calc(12rem/14)] text-muted-foreground">
            {status.direct.addresses.map((address) => (
              <li key={address}>{address}</li>
            ))}
          </ul>
        ) : (
          <p className="text-[calc(12rem/14)] text-muted-foreground">
            {t('No direct addresses available')}
          </p>
        )}
      </section>
      <section className="space-y-4" aria-label={t('Add device')}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="font-medium">{t('Add device')}</h4>
            <p className="mt-1 text-[calc(13rem/14)] text-muted-foreground">
              {t('Scan in the Android app, then compare the six-digit code on both devices.')}
            </p>
          </div>
          {status?.pairing ? (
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
          )}
        </div>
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
      </section>
      <section className="space-y-3" aria-label={t('Paired devices')}>
        <h4 className="font-medium">{t('Paired devices')}</h4>
        {!status?.devices.length ? (
          <p className="py-4 text-[calc(13rem/14)] text-muted-foreground">
            {t('No paired devices')}
          </p>
        ) : (
          status.devices.map((device) => (
            <DeviceRow key={device.id} device={device} busy={busy} run={run} />
          ))
        )}
      </section>
    </div>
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
    <div className="flex flex-wrap items-center gap-3 py-2">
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
        disabled={busy}
        onClick={() => void run(() => window.electronAPI.remote.revoke(device.id))}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
