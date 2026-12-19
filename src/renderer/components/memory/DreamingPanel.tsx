import type { DreamBranchInfo, DreamStatusView } from '@shared/contextMemoryIpc';
import type { DreamStrategy } from '@shared/memory/dreamPolicy';
import { Play, RefreshCw, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { MODEL_PICKER_FORM_TRIGGER_CLASS, ModelPicker } from '@/components/chat/ModelPicker';
import { Badge } from '@/components/ui/badge';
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

export function DreamingPanel({ projectId }: { projectId: string | null }) {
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
  const candidates = useUsableProviders();
  const selectedProvider = dreamModel
    ? candidates.find((entry) => entry.id === dreamModel.providerId)
    : undefined;
  const selectedModel = selectedProvider?.models.find((entry) => entry.id === dreamModel?.modelId);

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
    void load();
  }, [load]);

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
      <div className="flex flex-col items-center justify-center rounded-xl border border-line border-dashed bg-card/40 px-6 py-12 text-center">
        <div className="mb-3 flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
          <Sparkles className="size-5" aria-hidden />
        </div>
        <p className="text-[calc(13rem/14)] text-muted-foreground">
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
  const strategyItems = {
    off: t(STRATEGY_LABEL.off),
    notes: t(STRATEGY_LABEL.notes),
    notes_and_branch: t(STRATEGY_LABEL.notes_and_branch),
  };

  const isRunning = Boolean(status?.state.running);

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-[calc(12.5rem/14)] text-destructive"
        >
          {error}
        </div>
      )}
      {feedback && (
        <div
          role="status"
          className="rounded-xl border border-line bg-card px-4 py-2.5 text-[calc(12.5rem/14)] text-foreground"
        >
          {feedback}
        </div>
      )}

      {/* 卡片 1：运行状态与操作 */}
      <section
        className="overflow-hidden rounded-xl border border-line bg-card"
        data-slot="dream-status-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/80">
              <Sparkles className="size-4.5" aria-hidden />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold text-[calc(14.5rem/14)] text-foreground">
                  {t('Dreaming status')}
                </h3>
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 font-medium text-[calc(11.5rem/14)]',
                    isRunning ? 'text-info' : 'text-muted-foreground'
                  )}
                >
                  <span aria-hidden className="size-1.5 rounded-full bg-current" />
                  <span>{isRunning ? t('Running') : t('Idle')}</span>
                </span>
                {status?.inCooldown && (
                  <Badge variant="warning" size="sm">
                    {t('Cooldown')}: {formatDurationMs(status.cooldownRemainingMs)}
                  </Badge>
                )}
                {status?.state.pending.manual && (
                  <Badge variant="secondary" size="sm">
                    {t('Manual pending')}
                  </Badge>
                )}
                {status?.state.pending.auto && (
                  <Badge variant="secondary" size="sm">
                    {t('Auto pending')}
                  </Badge>
                )}
              </div>
              <p className="text-[calc(12rem/14)] text-muted-foreground">
                {status?.state.running
                  ? `${t('Active run')}: ${status.state.running.run_id} (${
                      status.state.running.manual ? t('manual') : t('auto')
                    })`
                  : t(
                      'Synthesize project notes and optional branch history into an immutable versioned wiki.'
                    )}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => void load()}
              disabled={loading}
              aria-label={t('Refresh')}
              title={t('Refresh')}
            >
              <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
            </Button>
            <Button
              size="sm"
              onClick={() => void handleRunNow()}
              disabled={running || loading}
              data-slot="dream-run-now"
            >
              <Play className="size-3.5" />
              {t('Run dream now')}
            </Button>
          </div>
        </div>

        {status && (
          <dl className="grid grid-cols-2 divide-y divide-line border-line border-t bg-muted/25 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            <div className="px-4 py-3">
              <dt className="text-[calc(11rem/14)] text-muted-foreground">{t('Last outcome')}</dt>
              <dd className="mt-0.5 truncate font-medium text-[calc(12.5rem/14)] text-foreground">
                {status.state.last_result
                  ? status.state.last_result.kind === 'published'
                    ? `${t('Published')} v${status.state.last_result.version}`
                    : `${t('No publish')}: ${status.state.last_result.detail}`
                  : '—'}
              </dd>
            </div>
            <div className="px-4 py-3">
              <dt className="text-[calc(11rem/14)] text-muted-foreground">{t('Last run ID')}</dt>
              <dd className="mt-0.5 truncate font-mono text-[calc(12rem/14)] text-foreground">
                {status.state.last_run_id ?? '—'}
              </dd>
            </div>
            <div className="px-4 py-3">
              <dt className="text-[calc(11rem/14)] text-muted-foreground">
                {t('Last auto finish')}
              </dt>
              <dd className="mt-0.5 truncate text-[calc(12rem/14)] text-foreground tabular-nums">
                {status.state.last_auto_finished ?? '—'}
              </dd>
            </div>
            <div className="px-4 py-3">
              <dt className="text-[calc(11rem/14)] text-muted-foreground">{t('Project key')}</dt>
              <dd className="mt-0.5 truncate font-mono text-[calc(12rem/14)] text-foreground">
                {status.projectKey}
              </dd>
            </div>
          </dl>
        )}
      </section>

      {/* 卡片 2：策略与模型配置 */}
      <section className="divide-y divide-line rounded-xl border border-line bg-card">
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium text-[calc(13.5rem/14)] text-foreground">{t('Strategy')}</p>
            <p className="text-[calc(12rem/14)] text-muted-foreground">
              {status && !status.isGitRepo
                ? t('This project is not a Git repository; only notes-based dreaming is available.')
                : t('Dreaming policy')}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Select
              items={strategyItems}
              value={strategy}
              onValueChange={(value) => {
                const next = value as DreamStrategy;
                setStrategy(next);
                if (next !== 'notes_and_branch') {
                  void handleSaveConfig(next, '');
                }
              }}
            >
              <SelectTrigger className="w-48" data-slot="dream-strategy-trigger">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="off">{t(STRATEGY_LABEL.off)}</SelectItem>
                <SelectItem value="notes">{t(STRATEGY_LABEL.notes)}</SelectItem>
                <SelectItem value="notes_and_branch" disabled={status ? !status.isGitRepo : false}>
                  {t(STRATEGY_LABEL.notes_and_branch)}
                </SelectItem>
              </SelectPopup>
            </Select>
            <Button
              variant="outline"
              size="sm"
              disabled={saving || loading}
              onClick={() => void handleSaveConfig(strategy, branch)}
              data-slot="dream-save-config"
            >
              {t('Apply')}
            </Button>
          </div>
        </div>

        {strategy === 'notes_and_branch' && status?.isGitRepo && (
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium text-[calc(13.5rem/14)] text-foreground">
                  {t('Target local branch')}
                </p>
                <Badge variant={branchInfo?.reliable ? 'success' : 'warning'} size="sm">
                  {branchInfo?.reliable
                    ? t('Reliable branch candidates')
                    : t('Unreliable branch detection — confirm branch manually')}
                </Badge>
              </div>
            </div>
            {branchOptions.length > 0 ? (
              <Select
                items={branchItems}
                value={branch}
                onValueChange={(value) => setBranch(String(value ?? ''))}
              >
                <SelectTrigger className="w-64" data-slot="dream-branch-trigger">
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
              <p className="text-[calc(12rem/14)] text-muted-foreground">
                {t('No local branch candidates detected.')}
              </p>
            )}
          </div>
        )}

        <div className="space-y-2.5 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <p className="font-medium text-[calc(13.5rem/14)] text-foreground">
                {t('Dream model')}
              </p>
              <p className="text-[calc(12rem/14)] text-muted-foreground">
                {t(
                  'Model used for background dreaming runs. Falls back to the default model if unset.'
                )}
              </p>
            </div>
            {dreamModel && (
              <Button variant="ghost" size="sm" onClick={() => setDreamModel(null)}>
                {t('Follow default model')}
              </Button>
            )}
          </div>
          {candidates.length > 0 ? (
            <div className="max-w-md">
              <ModelPicker
                providers={candidates}
                providerId={selectedProvider?.id ?? ''}
                modelId={selectedModel?.id ?? ''}
                reasoningEnabled={false}
                thinkingLevel="medium"
                showReasoningControls={false}
                emptyLabel={t('Follows the default model')}
                side="bottom"
                triggerClassName={MODEL_PICKER_FORM_TRIGGER_CLASS}
                onSelect={(providerId, modelId) => setDreamModel({ providerId, modelId })}
                onReasoningChange={() => {}}
                onThinkingChange={() => {}}
              />
            </div>
          ) : (
            <p className="text-[calc(12rem/14)] text-muted-foreground">
              {t('No usable model providers configured.')}
            </p>
          )}
          {dreamModel && (!selectedProvider || !selectedModel) && (
            <p className="text-[calc(11.5rem/14)] text-muted-foreground">
              {t('Selected model is unavailable — falls back to the default model.')}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
