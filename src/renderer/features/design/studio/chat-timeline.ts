import type { DesignWindowChat } from '@shared/types/design';
import type { TimelineItem } from '@/stores/sessions/timeline';

/** Adapt the bounded, visible projection. Never reconstruct raw tool calls or a session store. */
export function studioTimeline(
  messages: DesignWindowChat['messages'],
  running: boolean
): TimelineItem[] {
  let user: Extract<TimelineItem, { kind: 'user' }> | undefined;
  return messages.map((message, index) => {
    const { role, text, timestamp } = message;
    const key = message.key ?? `${role}:${index}`;
    if (role === 'user') {
      user = { kind: 'user', key, text, images: [], timestamp };
      return user;
    }
    if (user) {
      user.replyModel ??= message.model;
      user.replyAt ??= timestamp;
    }
    if (role === 'tool') {
      return {
        kind: 'tool',
        key,
        name: text,
        summary: '',
        state: message.state === 'error' || message.state === 'running' ? message.state : 'ok',
        output: null,
        edits: null,
        writeContent: null,
        todos: null,
        durationMs: null,
        agentMeta: null,
      };
    }
    const next = messages[index + 1];
    return {
      kind: 'text',
      key,
      text,
      timestamp,
      streaming: running && !next,
      turnEnd: next ? next.role === 'user' : !running,
    };
  });
}
