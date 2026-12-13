import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

export interface MessageCoworkerDeps {
  from: string;
  peers: () => string[];
  notify: (to: string, text: string) => boolean | undefined;
}

/** Peer coordination can piggyback on a live Run but never start a billable turn. */
export class PeerInbox {
  private runId?: string;
  private messages: string[] = [];

  offer(runId: string | undefined, message: string) {
    if (!runId) return false;
    if (this.runId !== runId) this.messages = [];
    this.runId = runId;
    if (this.messages.length >= 8 || message.length > 8192) return false;
    this.messages.push(message);
    return true;
  }

  take(runId: string | undefined) {
    const messages = this.messages;
    this.messages = [];
    return runId && this.runId === runId ? messages : [];
  }
}

function rosterLine(peers: string[]): string {
  return peers.length > 0 ? peers.join(', ') : '(none)';
}

/** 同父会话内仅在本次运行中交换信息，不经会自动唤醒闲置会话的 notifier。 */
export function createMessageCoworkerTool(deps: MessageCoworkerDeps): ToolDefinition {
  return {
    name: 'message_coworker',
    label: 'Message coworker',
    description:
      'Send a message to another named coworker under the same parent session. ' +
      'Only running peers can receive brief notes via their next tool result. Idle peers are not woken. ' +
      'Delivery is best effort. Replies arrive later via their message_coworker — ' +
      'continue your own work after sending.',
    promptSnippet:
      'message_coworker: message a peer coworker (to + text). Async; they reply with message_coworker.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient coworker name' },
        text: { type: 'string', description: 'Message body' },
      },
      required: ['to', 'text'],
    } as unknown as ToolDefinition['parameters'],
    async execute(_id, params) {
      const { to, text } = params as { to?: string; text?: string };
      if (!to?.trim()) throw new Error('to is required');
      if (!text?.trim()) throw new Error('text is required');
      const target = to.trim();
      const peers = deps.peers();
      if (target === deps.from) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `(cannot message yourself — peers: ${rosterLine(peers)})`,
            },
          ],
          details: undefined,
        };
      }
      if (!peers.includes(target)) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `(unknown coworker "${target}" — peers: ${rosterLine(peers)})`,
            },
          ],
          details: undefined,
        };
      }
      const queued = deps.notify(target, `Message from coworker "${deps.from}":\n${text}`);
      if (queued === false)
        return {
          content: [
            {
              type: 'text' as const,
              text: '(not queued: peer inactive or inbox limit reached. Inform the main agent instead.)',
            },
          ],
          details: undefined,
        };
      return {
        content: [
          {
            type: 'text' as const,
            text: `(queued for coworker "${target}" — best effort this Run; any reply arrives later via message_coworker, continue your own work)`,
          },
        ],
        details: undefined,
      };
    },
  };
}
