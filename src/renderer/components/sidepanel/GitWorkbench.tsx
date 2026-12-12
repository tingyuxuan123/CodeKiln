import type { GitRequest } from '@shared/types/git';
import type { DockviewApi, IDockviewPanelProps } from 'dockview-react';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { useSessionsStore } from '@/stores/sessions';
import { GitHistoryView } from './GitHistoryView';
import { GitReviewView } from './GitReviewView';
import {
  type GitStatus,
  type GitTab,
  type OpenGitTab,
  useGitAction,
  useGitRefresh,
} from './gitWorkspace';

export function useOpenGitTab(
  api: DockviewApi,
  conversationId?: string,
  projectId?: string
): OpenGitTab {
  const { t } = useI18n();
  return (tab) => {
    if (!conversationId || !projectId) return;
    const id = `git:${JSON.stringify([tab.kind, tab.path, tab.hash, tab.base])}`;
    const existing = api.getPanel(id);
    if (existing) {
      existing.api.setActive();
      existing.focus();
      return;
    }
    const title = t(
      tab.kind === 'blame' ? 'Blame' : tab.kind === 'history' ? 'Git history' : 'Review changes'
    );
    api.addPanel({
      id,
      component: 'git-view',
      title: tab.path
        ? `${title} · ${tab.path.split('/').at(-1)}`
        : tab.hash
          ? `${title} · ${tab.hash.slice(0, 7)}`
          : title,
      params: { conversationId, projectId, tab },
    });
  };
}

export function GitWorkbench({
  params,
  containerApi,
}: IDockviewPanelProps<GitRequest & { tab: GitTab }>) {
  const { conversationId, projectId, tab } = params;
  const request = useMemo(() => ({ conversationId, projectId }), [conversationId, projectId]);
  const open = useOpenGitTab(containerApi, conversationId, projectId);
  const revision = useSessionsStore((s) => s.workspaceRevisionByConversation[conversationId] ?? 0);
  const busy = useSessionsStore((s) => s.conversations[conversationId]?.workspaceMigrating);
  const { t } = useI18n();
  if (busy) return <p>{t('Workspace is changing. Please wait.')}</p>;
  return <GitContent key={revision} tab={tab} request={request} open={open} />;
}

function GitContent({
  tab,
  request,
  open,
}: {
  tab: GitTab;
  request: GitRequest;
  open: OpenGitTab;
}) {
  const { t } = useI18n();
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useGitRefresh(request, reload);
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void version;
    let active = true;
    setError('');
    setStatus(null);
    void window.electronAPI.git
      .status({ ...request, includePanelDetails: true })
      .then((r) => {
        if (active) {
          if (r.ok) setStatus(r);
          else setError(r.error);
        }
      })
      .catch(() => {
        if (active) setError('Could not read Git status.');
      });
    return () => {
      active = false;
    };
  }, [request, version]);
  const { feedback, ask, busy } = useGitAction(request, status);
  const props = { tab, request, open, ask, reload };
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background text-[calc(13rem/14)]">
      {feedback}
      {error ? (
        <div className="m-auto text-center">
          {t(error)}
          <Button size="xs" variant="ghost" onClick={reload}>
            <RefreshCw />
            {t('Retry')}
          </Button>
        </div>
      ) : !status ? (
        <p className="m-auto text-muted-foreground">{t('Loading...')}</p>
      ) : (
        <div inert={busy} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {tab.kind === 'history' ? (
            <GitHistoryView {...props} status={status} />
          ) : (
            <GitReviewView {...props} status={status} />
          )}
        </div>
      )}
    </div>
  );
}
