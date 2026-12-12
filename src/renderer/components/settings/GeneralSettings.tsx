import { isValidProxyUrl, type ProxyMode } from '@shared/proxy';
import { type TerminalShell, terminalShellsForPlatform } from '@shared/terminalShell';
import type { WindowsLocalShell } from '@shared/windowsLocalShell';
import { isAbsolutePathLike } from '@shared/worktreeRoot';
import * as React from 'react';
import { ReleaseNotesDialog } from '@/components/app/ReleaseNotesDialog';
import { useUpdateStatus } from '@/components/app/UpdateBannerState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n';
import { useSettingsStore } from '@/stores/settings';
import { ConfigSyncSettings } from './ConfigSyncSettings';
import { FileOpeningSettings } from './FileOpeningSettings';
import { NewSessionBadge } from './NewSessionBadge';
import { SettingsPageHeader, SettingsRow, SettingsSection } from './SettingsLayout';

const TERMINAL_SHELL_LABELS: Record<Exclude<TerminalShell, 'auto'>, string> = {
  cmd: 'Command Prompt',
  powershell: 'Windows PowerShell',
  pwsh: 'PowerShell 7 (pwsh)',
  'git-bash': 'Git Bash',
  zsh: 'zsh',
  bash: 'bash',
  fish: 'fish',
};

export function GeneralSettings() {
  const { language, setLanguage } = useSettingsStore();
  const notifyMainAgentOnly = useSettingsStore((s) => s.notifyMainAgentOnly);
  const setNotifyMainAgentOnly = useSettingsStore((s) => s.setNotifyMainAgentOnly);
  const { t } = useI18n();

  return (
    <div className="space-y-[24px]" data-slot="settings-page">
      <SettingsPageHeader title={t('General')} />

      <SettingsSection title={t('Language & notifications')} card>
        <SettingsRow
          rowId="general.language"
          title={t('Language')}
          control={
            <Select
              items={{ en: 'English', zh: '简体中文', 'zh-CN': '简体中文', 'en-US': 'English' }}
              value={language}
              onValueChange={(v) => setLanguage(v as 'en' | 'zh')}
            >
              <SelectTrigger aria-label={t('Language')} className="w-[calc(244rem/14)] max-w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="en">English</SelectItem>
                <SelectItem value="zh">简体中文</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          rowId="general.notifyMainAgentOnly"
          title={t('Notify only for the main agent')}
          description={t(
            'Skip coworker completion and failure notifications on this computer and the paired phone. Questions and approvals still notify.'
          )}
          control={
            <Switch
              aria-label={t('Notify only for the main agent')}
              checked={notifyMainAgentOnly}
              onCheckedChange={(value) => setNotifyMainAgentOnly(value === true)}
            />
          }
        />
      </SettingsSection>

      <SettingsSection title={t('Workspace & environment')} card>
        <TerminalShellRow />
        <WindowsLocalShellRow />
        <WorktreeRootRow />
      </SettingsSection>

      <FileOpeningSettings />
      <ProxySection />
      <ConfigSyncSettings />
      <UpdateSection />
    </div>
  );
}

function TerminalShellRow() {
  const { t } = useI18n();
  const terminalShell = useSettingsStore((s) => s.terminalShell);
  const setTerminalShell = useSettingsStore((s) => s.setTerminalShell);
  const options = terminalShellsForPlatform(window.electronAPI.env.platform);
  const labels = Object.fromEntries(
    options.map((value) => [
      value,
      value === 'auto' ? t('System default') : TERMINAL_SHELL_LABELS[value],
    ])
  ) as Record<TerminalShell, string>;
  return (
    <SettingsRow
      rowId="general.terminalShell"
      title={t('Terminal shell')}
      description={t(
        'Applies to new side panel terminals. SSH projects keep the remote login shell.'
      )}
      control={
        <Select
          items={labels}
          value={terminalShell}
          onValueChange={(value) => setTerminalShell(value as TerminalShell)}
        >
          <SelectTrigger
            aria-label={t('Terminal shell')}
            className="w-[calc(244rem/14)] max-w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {options.map((value) => (
              <SelectItem key={value} value={value}>
                {labels[value]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function WorktreeRootRow() {
  const { t } = useI18n();
  const worktreeRoot = useSettingsStore((s) => s.worktreeRoot);
  const setWorktreeRoot = useSettingsStore((s) => s.setWorktreeRoot);
  const [draft, setDraft] = React.useState(worktreeRoot);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setDraft(worktreeRoot);
  }, [worktreeRoot]);

  const commit = (value: string) => {
    const next = value.trim();
    if (next && !isAbsolutePathLike(next)) {
      setError(t('Enter an absolute path'));
      return;
    }
    setError(null);
    setWorktreeRoot(next);
  };

  const browse = async () => {
    const dir = await window.electronAPI.dialog.selectDirectory();
    if (dir) {
      setDraft(dir);
      commit(dir);
    }
  };

  return (
    <SettingsRow
      rowId="general.worktreeRoot"
      title={t('Worktree root directory')}
      description={t(
        'Where isolated session worktrees are created. Leave empty to use the app data directory. Existing worktrees stay where they are.'
      )}
      control={
        <div className="w-72 max-w-full space-y-1">
          <div className="flex items-center gap-2">
            <Input
              value={draft}
              placeholder={t('Default location')}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => commit(draft)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commit(draft);
              }}
            />
            <Button variant="outline" size="sm" className="shrink-0" onClick={() => void browse()}>
              {t('Browse')}
            </Button>
          </div>
          {error && <p className="text-[calc(12rem/14)] text-destructive">{error}</p>}
        </div>
      }
    />
  );
}

function WindowsLocalShellRow() {
  const { t } = useI18n();
  const windowsLocalShell = useSettingsStore((s) => s.windowsLocalShell);
  const setWindowsLocalShell = useSettingsStore((s) => s.setWindowsLocalShell);
  const labels: Record<WindowsLocalShell, string> = {
    auto: t('Windows default (PowerShell)'),
    powershell: t('PowerShell'),
    bash: t('Git Bash'),
  };
  return (
    <SettingsRow
      rowId="general.windowsLocalShell"
      title={
        <>
          {t('Windows local command shell')}
          <NewSessionBadge />
        </>
      }
      description={t(
        'Only the Windows local agent command tool. SSH and other platforms stay on bash. Takes effect on the next session.'
      )}
      control={
        <Select
          items={labels}
          value={windowsLocalShell}
          onValueChange={(value) => setWindowsLocalShell(value as WindowsLocalShell)}
        >
          <SelectTrigger
            aria-label={t('Windows local command shell')}
            className="w-[calc(244rem/14)] max-w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {(Object.keys(labels) as WindowsLocalShell[]).map((value) => (
              <SelectItem key={value} value={value}>
                {labels[value]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function SwitchRow({
  title,
  description,
  checked,
  onChange,
  rowId,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  rowId?: string;
}) {
  return (
    <div
      className="flex items-center justify-between gap-[16px] py-[10px]"
      data-settings-row={rowId}
    >
      <div className="min-w-0">
        <p className="text-[calc(13rem/14)]">{title}</p>
        <p className="text-[calc(12rem/14)] text-muted-foreground">{description}</p>
      </div>
      <Switch
        aria-label={title}
        checked={checked}
        onCheckedChange={(value) => onChange(value === true)}
      />
    </div>
  );
}

function applyProxy(mode: ProxyMode, customUrl: string): void {
  void window.electronAPI.proxy.apply({ mode, customUrl });
}

function ProxySection() {
  const { t } = useI18n();
  const proxyMode = useSettingsStore((s) => s.proxyMode);
  const customProxyUrl = useSettingsStore((s) => s.customProxyUrl);
  const setProxyMode = useSettingsStore((s) => s.setProxyMode);
  const setCustomProxyUrl = useSettingsStore((s) => s.setCustomProxyUrl);
  const [draft, setDraft] = React.useState(customProxyUrl);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setDraft(customProxyUrl);
  }, [customProxyUrl]);

  const changeMode = (mode: ProxyMode) => {
    setProxyMode(mode);
    applyProxy(mode, customProxyUrl);
  };

  const commitUrl = () => {
    const next = draft.trim();
    if (next && !isValidProxyUrl(next)) {
      setError(t('Enter an http(s) proxy URL'));
      return;
    }
    setError(null);
    setCustomProxyUrl(next);
    applyProxy(proxyMode, next);
  };

  return (
    <SettingsSection
      rowId="general.proxy"
      title={t('Network proxy')}
      description={t('Used by model requests, the built-in browser, and agent tools')}
      card
    >
      <SettingsRow
        title={t('Proxy mode')}
        control={
          <Select
            items={{
              system: t('Follow system proxy'),
              none: t('No proxy'),
              custom: t('Custom proxy'),
            }}
            value={proxyMode}
            onValueChange={(value) => changeMode(value as ProxyMode)}
          >
            <SelectTrigger aria-label={t('Proxy mode')} className="w-[calc(244rem/14)] max-w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="system">{t('Follow system proxy')}</SelectItem>
              <SelectItem value="none">{t('No proxy')}</SelectItem>
              <SelectItem value="custom">{t('Custom proxy')}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      {proxyMode === 'custom' && (
        <SettingsRow
          title={t('Proxy URL')}
          control={
            <div className="w-64 space-y-1">
              <Input
                value={draft}
                placeholder="http://127.0.0.1:7890"
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commitUrl}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitUrl();
                }}
              />
              {error && <p className="text-[calc(12rem/14)] text-destructive">{error}</p>}
            </div>
          }
        />
      )}
    </SettingsSection>
  );
}

/** 更新小节:当前版本 + 检查按钮 + 状态/进度 + 自动下载开关 */
export function UpdateSection() {
  const { t } = useI18n();
  const autoUpdate = useSettingsStore((s) => s.autoUpdate);
  const setAutoUpdate = useSettingsStore((s) => s.setAutoUpdate);
  const autoRestartWhenIdle = useSettingsStore((s) => s.autoRestartWhenIdle);
  const setAutoRestartWhenIdle = useSettingsStore((s) => s.setAutoRestartWhenIdle);
  const { status, notes, download, downloadPending, canShowNotes, showNotes, closeNotes } =
    useUpdateStatus();

  const statusText = (): string | null => {
    if (!status) return null;
    switch (status.status) {
      case 'checking':
        return t('Checking for updates…');
      case 'available':
        return t('New version {{version}} found', { version: status.info?.version ?? '' });
      case 'not-available':
        return t('You are on the latest version');
      case 'downloading':
        return t('Downloading update… {{percent}}%', {
          percent: Math.round(status.progress?.percent ?? 0),
        });
      case 'downloaded':
        return t('New version {{version}} is ready — restart to update.', {
          version: status.info?.version ?? '',
        });
      case 'error':
        return `${t('Update failed')}${status.error ? `: ${status.error}` : ''}`;
      default:
        return null;
    }
  };
  const text = statusText();
  const busy = status?.status === 'checking' || status?.status === 'downloading';

  return (
    <SettingsSection
      rowId="general.updates"
      title={t('Updates')}
      description={t('Application update settings')}
      card
    >
      <SettingsRow
        title={`${t('Current version')} · ${APP_VERSION}`}
        description={text ?? undefined}
        control={
          <div className="flex flex-wrap justify-end gap-2">
            {canShowNotes && (
              <Button variant="outline" size="sm" onClick={showNotes}>
                {t('Release notes')}
              </Button>
            )}
            {status?.status === 'downloaded' ? (
              <Button size="sm" onClick={() => void window.electronAPI.updater.quitAndInstall()}>
                {t('Restart to update')}
              </Button>
            ) : status?.status === 'available' && !autoUpdate ? (
              <Button size="sm" disabled={downloadPending} onClick={() => void download()}>
                {t('Download')}
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void window.electronAPI.updater.checkForUpdates()}
              >
                {t('Check for updates')}
              </Button>
            )}
          </div>
        }
      />
      <SettingsRow
        title={t('Automatic updates')}
        description={t('Download and install updates automatically')}
        control={
          <Switch
            aria-label={t('Automatic updates')}
            checked={autoUpdate}
            onCheckedChange={(checked) => {
              setAutoUpdate(checked);
              void window.electronAPI.updater.setAutoUpdateEnabled(checked);
            }}
          />
        }
      />
      <SettingsRow
        className={autoUpdate ? '' : 'opacity-60'}
        title={t('Restart and apply when idle')}
        description={t(
          'After the update is downloaded, restart automatically if no agent is running, nothing is queued, and there are no pending questions or approvals. The idle state must last 5 minutes, and a focused window also blocks it.'
        )}
        control={
          <Switch
            aria-label={t('Restart and apply when idle')}
            checked={autoUpdate && autoRestartWhenIdle}
            disabled={!autoUpdate}
            onCheckedChange={(checked) => {
              setAutoRestartWhenIdle(checked);
              void window.electronAPI.updater.setAutoRestartWhenIdle(checked);
            }}
          />
        }
      />
      <ReleaseNotesDialog info={status?.status === 'error' ? null : notes} onClose={closeNotes} />
    </SettingsSection>
  );
}

/** 打包时由 vite 注入的 app 版本(见 electron.vite.config.ts define);dev 下取 package.json */
const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? 'dev';
