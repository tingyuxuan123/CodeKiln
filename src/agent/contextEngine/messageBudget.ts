import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { convertToLlm } from '@earendil-works/pi-coding-agent';
import type { BudgetConfig } from '@shared/contextEngine';
import { ESTIMATED_IMAGE_TOKENS } from '../imageContext';

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function assistantBytes(message: AssistantMessage, config: BudgetConfig): number {
  // Pi transformMessages matches all three fields, including behind a shared proxy.
  if (message.stopReason === 'error' || message.stopReason === 'aborted') return 0;
  const sameModel =
    message.provider === config.provider &&
    message.api === config.api &&
    message.model === config.model;
  const responses = [
    'openai-responses',
    'azure-openai-responses',
    'openai-codex-responses',
  ].includes(message.api);
  const google = ['google-generative-ai', 'google-vertex', 'google-interactions'].includes(
    message.api
  );
  const content = [];
  let signedReasoning = false;
  for (const block of message.content ?? []) {
    if (block.type === 'thinking') {
      if (!sameModel) continue;
      if (!responses && !google) {
        content.push(block);
        continue;
      }
      if (responses && !block.thinkingSignature) continue;
      // Responses and Gemini replay opaque reasoning, not its base64 as text.
      // Retain any readable summary without touching the actual replay.
      signedReasoning ||= !!block.thinkingSignature;
      if (block.thinking) content.push({ type: block.type, thinking: block.thinking });
    } else if (block.type === 'text') {
      // Gemini can attach a thought signature to any part, not just thinking.
      signedReasoning ||= sameModel && google && !!block.textSignature;
      content.push(sameModel && !google ? block : { type: block.type, text: block.text });
    } else if (block.type === 'toolCall') {
      signedReasoning ||= sameModel && google && !!block.thoughtSignature;
      const { type, id, name, namespace, arguments: args, thoughtSignature } = block;
      content.push({
        type,
        id,
        name,
        namespace,
        arguments: args,
        thoughtSignature: sameModel && !google ? thoughtSignature : undefined,
      });
    }
  }
  const bytes = jsonBytes({ role: message.role, content });
  if (!signedReasoning) return bytes;
  // Usage is per assistant message, not per block. Pi also uses zero for a
  // missing reasoning split; in that case output (which includes it) is a floor.
  const { reasoning, output } = message.usage ?? {};
  if (
    reasoning !== undefined &&
    Number.isSafeInteger(reasoning) &&
    reasoning > 0 &&
    reasoning <= output
  )
    return bytes + reasoning * 3;
  return Number.isSafeInteger(output) && output > 0 ? Math.max(bytes, output * 3) : bytes;
}

/** Budget-only projection. Never stringify the ledger envelope (diagnostics,
 * tool details, nested calls, usage, etc.) or mutate the history sent to Pi. */
export function budgetMessageBytes(message: AgentMessage, config: BudgetConfig): number {
  const [llm] = convertToLlm([message]);
  if (!llm || llm.role === 'system') return 0;
  if (llm.role === 'assistant') return assistantBytes(llm, config);
  // Only top-level image parts are vision input. Data URLs in text and nested
  // tool arguments remain text. The independent HTTP guard counts the real bytes.
  let visionBytes = 0;
  const content = Array.isArray(llm.content)
    ? llm.content.map((part) => {
        if (part.type !== 'image') return part;
        visionBytes += ESTIMATED_IMAGE_TOKENS * 3;
        return { type: part.type, mimeType: part.mimeType };
      })
    : llm.content;
  if (llm.role === 'toolResult') {
    const { role, toolCallId, toolName, isError } = llm;
    return jsonBytes({ role, toolCallId, toolName, content, isError }) + visionBytes;
  }
  return jsonBytes({ role: llm.role, content }) + visionBytes;
}

/** Round the JSON array once, including brackets and separators. */
export function budgetBodyTokens(messages: readonly AgentMessage[], config: BudgetConfig): number {
  let bytes = 0;
  for (const message of messages) {
    const size = budgetMessageBytes(message, config);
    if (size) bytes += size + 1;
  }
  return Math.ceil((bytes ? bytes + 1 : 2) / 3);
}
