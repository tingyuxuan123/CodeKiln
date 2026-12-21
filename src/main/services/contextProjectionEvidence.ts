import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { type CompressionBlock, parseContextEntry } from '@shared/contextEngine';
import type {
  ContextProjectionBlockStat,
  ContextProjectionMessageRow,
} from '@shared/contextMemoryIpc';
import type { SessionContextSnapshot } from '../../agent/contextEngine/ledger';
import { toolName } from './contextProjectionMetrics';

type ToolResult = Extract<AgentMessage, { role: 'toolResult' }>;
type Call = NonNullable<ContextProjectionMessageRow['calls']>[number];
type Result = NonNullable<ContextProjectionMessageRow['results']>[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function receiptText(message: ToolResult): unknown {
  // Older histories may only retain the public JSON result, not Pi's details.
  const content = message.content;
  const text =
    typeof content === 'string'
      ? content
      : content?.length === 1 && content[0]?.type === 'text'
        ? content[0].text
        : undefined;
  if (typeof text !== 'string') return;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) return parsed.committed;
  } catch {
    // A natural-language result or a proposal is not a receipt.
  }
}

function matchesReceipt(message: ToolResult, blocks: CompressionBlock[]) {
  if (
    message.toolName !== 'compress_context' ||
    (message.isError !== undefined && message.isError !== false)
  )
    return false;
  const receipts = [receiptText(message)];
  if (isRecord(message.details) && 'committed' in message.details)
    receipts.push(message.details.committed);
  // Either representation can be absent, but never accept contradictory evidence.
  const present = receipts.filter((receipt) => receipt !== undefined);
  return present.length > 0 && present.every((receipt) => matchesBatch(receipt, blocks));
}

function matchesBatch(receipt: unknown, blocks: CompressionBlock[]) {
  return (
    Array.isArray(receipt) &&
    receipt.length === blocks.length &&
    blocks.every((block, i) => {
      const mark: unknown = receipt[i];
      if (
        !isRecord(mark) ||
        mark.block_id !== block.id ||
        mark.start_ref !== block.start_ref ||
        mark.end_ref !== block.end_ref
      )
        return false;
      const replaced = mark.replaced;
      return (
        Array.isArray(replaced) &&
        replaced.length === block.supersedes.length &&
        block.supersedes.every((id, j) => id === replaced[j])
      );
    })
  );
}

const validId = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

/** Link canonical messages, not the edited copies. Ambiguous ids must never
 * turn a failed call, an orphan result or a sibling transaction into evidence. */
export function projectionEvidence(
  entries: SessionEntry[],
  snapshot: SessionContextSnapshot,
  rows: ContextProjectionMessageRow[],
  visible: Map<string, AgentMessage>
) {
  const positions = new Map(entries.map((entry, index) => [entry.id, index]));
  const calls = new Map<string, { call: Call; index: number; ref: string } | null>();
  const results = new Map<
    string,
    { result: Result; index: number; ref: string; message: ToolResult } | null
  >();
  for (const [i, { message, entryId, ref }] of snapshot.messages.entries()) {
    const index = positions.get(entryId)!;
    const row = rows[i];
    if (message.role === 'assistant') {
      const projected = visible.get(entryId);
      for (const block of message.content) {
        if (block.type !== 'toolCall' || !validId(block.id)) continue;
        const name = toolName(block.name);
        if (!name) continue;
        const call: Call = { callId: block.id, name };
        if (
          name === 'compress_context' &&
          snapshot.committedCalls.has(block.id) &&
          projected?.role === 'assistant' &&
          projected.content.some(
            (part) => part.type === 'toolCall' && part.id === block.id && part.name === name
          ) &&
          !(
            isRecord(block.arguments) &&
            block.arguments.input_omitted === true &&
            Object.keys(block.arguments).length === 1
          )
        ) {
          call.inputOmitted = true;
        }
        row.calls ??= [];
        row.calls.push(call);
        calls.set(block.id, calls.has(block.id) ? null : { call, index, ref });
      }
    } else if (message.role === 'toolResult' && validId(message.toolCallId)) {
      const callId = message.toolCallId;
      const result = { callId, isError: message.isError === true };
      row.results = [result];
      results.set(callId, results.has(callId) ? null : { result, index, ref, message });
    }
  }
  for (const [id, source] of calls) {
    if (!source) continue;
    const target = results.get(id);
    if (target === undefined) source.call.pending = true;
    if (!target || target.index <= source.index) continue;
    source.call.resultRef = target.ref;
    source.call.isError = target.result.isError;
    target.result.callRef = source.ref;
  }

  const commits = new Map<string, ContextProjectionBlockStat['commit']>();
  // foldCommit retains the parsed block objects. Check identity, not just id:
  // a later rejected transaction could reuse accepted block or call ids.
  const accepted = new Set(snapshot.allBlocks);
  for (const [index, entry] of entries.entries()) {
    if (entry.type !== 'custom' || entry.customType !== 'enso.context-block') continue;
    const parsed = parseContextEntry(entry.customType, entry.data);
    if (parsed?.type !== 'enso.context-block') continue;
    const { callId, blocks } = parsed.data;
    const source = calls.get(callId);
    const target = results.get(callId);
    if (
      source?.call.name !== 'compress_context' ||
      !target ||
      source.index >= index ||
      index >= target.index ||
      !blocks.every((block) => accepted.has(block)) ||
      !matchesReceipt(target.message, blocks)
    )
      continue;
    const commit = {
      callId,
      callRef: source.ref,
      resultRef: target.ref,
      batch: blocks.map(({ id }) => id),
    };
    for (const block of blocks) commits.set(block.id, commit);
  }
  return commits;
}
