import { assertDesignArchivePath } from '@shared/design/archive';
import type { DesignWindowLaunch, DesignWindowPromptRequest } from '@shared/types/design';
import { useSessionsStore } from '@/stores/sessions';
import { useSettingsStore } from '@/stores/settings';
import type { PluginOfficialNavigationOpenInput } from '../vetta/sdk/official';
import { pickResumableSession } from '../vetta/src/gallery/gallery-model';
import { useDesignWindows } from './design-windows';
import { designPaths, resolveDesignRoot } from './paths';
import { canChangeChat, studioConversations } from './studio-chats';
import { currentGalleryVisit } from './workspace-view';

const sessions = useSessionsStore.getState;

function assertIdle(projectId: string, id: string, selecting = false) {
  const conversation = studioConversations(projectId, sessions().conversations).find(
    (c) => c.id === id
  );
  if (
    !conversation ||
    !canChangeChat(conversation) ||
    (selecting && useDesignWindows.getState().sessions.includes(id))
  )
    throw new Error('Design conversation changed or busy');
}

async function verifyStudioSession(editor: { projectId: string; cwd: string }, id: string) {
  const root = await resolveDesignRoot({ kind: 'session', sessionId: id });
  if (
    root.ref.kind !== 'session' ||
    root.ref.sessionId !== id ||
    root.path !== editor.cwd ||
    !studioConversations(editor.projectId, sessions().conversations).some((c) => c.id === id)
  ) {
    throw new Error('Design session is no longer in this project');
  }
}

function resumableSession(projectId: string): string | undefined {
  const popped = useDesignWindows.getState().sessions;
  const candidates = studioConversations(projectId, sessions().conversations)
    .filter((c) => c.sessionFile && !popped.includes(c.id))
    .map((c) => ({
      path: c.id,
      modifiedAt: c.lastActiveAt ?? c.createdAt,
      access: {
        readHistory: true,
        interactiveResume: canChangeChat(c),
        rename: true,
        delete: true,
      },
    }));
  return pickResumableSession(candidates)?.path;
}

const windowRequests = new Map<string, Promise<string>>();

/** No temporary selection: the main window may be editing a different conversation. */
async function chooseWindowSession(projectId: string, newChat = false) {
  const existing = !newChat && resumableSession(projectId);
  if (existing) return existing;
  const id = await sessions().newConversation(projectId, { forceNew: true, background: true });
  if (!id) throw new Error('Could not create design conversation');
  return id;
}

export async function projectWindowSession(request: DesignWindowPromptRequest): Promise<string> {
  const { projectId, requestId, sessionId } = request;
  if (!projectId) {
    if (!sessionId || request.selectSessionId || request.newChat)
      throw new Error('No design session');
    if (request.stop || request.configure || request.images) {
      const result = await window.electronAPI.designWindow.bind(requestId, sessionId);
      if (!result.ok) throw new Error(result.error);
    }
    return sessionId;
  }
  const root = await resolveDesignRoot({ kind: 'project', projectId });
  if (root.ref.kind !== 'project' || root.ref.projectId !== projectId)
    throw new Error('Design project moved');
  const change = Boolean(request.selectSessionId || request.newChat);
  if (change && sessionId) {
    await verifyStudioSession({ projectId, cwd: root.path }, sessionId);
    assertIdle(projectId, sessionId);
  }
  if (request.selectSessionId) assertIdle(projectId, request.selectSessionId, true);
  // A reopened window for the same project cannot join the closed window's pending creation.
  const key = JSON.stringify([projectId, request.windowId, sessionId, Boolean(request.newChat)]);
  const direct = request.selectSessionId ?? (request.newChat ? null : sessionId);
  let task = direct ? undefined : windowRequests.get(key);
  if (!direct && !task) {
    task = chooseWindowSession(projectId, request.newChat);
    windowRequests.set(key, task);
  }
  try {
    const id = direct ?? (await task);
    if (!id) throw new Error('Could not bind design conversation');
    await verifyStudioSession({ projectId, cwd: root.path }, id);
    if (change && sessionId) assertIdle(projectId, sessionId);
    if (id !== sessionId) assertIdle(projectId, id, true);
    const result = await window.electronAPI.designWindow.bind(requestId, id);
    if (!result.ok) throw new Error(result.error);
    return id;
  } finally {
    if (task && task === windowRequests.get(key)) windowRequests.delete(key);
  }
}

function galleryLaunch(
  cwd: string,
  { vetdPath, prompt, draft }: PluginOfficialNavigationOpenInput
): DesignWindowLaunch {
  if (!vetdPath) {
    if (prompt && !draft) return { kind: 'prompt', text: prompt };
    if (draft && !prompt) return { kind: 'draft', text: draft };
    throw new Error('Missing design target');
  }
  const prefix = `${cwd.replace(/\/$/, '')}/`;
  if (prompt || draft || !vetdPath.startsWith(prefix) || !vetdPath.endsWith('.vetd'))
    throw new Error('Invalid design path');
  const relative = vetdPath.slice(prefix.length);
  assertDesignArchivePath(relative);
  const folder = relative.startsWith('designs/') ? 'designs' : 'root';
  const name = folder === 'designs' ? relative.slice('designs/'.length) : relative;
  if (name.includes('/')) throw new Error('Not a gallery design');
  return { kind: 'document', folder, name };
}

/** The main window remains the gallery. The dedicated renderer owns all document selection. */
export async function openStudioProject(
  cwd: string,
  input: PluginOfficialNavigationOpenInput
): Promise<void> {
  const visit = currentGalleryVisit();
  if (visit === null) return;
  const projectId = designPaths.projectAt(cwd);
  const project = useSettingsStore
    .getState()
    .projects.find(
      (p) =>
        p.kind !== 'ssh' &&
        p.kind !== 'scratch' &&
        (projectId ? p.id === projectId : p.path === cwd)
    );
  if (!project) throw new Error('Local design project not found');
  const root = await resolveDesignRoot({ kind: 'project', projectId: project.id });
  if (visit !== currentGalleryVisit()) return;
  if (root.ref.kind !== 'project' || root.ref.projectId !== project.id || root.path !== cwd)
    throw new Error('Design project moved');
  const result = await window.electronAPI.designWindow.open({
    projectId: project.id,
    launch: galleryLaunch(root.path, input),
  });
  if (!result.ok) throw new Error(result.error);
}
