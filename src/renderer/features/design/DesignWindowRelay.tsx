import type { DesignWindowActivityEvent, DesignWindowChat } from '@shared/types/design';
import { useEffect, useRef } from 'react';
import { useSessionsStore } from '@/stores/sessions';
import { projectDesignChat, projectStudioChat } from './designWindowChat';
import { bindDesignWindows, chunkDesignActivity, useDesignWindows } from './host/design-windows';
import {
  deliverDesignPrompt,
  designChatControls,
  prepareDesignChatChange,
  watchDesignChatModels,
} from './host/main-host';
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
  const draftPins = useRef(new Map<string, () => void>());
  const entries = useRef(new Map<string, RelayEntry>());
  // Active and parked roots use independent observation tokens. A parked draft must not be
  // recycled by Code's new-chat action, but must never receive tool or transcript updates.
  useEffect(() => {
    const api = window.electronAPI.designWindow;
    const pins = draftPins.current;
    let changed = false;
    const sync = (ids: string[], active: string[] = []) => {
      for (const id of ids)
        if (!pins.has(id))
          pins.set(id, useSessionsStore.getState().acquireObservation(id, { root: true }));
      for (const [id, release] of pins) {
        // A restored draft hands off only after its active observer is installed below.
        if (ids.includes(id) || (active.includes(id) && !entries.current.has(id))) continue;
        release();
        pins.delete(id);
      }
    };
    const stop = api.onDraftsChanged((ids, active) => {
      changed = true;
      sync(ids, active);
    });
    void api
      .draftSessions()
      .then((ids) => {
        if (!changed) sync(ids);
      })
      .catch((error) => console.warn('[design] window drafts unavailable', error));
    return () => {
      changed = true;
      stop();
      sync([]);
    };
  }, []);
  useEffect(() => bindDesignWindows(), []);
  const sessions = useDesignWindows((state) => state.sessions);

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
      const { conversations } = useSessionsStore.getState();
      const conversation = conversations[id];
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
        const snapshot = conversation
          ? projectStudioChat(conversation, conversations, useDesignWindows.getState().sessions)
          : projectDesignChat({ title: '', messages: [] });
        if (conversation) Object.assign(snapshot, designChatControls(id));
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
      if (map.has(id)) {
        push(id, true);
        continue;
      }
      const release = useSessionsStore.getState().acquireObservation(id, { root: true });
      map.set(id, { tracker: createDesignToolActivity(), streaming: null, release });
      draftPins.current.get(id)?.();
      draftPins.current.delete(id);
      push(id, true);
    }
    const unwatch = watchDesignChatModels(() => {
      for (const id of sessions) push(id, true);
    });
    const unsubscribe = useSessionsStore.subscribe((state, previous) => {
      if (state.conversations === previous.conversations) return;
      for (const id of sessions) {
        const next = state.conversations[id];
        const prev = previous.conversations[id];
        if (next !== prev) {
          const controlsChanged =
            next?.lastProviderId !== prev?.lastProviderId ||
            next?.lastModelId !== prev?.lastModelId ||
            next?.reasoningEnabled !== prev?.reasoningEnabled ||
            next?.thinkingLevel !== prev?.thinkingLevel;
          push(id, controlsChanged);
        } else {
          // Other roots can be renamed or change eligibility without a token on this owner.
          const entry = map.get(id);
          if (entry && !entry.timer) entry.timer = setTimeout(() => push(id, true), 160);
        }
      }
    });
    return () => {
      unwatch();
      unsubscribe();
    };
  }, [sessions]);

  useEffect(
    () =>
      window.electronAPI.designWindow.onPromptRequest((request) => {
        const respond = (status: 'sent' | 'queued' | 'failed', error?: string) =>
          window.electronAPI.designWindow
            .respondPrompt({ requestId: request.requestId, status, ...(error ? { error } : {}) })
            .catch((cause) => console.warn('[design] window prompt response failed', cause));
        void (async () => {
          const configure =
            request.configure && request.sessionId
              ? await prepareDesignChatChange(request.sessionId, request.configure)
              : undefined;
          const id = await projectWindowSession(request);
          if (request.connect === true) return respond('sent');
          if (id !== request.sessionId) throw new Error('Design conversation changed');
          if (configure) {
            configure();
            return respond('sent');
          }
          if (request.stop) {
            const state = useSessionsStore.getState();
            const c = state.conversations[id];
            if (
              !c?.started ||
              c.status !== 'running' ||
              c.abortRequested ||
              !request.runStartedAt ||
              c.runStartedAt !== request.runStartedAt ||
              (request.projectId && c.projectId !== request.projectId)
            )
              throw new Error('Design turn is no longer running');
            await state.abort(id);
            return respond('sent');
          }
          const result = await deliverDesignPrompt(
            id,
            request.text,
            request.skipIfStreaming,
            request.images,
            'caller'
          );
          return respond(result.status, result.error?.message);
        })().catch((error: unknown) =>
          respond('failed', error instanceof Error ? error.message : String(error))
        );
      }),
    []
  );
  return null;
}
