import { resolveDesignRoot } from './roots';

/** Main is the only authority on the local project, active root and current worktree. */
export async function isDesignWindowTarget(
  projectId: string,
  sessionId?: string
): Promise<boolean> {
  const agent = await import('../../ipc/agent');
  const { readSettingsState } = await import('../agentHost');
  const registry = agent.getSourceAuthorityRegistry();
  const project = registry?.project(projectId);
  if (
    readSettingsState()?.designEnabled === false ||
    project?.state !== 'active' ||
    (project.kind && project.kind !== 'local')
  )
    return false;
  try {
    const root = await resolveDesignRoot({ kind: 'project', projectId });
    if (!sessionId) return true;
    const session = registry?.conversation(sessionId);
    if (
      session?.kind !== 'root' ||
      session.projectId !== projectId ||
      agent.designWindowSessionId(sessionId) !== sessionId
    )
      return false;
    const bound = await resolveDesignRoot({ kind: 'session', sessionId });
    return root.path === bound.path;
  } catch {
    return false;
  }
}
