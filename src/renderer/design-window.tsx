import type {
  DesignWindowChat,
  DesignWindowInfo,
  DesignWindowLaunch,
  DesignWindowState,
} from '@shared/types/design';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { TitleBar } from '@/components/app/TitleBar';
import { ToastProvider } from '@/components/ui/toast';
import {
  currentDesignConversation,
  type DesignContextHost,
  emitDesignConversation,
  syncDesignConversationActivity,
} from '@/features/design/host/context';
import { useDesignLocale } from '@/features/design/host/locale';
import { DesignProjectOwner } from '@/features/design/host/owned-context';
import { designPaths, resolveDesignRoot } from '@/features/design/host/paths';
import { createDesignActivityReplay } from '@/features/design/host/tool-activity';
import { createWindowConnection } from '@/features/design/host/window-connection';
import { useCanvasContribution } from '@/features/design/mounts/CanvasMount';
import { DesignGlobalSlots } from '@/features/design/mounts/DesignGlobalSlots';
import { bindDesignWindowSession, setDesignViewingSession } from '@/features/design/runtime';
import { DesignWorkbench } from '@/features/design/studio/DesignWorkbench';
import { StudioAiDrawer } from '@/features/design/studio/StudioAiDrawer';
import {
  getCanvasController,
  onCanvasController,
  setPendingDesignPath,
} from '@/features/design/vetta/src/canvas/design-runtime';
import { useI18n } from '@/i18n';
import { PluginThemeHost } from '@/plugins/PluginThemeHost';
import { useSettingsStore } from '@/stores/settings';
import '@/features/design/vetta/src/style.css';
import './styles/globals.css';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

type WindowState =
  | { sessionId: string | null; projectId?: string; cwd: string }
  | { error: string }
  | null;

function DesignWindowApp() {
  const { t } = useI18n();
  const language = useSettingsStore((state) => state.language);
  React.useEffect(
    () => useDesignLocale.setState({ locale: language.startsWith('zh') ? 'zh' : 'en' }),
    [language]
  );
  const [state, setState] = React.useState<WindowState>(null);
  const [chat, setChat] = React.useState<DesignWindowChat | null>(null);
  const [streaming, setStreaming] = React.useState(false);
  const [aiOpen, setAiOpen] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [chatError, setChatError] = React.useState<string>();
  const connection = React.useRef<ReturnType<typeof createWindowConnection> | null>(null);
  const send = React.useCallback(async (text: string, fresh = false) => {
    const target = connection.current;
    if (!target) return;
    setSending(true);
    setChatError(undefined);
    try {
      if (fresh) await target.ensure(true);
      const result = await target.send(text, fresh);
      if (result.status === 'failed')
        throw new Error(result.error ?? 'Unable to send design brief');
      setDraft((value) => (value.trim() === text.trim() ? '' : value));
    } catch (error) {
      setChatError(messageOf(error));
    } finally {
      setSending(false);
    }
  }, []);
  const toggleAi = () => {
    setAiOpen(!aiOpen);
    if (!aiOpen) {
      setChatError(undefined);
      void connection.current?.ensure().catch((error) => setChatError(messageOf(error)));
    }
  };
  React.useLayoutEffect(() => {
    if (state && 'cwd' in state && state.projectId)
      return designPaths.pinEditor({ projectId: state.projectId, cwd: state.cwd });
  }, [state]);
  React.useEffect(() => {
    let disposed = false;
    let bound: string | null = null;
    let boundCwd: string | null = null;
    let projectId: string | undefined;
    const api = window.electronAPI.designWindow;
    const replay = createDesignActivityReplay();
    const ready = () => Boolean(boundCwd && getCanvasController(boundCwd));
    const stopCanvas = onCanvasController((controller) => {
      if (controller && ready())
        for (const event of replay.pending()) emitDesignConversation(event);
    });
    // The drawer is a projection, never a second copy of the main sessions/sidePanel stores.
    let early: DesignWindowState | null = null;
    const fail = (error: unknown) => {
      if (!disposed) setState({ error: messageOf(error) });
    };
    const host: DesignContextHost = {
      conversation: {
        async sendPrompt(text, canvas) {
          if (
            disposed ||
            (canvas &&
              (canvas.cwd !== boundCwd ||
                ('sessionId' in canvas
                  ? canvas.sessionId !== bound
                  : canvas.projectId !== projectId || bound !== null)))
          )
            throw new Error('The design canvas changed');
          const result = await target.send(text, canvas?.skipIfStreaming);
          return result.error
            ? { status: result.status, error: { message: result.error } }
            : { status: result.status };
        },
      },
    };
    const register = async (info: Extract<DesignWindowInfo, { ok: true }>) => {
      if (disposed || projectId !== info.projectId) throw new Error('Design window changed');
      let cwd: string;
      if (info.projectId) {
        const root = await resolveDesignRoot({ kind: 'project', projectId: info.projectId });
        if (disposed || (boundCwd && boundCwd !== root.path))
          throw new Error('Design project moved');
        cwd = root.path;
        await setDesignViewingSession(info.sessionId, host, info.streaming, {
          projectId: info.projectId,
          cwd,
        });
      } else if (info.sessionId) {
        cwd = await bindDesignWindowSession(info.sessionId, info.streaming, host);
      } else throw new Error('Missing design window binding');
      if (disposed || currentDesignConversation().cwd !== cwd)
        throw new Error('Design project moved');
      bound = info.sessionId;
      boundCwd = cwd;
      if (info.sessionId !== null) {
        const update = early?.sessionId === bound ? early : undefined;
        const running = update?.streaming ?? info.streaming;
        setStreaming(running);
        setChat(update?.chat ?? info.chat ?? null);
        syncDesignConversationActivity(bound, running);
        if (ready()) for (const event of replay.pending()) emitDesignConversation(event);
        early = null;
        setState({ projectId, sessionId: bound, cwd });
      }
    };
    const target = createWindowConnection(api, register);
    connection.current = target;
    // 主窗口推来的运行状态与工具活动（画布的「修改中 / 已更新」和备注派活闸门）。
    const stop = api.onState((update) => {
      if (!bound) {
        early =
          update.chat || !early?.chat || early.sessionId !== update.sessionId
            ? update
            : { ...update, chat: early.chat };
        replay.accept(update.events, false);
        if (!update.streaming) replay.clear();
        return;
      }
      if (update.sessionId !== bound) return;
      if (update.chat) setChat(update.chat);
      setStreaming(update.streaming);
      syncDesignConversationActivity(update.sessionId, update.streaming);
      for (const event of replay.accept(update.events, ready())) emitDesignConversation(event);
      if (!update.streaming) replay.clear();
    });
    const launch = (request: DesignWindowLaunch | null) => {
      if (disposed || !request || !boundCwd) return;
      if (request.kind === 'document') {
        const base = boundCwd.replace(/\/$/, '');
        const folder = request.folder === 'designs' ? '/designs' : '';
        setPendingDesignPath(`${base}${folder}/${request.name}`, boundCwd);
        return;
      }
      setDraft(request.text);
      setAiOpen(true);
      if (request.kind === 'prompt') void send(request.text, true);
      else void target.ensure(true).catch((error) => setChatError(messageOf(error)));
    };
    let stopLaunch: (() => void) | undefined;
    const init = async () => {
      const info = await api.info();
      if (disposed) return;
      if (!info.ok) throw new Error(info.error);
      projectId = info.projectId;
      if (info.sessionId) await target.attach(info);
      else await register(info);
      if (disposed || !projectId || !boundCwd) return;
      // Subscribe before claiming: the renderer may still be loading when the user clicks again.
      stopLaunch = api.onLaunch(() => {
        void api
          .takeLaunch()
          .then(launch)
          .catch((error) => setChatError(messageOf(error)));
      });
      launch(await api.takeLaunch());
      if (!disposed) setState({ projectId, sessionId: bound, cwd: boundCwd });
    };
    void init().catch(fail);
    return () => {
      disposed = true;
      connection.current = null;
      stopLaunch?.();
      stop();
      stopCanvas();
      replay.clear();
    };
  }, [send]);
  const tab = useCanvasContribution();
  const project =
    state && 'cwd' in state
      ? state.cwd
          .replace(/[\\/]+$/, '')
          .split(/[\\/]/)
          .pop()
      : undefined;
  const title = project ? `${project} · ${t('Design')}` : t('Design');
  React.useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-shell text-foreground"
      data-slot="design-window"
    >
      <PluginThemeHost />
      {(!state || 'error' in state || !tab) && <TitleBar title={title} />}
      <div className="flex min-h-0 flex-1 overflow-hidden bg-background">
        {state && 'error' in state ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center">
            <p className="text-foreground text-sm">
              {t('This design window is no longer available.')}
            </p>
            <p className="text-muted-foreground text-xs">{state.error}</p>
          </div>
        ) : state && tab ? (
          <DesignProjectOwner.Provider value={state.projectId ?? null}>
            <DesignWorkbench
              sessionId={state.sessionId}
              cwd={state.cwd}
              projectName={project}
              aiOpen={aiOpen}
              onToggleAi={toggleAi}
              aiDrawer={
                <StudioAiDrawer
                  chat={chat}
                  streaming={streaming}
                  draft={draft}
                  onDraftChange={setDraft}
                  onClose={() => setAiOpen(false)}
                  onSend={send}
                  error={chatError}
                  sending={sending}
                  onOpenConversation={() =>
                    void connection.current
                      ?.showChat()
                      .catch((error) => setChatError(messageOf(error)))
                  }
                />
              }
            />
          </DesignProjectOwner.Provider>
        ) : (
          <div className="flex flex-1 items-center justify-center text-muted-foreground text-sm">
            {t('Loading…')}
          </div>
        )}
      </div>
      <DesignGlobalSlots />
      <ToastProvider />
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <DesignWindowApp />
  </React.StrictMode>
);
