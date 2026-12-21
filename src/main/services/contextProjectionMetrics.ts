import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ContextMapClassKey, ContextReportItem } from '@shared/contextMemoryIpc';

type Kind = ContextReportItem['kind'];

export function toolName(value: unknown) {
  return typeof value === 'string' && value.length <= 256 && value.trim() ? value : undefined;
}

export function tokens(bytes: number) {
  return Math.ceil(bytes / 3.5);
}

/** The map and the inspector use one estimate per message. Class proportions
 * use unrounded byte weights. SDK metadata, image data and tool details are excluded. */
export function measure(
  message: AgentMessage,
  add?: (kind: Kind, tokens: number, name?: string) => void,
  calls?: Map<string, string>,
  committed?: Set<string>,
  weigh?: (key: ContextMapClassKey, bytes: number) => void
): number {
  if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'toolResult')
    return 0;
  let bytes = 0;
  const content =
    typeof message.content === 'string'
      ? [{ type: 'text' as const, text: message.content }]
      : message.content;
  for (const block of content ?? []) {
    let size = 0;
    let kind: Kind;
    let name: string | undefined;
    if (block.type === 'text' && typeof block.text === 'string') {
      kind = message.role === 'assistant' ? 'modelText' : 'userText';
      size = Buffer.byteLength(block.text);
    } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
      kind = 'thinking';
      size = Buffer.byteLength(block.thinking);
    } else if (block.type === 'toolCall') {
      kind = 'call';
      name = toolName(block.name);
      if (name && typeof block.id === 'string') calls?.set(block.id, name);
      const args =
        name === 'compress_context' && committed?.has(block.id)
          ? { input_omitted: true }
          : (block.arguments ?? {});
      size = Buffer.byteLength(name ?? '') + Buffer.byteLength(JSON.stringify(args));
    } else if (block.type === 'image') {
      kind = 'image';
      size = 256;
    } else continue;
    bytes += size;
    if (message.role !== 'toolResult') {
      add?.(kind, tokens(size), name);
      weigh?.(kind === 'call' || kind === 'thinking' ? 'runtime' : 'conversation', size);
    }
  }
  if (message.role === 'toolResult') {
    add?.('result', tokens(bytes), calls?.get(message.toolCallId) ?? toolName(message.toolName));
    weigh?.('results', bytes);
  }
  return tokens(bytes);
}
