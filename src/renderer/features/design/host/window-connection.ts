import type { DesignWindowInfo } from '@shared/types/design';

type Bound = Extract<DesignWindowInfo, { ok: true; sessionId: string }>;
type API = Pick<Window['electronAPI']['designWindow'], 'info' | 'prompt' | 'showChat'>;

/** One connection per native window. Bind, register the canvas runtime, *then* allow a first turn. */
export function createWindowConnection(api: API, register: (info: Bound) => Promise<void>) {
  let owner: string | undefined;
  let connecting: Promise<void> | undefined;
  const attach = async (info: DesignWindowInfo) => {
    if (!info.ok) throw new Error(info.error);
    if (info.sessionId === null || (owner && info.sessionId !== owner))
      throw new Error('Design window has no matching conversation');
    if (owner) return;
    await register(info);
    owner = info.sessionId;
  };
  const ensure = (newChat = false): Promise<void> => {
    if (connecting) return connecting;
    if (owner) return Promise.resolve();
    connecting = (async () => {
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
    async send(text: string, skipIfStreaming = false) {
      await ensure();
      return api.prompt({ text, ...(skipIfStreaming ? { skipIfStreaming: true } : {}) });
    },
    async showChat() {
      await ensure();
      const result = await api.showChat();
      if (!result.ok) throw new Error(result.error);
    },
  };
}
