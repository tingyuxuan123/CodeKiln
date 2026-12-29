import { clampProjectThinkingLevel, visibleThinkingLevels } from '@shared/modelThinking';
import {
  MAX_ACTIVE_WORKERS_RANGE,
  MAX_WORKERS_PER_SWARM_RANGE,
  normalizeSwarmSettings,
  parseSwarmThinking,
  type WorkerKind,
} from '@shared/swarm';
import type { ModelProvider } from '@shared/types';
import { type AgentControlThinkingLevel, THINKING_LEVELS } from '@shared/types/agent';
import { useEffect } from 'react';
import { LEVEL_LABEL_KEYS, resolvePickerCapabilities } from '@/components/chat/ModelPicker';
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
import { useModelMeta } from '@/stores/modelMeta';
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

function RoleThinkingSelect({
  kind,
  label,
  model,
  value,
  providers,
}: {
  kind: WorkerKind;
  label: string;
  model: string | null;
  value: AgentControlThinkingLevel | null;
  providers: ModelProvider[];
}) {
  const { t } = useI18n();
  const update = useSettingsStore((s) => s.updateSwarmSettings);
  const slash = model?.indexOf('/') ?? -1;
  const providerId = slash > 0 ? model?.slice(0, slash) : undefined;
  const modelId = model?.slice(slash + 1);
  const provider = providers.find((p) => p.id === providerId);
  const row = provider?.models.find((m) => m.id === modelId);
  const meta = useModelMeta(provider);
  const capability = resolvePickerCapabilities(provider, row, row && meta[row.id]);
  // 跟随时协调者尚未确定；目录未就绪也不能把已选档位当成非法值写回。
  const levels = !row
    ? THINKING_LEVELS
    : capability.reasoning === false
      ? []
      : visibleThinkingLevels(capability.thinkingLevels);
  const normalized =
    !row || !value || value === 'off'
      ? value
      : capability.reasoning === false || capability.declaredThinkingLevels?.length === 0
        ? 'off'
        : clampProjectThinkingLevel(value, capability.declaredThinkingLevels);
  useEffect(() => {
    if (normalized !== value) update({ roleDefaultThinking: { [kind]: normalized } });
  }, [kind, normalized, update, value]);
  const items = [
    { value: FOLLOW_COORDINATOR_VALUE, label: t('Follow coordinator') },
    { value: 'off', label: t('Off') },
    ...levels.map((level) => ({ value: level, label: t(LEVEL_LABEL_KEYS[level]) })),
  ];
  // OAuth 元数据未到时只额外展示已保存的高档，保证触发器和弹层都有对应选项。
  if (normalized && normalized !== 'off' && !levels.includes(normalized)) {
    items.push({ value: normalized, label: t(LEVEL_LABEL_KEYS[normalized]) });
  }
  return (
    <Select
      items={items}
      value={normalized ?? FOLLOW_COORDINATOR_VALUE}
      onValueChange={(next) => {
        if (next !== null) update({ roleDefaultThinking: { [kind]: parseSwarmThinking(next) } });
      }}
    >
      <SelectTrigger aria-label={`${label} · ${t('Thinking level')}`} className="min-w-0">
        <span className="shrink-0 text-muted-foreground">{t('Thinking level')}</span>
        <SelectValue className="text-right" />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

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
                    <RoleThinkingSelect
                      kind={kind}
                      label={label}
                      model={swarm.roleDefaultModels[kind]}
                      value={swarm.roleDefaultThinking[kind]}
                      providers={providers}
                    />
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
