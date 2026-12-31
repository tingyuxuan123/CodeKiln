import type { AttachedImage } from '@shared/types/agent';
import type { DesignWindowChatChange, DesignWindowInfo } from '@shared/types/design';

type Bound = Extract<DesignWindowInfo, { ok: true; sessionId: string }>;
type API = Pick<Window['electronAPI']['designWindow'], 'info' | 'prompt' | 'showChat'>;

/** One connection per native window. Bind, register the canvas runtime, *then* allow a first turn. */
export function createWindowConnection(api: API, register: (info: Bound) => Promise<void>) {
  let owner: string | undefined;
  let project: string | undefined;
  let changing = false;
  let configuring = false;
  let requests = 0;
  let invalid = false;
  const available = () => {
    if (invalid || changing || configuring) throw new Error('Design conversation changed or busy');
  };
  let connecting: Promise<void> | undefined;
  let registration: Pick<Bound, 'sessionId' | 'projectId'> | undefined;
  const attach = async (info: DesignWindowInfo) => {
    if (!info.ok) throw new Error(info.error);
    if (
      info.sessionId === null ||
      (owner && (info.sessionId !== owner || info.projectId !== project)) ||
      (registration &&
        (info.sessionId !== registration.sessionId || info.projectId !== registration.projectId))
    )
      throw new Error('Design window has no matching conversation');
    if (owner) return;
    registration = { sessionId: info.sessionId, projectId: info.projectId };
    await register(info);
    owner = info.sessionId;
    project = info.projectId;
    registration = undefined;
  };
  const ensure = (newChat = false): Promise<void> => {
    if (invalid || changing)
      return Promise.reject(new Error('Design conversation changed or busy'));
    if (connecting) return connecting;
    if (owner) return Promise.resolve();
    connecting = (async () => {
      if (registration) return attach(await api.info());
      const result = await api.prompt({ connect: true, ...(newChat ? { newChat: true } : {}) });
      if (result.status !== 'sent')
        throw new Error(result.error ?? 'Unable to connect design chat');
      await attach(await api.info());
    })().finally(() => {
      connecting = undefined;
    });
    return connecting;
  };
  return {
    attach,
    ensure,
    async change(selectSessionId?: string, keepDraft = false) {
      available();
      if (!project || !owner || requests || connecting || selectSessionId === owner)
        throw new Error('Design conversation unavailable');
      changing = true;
      try {
        const result = await api.prompt({
          connect: true,
          expectedSessionId: owner,
          ...(selectSessionId ? { selectSessionId } : { newChat: true as const }),
          ...(keepDraft ? { keepDraft: true as const } : {}),
        });
        if (result.status !== 'sent')
          throw new Error(result.error ?? 'Unable to change design conversation');
        // Main has committed. If attachment fails the old owner must never become usable again.
        invalid = true;
        const info = await api.info();
        if (
          !info.ok ||
          !info.sessionId ||
          info.projectId !== project ||
          info.sessionId === owner ||
          (selectSessionId && info.sessionId !== selectSessionId)
        )
          throw new Error('Design conversation changed');
        await register(info);
        owner = info.sessionId;
        invalid = false;
      } finally {
        changing = false;
      }
    },
    async stop(runStartedAt: number) {
      available();
      if (!owner) throw new Error('No running design chat');
      const result = await api.prompt({ stop: true, expectedSessionId: owner, runStartedAt });
      if (result.status !== 'sent') throw new Error(result.error ?? 'Unable to stop design chat');
    },
    async configure(change: DesignWindowChatChange) {
      available();
      if (requests) throw new Error('Design conversation is busy');
      configuring = true;
      try {
        await ensure();
        if (!owner) throw new Error('No design conversation');
        const result = await api.prompt({ configure: change, expectedSessionId: owner });
        if (result.status !== 'sent')
          throw new Error(result.error ?? 'Unable to update design conversation');
      } finally {
        configuring = false;
      }
    },
    async send(text: string, skipIfStreaming = false, images?: AttachedImage[]) {
      available();
      requests++;
      try {
        await ensure();
        return await api.prompt({
          text,
          ...(project || images?.length ? { expectedSessionId: owner } : {}),
          ...(images?.length
            ? { images: images.map(({ data, mimeType }) => ({ data, mimeType })) }
            : {}),
          ...(skipIfStreaming ? { skipIfStreaming: true } : {}),
        });
      } finally {
        requests--;
      }
    },
    async showChat() {
      available();
      requests++;
      try {
        await ensure();
        const result = await api.showChat();
        if (!result.ok) throw new Error(result.error);
      } finally {
        requests--;
      }
    },
  };
}
