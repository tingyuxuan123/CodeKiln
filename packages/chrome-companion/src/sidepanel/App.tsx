import { normalizeCompanionToken } from '@shared/chromeCompanion/protocol';
import {
  AlertCircle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Globe,
  Layers,
  Link2,
  Loader2,
  MessageCircleQuestion,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import * as React from 'react';
import { isAdoptableTabUrl } from '../background/state';
import { CopyButton, MarkdownReply } from './MarkdownReply';
import {
  buildMuseTimeline,
  friendlyToolLabel,
  type MuseTimelineItem,
  shortHost,
} from './messageView';
import { MAX_PROMPT_LENGTH, useCompanionPort } from './useCompanionPort';

const AVATAR_PRESETS = ['✨', '🤖', '🦊', '🐱', '⚡', '🌊'];
const SUGGESTIONS = [
  { prompt: '看看这个页面讲了什么', Icon: Globe },
  { prompt: '帮我提取页面核心信息', Icon: FileText },
  { prompt: '检查这个 GitHub 项目的状态', Icon: Search },
];

/** Geometry from the authoritative assets/branding/codekiln-mark.svg. */
function BrandMark({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 1024 1024" className={className} aria-hidden="true">
      <rect width="1024" height="1024" rx="184.32" fill="#101B29" />
      <g transform="translate(-27.473 0.5) scale(0.999)">
        <path
          d="M712.74 734.94 A300 300 0 1 1 712.74 289.06 L639.13 370.80 A190 190 0 1 0 639.13 653.20 Z"
          fill="#F2F3F5"
        />
        <path d="M756 512 a56 56 0 1 0 112 0 a56 56 0 1 0 -112 0 Z" fill="#3B82F6" />
      </g>
    </svg>
  );
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function App() {
  const {
    state,
    send,
    input,
    editInput,
    submit,
    ready,
    attachedTab,
    attachCurrentTab,
    detachAttachment,
  } = useCompanionPort();
  const [showSettings, setShowSettings] = React.useState(false);
  const [tokenDraft, setTokenDraft] = React.useState('');
  const [nameDraft, setNameDraft] = React.useState('小满');
  const [avatarDraft, setAvatarDraft] = React.useState('✨');
  const [formError, setFormError] = React.useState('');
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const prevConnectionRef = React.useRef(state.connection);
  const draftsHydratedRef = React.useRef(false);

  React.useEffect(() => {
    if (!draftsHydratedRef.current) {
      setNameDraft(state.settings.assistantName);
      setAvatarDraft(state.settings.avatarEmoji);
      if (state.settings.token || state.settings.assistantName !== '小满') {
        draftsHydratedRef.current = true;
      }
    }
  }, [state.settings.token, state.settings.assistantName, state.settings.avatarEmoji]);

  React.useEffect(() => {
    setTokenDraft('');
    if (prevConnectionRef.current !== 'connected' && state.connection === 'connected') {
      setShowSettings(false);
      setFormError('');
    }
    prevConnectionRef.current = state.connection;
  }, [state.connection]);

  const timeline = React.useMemo(
    () => buildMuseTimeline(state.messages, state.running, state.browserActivity?.turnId),
    [state.messages, state.running, state.browserActivity?.turnId]
  );

  React.useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [
    timeline.length,
    state.messages,
    state.pendingApprovals.length,
    state.pendingAsks.length,
    state.running,
  ]);

  const activeModel = state.sessionModel ?? state.settings.selectedModel ?? state.defaultModel;
  const activeModelInfo = state.models.find(
    (m) => m.providerId === activeModel?.providerId && m.modelId === activeModel?.modelId
  );

  const currentTab = state.currentBrowserTab;
  const currentTabInGroup =
    currentTab !== null && state.managedTabs.some((t) => t.tabId === currentTab.tabId);
  const canAdoptCurrentTab =
    currentTab !== null && !currentTabInGroup && isAdoptableTabUrl(currentTab.url);
  const shareableCurrentTab =
    currentTab !== null && isAdoptableTabUrl(currentTab.url) ? currentTab : null;

  const handleToggleSettings = () => {
    setTokenDraft('');
    setNameDraft(state.settings.assistantName);
    setAvatarDraft(state.settings.avatarEmoji);
    setFormError('');
    setShowSettings(!showSettings);
  };

  const handleSaveSettings = (event: React.FormEvent) => {
    event.preventDefault();
    const rawToken = tokenDraft.trim();
    if ((!rawToken && !state.settings.token) || (rawToken && !normalizeCompanionToken(rawToken))) {
      setFormError(
        '配对令牌格式无效：请到 CodeKiln「设置 → 设备 → Chrome 侧边栏伴生插件」点「复制令牌」（需 64 位十六进制字符，不要手动复制带圆点遮罩的文本）。'
      );
      return;
    }
    setFormError('');
    const posted = send({
      type: 'save_settings',
      patch: {
        ...(rawToken ? { token: rawToken } : {}),
        assistantName: nameDraft.trim() || '小满',
        avatarEmoji: avatarDraft,
      },
    });
    if (!posted) return;
    setTokenDraft('');
    if (state.connection === 'connected' && !rawToken) {
      setShowSettings(false);
    }
  };

  const isUnpaired = state.connection === 'unpaired';
  const settingsOpen = showSettings || isUnpaired;
  const hasConversation = timeline.length > 0;
  const settingsError = formError || state.connectionError;
  const hasPendingOrError =
    state.pendingApprovals.length > 0 ||
    state.pendingAsks.length > 0 ||
    Boolean(
      state.lastError &&
        !timeline.some((item) => item.kind === 'assistant' && item.errorMessage === state.lastError)
    );
  const requestScope = [state.sessionId, state.generation, state.browserActivity?.turnId];

  const liveBrowser = timeline.find(
    (item): item is Extract<MuseTimelineItem, { kind: 'workCard' }> =>
      item.kind === 'workCard' && item.browser && item.active
  );

  const statusDotClass =
    state.connection === 'connected'
      ? state.running
        ? 'bg-brand animate-pulse'
        : 'bg-success'
      : state.connection === 'connecting'
        ? 'bg-warning animate-pulse'
        : 'bg-ink-tertiary/60';

  const statusSubtitle =
    state.connection !== 'connected'
      ? state.connection === 'connecting'
        ? '正在连接本机 CodeKiln…'
        : isUnpaired
          ? '等待配对 CodeKiln'
          : 'CodeKiln 连接已断开'
      : state.managedTabs.length > 0
        ? `已共享 ${state.managedTabs.length} 个标签页`
        : 'CodeKiln 本机已就绪';

  const inputClass =
    'w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink transition placeholder:text-ink-tertiary focus:border-brand/60 focus:bg-surface focus:ring-3 focus:ring-brand/10 focus:outline-none';

  return (
    <div className="flex h-full flex-col bg-canvas text-ink">
      {/* Persistent assistant status header */}
      <header className="z-20 flex h-[52px] shrink-0 items-center justify-between border-b border-line/80 bg-surface/90 px-3.5 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-base ring-1 ring-line">
            <span>{state.settings.avatarEmoji}</span>
            <span
              className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-surface ${statusDotClass}`}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13px] font-semibold tracking-tight text-ink">
                {state.settings.assistantName}
              </span>
              {state.running && state.connection === 'connected' && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-soft px-1.5 py-px text-[10px] font-medium text-brand">
                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                  执行中
                </span>
              )}
            </div>
            <p className="truncate text-[11px] leading-4 text-ink-tertiary">{statusSubtitle}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {state.connection === 'connected' && (
            <button
              type="button"
              title="新建对话"
              onClick={() => send({ type: 'new_chat' })}
              className="flex h-7 w-7 items-center justify-center rounded-md text-ink-secondary transition hover:bg-muted hover:text-ink"
            >
              <Plus className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            title="连接与助手设置"
            onClick={handleToggleSettings}
            className={`flex h-7 w-7 items-center justify-center rounded-md transition ${
              showSettings
                ? 'bg-brand-soft text-brand'
                : 'text-ink-secondary hover:bg-muted hover:text-ink'
            }`}
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Compact shared-tab context strip */}
      {!settingsOpen &&
        state.connection === 'connected' &&
        (state.managedTabs.length > 0 || canAdoptCurrentTab) && (
          <div className="ck-scroll-x-none flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line/60 bg-surface/75 px-3 py-2">
            <span
              title="共享给助手的标签页"
              className="flex shrink-0 items-center text-ink-tertiary"
            >
              <Layers className="h-3.5 w-3.5" />
            </span>
            {state.managedTabs.map((tab) => (
              <div
                key={tab.tabId}
                className="group flex h-7 max-w-[176px] shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface pr-1 pl-2 text-[11px] transition hover:border-brand/35 hover:bg-brand-soft/40"
              >
                {tab.favIconUrl ? (
                  <img src={tab.favIconUrl} alt="" className="h-3.5 w-3.5 shrink-0 rounded-sm" />
                ) : (
                  <Globe className="h-3 w-3 shrink-0 text-ink-tertiary" />
                )}
                <button
                  type="button"
                  onClick={() => send({ type: 'focus_tab', tabId: tab.tabId })}
                  title={tab.title || tab.url}
                  className="min-w-0 flex-1 truncate text-left font-medium text-ink"
                >
                  {tab.title || shortHost(tab.url) || '新标签页'}
                </button>
                <button
                  type="button"
                  title="关闭该标签页"
                  onClick={() => send({ type: 'close_tab', tabId: tab.tabId })}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-ink-tertiary opacity-60 transition hover:bg-danger-soft hover:text-danger hover:opacity-100 group-hover:opacity-100"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            ))}
            {canAdoptCurrentTab && (
              <button
                type="button"
                title="在专属分组中后台新建当前页副本，不切换也不移动原标签页"
                onClick={() => send({ type: 'adopt_active_tab' })}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-dashed border-line-strong px-2.5 text-[11px] font-medium text-ink-secondary transition hover:border-brand/50 hover:text-brand"
              >
                <Link2 className="h-3 w-3" />
                <span>新开当前页</span>
              </button>
            )}
          </div>
        )}

      {settingsOpen ? (
        /* Settings / Pairing view */
        <div className="flex-1 overflow-y-auto px-4 py-4">
          <form onSubmit={handleSaveSettings} className="space-y-3.5">
            <section className="space-y-3 rounded-xl border border-line bg-surface p-3.5 shadow-card">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <BrandMark className="h-4 w-4 rounded-sm" />
                  <span className="text-xs font-semibold text-ink">
                    {isUnpaired ? '配对本机 CodeKiln' : '伴生插件设置'}
                  </span>
                </div>
                {!isUnpaired && (
                  <button
                    type="button"
                    title="关闭设置"
                    onClick={handleToggleSettings}
                    className="flex h-6 w-6 items-center justify-center rounded-md text-ink-tertiary transition hover:bg-muted hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="ck-token"
                  className="block text-[11px] font-medium text-ink-secondary"
                >
                  配对令牌
                </label>
                <input
                  id="ck-token"
                  type="password"
                  autoComplete="off"
                  value={tokenDraft}
                  onChange={(e) => {
                    setTokenDraft(e.target.value);
                    if (formError) setFormError('');
                  }}
                  placeholder={
                    state.settings.token ? '已配对，留空保留原令牌' : '粘贴 64 位配对令牌…'
                  }
                  className={`${inputClass} font-mono`}
                />
                <p className="text-[10.5px] leading-4 text-ink-tertiary">
                  CodeKiln「设置 → 设备 → Chrome 侧边栏伴生插件」中复制
                </p>
              </div>

              {settingsError && (
                <div className="flex items-start gap-2 rounded-lg border border-danger-line bg-danger-soft px-2.5 py-2 text-[11px] leading-relaxed text-danger">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 break-words">{settingsError}</span>
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="ck-name"
                  className="block text-[11px] font-medium text-ink-secondary"
                >
                  助手名称
                </label>
                <input
                  id="ck-name"
                  type="text"
                  value={nameDraft}
                  maxLength={24}
                  onChange={(e) => setNameDraft(e.target.value)}
                  className={inputClass}
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-[11px] font-medium text-ink-secondary">助手头像</span>
                <div className="grid grid-cols-6 gap-2">
                  {AVATAR_PRESETS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => setAvatarDraft(emoji)}
                      aria-pressed={avatarDraft === emoji}
                      className={`flex h-9 items-center justify-center rounded-lg text-base transition ${
                        avatarDraft === emoji
                          ? 'bg-brand-soft ring-2 ring-brand'
                          : 'bg-muted hover:bg-line'
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <section className="space-y-3 rounded-xl border border-line bg-surface p-3.5 shadow-card">
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-ink">自动共享当前标签页</span>
                  <span className="mt-0.5 block text-[11px] text-ink-tertiary">
                    自动把当前页挂到输入框，可点 × 移除
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={state.settings.autoAdoptCurrentTab}
                  onChange={(e) =>
                    send({
                      type: 'save_settings',
                      patch: { autoAdoptCurrentTab: e.target.checked },
                    })
                  }
                  className="ck-switch-input peer sr-only"
                />
                <span aria-hidden="true" className="ck-switch peer-checked:bg-brand" />
              </label>

              {state.models.length > 0 && (
                <div className="space-y-1.5 border-t border-line pt-3">
                  <label
                    htmlFor="ck-model"
                    className="block text-[11px] font-medium text-ink-secondary"
                  >
                    CodeKiln 模型
                  </label>
                  <div className="relative">
                    <select
                      id="ck-model"
                      value={activeModel ? `${activeModel.providerId}::${activeModel.modelId}` : ''}
                      onChange={(e) => {
                        const [providerId, modelId] = e.target.value.split('::');
                        if (providerId && modelId) {
                          send({ type: 'set_model', providerId, modelId });
                        }
                      }}
                      className={`${inputClass} appearance-none pr-8`}
                    >
                      {state.models.map((m) => (
                        <option
                          key={`${m.providerId}::${m.modelId}`}
                          value={`${m.providerId}::${m.modelId}`}
                        >
                          {m.providerName} · {m.modelName}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute top-2.5 right-2.5 h-3.5 w-3.5 text-ink-tertiary" />
                  </div>
                </div>
              )}
            </section>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="font-mono text-[10.5px] text-ink-tertiary">
                {state.port ? `127.0.0.1:${state.port}` : '仅本机回环'}
              </span>
              <div className="flex items-center gap-2">
                {state.connection === 'disconnected' && (
                  <button
                    type="button"
                    onClick={() => send({ type: 'reconnect' })}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 text-xs font-medium text-ink-secondary transition hover:bg-muted"
                  >
                    <RefreshCw className="h-3 w-3" />
                    重连
                  </button>
                )}
                <button
                  type="submit"
                  disabled={state.connection === 'connecting'}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-brand px-3.5 text-xs font-semibold text-white shadow-xs transition hover:bg-brand-hover disabled:opacity-60"
                >
                  {state.connection === 'connecting' && (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  {state.connection === 'connecting' ? '连接中…' : '保存并连接'}
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : (
        /* Main conversation timeline */
        <main ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
          {state.connection === 'disconnected' && state.connectionError && (
            <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-warning-line bg-warning-soft p-3 text-xs text-warning">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="font-medium break-words text-ink">{state.connectionError}</p>
                <button
                  type="button"
                  onClick={() => send({ type: 'reconnect' })}
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-surface px-2.5 text-[11px] font-medium text-ink shadow-2xs ring-1 ring-warning-line transition hover:bg-warning-soft"
                >
                  <RefreshCw className="h-3 w-3" />
                  立即重试
                </button>
              </div>
            </div>
          )}

          {/* Empty state */}
          {!hasConversation && (
            <div className="pt-2 pb-3">
              <div className="flex flex-col items-center pt-3 pb-5 text-center">
                <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-surface text-[26px] shadow-pop ring-1 ring-line">
                  <span>{state.settings.avatarEmoji}</span>
                  <span className="absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full bg-surface ring-1 ring-line">
                    <span className={`h-2.5 w-2.5 rounded-full ${statusDotClass}`} />
                  </span>
                </div>
                <h1 className="mt-3 text-[15px] font-semibold tracking-tight text-ink">
                  {state.settings.assistantName}
                </h1>
                <p className="mt-1.5 inline-flex max-w-full items-center gap-1.5 truncate rounded-full bg-muted px-2.5 py-1 text-[11px] text-ink-secondary">
                  <Sparkles className="h-3 w-3 shrink-0 text-brand" />
                  <span className="truncate">
                    {activeModelInfo
                      ? `${activeModelInfo.modelName} · CodeKiln`
                      : 'CodeKiln 浏览器助手'}
                  </span>
                </p>
              </div>

              {state.connection === 'connected' && (
                <div>
                  <p className="mb-2 px-0.5 text-[11px] font-medium text-ink-tertiary">
                    你可以这样问
                  </p>
                  <div className="space-y-2">
                    {SUGGESTIONS.map(({ prompt, Icon }) => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={!ready}
                        onClick={() => submit(prompt)}
                        className="group flex w-full items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-left shadow-card transition hover:border-brand/35 hover:shadow-pop disabled:opacity-50"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand transition group-hover:bg-brand group-hover:text-white">
                            <Icon className="h-3.5 w-3.5" />
                          </span>
                          <span className="truncate text-xs font-medium text-ink">{prompt}</span>
                        </span>
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-tertiary transition group-hover:translate-x-0.5 group-hover:text-brand" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* User bubbles → work cards → open document-style assistant replies */}
          <div className="space-y-5">
            {timeline.map((item) => {
              if (item.kind === 'user') {
                return (
                  <div key={item.key} className="ck-msg-enter flex flex-col items-end">
                    <div className="max-w-[86%] rounded-2xl rounded-br-md bg-brand-soft px-3.5 py-2.5 text-[13px] leading-[1.65] break-words whitespace-pre-wrap text-ink ring-1 ring-brand/10">
                      {item.text}
                    </div>
                    {item.pageContextUrl && (
                      <span className="mt-1 inline-flex max-w-[80%] items-center gap-1 text-[10px] text-ink-tertiary">
                        <Globe className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate">{shortHost(item.pageContextUrl)}</span>
                      </span>
                    )}
                  </div>
                );
              }

              if (item.kind === 'workCard') {
                const activity = state.browserActivity;
                const live =
                  item === liveBrowser && item.turnId && activity?.turnId === item.turnId;
                const tabId = item.tabId ?? (live ? activity?.tabId : undefined);
                const tab = item.browser && state.managedTabs.find((t) => t.tabId === tabId);
                const showViewport = live && tab && tab.tabId === activity?.tabId;
                const failed = item.steps.findLast((step) => step.status === 'error');
                const incomplete = item.steps.some((step) => step.status === 'incomplete');
                return (
                  <section
                    key={JSON.stringify([
                      state.sessionId,
                      state.generation,
                      state.connection,
                      item.key,
                    ])}
                    className={`ck-msg-enter w-full rounded-xl border bg-surface p-3 shadow-card ${
                      item.hasError ? 'border-danger-line' : 'border-line'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                          item.hasError
                            ? 'bg-danger-soft text-danger'
                            : item.active
                              ? 'bg-brand-soft text-brand'
                              : 'bg-muted text-ink-secondary'
                        }`}
                      >
                        {item.hasError ? (
                          <XCircle className="h-4 w-4" />
                        ) : item.browser ? (
                          <Globe className="h-4 w-4" />
                        ) : (
                          <Wrench className="h-4 w-4" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-ink">
                            {item.browser ? '浏览器' : '工具'}
                          </span>
                          {item.active ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium text-brand">
                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              进行中
                            </span>
                          ) : item.hasError ? (
                            <span className="shrink-0 text-[10px] font-medium text-danger">
                              执行异常
                            </span>
                          ) : (
                            <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-ink-tertiary">
                              <Check className="h-2.5 w-2.5" />
                              已完成
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-ink-secondary">
                          {item.latestLabel}
                        </div>
                      </div>
                    </div>

                    {failed && (
                      <p
                        role="status"
                        className="mt-2.5 rounded-lg border border-danger-line bg-danger-soft px-2.5 py-2 text-[11px] leading-relaxed break-words text-danger"
                      >
                        {failed.label}失败{failed.error && `：${failed.error}`}
                      </p>
                    )}

                    {showViewport && (
                      <div className="mt-2.5 overflow-hidden rounded-lg border border-line bg-muted">
                        {state.browserPreviewUrl &&
                        state.browserPreviewTabId === tabId &&
                        state.browserPreviewTurnId === item.turnId ? (
                          <img
                            src={state.browserPreviewUrl}
                            alt="浏览器预览"
                            className="block aspect-[16/10] w-full object-cover object-top"
                          />
                        ) : (
                          <div className="flex aspect-[16/10] w-full flex-col items-center justify-center gap-1.5 text-[11px] text-ink-tertiary">
                            <Globe className="h-5 w-5 text-ink-tertiary/50" />
                            <span>正在同步浏览器画面…</span>
                          </div>
                        )}
                      </div>
                    )}

                    {tab ? (
                      <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-muted/70 px-2.5 py-1.5">
                        <span className="min-w-0 truncate text-[10.5px] text-ink-tertiary">
                          {shortHost(tab.url) || '共享标签页'}
                        </span>
                        <button
                          type="button"
                          onClick={() => send({ type: 'focus_tab', tabId: tab.tabId })}
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-surface px-2.5 text-[11px] font-medium text-ink shadow-2xs ring-1 ring-line transition hover:text-brand hover:ring-brand/35"
                        >
                          <span>打开标签页</span>
                          <ExternalLink className="h-3 w-3 text-ink-tertiary" />
                        </button>
                      </div>
                    ) : (
                      item.browser &&
                      tabId !== undefined && (
                        <p className="mt-2 text-[11px] text-ink-tertiary">标签页已关闭或不再共享</p>
                      )
                    )}

                    {item.steps.length > 0 && (
                      <details className="ck-steps group mt-2.5 border-t border-line/70 pt-2">
                        <summary className="flex items-center justify-between rounded-md py-0.5 text-[11px] text-ink-tertiary transition hover:text-ink">
                          <span className="flex items-center gap-1">
                            <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
                            <span>
                              共 {item.steps.length} 步{incomplete ? ' · 部分步骤未返回结果' : ''}
                            </span>
                          </span>
                        </summary>

                        <div className="mt-2 space-y-1.5 rounded-lg bg-muted/60 p-2.5">
                          {item.steps.map((step) => (
                            <div
                              key={step.id}
                              className="flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-secondary"
                            >
                              {step.status === 'done' ? (
                                <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-success" />
                              ) : step.status === 'error' ? (
                                <XCircle className="mt-0.5 h-3 w-3 shrink-0 text-danger" />
                              ) : step.status === 'running' ? (
                                <Loader2 className="mt-0.5 h-3 w-3 shrink-0 animate-spin text-brand" />
                              ) : (
                                <AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-ink-tertiary" />
                              )}
                              <span className="min-w-0 flex-1 break-words">
                                <span className="font-medium text-ink">{step.label}</span>
                                {step.detail && (
                                  <span className="ml-1 text-ink-tertiary">{step.detail}</span>
                                )}
                                {step.status === 'error' && (
                                  <span className="ml-1 text-danger">
                                    {step.error || '执行失败'}
                                  </span>
                                )}
                                {step.status === 'aborted' && ' · 已中止'}
                                {step.status === 'incomplete' && ' · 未返回结果'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </section>
                );
              }

              return (
                <div key={item.key} className="ck-msg-enter w-full">
                  {item.text && (
                    <div>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-surface text-xs ring-1 ring-line">
                            {state.settings.avatarEmoji}
                          </span>
                          <span className="truncate text-[11px] font-semibold text-ink-secondary">
                            {state.settings.assistantName}
                          </span>
                        </div>
                        <CopyButton
                          text={item.text}
                          idleTitle="复制回复"
                          idleLabel="复制"
                          tone="light"
                        />
                      </div>
                      <MarkdownReply text={item.text} baseUrl={state.currentBrowserTab?.url} />
                    </div>
                  )}
                  {item.errorMessage && (
                    <div className="mt-2 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-xs break-words text-danger">
                      {item.errorMessage}
                    </div>
                  )}
                  {item.aborted && (
                    <p className="mt-1.5 text-[11px] text-ink-tertiary">本轮已中止</p>
                  )}
                </div>
              );
            })}

            {state.running && !timeline.some((item) => item.kind === 'workCard' && item.active) && (
              <div className="flex w-fit items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-[11px] text-ink-secondary shadow-card">
                <Loader2 className="h-3 w-3 animate-spin text-brand" />
                <span>{state.settings.assistantName}正在处理…</span>
              </div>
            )}
          </div>

          {/* Inline Approval & Ask Requests */}
          {hasPendingOrError && (
            <div className="mt-5 space-y-3">
              {state.pendingApprovals.map((req) => (
                <div
                  key={JSON.stringify([...requestScope, req])}
                  className="ck-msg-enter space-y-2.5 rounded-xl border border-warning-line bg-surface p-3.5 shadow-card"
                >
                  <div className="flex items-start gap-2.5">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-warning-soft text-warning">
                      <ShieldAlert className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-ink">
                        {req.phase === 'reviewing' ? '正在代审' : '需要你的确认'} ·{' '}
                        {friendlyToolLabel(req.tool)}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed break-words text-ink-secondary">
                        {req.summary}
                      </p>
                    </div>
                  </div>
                  {req.expiresAt !== undefined && req.expiresAt <= Date.now() ? (
                    <p className="text-xs text-warning">确认请求已过期</p>
                  ) : (
                    req.phase !== 'reviewing' && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() =>
                            send({
                              type: 'respond_approval',
                              requestId: req.requestId,
                              decision: 'allow',
                            })
                          }
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-brand px-3 text-xs font-medium text-white transition hover:bg-brand-hover"
                        >
                          <Check className="h-3.5 w-3.5" />
                          允许一次
                        </button>
                        {!req.protected && (
                          <button
                            type="button"
                            onClick={() =>
                              send({
                                type: 'respond_approval',
                                requestId: req.requestId,
                                decision: 'allowSession',
                              })
                            }
                            className="h-8 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-ink-secondary transition hover:bg-muted hover:text-ink"
                          >
                            本次会话允许
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            send({
                              type: 'respond_approval',
                              requestId: req.requestId,
                              decision: 'deny',
                            })
                          }
                          className="h-8 rounded-lg border border-danger-line bg-surface px-3 text-xs font-medium text-danger transition hover:bg-danger-soft"
                        >
                          拒绝
                        </button>
                      </div>
                    )
                  )}
                </div>
              ))}

              {/* Inline Ask Requests */}
              {state.pendingAsks.map((ask) => (
                <div
                  key={JSON.stringify([...requestScope, ask])}
                  className="ck-msg-enter space-y-2.5 rounded-xl border border-brand/20 bg-surface p-3.5 shadow-card"
                >
                  <div className="flex items-start gap-2">
                    <MessageCircleQuestion className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
                    <div className="min-w-0 flex-1 text-xs font-semibold leading-relaxed break-words text-ink">
                      {ask.question}
                    </div>
                  </div>
                  {ask.expiresAt !== undefined && ask.expiresAt <= Date.now() ? (
                    <p className="text-xs text-ink-tertiary">提问已过期</p>
                  ) : (
                    <>
                      {ask.options && ask.options.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {Array.from(new Set(ask.options)).map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              onClick={() =>
                                send({ type: 'respond_ask', requestId: ask.requestId, answer: opt })
                              }
                              className="rounded-full border border-brand/20 bg-brand-soft px-3 py-1.5 text-xs font-medium text-brand transition hover:bg-brand hover:text-white"
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      )}
                      {!ask.selectionOnly && (
                        <form
                          className="flex gap-1.5"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const value = new FormData(event.currentTarget).get('answer');
                            if (typeof value !== 'string' || !value.trim()) return;
                            send({
                              type: 'respond_ask',
                              requestId: ask.requestId,
                              answer: value.trim(),
                            });
                          }}
                        >
                          <input
                            type="text"
                            name="answer"
                            maxLength={50_000}
                            autoComplete="off"
                            placeholder="输入你的回复…"
                            className={`${inputClass} flex-1`}
                          />
                          <button
                            type="submit"
                            className="h-8 shrink-0 rounded-lg bg-brand px-3 text-xs font-medium text-white transition hover:bg-brand-hover"
                          >
                            发送
                          </button>
                        </form>
                      )}
                    </>
                  )}
                </div>
              ))}

              {state.lastError &&
                !timeline.some(
                  (item) => item.kind === 'assistant' && item.errorMessage === state.lastError
                ) && (
                  <div className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-xs text-danger">
                    {state.lastError}
                  </div>
                )}
            </div>
          )}
        </main>
      )}

      {/* Live browser bar + floating composer */}
      <footer className="z-10 shrink-0 border-t border-line/70 bg-surface/90 px-3.5 pt-2.5 pb-2.5 backdrop-blur-xl">
        {liveBrowser && !settingsOpen && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-brand/15 bg-brand-soft px-3 py-1.5 text-xs">
            <span className="flex min-w-0 items-center gap-1.5 font-medium text-ink">
              <Globe className="h-3.5 w-3.5 shrink-0 text-brand" />
              <span className="truncate text-[11px]">浏览器 · {liveBrowser.latestLabel}</span>
            </span>
            <button
              type="button"
              onClick={() => send({ type: 'takeover_now' })}
              className="shrink-0 text-[11px] font-semibold text-brand transition hover:text-brand-hover"
            >
              停止接管
            </button>
          </div>
        )}

        {/* Muse-style prompt bar: offer to attach the browser's current tab */}
        {!settingsOpen &&
          state.connection === 'connected' &&
          attachedTab === null &&
          shareableCurrentTab && (
            <div className="mb-2 flex items-center justify-between gap-2.5 rounded-xl border border-line bg-surface px-3 py-2 shadow-card">
              <span
                className="flex min-w-0 items-center gap-2 text-xs font-medium text-ink"
                title={shareableCurrentTab.title || shareableCurrentTab.url}
              >
                <Globe className="h-3.5 w-3.5 shrink-0 text-ink-tertiary" />
                <span className="truncate">
                  {shareableCurrentTab.title || shortHost(shareableCurrentTab.url) || '当前页面'}
                </span>
              </span>
              <button
                type="button"
                title="在专属分组后台新建副本操作，不切换也不移动原标签页"
                onClick={attachCurrentTab}
                className="shrink-0 text-[11.5px] font-semibold text-brand transition hover:text-brand-hover"
              >
                让 CodeKiln 控制此标签页
              </button>
            </div>
          )}

        <div className="rounded-2xl border border-line bg-surface p-2.5 shadow-input transition focus-within:border-brand/45 focus-within:ring-4 focus-within:ring-brand/10">
          {/* Attached tab chip (Muse composer context card) */}
          {attachedTab && (
            <div className="mb-2.5 flex items-center gap-2.5 rounded-xl bg-muted px-2.5 py-2">
              <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface shadow-xs">
                <Globe className="h-5 w-5 text-ink-tertiary" />
                {attachedTab.favIconUrl && /^https?:/i.test(attachedTab.favIconUrl) && (
                  <img
                    src={attachedTab.favIconUrl}
                    alt=""
                    className="absolute inset-0 m-auto h-5 w-5 rounded-xs"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] leading-4 text-ink-tertiary">
                  {hostnameOf(attachedTab.url)
                    ? `标签页 · ${hostnameOf(attachedTab.url)}`
                    : '标签页'}
                </div>
                <div
                  className="mt-0.5 truncate text-[13px] font-medium leading-5 text-ink"
                  title={attachedTab.title || attachedTab.url}
                >
                  {attachedTab.title || shortHost(attachedTab.url) || '未命名页面'}
                </div>
              </div>
              <button
                type="button"
                title="移除标签页"
                aria-label="移除标签页"
                onClick={detachAttachment}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface text-ink-secondary shadow-xs transition hover:bg-danger-soft hover:text-danger"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <textarea
            rows={1}
            maxLength={MAX_PROMPT_LENGTH}
            value={input}
            disabled={state.connection !== 'connected'}
            onChange={(e) => editInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={
              state.connection === 'connected'
                ? attachedTab
                  ? '关于这个标签页，你想让我做什么？'
                  : '发消息…'
                : '请先完成 CodeKiln 配对'
            }
            className="block max-h-28 min-h-[24px] w-full resize-none bg-transparent px-1 text-[13px] leading-6 text-ink placeholder:text-ink-tertiary focus:outline-none disabled:cursor-not-allowed"
          />

          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {state.connection === 'connected' ? (
                state.models.length > 0 ? (
                  <button
                    type="button"
                    title="选择模型"
                    onClick={() => {
                      if (!settingsOpen) handleToggleSettings();
                    }}
                    className="inline-flex max-w-[180px] items-center gap-1 rounded-full bg-muted px-2 py-1 text-[10px] font-medium text-ink-secondary transition hover:bg-brand-soft hover:text-brand"
                  >
                    <Sparkles className="h-2.5 w-2.5 shrink-0 text-brand" />
                    <span className="truncate">
                      {activeModelInfo?.modelName ?? activeModel?.modelId ?? '选择模型'}
                    </span>
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 px-1 text-[10px] text-ink-tertiary">
                    <Sparkles className="h-2.5 w-2.5 text-brand" />
                    CodeKiln
                  </span>
                )
              ) : (
                <span className="px-1 text-[10px] text-ink-tertiary">本机回环连接</span>
              )}
            </div>

            {state.running ? (
              <button
                type="button"
                title="停止"
                onClick={() => send({ type: 'abort' })}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-navy text-white transition hover:bg-danger"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                title="发送"
                disabled={!input.trim() || !ready}
                onClick={() => submit()}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-white shadow-xs transition hover:bg-brand-hover disabled:bg-muted disabled:text-ink-tertiary disabled:shadow-none"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className="mt-1.5 flex items-center justify-between px-1 text-[10px] text-ink-tertiary/80">
          <span>Enter 发送 · Shift + Enter 换行</span>
          <span className="inline-flex items-center gap-1">
            <BrandMark className="h-3 w-3 rounded-[2px]" />
            CodeKiln
          </span>
        </div>
      </footer>
    </div>
  );
}
