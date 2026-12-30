import { useEffect } from 'react';
import { useSessionsStore } from '@/stores/sessions';
import { displayedConversationId } from '@/stores/sessions/chatChrome';
import { directoryRevision } from '@/stores/sessions/directoryRevision';

/**
 * 主题素材槽的会话状态（`data-enso-session` / `data-enso-activity`）。
 *
 * 只有主窗口既有会话状态又有 `data-enso` 挂点；第二个窗口导入 sessions store 会从
 * settings.json 水合出过期快照并在 setState 时写回，所以这段订阅必须留在主窗口，
 * 不能跟着 `PluginThemeHost` 扩散到其它入口。
 */
export function SessionActivityAttributes() {
  useEffect(() => {
    let lastRevision: object | undefined;
    let lastId: string | null = null;
    const update = () => {
      const state = useSessionsStore.getState();
      const id = displayedConversationId(state);
      const revision = directoryRevision(state.conversations);
      if (revision === lastRevision && id === lastId) return;
      lastRevision = revision;
      lastId = id;
      const current = id ? state.conversations[id] : undefined;
      const activity = (conversation: typeof current) =>
        conversation?.error
          ? 'error'
          : conversation?.status === 'running' || conversation?.spawning
            ? 'running'
            : 'waiting';
      const { dataset } = document.documentElement;
      const session = activity(current);
      if (dataset.ensoSession !== session) dataset.ensoSession = session;
      const conversations = Object.values(state.conversations);
      const globalActivity = conversations.some(
        (conversation) => conversation.status === 'running' || conversation.spawning
      )
        ? 'running'
        : conversations.some((conversation) => conversation.error)
          ? 'error'
          : 'waiting';
      if (dataset.ensoActivity !== globalActivity) dataset.ensoActivity = globalActivity;
    };
    update();
    const unsubscribe = useSessionsStore.subscribe(update);
    return () => {
      unsubscribe();
      delete document.documentElement.dataset.ensoSession;
      delete document.documentElement.dataset.ensoActivity;
    };
  }, []);
  return null;
}
