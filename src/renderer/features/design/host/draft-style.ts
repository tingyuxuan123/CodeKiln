import { hasPendingDeviceAccess } from '@/stores/deviceAccess';
import { type Conversation, useSessionsStore } from '@/stores/sessions';
import { displayedConversationId } from '@/stores/sessions/chatChrome';
import { sessionWorkspaceCwd } from '@/stores/sessions/workspaceCwd';
import { useSettingsStore } from '@/stores/settings';
import { unwrap } from './context';

export function canPickDraftStyle(conversation: Conversation | undefined): boolean {
  return Boolean(
    conversation &&
      !conversation.parentId &&
      !conversation.btwParentId &&
      !conversation.historyOnly &&
      !conversation.started &&
      !conversation.spawning &&
      !conversation.sessionFile &&
      !conversation.workspaceMigrating &&
      !conversation.worktreeMissing &&
      !conversation.messages.length
  );
}

/** Bind every write to this session, not whichever same-project composer was used last. */
export async function prepareDraftDesignStyle(
  sessionId: string,
  styleId: string,
  isDraftCurrent: () => boolean
): Promise<string> {
  const [{ designSystemById }, { cachedStyleCover, styleCoverRef }, { prepareStyleReference }] =
    await Promise.all([
      import('../vetta/src/design-systems/registry'),
      import('../vetta/src/gallery/style-cover'),
      import('../vetta/src/new-session/style-reference'),
    ]);
  const currentCwd = () => {
    const settings = useSettingsStore.getState();
    const sessions = useSessionsStore.getState();
    const conversation = sessions.conversations[sessionId];
    if (
      !settings.designEnabled ||
      !isDraftCurrent() ||
      hasPendingDeviceAccess(sessionId) ||
      displayedConversationId(sessions) !== sessionId ||
      !canPickDraftStyle(conversation)
    )
      return;
    const project = settings.projects.find(({ id }) => id === conversation?.projectId);
    if (!project || project.kind === 'ssh') return;
    return sessionWorkspaceCwd(project, sessionId, sessions.conversations);
  };
  const cwd = currentCwd();
  if (!cwd) throw new Error('Design workspace is unavailable');
  const isCurrent = () => currentCwd() === cwd;
  const ref = { kind: 'session' as const, sessionId };
  const api = window.electronAPI.design;
  const resolve = async () => unwrap(await api.resolveRoot(ref)).root;
  const root = await resolve();
  if (root.ref.kind !== 'session' || root.ref.sessionId !== sessionId)
    throw new Error('Mismatched design root identity');
  const style = designSystemById(styleId, root.path);
  if (!style) throw new Error('Design style is unavailable');
  const verify = async () => {
    if (!isCurrent()) throw new Error('Design draft changed');
    const actual = await resolve();
    if (
      actual.ref.kind !== 'session' ||
      actual.ref.sessionId !== sessionId ||
      actual.path !== root.path ||
      !isCurrent()
    )
      throw new Error('Design workspace changed');
  };
  const cover = styleCoverRef(style);
  const webp = cover ? cachedStyleCover(cover)?.split(',', 2)[1] : undefined;
  const exists = async (rel: string) => {
    const result = unwrap(await api.fs({ root: ref, rel, op: 'stat' }));
    if (!('stat' in result)) throw new Error('Missing design reference stat');
    return result.stat !== null;
  };
  const instruction = await prepareStyleReference(
    style,
    async (rel, content, encoding) => {
      await verify();
      unwrap(
        await api.fs({ root: ref, rel, content, encoding, op: 'writeFile', createOnly: true })
      );
    },
    isCurrent,
    webp,
    {
      cwd: root.path,
      async read(rel) {
        if (!(await exists(rel))) return null;
        const result = unwrap(await api.fs({ root: ref, rel, op: 'readFile' }));
        if (!('content' in result) || result.encoding !== 'utf8')
          throw new Error(`Invalid style reference: ${rel}`);
        return result.content;
      },
    }
  );
  await verify();
  return instruction;
}
