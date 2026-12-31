import { stripPastedTextRefs } from '@shared/pastedText';
import { parsePlanMessage, planPhase, splitPlanPrefix } from '@shared/planMode';
import { restoreSkillCommands } from '@shared/skillCommands';
import type { DesignWindowChat } from '@shared/types/design';
import { stripUserImageProcessingHints } from '@shared/userImageHints';
import { mentionDisplayText } from '@/components/chat/mentionComposer';
import type { Conversation } from '@/stores/sessions';
import { canChangeChat, studioConversations } from './host/studio-chats';
import { stripDesignSelection } from './studio/chat-selection';

type ChatSource = Pick<Conversation, 'title' | 'messages'> &
  Partial<
    Pick<
      Conversation,
      | 'pendingAsks'
      | 'pendingApprovals'
      | 'pendingCapabilityAsks'
      | 'activeOauthAsk'
      | 'lastModelId'
      | 'planState'
      | 'runStartedAt'
    >
  >;
type Row = DesignWindowChat['messages'][number];

function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  // IPC uses JS string lengths. Don't leave a broken surrogate at the boundary.
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
}

// Streamed thought blocks can span adjacent text fragments and intervening tool calls.
function bodyFilter() {
  let hidden = 0;
  return (text: string) => {
    let start = 0;
    let visible = '';
    for (const tag of text.matchAll(
      /<(\/?)(?:thinking|think|memory_snapshot|system-reminder)\b[^>]*>/gi
    )) {
      if (!hidden) visible += text.slice(start, tag.index);
      hidden = tag[1] ? Math.max(0, hidden - 1) : hidden + 1;
      start = tag.index + tag[0].length;
    }
    return (visible + (hidden ? '' : text.slice(start))).trim();
  };
}

function visibleUser(text: string) {
  // Composer trims leading whitespace, including the selection separator on an image-only turn.
  const plain = splitPlanPrefix(stripDesignSelection(`\n\n${text.trim()}`).trim()).rest.replace(
    /^(?:<(role|workspace-migrated)>[\s\S]*?<\/\1>\s*)+/,
    ''
  );
  const plan = parsePlanMessage(plain);
  if (plan) return plan.kind === 'feedback' ? plan.feedback : '';
  const restored = restoreSkillCommands(plain);
  // Injected worker messages and partial/truncated envelopes are not user chat.
  if (
    /^<(?:skill|role|agent-notification|background-task-update|goal-continuation|message-from-main-agent|coworker-hired|coworker-dismissed|board_post|user_message|workspace-migrated|plan-mode|plan-approved|plan-feedback|active-plan)\b/.test(
      restored
    )
  )
    return '';
  return bodyFilter()(mentionDisplayText(stripPastedTextRefs(restored)));
}

/** Main renderer only. Build a fresh allowlisted view, never forward message objects or tool results. */
export function projectDesignChat(source: ChatSource): DesignWindowChat {
  return projectChat(source);
}

function projectChat(
  source: ChatSource,
  timeline?: Pick<Conversation, 'historyBaseIndex' | 'status'>
): DesignWindowChat {
  const messages: Row[] = [];
  const toolStates = new Map<string, 'done' | 'error'>();
  let activeTurn = timeline?.status === 'running';
  let budget = 32768;
  const push = (row: Row) => {
    if (messages.length >= 40 || budget === 0) return;
    const text = clip(row.text, Math.min(8192, budget));
    if (!text) return;
    messages.push({ ...row, text });
    budget -= text.length;
  };
  for (let i = source.messages.length - 1; i >= 0 && messages.length < 40 && budget > 0; i--) {
    const { role, content, timestamp, model, toolCallId, isError } = source.messages[i];
    const meta = (part: number) =>
      timeline
        ? {
            key: `${(timeline.historyBaseIndex ?? 0) + i}:${part}`,
            ...(timestamp !== undefined &&
            Number.isSafeInteger(timestamp) &&
            timestamp >= 0 &&
            timestamp <= 8640000000000000
              ? { timestamp }
              : {}),
          }
        : {};
    if (role === 'toolResult' && toolCallId && timeline)
      toolStates.set(toolCallId, isError ? 'error' : 'done');
    if (role === 'user') {
      activeTurn = false;
      const body = content.map((part) => (part.type === 'text' ? part.text : '')).join('');
      const hasImage = content.some((part) => part.type === 'image');
      const text = visibleUser(hasImage ? stripUserImageProcessingHints(body) : body);
      push({ role, text: text || (hasImage && timeline ? '🖼️' : ''), ...meta(0) });
    } else if (role === 'assistant') {
      const visibleBody = bodyFilter();
      const rows: Row[] = [];
      const parts: string[] = [];
      let start = 0;
      const flush = () => {
        if (!parts.length) return;
        rows.push({
          role,
          text: visibleBody(parts.join('')),
          ...meta(start),
          ...(timeline && model?.trim() && !/\p{Cc}/u.test(model)
            ? { model: clip(model, 256) }
            : {}),
        });
        parts.length = 0;
      };
      for (const [ordinal, part] of content.entries()) {
        if (part.type === 'text') {
          if (!parts.length) start = ordinal;
          parts.push(part.text);
        } else if (part.type === 'toolCall') {
          flush();
          const state = toolStates.get(part.id) ?? (activeTurn ? 'running' : undefined);
          rows.push({
            role: 'tool',
            text: part.name,
            ...meta(ordinal),
            ...(state ? { state } : {}),
          });
        }
      }
      flush();
      for (const row of rows.reverse()) push(row);
    }
  }
  return {
    title: clip(visibleUser(source.title), 256),
    ...(source.runStartedAt ? { runStartedAt: source.runStartedAt } : {}),
    ...(source.lastModelId ? { model: clip(source.lastModelId, 256) } : {}),
    messages: messages.reverse(),
    needsAttention: Boolean(
      source.pendingAsks?.length ||
        source.pendingApprovals?.some((request) => request.phase !== 'reviewing') ||
        source.pendingCapabilityAsks?.length ||
        source.activeOauthAsk ||
        planPhase(source.planState) === 'awaiting_review'
    ),
  };
}

export function projectStudioChat(
  source: Conversation,
  conversations: Record<string, Conversation>,
  popped: readonly string[]
): DesignWindowChat {
  const chat = projectChat(source, source);
  if (source.lastProviderId) chat.providerId = clip(source.lastProviderId, 256);
  chat.reasoningEnabled = source.reasoningEnabled ?? false;
  chat.thinkingLevel = source.thinkingLevel ?? 'medium';
  const others = studioConversations(source.projectId, conversations).filter(
    (c) => c.id !== source.id && !popped.includes(c.id) && canChangeChat(c)
  );
  others.sort((a, b) => (b.lastActiveAt ?? b.createdAt) - (a.lastActiveAt ?? a.createdAt));
  chat.sessions = [
    { id: source.id, title: chat.title },
    ...others.slice(0, 99).map((c) => ({ id: c.id, title: clip(visibleUser(c.title), 256) })),
  ];
  return chat;
}
