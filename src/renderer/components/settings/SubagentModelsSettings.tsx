import { ENSO_AGENT_TYPE_KEY } from '@shared/builtinAgents';
import {
  MODEL_STRENGTHS,
  type ModelStrength,
  normalizeStrengths,
  strengthLabels,
} from '@shared/collaboration';
import { SUBAGENT_MODELS_CONFIGURE_PROMPT } from '@shared/i18n';
import { pickModelCapabilityOverrides } from '@shared/modelCatalog';
import {
  formatSubagentModelGuide,
  inspectSubagentModels,
  type SubagentModelEntryStatus,
  type SubagentModelsInspection,
  type SubagentModelUnavailableReason,
} from '@shared/subagentModels';
import type { ModelProvider, ModelThinkingLevelOverride } from '@shared/types';
import { MODEL_THINKING_LEVEL_OVERRIDES } from '@shared/types';
import { Check, ChevronDown, CircleHelp, Plus, Trash2, X } from 'lucide-react';
import { useMemo } from 'react';
import { AskCodeKilnIcon } from '@/components/app/NavIcons';
import { ModelPicker } from '@/components/chat/ModelPicker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Popover, PopoverPopup, PopoverTrigger } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipPopup, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useMaterializedProviders, useUsableProviders } from '@/stores/modelDirectory/useProviders';
import { oauthCredentialContext, useOauthCredentialStore } from '@/stores/oauthCredentials';
import { useSettingsStore } from '@/stores/settings';

const isModelEnabled = (provider: ModelProvider, modelId: string): boolean =>
  provider.models.some((model) => model.id === modelId && model.enabled !== false);

// 继承项只做能力适配显示，不落成独立覆盖；只有用户操作才写入。
const ignoreInheritedNormalization = () => undefined;

function isReasoningOverride(value: unknown): value is 'on' | 'off' {
  return value === 'on' || value === 'off';
}

function isThinkingLevelOverride(value: unknown): value is ModelThinkingLevelOverride {
  return (
    typeof value === 'string' &&
    (MODEL_THINKING_LEVEL_OVERRIDES as readonly string[]).includes(value)
  );
}

const unavailableLabels: Record<SubagentModelUnavailableReason, [string, string]> = {
  'provider-missing': ['Provider unavailable', 'This provider no longer exists.'],
  'provider-disabled': ['Provider unavailable', 'This provider is disabled.'],
  'classifier-only': ['Model unavailable', 'This provider only supports classification.'],
  'model-missing': ['Model unavailable', 'This model is not in the provider catalog.'],
  'model-disabled': ['Model unavailable', 'This model is disabled.'],
  'api-key-missing': ['Missing credentials', 'Configure an API key for this provider.'],
  'oauth-account-missing': [
    'Missing credentials',
    'Sign in to an account that can use this model.',
  ],
  'oauth-credentials-loading': ['Checking credentials…', 'Waiting for account information.'],
  'oauth-credentials-error': ['Credential check failed', 'Could not load account information.'],
};

function EntryStatus({ status }: { status: SubagentModelEntryStatus }) {
  const { t } = useI18n();
  switch (status.kind) {
    case 'active':
      return status.missingGuidance ? (
        <Badge
          variant="secondary"
          title={t('Add a description or strength to guide model selection.')}
        >
          {t('No routing hint')}
        </Badge>
      ) : null;
    case 'disabled':
      return (
        <Badge variant="outline" title={t('This entry is excluded from routing.')}>
          {t('Disabled')}
        </Badge>
      );
    case 'duplicate':
      return (
        <Badge
          variant="warning"
          className="text-foreground"
          title={t(
            'An earlier entry uses the same model and thinking preset. Change the preset or remove this entry.'
          )}
        >
          {t('Duplicate · ignored')}
        </Badge>
      );
    case 'unavailable': {
      const [label, hint] = unavailableLabels[status.reason];
      return (
        <Badge
          variant={status.reason === 'oauth-credentials-loading' ? 'secondary' : 'warning'}
          className="text-foreground"
          title={t(hint)}
        >
          {t(label)}
        </Badge>
      );
    }
  }
}

function RoutingPreview({ inspection }: { inspection: SubagentModelsInspection }) {
  const { t } = useI18n();
  const { refs, summary } = inspection;
  const guide = useMemo(() => formatSubagentModelGuide(refs), [refs]);
  return (
    <Collapsible className="text-[calc(12rem/14)] text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
        <span className="font-medium text-foreground">
          {t('{{count}} active', { count: summary.active })}
        </span>
        {summary.distinctModels !== summary.active && (
          <span
            title={t('Counts each provider and model pair once, regardless of thinking preset.')}
          >
            {summary.distinctModels === 1
              ? t('(1 distinct model)')
              : t('({{count}} distinct models)', { count: summary.distinctModels })}
          </span>
        )}
        {summary.duplicate > 0 && (
          <Badge variant="warning" className="text-foreground">
            {summary.duplicate === 1
              ? t('1 duplicate')
              : t('{{count}} duplicates', { count: summary.duplicate })}
          </Badge>
        )}
        {summary.unavailable > 0 && (
          <Badge variant="warning" className="text-foreground">
            {t('{{count}} unavailable', { count: summary.unavailable })}
          </Badge>
        )}
        {summary.disabled > 0 && (
          <Badge variant="outline">{t('{{count}} disabled', { count: summary.disabled })}</Badge>
        )}
        <CollapsibleTrigger className="group ml-auto flex items-center gap-1 rounded px-1 py-1 hover:text-foreground focus-visible:ring-1">
          {t('Preview routing rules')}
          <ChevronDown
            aria-hidden
            className="size-3.5 motion-safe:transition-transform group-aria-expanded:rotate-180"
          />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel className="motion-reduce:transition-none">
        <div
          className="mt-1 space-y-2 rounded-[6px] bg-muted/50 p-2.5"
          data-slot="subagent-routing-preview"
        >
          {refs.length ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span>
                  {t('Model choices')} (<code className="text-[calc(11rem/14)]">model</code>)
                </span>
                {refs.map((ref) => (
                  <code
                    key={ref.name}
                    className="max-w-full rounded border bg-background px-1.5 py-0.5 text-foreground [overflow-wrap:anywhere]"
                  >
                    {ref.name}
                  </code>
                ))}
              </div>
              <div>
                {t('Routing guidance')} (<code className="text-[calc(11rem/14)]">modelGuide</code>)
              </div>
              <p className="whitespace-pre-wrap text-foreground leading-relaxed [overflow-wrap:anywhere]">
                {guide ||
                  t('Without descriptions or strengths, the main agent only sees model names.')}
              </p>
            </>
          ) : (
            <p>
              {t('No active models. Check the switches, model availability and credentials below.')}
            </p>
          )}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function StrengthPicker({
  tags,
  onChange,
}: {
  tags: ModelStrength[];
  onChange: (tags: ModelStrength[]) => void;
}) {
  const { t } = useI18n();
  const toggle = (tag: ModelStrength) =>
    onChange(tags.includes(tag) ? tags.filter((value) => value !== tag) : [...tags, tag]);
  const allSelected = tags.length === MODEL_STRENGTHS.length;
  return (
    <div
      role="group"
      aria-label={t('Model strengths')}
      className="flex flex-wrap items-center gap-1.5 text-[calc(11rem/14)]"
    >
      <Tooltip>
        <TooltipTrigger className="inline-flex items-center gap-1 rounded text-muted-foreground hover:text-foreground focus-visible:ring-1">
          {t('Model strengths')}
          <CircleHelp aria-hidden className="size-3" />
        </TooltipTrigger>
        <TooltipPopup className="max-w-64">
          {t(
            'A strength assigned to just one entry can route tasks directly. Use the description for scenarios, cost and caveats.'
          )}
        </TooltipPopup>
      </Tooltip>
      {tags.map((tag) => (
        <button
          key={tag}
          type="button"
          aria-pressed="true"
          onClick={() => toggle(tag)}
          className="inline-flex h-6 items-center gap-1 rounded-full border border-selection-border bg-selection px-2 font-medium text-selection-foreground hover:border-foreground/40 focus-visible:ring-1"
        >
          {t(strengthLabels[tag])}
          <X aria-hidden className="size-3" />
        </button>
      ))}
      <Popover>
        <PopoverTrigger className="inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-1">
          {!allSelected && <Plus aria-hidden className="size-3" />}
          {allSelected ? t('Edit strengths') : t('Add')}
        </PopoverTrigger>
        <PopoverPopup
          align="start"
          aria-label={t('Model strengths')}
          className="[&_[data-slot=popover-viewport]]:p-2"
        >
          <div className="grid grid-cols-3 gap-1 text-[calc(12rem/14)]">
            {MODEL_STRENGTHS.map((tag) => {
              const selected = tags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggle(tag)}
                  className="flex items-center gap-1 rounded px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-1 aria-pressed:bg-selection aria-pressed:font-medium aria-pressed:text-selection-foreground"
                >
                  <Check aria-hidden className={cn('size-3 shrink-0', !selected && 'invisible')} />
                  {t(strengthLabels[tag])}
                </button>
              );
            })}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

/**
 * 「允许子代理指定模型」：默认模型下方的集中配置区。
 * 打开开关后可添加「模型 + 选型描述」条目；描述随 spawn 下发,
 * 注入 subagent/coworker 工具的 model 参数说明,帮主 agent 按任务挑模型。
 */
export function SubagentModelsSettings() {
  const { t } = useI18n();
  const enabled = useSettingsStore((state) => state.subagentModelsEnabled);
  const entries = useSettingsStore((state) => state.subagentModels);
  const setEnabled = useSettingsStore((state) => state.setSubagentModelsEnabled);
  const addEntry = useSettingsStore((state) => state.addSubagentModel);
  const updateEntry = useSettingsStore((state) => state.updateSubagentModel);
  const removeEntry = useSettingsStore((state) => state.removeSubagentModel);
  const defaultModel = useSettingsStore((state) => state.defaultModel);
  const candidates = useUsableProviders();
  const allProviders = useMaterializedProviders();
  const oauthSnapshot = useOauthCredentialStore((state) => state.snapshot);
  const inspection = useMemo(
    () => inspectSubagentModels(entries, allProviders, oauthCredentialContext(oauthSnapshot)),
    [entries, allProviders, oauthSnapshot]
  );

  // 新条目的初始选择：全局默认模型可用则用它,否则第一个可用模型
  const seedSelection = useMemo((): { providerId: string; modelId: string } | null => {
    if (defaultModel) {
      const provider = candidates.find((entry) => entry.id === defaultModel.providerId);
      if (provider && isModelEnabled(provider, defaultModel.modelId)) return defaultModel;
    }
    for (const provider of candidates) {
      const model = provider.models.find((entry) => entry.enabled !== false);
      if (model) return { providerId: provider.id, modelId: model.id };
    }
    return null;
  }, [candidates, defaultModel]);

  const handleAiConfigure = () => {
    void window.electronAPI.window.summonAgent({
      typeKey: ENSO_AGENT_TYPE_KEY,
      prompt: t(SUBAGENT_MODELS_CONFIGURE_PROMPT),
    });
  };

  return (
    <section
      data-slot="subagent-models"
      className="space-y-[10px] border-t border-line pt-[20px] first-of-type:border-t-0 first-of-type:pt-0"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h4 className="font-medium text-[calc(14rem/14)] leading-[calc(20rem/14)]">
            {t('Let the agent pick subagent models')}
          </h4>
          <p className="mt-[2px] text-[calc(12rem/14)] leading-[calc(18rem/14)] text-muted-foreground">
            {t(
              'The main agent can pick one of these models when dispatching subagents or coworkers. The description tells it when to use each model.'
            )}{' '}
            {t('Applies to newly started conversations.')}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2.5 text-[calc(12rem/14)]"
            onClick={handleAiConfigure}
          >
            <AskCodeKilnIcon className="size-3.5 text-primary" />
            {t('Auto configure with AI')}
          </Button>
          <Switch
            aria-label={t('Let the agent pick subagent models')}
            checked={enabled}
            onCheckedChange={setEnabled}
          />
        </div>
      </div>

      {enabled && (
        <div className="space-y-2">
          {entries.length > 0 && <RoutingPreview inspection={inspection} />}
          {entries.map((entry) => {
            const tags = normalizeStrengths(entry.strengths);
            const status = inspection.byEntryId[entry.id];
            return (
              <div
                key={entry.id}
                data-slot="subagent-model-row"
                className={cn(
                  'flex flex-col gap-2 rounded-[6px] border p-2.5',
                  status.kind === 'disabled' && 'bg-muted/50 text-muted-foreground',
                  status.kind === 'duplicate' && 'border-warning/40 bg-warning/5'
                )}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Switch
                    data-slot="subagent-model-enabled"
                    aria-label={t('Enable subagent model')}
                    title={t('Make this model available to subagents')}
                    checked={entry.enabled !== false}
                    onCheckedChange={(enabled) => updateEntry(entry.id, { enabled })}
                  />
                  <div className="min-w-0 max-w-full rounded-[6px] border bg-background">
                    <ModelPicker
                      triggerClassName="max-w-full rounded-[6px] text-foreground"
                      providers={candidates}
                      providerId={entry.providerId}
                      modelId={entry.modelId}
                      modelCapabilityOverrides={pickModelCapabilityOverrides(entry)}
                      reasoningMode={
                        isReasoningOverride(entry.reasoning) ? entry.reasoning : 'follow'
                      }
                      reasoningEnabled={entry.reasoning === 'on'}
                      thinkingLevel={
                        isThinkingLevelOverride(entry.thinkingLevel)
                          ? entry.thinkingLevel
                          : 'medium'
                      }
                      onReasoningModeChange={(mode, level) => {
                        if (mode === 'follow') {
                          updateEntry(entry.id, { reasoning: undefined, thinkingLevel: undefined });
                        } else if (mode === 'on' && !isThinkingLevelOverride(entry.thinkingLevel)) {
                          updateEntry(entry.id, { reasoning: 'on', thinkingLevel: level });
                        } else {
                          updateEntry(entry.id, { reasoning: mode });
                        }
                      }}
                      onSelect={(providerId, modelId) =>
                        updateEntry(entry.id, {
                          providerId,
                          modelId,
                          ...(tags.length &&
                          (providerId !== entry.providerId || modelId !== entry.modelId)
                            ? { strengths: undefined }
                            : {}),
                        })
                      }
                      onReasoningChange={(reasoningEnabled) =>
                        updateEntry(entry.id, { reasoning: reasoningEnabled ? 'on' : 'off' })
                      }
                      onThinkingChange={(thinkingLevel) => updateEntry(entry.id, { thinkingLevel })}
                      onReasoningNormalize={
                        isReasoningOverride(entry.reasoning)
                          ? (reasoningEnabled) =>
                              updateEntry(entry.id, {
                                reasoning: reasoningEnabled ? 'on' : 'off',
                              })
                          : ignoreInheritedNormalization
                      }
                      onThinkingNormalize={
                        isThinkingLevelOverride(entry.thinkingLevel)
                          ? (thinkingLevel) => updateEntry(entry.id, { thinkingLevel })
                          : ignoreInheritedNormalization
                      }
                    />
                  </div>
                  <EntryStatus status={status} />
                  <Button
                    type="button"
                    aria-label={t('Remove subagent model')}
                    variant="ghost"
                    size="icon"
                    className="ml-auto h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => removeEntry(entry.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <Textarea
                  rows={1}
                  value={entry.description}
                  aria-label={t('Routing description')}
                  placeholder={t('When to use it, e.g. cheap and fast for simple subtasks')}
                  className="[&_textarea]:max-h-28 [&_textarea]:min-h-[calc(32rem/14)] [&_textarea]:resize-none [&_textarea]:py-1.5"
                  onChange={(event) => updateEntry(entry.id, { description: event.target.value })}
                />
                <StrengthPicker
                  tags={tags}
                  onChange={(strengths) => updateEntry(entry.id, { strengths })}
                />
              </div>
            );
          })}

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-[calc(12rem/14)]"
            disabled={!seedSelection}
            onClick={() => {
              if (seedSelection) addEntry({ ...seedSelection, description: '' });
            }}
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            {t('Add model')}
          </Button>
          {!seedSelection && (
            <p className="text-muted-foreground text-[calc(12rem/14)]">
              {t('Enable a model and configure valid provider credentials first.')}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
