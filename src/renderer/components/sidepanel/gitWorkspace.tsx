import type { GitRequest, GitStatusResult } from '@shared/types/git';
import type { GitAction, GitActionRequest } from '@shared/types/gitTools';
import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/chat/ConfirmDialog';
import { useI18n } from '@/i18n';

export type GitStatus = Extract<GitStatusResult, { ok: true }>;
export type GitTab = {
  kind: 'review' | 'history' | 'blame';
  path?: string;
  hash?: string;
  base?: string;
};
export type OpenGitTab = (tab: GitTab) => void;
export type AskGit = (action: GitAction, label: string, detail: string, danger?: boolean) => void;
export type GitViewProps = {
  request: GitRequest;
  tab: GitTab;
  status: GitStatus;
  open: OpenGitTab;
  ask: AskGit;
  reload: () => void;
};

export function notifyGit(request: GitRequest, label: string, error?: string, warning?: string) {
  window.dispatchEvent(
    new CustomEvent(`git:${request.conversationId}`, {
      detail: { label, error, warning, time: Date.now() },
    })
  );
}
export type GitRecord = { time: number; label: string; error?: string; warning?: string };
export function useGitRefresh(request: GitRequest, refresh: () => void) {
  const [log, setLog] = useState<GitRecord[]>([]);
  useEffect(() => {
    const onChange = (event: Event) => {
      if (event instanceof CustomEvent) setLog((prev) => [event.detail, ...prev].slice(0, 80));
      refresh();
    };
    const name = `git:${request.conversationId}`;
    window.addEventListener(name, onChange);
    return () => window.removeEventListener(name, onChange);
  }, [request, refresh]);
  return log;
}

export function useGitAction(
  request: GitRequest,
  status: GitStatus | null,
  onDone?: (action: GitAction) => void
) {
  const { t } = useI18n();
  const [pending, setPending] = useState<{
    action: GitAction;
    label: string;
    detail: string;
    danger: boolean;
    expected: GitActionRequest['expected'];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const gate = useRef(false);
  const ask: AskGit = (action, label, detail, danger = false) => {
    if (!status || gate.current) return;
    setError('');
    setWarning('');
    setPending({
      action,
      label,
      detail,
      danger,
      expected: { head: status.head, branch: status.branch },
    });
  };
  const confirm = async () => {
    if (!pending || gate.current) return;
    gate.current = true;
    setBusy(true);
    let failure = '';
    let notice = '';
    try {
      const result = await window.electronAPI.git.action({
        ...request,
        action: pending.action,
        expected: pending.expected,
      });
      if (result.ok) {
        notice = result.warning ?? '';
        onDone?.(pending.action);
      } else failure = result.error;
    } catch {
      failure = 'Could not complete the Git operation.';
    } finally {
      gate.current = false;
      setBusy(false);
      setError(failure);
      setWarning(notice);
      notifyGit(request, pending.label, failure || undefined, notice || undefined);
    }
  };
  const feedback = (
    <>
      {busy && (
        <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
          {t('Running Git operation…')}
        </p>
      )}
      {error && (
        <button
          type="button"
          title={t('Dismiss')}
          onClick={() => setError('')}
          className="max-h-28 shrink-0 overflow-auto whitespace-pre-wrap break-words px-3 py-1 text-left text-xs text-destructive"
        >
          <span role="alert">{t(error)}</span>
        </button>
      )}
      {warning && (
        <button
          type="button"
          title={t('Dismiss')}
          onClick={() => setWarning('')}
          className="max-h-28 shrink-0 overflow-auto whitespace-pre-wrap break-words bg-warning/10 px-3 py-1 text-left text-xs text-warning"
        >
          <span role="status">{t(warning)}</span>
        </button>
      )}
      <ConfirmDialog
        open={!!pending}
        title={t(pending?.label ?? '')}
        description={pending?.detail}
        confirmLabel={t(pending?.label ?? '')}
        confirmVariant={pending?.danger ? 'destructive' : 'default'}
        zIndexLevel="nested"
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        onConfirm={() => void confirm()}
      />
    </>
  );
  return { ask, feedback, busy };
}
