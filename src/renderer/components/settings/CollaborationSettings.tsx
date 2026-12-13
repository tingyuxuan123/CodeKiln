import {
  COLLABORATION_LIMITS,
  COLLABORATION_MODES,
  normalizeCollaboration,
} from '@shared/collaboration';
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
import { SettingsRow } from './SettingsLayout';

const strategies = {
  off: ['Off', 'Work in the main conversation. Existing runs can still finish.'],
  smart: [
    'Smart collaboration',
    'Handle small tasks directly. Split complex work by specialty and verify the result.',
  ],
  deep: [
    'Deep collaboration',
    'Compare independent approaches on difficult tasks before sharing conclusions. May use more tokens.',
  ],
} as const;

const preferences = [
  ['preferDifferent', 'Prefer complementary models'],
  ['review', 'Request independent review for important changes'],
  ['reuse', 'Reuse collaborators for follow-ups'],
  ['peerMessages', 'Allow direct messages between collaborators'],
] as const;

const limits = [
  ['maxParallel', 'Parallel agents'],
  ['maxRevisions', 'Follow-ups per agent'],
  ['maxRuns', 'Runs per request'],
] as const;

export function CollaborationSettings() {
  const { t } = useI18n();
  const policy = normalizeCollaboration(useSettingsStore((s) => s.collaboration));
  const update = useSettingsStore((s) => s.setCollaboration);
  return (
    <section data-slot="collaboration-settings" className="space-y-3">
      <SettingsRow
        title={t('Multi-model collaboration')}
        description={t(strategies[policy.mode][1])}
        control={
          <div
            role="group"
            aria-label={t('Multi-model collaboration')}
            className="flex rounded-lg bg-muted p-0.5"
          >
            {COLLABORATION_MODES.map((mode) => (
              <button
                type="button"
                key={mode}
                aria-pressed={policy.mode === mode}
                onClick={() => update({ mode })}
                className="rounded-md px-2.5 py-1.5 text-[calc(12rem/14)] text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs focus-visible:ring-1"
              >
                {t(strategies[mode][0])}
              </button>
            ))}
          </div>
        }
      />
      {policy.mode !== 'off' && (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-x-6 gap-y-3 text-[calc(13rem/14)]">
            {preferences.map(([key, label]) => (
              <label key={key} className="flex cursor-pointer items-center justify-between gap-3">
                {t(label)}
                <Switch
                  aria-label={t(label)}
                  checked={policy[key]}
                  onCheckedChange={(checked) => update({ [key]: checked })}
                />
              </label>
            ))}
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-3 pt-2">
            {limits.map(([key, label]) => {
              const [low, high] = COLLABORATION_LIMITS[key];
              const items = Array.from({ length: high - low + 1 }, (_, i) => i + low).map((n) => ({
                value: String(n),
                label: n === 0 ? t(key === 'maxRuns' ? 'Unlimited' : 'Off') : String(n),
              }));
              return (
                <div key={key} className="space-y-1.5">
                  <div className="text-muted-foreground text-[calc(12rem/14)]">{t(label)}</div>
                  <Select
                    items={items}
                    value={String(policy[key])}
                    onValueChange={(value) => {
                      if (value !== null) update({ [key]: Number(value) });
                    }}
                  >
                    <SelectTrigger aria-label={t(label)} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {items.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              );
            })}
          </div>
          <p className="text-[calc(12rem/14)] leading-relaxed text-muted-foreground">
            {t(
              'Each new user message resets the run and follow-up limits. Follow-ups include fixes and rechecks. Steering a running agent does not count. These are not spending limits.'
            )}
          </p>
        </>
      )}
    </section>
  );
}
