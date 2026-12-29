import {
  MAX_ACTIVE_WORKERS_RANGE,
  MAX_WORKERS_PER_SWARM_RANGE,
  normalizeSwarmSettings,
} from '@shared/swarm';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n';
import { useUsableProviders } from '@/stores/modelDirectory/useProviders';
import { useSettingsStore } from '@/stores/settings';
import { NewSessionBadge } from './NewSessionBadge';
import { SettingsRow } from './SettingsLayout';

const FOLLOW_COORDINATOR_VALUE = '__follow__';

function workerCounts({ min, max }: { min: number; max: number }) {
  return Array.from({ length: max - min + 1 }, (_, index) => {
    const value = String(min + index);
    return { value, label: value };
  });
}

const activeWorkerItems = workerCounts(MAX_ACTIVE_WORKERS_RANGE);
const totalWorkerItems = workerCounts(MAX_WORKERS_PER_SWARM_RANGE);

export function SwarmSettings() {
  const { t } = useI18n();
  const swarm = normalizeSwarmSettings(useSettingsStore((s) => s.swarm));
  const updateSwarm = useSettingsStore((s) => s.updateSwarmSettings);
  const providers = useUsableProviders();
  const roles = [
    ['general', t('General execution (general)')],
    ['readonly', t('Read-only research (readonly)')],
    ['verifier', t('Verification (verifier)')],
  ] as const;

  const modelItems: { value: string; label: string }[] = [
    { value: FOLLOW_COORDINATOR_VALUE, label: t('Follow coordinator / Auto-select') },
  ];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      if (model.enabled === false) continue;
      modelItems.push({
        value: `${provider.id}/${model.id}`,
        label: `${provider.name} / ${model.label || model.id}`,
      });
    }
  }

  return (
    <section data-slot="swarm-settings" className="space-y-3">
      <SettingsRow
        rowId="agents.swarm"
        title={
          <span className="inline-flex items-center gap-1.5">
            {t('Swarm multi-agent mode')}
            <NewSessionBadge />
          </span>
        }
        description={t(
          'Let the coordinator dispatch parallel workers in isolated working copies via /skill:swarm. Applies to new conversations.'
        )}
        control={
          <Switch
            aria-label={t('Swarm multi-agent mode')}
            checked={swarm.enabled}
            onCheckedChange={(enabled) => updateSwarm({ enabled })}
          />
        }
      />

      {swarm.enabled && (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3 pt-1">
            <div className="space-y-1.5">
              <div className="text-[calc(12rem/14)] text-muted-foreground">
                {t('Max active workers')}
              </div>
              <Select
                items={activeWorkerItems}
                value={String(swarm.maxActiveWorkers)}
                onValueChange={(value) => {
                  if (value !== null) updateSwarm({ maxActiveWorkers: Number(value) });
                }}
              >
                <SelectTrigger aria-label={t('Max active workers')} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {activeWorkerItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <div className="space-y-1.5">
              <div className="text-[calc(12rem/14)] text-muted-foreground">
                {t('Max workers per swarm')}
              </div>
              <Select
                items={totalWorkerItems}
                value={String(swarm.maxWorkersPerSwarm)}
                onValueChange={(value) => {
                  if (value !== null) updateSwarm({ maxWorkersPerSwarm: Number(value) });
                }}
              >
                <SelectTrigger aria-label={t('Max workers per swarm')} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {totalWorkerItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>
          <fieldset className="min-w-0 space-y-2">
            <legend className="font-medium text-[calc(13rem/14)]">
              {t('Default models by role')}
            </legend>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
              {roles.map(([kind, label]) => {
                const current = swarm.roleDefaultModels[kind] ?? FOLLOW_COORDINATOR_VALUE;
                // 目录可能尚未就绪，失效值只在原槽位展示，允许用户主动切回跟随。
                const unavailable = !modelItems.some((item) => item.value === current);
                const items = unavailable
                  ? [...modelItems, { value: current, label: `${t('Unavailable')} · ${current}` }]
                  : modelItems;
                return (
                  <div key={kind} className="min-w-0 space-y-1.5">
                    <div className="text-[calc(12rem/14)] text-muted-foreground">{label}</div>
                    <Select
                      items={items}
                      value={current}
                      onValueChange={(value) => {
                        if (value === null) return;
                        updateSwarm({
                          roleDefaultModels: {
                            [kind]: value === FOLLOW_COORDINATOR_VALUE ? null : value,
                          },
                        });
                      }}
                    >
                      <SelectTrigger
                        aria-label={label}
                        className="min-w-0"
                        title={swarm.roleDefaultModels[kind] ?? items[0].label}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup className="max-w-[min(420px,90vw)]">
                        {items.map((item) => (
                          <SelectItem
                            key={item.value}
                            value={item.value}
                            disabled={unavailable && item.value === current}
                          >
                            <span className="block truncate" title={item.label}>
                              {item.label}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                );
              })}
            </div>
            <p className="text-[calc(12rem/14)] leading-[calc(18rem/14)] text-muted-foreground">
              {t(
                'The coordinator can choose a model for each worker from the subagent model pool. Fixed agent type models take precedence over role defaults.'
              )}
            </p>
          </fieldset>
        </>
      )}
    </section>
  );
}
