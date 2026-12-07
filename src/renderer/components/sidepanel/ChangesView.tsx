import type { ProjectedMessage } from '@shared/types/agent';
import { useSessionsStore } from '@/stores/sessions';
import { completedEditWriteFingerprint } from '@/stores/sessions/timeline';
import { sessionWorkspaceCwd } from '@/stores/sessions/workspaceCwd';
import { useSettingsStore } from '@/stores/settings';
import { GitChangesView } from './GitChangesView';

const EMPTY_MESSAGES: ProjectedMessage[] = [];

export function ChangesView({
  conversationId,
  projectId,
}: {
  conversationId: string;
  projectId: string;
}) {
  const editWriteKey = useSessionsStore((s) =>
    completedEditWriteFingerprint(s.conversations[conversationId]?.messages ?? EMPTY_MESSAGES)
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
        disabled={workspaceMigrating}
        unavailable={project?.kind === 'ssh'}
        workspaceRevision={workspaceRevision}
        editWriteKey={editWriteKey}
      />
    </div>
  );
}
