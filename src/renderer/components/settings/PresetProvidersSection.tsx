import { PRESET_PROVIDERS } from '@shared/presetProviders';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings';
import { ProviderMark } from './ProviderMark';
import { SETTINGS_PANEL_CARD_CLASS, SettingsSection } from './SettingsLayout';
import { usePresetProviderActions } from './usePresetProviderActions';

/**
 * 预设服务商发现区：只展示尚未配置的本机服务，用户点一次启用即可加入「已配置提供商」。
 * 已配置的预设会直接归入上方「已配置提供商」管理（保留改端口与单条刷新），
 * 避免同一个本机服务在页面里重复出现两份。
 */
export function PresetProvidersSection() {
  const { t } = useI18n();
  const providers = useSettingsStore((state) => state.providers);
  const { busyId, errors, enable } = usePresetProviderActions();

  const available = PRESET_PROVIDERS.filter(
    (preset) => !providers.some((provider) => provider.catalogId === preset.id)
  );

  if (available.length === 0) return null;

  return (
    <SettingsSection
      rowId="providers.presets"
      title={t('Preset providers')}
      description={t(
        'Preset providers are local services this app already knows how to reach. Enabling one fetches its model list and adds it as a normal provider.'
      )}
    >
      <div className={cn(SETTINGS_PANEL_CARD_CLASS, 'divide-y divide-line/80 overflow-hidden')}>
        {available.map((preset) => {
          const busy = busyId === preset.id;
          const error = errors[preset.id] ?? null;
          return (
            <div
              key={preset.id}
              className="flex items-start justify-between gap-3 px-3.5 py-3 transition-colors hover:bg-accent/40"
              data-preset-row={preset.name}
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span className="mt-[2px] flex size-4 shrink-0 items-center justify-center">
                  <ProviderMark
                    id={preset.id}
                    label={preset.name}
                    className="size-4 shrink-0 text-foreground"
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[calc(13rem/14)] font-medium leading-[calc(20rem/14)] text-foreground">
                    {preset.name}
                  </div>
                  <p className="mt-0.5 truncate text-[calc(12rem/14)] leading-[calc(18rem/14)] text-muted-foreground">
                    {preset.baseUrl}
                  </p>
                  {error && (
                    <p
                      role="status"
                      className="mt-1 break-words text-[calc(12rem/14)] text-destructive"
                    >
                      {error}
                    </p>
                  )}
                </div>
              </div>
              <div className="-mt-0.5 flex shrink-0 items-center">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void enable(preset)}
                >
                  {busy && <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  {t('Enable')}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </SettingsSection>
  );
}
