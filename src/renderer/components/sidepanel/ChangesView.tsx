import type { ProjectedMessage } from '@shared/types/agent';
import { WorktreePicker } from '@/components/chat/WorktreePicker';
import { MenuItem } from '@/components/ui/menu';
import { useI18n } from '@/i18n';
import { addSidePanelChanges } from '@/lib/sidePanelDock';
import { useSessionsStore } from '@/stores/sessions';
import { completedEditWriteFingerprint } from '@/stores/sessions/timeline';
import { sessionWorkspaceCwd } from '@/stores/sessions/workspaceCwd';
import { useSettingsStore } from '@/stores/settings';
import { GitChangesView } from './GitChangesView';
import type { OpenGitTab } from './gitWorkspace';

const EMPTY_MESSAGES: ProjectedMessage[] = [];

function OtherProjects({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const projects = useSettingsStore((s) => s.projects);
  const switchTo = async (id: string) => {
    const state = useSessionsStore.getState();
    const active = Object.values(state.conversations).find(
      (c) =>
        c.projectId === id &&
        !c.archived &&
        !c.historyOnly &&
        !c.parentId &&
        !c.child &&
        !c.ended &&
        !c.worktree
    );
    if (active) state.selectConversation(active.id);
    else await state.newConversation(id);
    const next = useSessionsStore.getState();
    if (next.activeId && next.conversations[next.activeId]?.projectId === id)
      addSidePanelChanges({ title: t('Changes') });
  };
  return (
    <>
      {projects
        .filter((p) => p.id !== projectId && p.kind !== 'scratch' && p.kind !== 'ssh')
        .map((p) => (
          <MenuItem key={p.id} title={p.path} onClick={() => void switchTo(p.id)}>
            {p.name}
          </MenuItem>
        ))}
    </>
  );
}

export function ChangesView({
  conversationId,
  projectId,
  visible = true,
  onOpen,
}: {
  conversationId: string;
  projectId: string;
  visible?: boolean;
  onOpen?: OpenGitTab;
}) {
  const editWriteKey = useSessionsStore((s) =>
    visible
      ? completedEditWriteFingerprint(s.conversations[conversationId]?.messages ?? EMPTY_MESSAGES)
      : ''
  );
  const workspaceRevision = useSessionsStore(
    (s) => s.workspaceRevisionByConversation[conversationId] ?? 0
  );
  const workspaceMigrating = useSessionsStore((s) =>
    Boolean(s.conversations[conversationId]?.workspaceMigrating)
  );
  const project = useSettingsStore((s) => s.projects.find((item) => item.id === projectId));
  const root = useSessionsStore((s) =>
    sessionWorkspaceCwd(project, conversationId, s.conversations)
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <GitChangesView
        key={`${conversationId}:${root}`}
        conversationId={conversationId}
        projectId={projectId}
        visible={visible}
        onOpen={onOpen}
        workspacePicker={
          <WorktreePicker conversationId={conversationId} visible={visible} compact />
        }
        projectItems={<OtherProjects projectId={projectId} />}
        disabled={workspaceMigrating}
        unavailable={project?.kind === 'ssh'}
        workspaceRevision={workspaceRevision}
        editWriteKey={editWriteKey}
      />
    </div>
  );
}
