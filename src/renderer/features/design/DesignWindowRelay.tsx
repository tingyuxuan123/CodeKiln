import type { DesignWindowActivityEvent, DesignWindowChat } from '@shared/types/design';
import { useEffect, useRef } from 'react';
import { useSessionsStore } from '@/stores/sessions';
import { projectDesignChat } from './designWindowChat';
import { bindDesignWindows, chunkDesignActivity, useDesignWindows } from './host/design-windows';
import { deliverDesignPrompt } from './host/main-host';
import { projectWindowSession } from './host/studio-host';
import { createDesignToolActivity } from './host/tool-activity';

/**
 * 主窗口侧：会话投影只在主窗口里。把弹出会话的运行状态 / 工具活动推给它的独立
 * 设计窗口，并代为执行设计窗口的派活（沿用主窗口的模型解析与 sessions store 发送）。
 */
type RelayEntry = {
  tracker: ReturnType<typeof createDesignToolActivity>;
  release: () => void;
  streaming: boolean | null;
  lastChat?: string;
  timer?: ReturnType<typeof setTimeout>;
};

function dispose(entry: RelayEntry) {
  clearTimeout(entry.timer);
  entry.release();
}

export function DesignWindowRelay() {
  useEffect(() => bindDesignWindows(), []);
  const sessions = useDesignWindows((state) => state.sessions);
  // 跨窗口列表变化保留：重建 tracker 会把在途调用当作历史，另一个窗口就收不到 tool-call-end。
  const entries = useRef(new Map<string, RelayEntry>());

  // Window-list updates must not briefly cool down all other chats. Release only on removal.
  useEffect(() => {
    const map = entries.current;
    return () => {
      for (const entry of map.values()) dispose(entry);
      map.clear();
    };
  }, []);

  useEffect(() => {
    const api = window.electronAPI.designWindow;
    const map = entries.current;
    for (const [id, entry] of map) {
      if (sessions.includes(id)) continue;
      dispose(entry);
      map.delete(id);
    }
    if (sessions.length === 0) return;
    const push = (id: string, flush: boolean) => {
      const entry = map.get(id);
      if (!entry) return;
      const conversation = useSessionsStore.getState().conversations[id];
      const streaming = conversation?.status === 'running';
      const events = entry.tracker.sync(
        id,
        conversation?.messages ?? [],
        streaming,
        Object.values(conversation?.designToolActivity ?? {})
      ) as DesignWindowActivityEvent[];
      const changed = streaming !== entry.streaming;
      let chat: DesignWindowChat | undefined;
      if (flush || changed) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
        const snapshot = projectDesignChat(conversation ?? { title: '', messages: [] });
        const key = JSON.stringify(snapshot);
        if (key !== entry.lastChat) {
          chat = snapshot;
          entry.lastChat = key;
        }
      } else if (entry.timer === undefined) {
        // Keep file activity immediate, but only project the latest transcript once per interval.
        entry.timer = setTimeout(() => push(id, true), 160);
      }
      if (!changed && events.length === 0 && !chat) return;
      entry.streaming = streaming;
      for (const chunk of chunkDesignActivity(events)) {
        void api
          .pushState({ sessionId: id, streaming, events: chunk, ...(chat ? { chat } : {}) })
          .catch((error) => console.warn('[design] window state push failed', error));
        chat = undefined;
      }
    };
    for (const id of sessions) {
      if (map.has(id)) continue;
      const release = useSessionsStore.getState().acquireObservation(id, { root: true });
      map.set(id, { tracker: createDesignToolActivity(), streaming: null, release });
      push(id, true);
    }
    return useSessionsStore.subscribe((state, previous) => {
      for (const id of sessions)
        if (state.conversations[id] !== previous.conversations[id]) push(id, false);
    });
  }, [sessions]);

  useEffect(
    () =>
      window.electronAPI.designWindow.onPromptRequest((request) => {
        const respond = (status: 'sent' | 'queued' | 'failed', error?: string) =>
          window.electronAPI.designWindow
            .respondPrompt({ requestId: request.requestId, status, ...(error ? { error } : {}) })
            .catch((cause) => console.warn('[design] window prompt response failed', cause));
        void projectWindowSession(request)
          .then(async (id) => {
            if (request.connect === true) return respond('sent');
            const result = await deliverDesignPrompt(id, request.text, request.skipIfStreaming);
            return respond(result.status, result.error?.message);
          })
          .catch((error: unknown) =>
            respond('failed', error instanceof Error ? error.message : String(error))
          );
      }),
    []
  );
  return null;
}
