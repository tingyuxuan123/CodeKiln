import type { DesignWindowChat } from '@shared/types/design';
import { ArrowUp, ArrowUpRight, LoaderCircle, Sparkles, Wrench, X } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from '../host/translation';
import { StudioButton } from './StudioShell';

interface StudioAiDrawerProps {
  chat: DesignWindowChat | null;
  streaming: boolean;
  draft: string;
  onDraftChange(text: string): void;
  onClose(): void;
  onOpenConversation(): void;
  onSend(text: string): Promise<void>;
  error?: string;
  sending: boolean;
}

/** Read-only transcript from the main window. The host owns the draft and delivery result. */
export function StudioAiDrawer({
  chat,
  streaming,
  draft,
  onDraftChange,
  onClose,
  onOpenConversation,
  onSend,
  error,
  sending,
}: StudioAiDrawerProps) {
  const { t } = useTranslation();
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const inFlight = useRef(false);
  const composing = useRef(false);
  const text = draft.trim();
  const send = async () => {
    if (!text || sending || inFlight.current || composing.current) return;
    inFlight.current = true;
    follow.current = true;
    try {
      await onSend(text);
    } catch {
      /* The window displays the error without discarding the draft. */
    } finally {
      inFlight.current = false;
    }
  };
  useLayoutEffect(() => {
    const node = log.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  });
  return (
    <>
      <header className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
        <button
          type="button"
          data-studio-open-conversation=""
          onClick={onOpenConversation}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t('studio.openConversation')}
          title={t('studio.chatOptions')}
        >
          <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{chat?.title || t('studio.chat')}</span>
          <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
        <StudioButton title={t('studio.closeChat')} onClick={onClose}>
          <X size={15} />
        </StudioButton>
      </header>
      <div
        ref={log}
        role="log"
        aria-label={t('studio.chat')}
        aria-live="off"
        onScroll={(event) => {
          const node = event.currentTarget;
          follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 40;
        }}
        className="min-h-0 flex-1 select-text overflow-y-auto overscroll-contain px-4 py-3 text-[13px] leading-relaxed [overflow-wrap:anywhere]"
      >
        {!chat?.messages.length && !streaming && (
          <div className="flex h-full items-center justify-center text-center text-muted-foreground">
            {t('studio.emptyChat')}
          </div>
        )}
        {chat?.messages.map(({ role, text }, index) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: Bounded, stateless text rows have no message identifiers.
            key={index}
            data-role={role}
            className={
              role === 'user'
                ? 'mb-3 ml-auto w-fit max-w-[92%] whitespace-pre-wrap rounded-xl bg-muted px-3 py-2'
                : role === 'tool'
                  ? 'mb-2 flex items-center gap-1.5 text-xs text-muted-foreground'
                  : 'mb-3 whitespace-pre-wrap'
            }
          >
            {role === 'tool' && <Wrench className="size-3 shrink-0" />}
            {text}
          </div>
        ))}
        {streaming && !chat?.needsAttention && (
          <div role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 motion-safe:animate-spin" />
            {t('studio.working')}
          </div>
        )}
      </div>
      <div className="shrink-0 space-y-2 p-3 pt-1">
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
        <div className="rounded-xl border border-border bg-background p-2 shadow-sm focus-within:border-ring">
          <textarea
            rows={3}
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            className="block max-h-40 min-h-14 w-full resize-none bg-transparent px-1 py-0.5 text-[13px] leading-relaxed outline-none placeholder:text-muted-foreground [field-sizing:content]"
            placeholder={t('studio.chatInput')}
            aria-label={t('studio.chatInput')}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onKeyDown={(event) => {
              if (
                event.key !== 'Enter' ||
                event.shiftKey ||
                event.nativeEvent.isComposing ||
                composing.current ||
                event.nativeEvent.keyCode === 229
              )
                return;
              event.preventDefault();
              void send();
            }}
          />
          <div className="mt-1 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={onOpenConversation}
              title={t('studio.chatOptions')}
              className="min-w-0 truncate rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {chat?.model || t('studio.chat')}
            </button>
            <button
              type="button"
              disabled={sending || !text}
              title={t('studio.sendMessage')}
              aria-label={t('studio.sendMessage')}
              onClick={() => void send()}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground text-background hover:opacity-85 disabled:opacity-30"
            >
              {sending ? (
                <LoaderCircle className="size-4 motion-safe:animate-spin" />
              ) : (
                <ArrowUp size={16} />
              )}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
