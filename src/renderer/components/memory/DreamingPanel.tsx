import type { DreamBranchInfo, DreamStatusView } from '@shared/contextMemoryIpc';
import type { DreamStrategy } from '@shared/memory/dreamPolicy';
import { directMemberRef, findVirtualModel } from '@shared/virtualModels';
import { Play, Sparkles } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { MODEL_PICKER_FORM_TRIGGER_CLASS, ModelPicker } from '@/components/chat/ModelPicker';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useUsableProviders } from '@/stores/modelDirectory/useProviders';
import { useSettingsStore } from '@/stores/settings';

// 做梦偏好独立保存。当前模型（含临时回退）只在选择器展示和运行时钳位。
const ignoreDreamNormalization = () => undefined;

const STRATEGY_LABEL: Record<DreamStrategy, string> = {
  off: 'Off',
  notes: 'Notes only',
  notes_and_branch: 'Notes and branch',
};

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${totalSec}s`;
}

function Section({
  title,
  children,
  dataSlot,
}: {
  title: string;
  children: ReactNode;
  dataSlot?: string;
}) {
  return (
    <section className="space-y-2" data-slot={dataSlot}>
      <h3 className="px-0.5 font-medium text-[calc(12.5rem/14)] text-muted-foreground">{title}</h3>
      <div className="divide-y divide-line rounded-lg bg-muted/40">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-10 flex-col gap-1.5 px-4 py-3 text-[calc(12.5rem/14)] sm:flex-row sm:items-start sm:gap-4">
      <div className="w-36 shrink-0 text-muted-foreground">{label}</div>
      <div className="min-w-0 flex-1 break-words text-foreground/90">{children}</div>
    </div>
  );
}

export function DreamingPanel({
  projectId,
  refreshNonce = 0,
}: {
  projectId: string | null;
  refreshNonce?: number;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<DreamStatusView | null>(null);
  const [branches, setBranches] = useState<DreamBranchInfo | null>(null);
  const [strategy, setStrategy] = useState<DreamStrategy>('off');
  const [branch, setBranch] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dreamModel = useSettingsStore((s) => s.dreamModel);
  const setDreamModel = useSettingsStore((s) => s.setDreamModel);
  const dreamReasoning = useSettingsStore((s) => s.dreamReasoning);
  const setDreamReasoning = useSettingsStore((s) => s.setDreamReasoning);
  const compactModel = useSettingsStore((s) => s.smartCompactModel);
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const virtualModels = useSettingsStore((s) => s.virtualModels);
  const candidates = useUsableProviders();
  // 与 Main 的 resolveDreamModel 对齐。即使跟随，也要按实际成员展示支持的档位。
  const effectiveModel = [dreamModel, compactModel, defaultModel]
    .flatMap((ref) => {
      if (!ref) return [];
      const virtual = findVirtualModel(virtualModels, ref);
      return virtual?.enabled ? [directMemberRef(virtual), virtual.primary] : [ref];
    })
    .find((ref) =>
      candidates.some((p) => p.id === ref.providerId && p.models.some((m) => m.id === ref.modelId))
    );
  const followsDefault = !dreamModel || effectiveModel !== dreamModel;

  const load = useCallback(async () => {
    if (!projectId) {
      setStatus(null);
      setBranches(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [statusRes, branchRes] = await Promise.all([
        window.electronAPI.dreaming.status(projectId),
        window.electronAPI.dreaming.branches(projectId),
      ]);
      if (!statusRes.ok) {
        setError(statusRes.error);
        setStatus(null);
      } else {
        setStatus(statusRes.status);
        setStrategy(statusRes.status.config.strategy);
        setBranch(statusRes.status.config.branch ?? '');
      }
      if (branchRes.ok) {
        setBranches(branchRes.branches);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void refreshNonce;
    void load();
  }, [load, refreshNonce]);

  useEffect(() => {
    if (!projectId) return;
    const unsubscribe = window.electronAPI.dreaming.onChanged((event) => {
      if (!event.projectId || event.projectId === projectId) {
        void load();
      }
    });
    return () => {
      unsubscribe();
    };
  }, [projectId, load]);

  const handleSaveConfig = async (nextStrategy: DreamStrategy, nextBranch: string) => {
    if (!projectId) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const payload =
        nextStrategy === 'notes_and_branch' && nextBranch
          ? { projectId, strategy: nextStrategy, branch: nextBranch }
          : { projectId, strategy: nextStrategy };
      const res = await window.electronAPI.dreaming.configure(payload);
      if (!res.ok) {
        setError(res.error);
      } else {
        setStrategy(res.config.strategy);
        setBranch(res.config.branch ?? '');
        setFeedback(t('Dreaming configuration updated.'));
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    if (!projectId) return;
    setRunning(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await window.electronAPI.dreaming.run(projectId);
      if (!res.ok) {
        setError(res.error);
      } else {
        const label =
          res.state === 'started'
            ? t('Dream run started.')
            : res.state === 'queued'
              ? t('Dream run queued.')
              : t('A dream run is already in progress.');
        setFeedback(res.runId ? `${label} (${res.runId})` : label);
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  if (!projectId) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg bg-muted/35 px-6 py-12 text-center">
        <Sparkles className="mb-2.5 size-5 text-muted-foreground" aria-hidden />
        <p className="text-[calc(12.5rem/14)] text-muted-foreground">
          {t('Select a local project to configure and run dreaming.')}
        </p>
      </div>
    );
  }

  const branchInfo = branches ?? status?.branchCandidates ?? null;
  const branchOptions = Array.from(
    new Set([...(branchInfo?.candidates ?? []), ...(branch ? [branch] : [])])
  );
  const branchItems = Object.fromEntries(branchOptions.map((ref) => [ref, ref]));
  const strategyOrder: DreamStrategy[] = ['off', 'notes', 'notes_and_branch'];
  const isRunning = Boolean(status?.state.running);

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="rounded-lg bg-destructive/10 px-4 py-2.5 text-[calc(12.5rem/14)] text-destructive"
        >
          {error}
        </div>
      )}
      {feedback && (
        <div
          role="status"
          className="rounded-lg bg-muted/50 px-4 py-2.5 text-[calc(12.5rem/14)] text-foreground"
        >
          {feedback}
        </div>
      )}

      <Section title={t('Dreaming policy')}>
        <div className="space-y-3 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t('Strategy')}>
              {strategyOrder.map((opt) => {
                const disabled =
                  saving ||
                  loading ||
                  (opt === 'notes_and_branch' && status ? !status.isGitRepo : false);
                const checked = strategy === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    disabled={disabled}
                    onClick={() => {
                      setStrategy(opt);
                      if (opt !== 'notes_and_branch') {
                        void handleSaveConfig(opt, '');
                      }
                    }}
                    className={cn(
                      'h-7 rounded-[5px] px-2.5 text-[calc(12rem/14)] transition-colors disabled:opacity-40',
                      checked
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                  >
                    {t(STRATEGY_LABEL[opt])}
                  </button>
                );
              })}
            </div>
            {strategy === 'notes_and_branch' && (
              <Button
                variant="outline"
                size="sm"
                disabled={saving || loading}
                onClick={() => void handleSaveConfig(strategy, branch)}
                data-slot="dream-save-config"
              >
                {t('Apply')}
              </Button>
            )}
          </div>

          {status && !status.isGitRepo && (
            <p className="text-[calc(11.5rem/14)] text-muted-foreground">
              {t('This project is not a Git repository; only notes-based dreaming is available.')}
            </p>
          )}

          {strategy === 'notes_and_branch' && status?.isGitRepo && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {branchOptions.length > 0 ? (
                <Select
                  items={branchItems}
                  value={branch}
                  onValueChange={(value) => setBranch(String(value ?? ''))}
                >
                  <SelectTrigger className="w-60" data-slot="dream-branch-trigger">
                    <SelectValue placeholder={t('Select a local branch')} />
                  </SelectTrigger>
                  <SelectPopup>
                    {branchOptions.map((ref) => (
                      <SelectItem key={ref} value={ref}>
                        {ref}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : (
                <span className="text-[calc(12rem/14)] text-muted-foreground">
                  {t('No local branch candidates detected.')}
                </span>
              )}
              <span
                className={cn(
                  'text-[calc(11.5rem/14)]',
                  branchInfo?.reliable ? 'text-muted-foreground' : 'text-warning-foreground'
                )}
              >
                {branchInfo?.reliable
                  ? t('Reliable branch candidates')
                  : t('Unreliable branch detection — confirm branch manually')}
              </span>
            </div>
          )}
        </div>

        <Row label={t('Dream model')}>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {candidates.length > 0 ? (
                <div className="w-full max-w-sm">
                  <ModelPicker
                    providers={candidates}
                    providerId={effectiveModel?.providerId ?? candidates[0].id}
                    modelId={effectiveModel?.modelId ?? candidates[0].models[0]?.id ?? ''}
                    reasoningEnabled={dreamReasoning.reasoningEnabled}
                    thinkingLevel={dreamReasoning.thinkingLevel}
                    triggerLabel={followsDefault ? t('Follows the default model') : undefined}
                    side="bottom"
                    triggerClassName={MODEL_PICKER_FORM_TRIGGER_CLASS}
                    onSelect={(providerId, modelId) => setDreamModel({ providerId, modelId })}
                    onReasoningNormalize={ignoreDreamNormalization}
                    onThinkingNormalize={ignoreDreamNormalization}
                    onReasoningChange={(reasoningEnabled) =>
                      setDreamReasoning({
                        ...useSettingsStore.getState().dreamReasoning,
                        reasoningEnabled,
                      })
                    }
                    onThinkingChange={(thinkingLevel) =>
                      setDreamReasoning({
                        ...useSettingsStore.getState().dreamReasoning,
                        thinkingLevel,
                      })
                    }
                  />
                </div>
              ) : (
                <span className="text-[calc(12rem/14)] text-muted-foreground">
                  {t('No usable model providers configured.')}
                </span>
              )}
              {dreamModel && (
                <Button variant="ghost" size="sm" onClick={() => setDreamModel(null)}>
                  {t('Follow default model')}
                </Button>
              )}
            </div>
            {dreamModel && followsDefault && (
              <p className="text-[calc(11.5rem/14)] text-muted-foreground">
                {t('Selected model is unavailable — falls back to the default model.')}
              </p>
            )}
          </div>
        </Row>
      </Section>

      <Section title={t('Manual')}>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <Button
            size="sm"
            onClick={() => void handleRunNow()}
            disabled={running || loading}
            data-slot="dream-run-now"
          >
            <Play className="size-3.5" />
            {t('Run dream now')}
          </Button>
          <span className="flex-1 text-[calc(12rem/14)] text-muted-foreground">
            {t(
              'Synthesize project notes and optional branch history into an immutable versioned wiki.'
            )}
          </span>
        </div>
      </Section>

      {status && (
        <Section title={t('Dreaming status')} dataSlot="dream-status-card">
          <Row label={t('Dreaming status')}>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 font-medium',
                  isRunning ? 'text-info' : 'text-foreground/90'
                )}
              >
                <span aria-hidden className="size-1.5 rounded-full bg-current" />
                {isRunning ? t('Running') : t('Idle')}
              </span>
              {status.inCooldown && (
                <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[calc(11rem/14)] text-warning-foreground">
                  {t('Cooldown')}: {formatDurationMs(status.cooldownRemainingMs)}
                </span>
              )}
              {status.state.pending.manual && (
                <span className="text-[calc(11.5rem/14)] text-muted-foreground">
                  {t('Manual pending')}
                </span>
              )}
              {status.state.pending.auto && (
                <span className="text-[calc(11.5rem/14)] text-muted-foreground">
                  {t('Auto pending')}
                </span>
              )}
            </div>
            {status.state.running && (
              <p className="mt-1 text-[calc(11.5rem/14)] text-muted-foreground">
                {t('Active run')}: <code>{status.state.running.run_id}</code> (
                {status.state.running.manual ? t('manual') : t('auto')})
              </p>
            )}
          </Row>
          <Row label={t('Last outcome')}>
            {status.state.last_result
              ? status.state.last_result.kind === 'published'
                ? `${t('Published')} v${status.state.last_result.version}`
                : `${t('No publish')}: ${status.state.last_result.detail}`
              : '—'}
          </Row>
          <Row label={t('Last run ID')}>
            <span className="font-mono text-[calc(12rem/14)]">
              {status.state.last_run_id ?? '—'}
            </span>
          </Row>
          <Row label={t('Last auto finish')}>
            <span className="tabular-nums">{status.state.last_auto_finished ?? '—'}</span>
          </Row>
          <Row label={t('Project key')}>
            <span className="font-mono text-[calc(12rem/14)]" title={status.projectKey}>
              {status.projectKey.length > 16
                ? `${status.projectKey.slice(0, 12)}…`
                : status.projectKey}
            </span>
          </Row>
        </Section>
      )}
    </div>
  );
}
