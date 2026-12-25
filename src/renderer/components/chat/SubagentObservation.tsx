import { strengthLabels } from '@shared/collaboration';
import type { CoworkerTabTone } from '@shared/conversationDotTone';
import type { ProjectedMessage } from '@shared/types/agent';
import { Ban, Check, ChevronDown, MessageSquarePlus, Square } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/i18n';
import type { SubagentDirectoryEntry } from '@/lib/subagentTargets';
import { useSessionsStore } from '@/stores/sessions';
import { computeStats, formatDuration, formatTokens } from '@/stores/sessions/stats';
import { ConversationStatusIndicator } from './ConversationStatusIndicator';
import {
  agentDurationMs,
  dispatchSelection,
  formatAgentActivity,
  isDockAgentRunning,
  shortenPaths,
} from './taskDock';

type StatusEntry = Pick<SubagentDirectoryEntry, 'status' | 'pending' | 'closed' | 'ended'>;

export function agentTabState(entry: StatusEntry | undefined, fallback: CoworkerTabTone = 'idle') {
  if (!entry) return fallback;
  if (entry.pending === 'approval') return 'attention';
  if (entry.pending === 'answer' || entry.status === 'awaiting_input') return 'waiting';
  if (isDockAgentRunning(entry)) return 'running';
  if (entry.status === 'failed') return 'failed';
  if (entry.status === 'succeeded') return 'completed';
  if (entry.status === 'cancelled' || entry.status === 'interrupted') return 'stopped';
  return 'idle';
}

type TabState = ReturnType<typeof agentTabState>;

export function AgentTabIcon({ state }: { state: TabState }) {
  if (state === 'completed')
    return <Check data-tone="completed" className="size-3.5 text-success" />;
  if (state === 'stopped')
    return <Ban data-tone="stopped" className="size-3.5 text-muted-foreground" />;
  return <ConversationStatusIndicator tone={state} size="sm" />;
}

export function AgentStatusLabel({ entry }: { entry: StatusEntry }) {
  const { t } = useI18n();
  if (entry.pending === 'approval') return t('Pending approval');
  if (entry.pending === 'answer') return t('Waiting for your answer');
  if (entry.closed && !['succeeded', 'failed', 'cancelled', 'interrupted'].includes(entry.status))
    return t('Ended');
  const labels: Record<SubagentDirectoryEntry['status'], string> = {
    starting: 'Starting',
    running: 'Running',
    waiting: 'Waiting',
    queued: 'Queued',
    validating: 'Validating',
    awaiting_input: 'Awaiting input',
    failed: 'Failed',
    succeeded: 'Completed',
    cancelled: 'Cancelled',
    interrupted: 'Interrupted',
    ended: 'Ended',
  };
  return t(labels[entry.status]);
}

// Only look at this turn. Never present a previous run, a tool result or the role prompt as an answer.
export function turnDetails(messages: ProjectedMessage[], start?: number) {
  const steps: ProjectedMessage[] = [];
  let tools = 0;
  let text = '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === 'user') break;
    if (message.role !== 'assistant') continue;
    const at = message.timing?.stepStartMs ?? message.timestamp;
    if (start !== undefined && at !== undefined && at < start) break;
    steps.push(message);
    for (const part of message.content) {
      if (part.type === 'toolCall') tools++;
    }
    if (!text)
      text = message.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join(' ')
        .trim()
        .slice(0, 400);
  }
  const { inputTokens, outputTokens } = computeStats(steps.reverse());
  return { tools, tokens: inputTokens + outputTokens, text };
}

function ObservationDetails({
  entry,
  preview = false,
}: {
  entry: SubagentDirectoryEntry;
  preview?: boolean;
}) {
  const { t } = useI18n();
  const id = entry.childConversationId;
  const messages = useSessionsStore((s) => s.conversations[id]?.messages);
  const runStartedAt = useSessionsStore((s) => s.conversations[id]?.runStartedAt);
  const running = isDockAgentRunning(entry);
  const start = running ? runStartedAt : entry.startedAt;
  const details = useMemo(() => turnDetails(messages ?? [], start), [messages, start]);
  const duration = agentDurationMs(
    { ...entry, running, createdAt: start ?? entry.createdAt },
    Date.now()
  );
  const activity = entry.activity;
  const summary =
    entry.error ||
    (running
      ? activity && activity.phase !== 'writing'
        ? formatAgentActivity(activity, { thinking: t('Thinking…'), writing: t('Writing reply…') })
        : entry.previewText || (start && details.text) || (activity && t('Writing reply…'))
      : details.text);

  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5 text-[calc(12rem/14)] text-muted-foreground tabular-nums">
        <AgentTabIcon state={agentTabState(entry)} />
        <span className="shrink-0">
          <AgentStatusLabel entry={entry} />
        </span>
        <span className="truncate">
          {[
            duration !== undefined && formatDuration(duration),
            details.tools > 0 && t('{{count}} tool calls', { count: details.tools }),
            details.tokens > 0 && t('{{count}} tokens', { count: formatTokens(details.tokens) }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      {preview && (
        <p className="mt-2 line-clamp-4 text-[calc(12rem/14)] leading-relaxed break-words text-foreground/90">
          {summary ? shortenPaths(summary) : t('Open the tab to see the full process.')}
        </p>
      )}
    </>
  );
}

export function SubagentPreview({
  label,
  entry,
  parentId,
}: {
  label: string;
  entry: SubagentDirectoryEntry;
  parentId?: string;
}) {
  const { t } = useI18n();
  const parentMessages = useSessionsStore((s) =>
    parentId ? s.conversations[parentId]?.messages : undefined
  );
  const selection = useMemo(
    () => parentMessages && dispatchSelection(parentMessages, entry.agentId),
    [parentMessages, entry.agentId]
  );
  const id = entry.childConversationId;
  useEffect(() => {
    // Cold, recorded results only. Hovering must not reload a running worker or select a tab.
    const state = useSessionsStore.getState();
    const child = state.conversations[id];
    if (!child?.started && child?.sessionFile && !child.messages.length)
      return state.acquireObservation(id);
  }, [id]);
  return (
    <div
      data-slot="subagent-preview"
      className="w-72 max-w-full px-1 py-1.5 text-left [text-wrap:wrap]"
    >
      <p className="mb-1 truncate text-[calc(13rem/14)] font-medium">{label}</p>
      <ObservationDetails entry={entry} preview />
      {(selection || entry.modelId) && (
        <div className="mt-2 space-y-0.5 text-[calc(11rem/14)] leading-relaxed text-muted-foreground">
          {selection && (
            <p className="truncate">
              {t('Dispatch model')} · {selection.model}
            </p>
          )}
          {selection?.reason && (
            <p className="line-clamp-3 break-words">
              {t('Model choice')} · {selection.reason}
            </p>
          )}
          {!selection?.reason && selection?.strength && (
            <p>
              {t('Model strengths')} · {t(strengthLabels[selection.strength])}
            </p>
          )}
          {entry.modelId && !selection?.model.endsWith(`/${entry.modelId}`) && (
            <p className="truncate">
              {t('Current model')} · {entry.modelId}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Keep approvals and the queue outside this disclosure. Only a selectable coworker can receive input. */
export function SubagentInput({
  entry,
  children,
}: {
  entry: SubagentDirectoryEntry;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const canWrite = entry.canOpenConversation && entry.mode === 'coworker' && !entry.closed;
  const showInput = canWrite && expanded;
  return (
    <>
      <div
        data-slot="subagent-observation"
        className="flex min-h-9 items-center gap-2 border-t border-line pt-1 text-[calc(12rem/14)] text-muted-foreground"
      >
        <ObservationDetails entry={entry} />
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {canWrite ? (
            <button
              type="button"
              aria-expanded={showInput}
              onClick={() => setExpanded(!showInput)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-foreground hover:bg-secondary focus-visible:ring-1"
            >
              {showInput ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <MessageSquarePlus className="size-3.5" />
              )}
              {showInput ? t('Hide input') : t('Give instructions')}
            </button>
          ) : (
            <span>{t('Read-only')}</span>
          )}
          {!showInput && isDockAgentRunning(entry) && (
            <button
              type="button"
              aria-label={t('Stop subagent')}
              title={t('Stop subagent')}
              onClick={() => void window.electronAPI.agent.abort(entry.childConversationId)}
              className="inline-flex size-7 items-center justify-center rounded-md hover:bg-destructive/10 hover:text-destructive focus-visible:ring-1"
            >
              <Square className="size-3.5" />
            </button>
          )}
        </div>
      </div>
      {showInput && children}
    </>
  );
}
