import type { InstalledPluginInfo } from '@shared/types';
import { RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/i18n';

function Detail({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-0.5">
      <p className="font-medium text-muted-foreground text-xs">{label}</p>
      {items.map((item) => (
        <p key={item} className="break-all font-mono text-[calc(11rem/14)]">
          {item}
        </p>
      ))}
    </div>
  );
}

/**
 * Claude Code 插件的组件明细与重新扫描。
 * 设置页并入扩展页后，这里取代原来的「跳到设置」按钮：
 * 条目还在但 Claude Code 已卸载时给出移除入口，避免留下无法管理的死条目。
 */
export function ClaudePluginDetails({
  info,
  loading,
  onRescan,
  onRemove,
}: {
  info?: InstalledPluginInfo;
  loading: boolean;
  onRescan: () => void;
  onRemove?: () => void;
}) {
  const { t } = useI18n();

  if (loading) {
    return (
      <div className="flex justify-center py-4">
        <Spinner className="size-4" />
      </div>
    );
  }

  const components = info?.components;
  const empty =
    !components ||
    (components.skills.length === 0 &&
      components.commands.length === 0 &&
      components.agents.length === 0 &&
      components.mcpServers.length === 0 &&
      components.hooks.length === 0 &&
      components.unsupported.length === 0);

  return (
    <div className="space-y-3">
      {components ? (
        <>
          {info?.description && <p className="text-muted-foreground text-xs">{info.description}</p>}
          <Detail label={t('Skills')} items={components.skills} />
          <Detail label={t('Commands')} items={components.commands.map((name) => `/${name}`)} />
          <Detail label={t('Agent types')} items={components.agents} />
          <Detail
            label={t('MCP servers (run when a session starts)')}
            items={components.mcpServers.map((server) => `${server.name}: ${server.target}`)}
          />
          <Detail
            label={t('Hooks (run automatically on local sessions)')}
            items={components.hooks.map((hook) => `${hook.event}: ${hook.command}`)}
          />
          <Detail label={t('Not supported')} items={components.unsupported} />
          {empty && <p className="text-muted-foreground text-xs">{t('No supported components')}</p>}
        </>
      ) : (
        <p className="text-muted-foreground text-xs">{t('No longer installed in Claude Code')}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onRescan}>
          <RefreshCw />
          {t('Rescan')}
        </Button>
        {!components && onRemove && (
          <Button size="sm" variant="ghost" onClick={onRemove}>
            <Trash2 />
            {t('Remove')}
          </Button>
        )}
      </div>
    </div>
  );
}
