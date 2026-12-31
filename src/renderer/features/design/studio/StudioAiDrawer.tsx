import type { AttachedImage } from '@shared/types/agent';
import type { DesignWindowChat, DesignWindowChatChange } from '@shared/types/design';
import { ArrowUpRight, Frame, Layers, Plus, Sparkles, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Composer } from '@/components/chat/Composer';
import type { createComposerDrafts } from '@/components/chat/composerDraft';
import { CHAT_COL, type MessageTimelineHandle } from '@/components/chat/MessageTimelineSurface';
import { ModelPicker } from '@/components/chat/ModelPicker';
import { useUsableProviders } from '@/stores/modelDirectory/useProviders';
import { useSettingsStore } from '@/stores/settings';
import { useTranslation } from '../host/translation';
import { StudioSelect } from './controls/StudioSelect';
import { StudioChatTimeline } from './StudioChatTimeline';
import { StudioButton, type StudioSelectionContext } from './StudioShell';

interface StudioAiDrawerProps {
  chat: DesignWindowChat | null;
  projectId?: string;
  sessionId?: string | null;
  cwd?: string;
  selection?: StudioSelectionContext | null;
  onChangeSession?(id?: string): void;
  onStop?(runStartedAt: number): void;
  onConfigure(change: DesignWindowChatChange): void;
  changing?: boolean;
  streaming: boolean;
  drafts: ReturnType<typeof createComposerDrafts>;
  draftKey?: string;
  injectedDraft?: string;
  onDraftConsumed?(): void;
  onClose(): void;
  onOpenConversation(): void;
  onSend(
    text: string,
    selection: StudioSelectionContext | undefined,
    images: AttachedImage[]
  ): Promise<boolean>;
  error?: string;
  sending: boolean;
}

// Only explicit choices cross the window boundary. Model normalization belongs to the owner.
const ownerNormalizes = () => {};

/** The studio owns the selection and window controls, not a second conversation or editor. */
export function StudioAiDrawer({
  chat,
  projectId,
  sessionId,
  cwd,
  selection,
  onChangeSession,
  onStop,
  onConfigure,
  changing,
  streaming,
  drafts,
  draftKey,
  injectedDraft,
  onDraftConsumed,
  onClose,
  onOpenConversation,
  onSend,
  error,
  sending,
}: StudioAiDrawerProps) {
  const { t, locale } = useTranslation();
  const zh = locale.startsWith('zh');
  const providers = useUsableProviders();
  const virtualModels = useSettingsStore((state) => state.virtualModels);
  const timeline = useRef<MessageTimelineHandle>(null);
  const [ignored, setIgnored] = useState(false);
  const key =
    selection &&
    JSON.stringify([
      selection.document,
      selection.location ?? 'root',
      selection.frameId,
      selection.targets,
      selection.source,
      selection.layerName,
    ]);
  const last = useRef({ key, sessionId });
  useLayoutEffect(() => {
    const switched = last.current.sessionId && last.current.sessionId !== sessionId;
    if (switched || last.current.key !== key) setIgnored(false);
    last.current = { key, sessionId };
  }, [key, sessionId]);
  const included = selection && !ignored ? selection : null;
  const locked = Boolean(changing || sending || streaming || chat?.needsAttention);
  const canChange = Boolean(projectId && sessionId && onChangeSession);
  const ignoreLabel = zh ? '忽略本次选区' : 'Ignore selection';
  const focusKey = draftKey ?? sessionId ?? 'unbound';
  const configure = (change: DesignWindowChatChange) => {
    if (!locked) onConfigure(change);
  };
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-2">
        {canChange ? (
          <>
            <div data-studio-chat-select="" className="min-w-0 flex-1">
              <StudioSelect
                label={zh ? '切换设计对话' : 'Switch design chat'}
                value={sessionId ?? ''}
                disabled={locked}
                className="w-full"
                placeholder={chat?.title || t('studio.chat')}
                options={(chat?.sessions ?? []).map((item) => ({
                  value: item.id,
                  label: item.title || t('studio.untitled'),
                }))}
                onChange={(id) => {
                  if (id !== sessionId) onChangeSession?.(id);
                }}
              />
            </div>
            <button
              type="button"
              data-studio-new-chat=""
              disabled={locked}
              title={t('studio.newChat')}
              aria-label={t('studio.newChat')}
              onClick={() => onChangeSession?.()}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-35"
            >
              <Plus size={15} />
            </button>
          </>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 text-xs font-medium">
            <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{chat?.title || t('studio.chat')}</span>
          </div>
        )}
        <button
          type="button"
          data-studio-open-conversation=""
          disabled={changing}
          onClick={onOpenConversation}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t('studio.openConversation')}
          title={t('studio.chatOptions')}
        >
          <ArrowUpRight size={15} />
        </button>
        <StudioButton title={t('studio.closeChat')} onClick={onClose}>
          <X size={15} />
        </StudioButton>
      </header>
      <div data-slot="chat-view" className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <StudioChatTimeline key={focusKey} ref={timeline} chat={chat} streaming={streaming} />
        <div
          data-slot="chat-composer-dock"
          className="@container grid shrink-0 grid-cols-[minmax(0,1fr)_var(--scrollbar-size)] pb-[12px] pt-[4px]"
        >
          <div className={`${CHAT_COL} min-w-0 space-y-2`}>
            {chat?.needsAttention && (
              <button
                data-studio-attention=""
                type="button"
                onClick={onOpenConversation}
                className="flex w-full items-center justify-between gap-2 rounded-lg bg-selection px-3 py-2 text-left text-xs text-selection-foreground hover:opacity-90"
              >
                {t('studio.attention')}
                <ArrowUpRight className="size-3.5 shrink-0" />
              </button>
            )}
            {error && (
              <p
                role="alert"
                className="max-h-20 overflow-y-auto text-xs text-destructive [overflow-wrap:anywhere]"
              >
                {error}
              </p>
            )}

            <Composer
              isolated
              allowAgentMentions={false}
              focusKey={focusKey}
              drafts={drafts}
              injectedDraft={injectedDraft}
              injectedDraftAppend
              onDraftConsumed={onDraftConsumed}
              cwd={cwd}
              commands={[]}
              placeholder={streaming ? undefined : t('studio.chatInput')}
              running={streaming}
              busy={streaming && !!chat?.runStartedAt && !!onStop}
              locked={Boolean(changing || sending || chat?.needsAttention)}
              onAbort={() => {
                if (streaming && !changing && chat?.runStartedAt) onStop?.(chat.runStartedAt);
              }}
              onSend={async ({ text, images, recipient }) => {
                if (
                  changing ||
                  sending ||
                  chat?.needsAttention ||
                  recipient ||
                  (!text && !images.length)
                )
                  return false;
                const accepted = await onSend(text, included ?? undefined, images);
                if (accepted) {
                  timeline.current?.scrollToBottom();
                  setIgnored(false);
                }
                return accepted;
              }}
              toolbar={
                <div
                  key={`${focusKey}:${locked}`}
                  inert={locked}
                  className="min-w-0 [&_[data-model-picker=trigger]]:max-w-full"
                >
                  <ModelPicker
                    providers={providers}
                    virtualModels={virtualModels}
                    providerId={chat?.providerId ?? ''}
                    modelId={chat?.model ?? ''}
                    reasoningEnabled={chat?.reasoningEnabled ?? false}
                    thinkingLevel={chat?.thinkingLevel ?? 'medium'}
                    onSelectWithCapabilities={(providerId, modelId) =>
                      configure({ kind: 'model', providerId, modelId })
                    }
                    onReasoningChange={(enabled) => configure({ kind: 'reasoning', enabled })}
                    onThinkingChange={(level) => configure({ kind: 'thinking', level })}
                    onReasoningNormalize={ownerNormalizes}
                    onThinkingNormalize={ownerNormalizes}
                  />
                </div>
              }
              contextSlot={
                included && (
                  <div className="min-w-0 px-3 pt-2">
                    <div
                      data-studio-selection=""
                      className="flex h-6 w-fit max-w-full items-center gap-1 rounded-[6px] bg-selection pl-2 pr-0.5 text-[11px] text-selection-foreground"
                    >
                      {included.layerName ? (
                        <Layers size={12} className="shrink-0" />
                      ) : (
                        <Frame size={12} className="shrink-0" />
                      )}
                      <span className="truncate" title={included.document}>
                        {zh ? '已选：' : 'Selected: '}
                        {[included.frameTitle || included.frameId, included.layerName]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <button
                        type="button"
                        data-studio-ignore-selection=""
                        title={ignoreLabel}
                        aria-label={ignoreLabel}
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-background/70"
                        onClick={() => setIgnored(true)}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                )
              }
            />
          </div>
        </div>
      </div>
    </>
  );
}
