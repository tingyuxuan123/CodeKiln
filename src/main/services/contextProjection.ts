import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { buildSessionProjection, type SessionEntry } from '@earendil-works/pi-coding-agent';
import type { CompressionBlock } from '@shared/contextEngine';
import type {
  ContextMapClassKey,
  ContextProjectionMessageRow,
  ContextProjectionPiece,
  ContextProjectionView,
} from '@shared/contextMemoryIpc';
import { readContextSnapshot } from '../../agent/contextEngine/ledger';
import { projectionEvidence } from './contextProjectionEvidence';
import { measure, tokens, toolName } from './contextProjectionMetrics';

/** Only readable transcript text and tool names cross IPC. Arguments, thinking,
 * signatures, image data, tool details and SDK metadata stay in Main. */
function displayText(message: AgentMessage | undefined) {
  const parts: string[] = [];
  if (message?.role === 'user' || message?.role === 'assistant' || message?.role === 'toolResult') {
    if (typeof message.content === 'string') parts.push(message.content);
    else
      for (const block of message.content ?? []) {
        if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
        else if (block.type === 'image') parts.push('[image]');
        else if (block.type === 'toolCall' && toolName(block.name)) parts.push(`[${block.name}]`);
      }
  }
  const raw = parts.join('\n').trim();
  const fullText = raw.length > 8000 ? `${raw.slice(0, 8000)}\n…` : raw;
  const line = fullText.replace(/\s+/g, ' ');
  return {
    preview: line.length > 240 ? `${line.slice(0, 239)}…` : line,
    ...(fullText ? { fullText } : {}),
  };
}

function weights() {
  const sizes = new Map<ContextMapClassKey, number>();
  return {
    add(key: ContextMapClassKey, bytes: number) {
      if (bytes > 0) sizes.set(key, (sizes.get(key) ?? 0) + bytes);
    },
    classes() {
      const order: ContextMapClassKey[] = [
        'memory',
        'history',
        'conversation',
        'results',
        'runtime',
      ];
      return order.flatMap((key) => (sizes.has(key) ? [{ key, bytes: sizes.get(key)! }] : []));
    },
  };
}

export function buildContextProjection(
  conversationId: string,
  entries: SessionEntry[]
): ContextProjectionView {
  const snapshot = readContextSnapshot(entries);
  const byId = new Map(snapshot.messages.map((row, i) => [row.entryId, i]));
  const byRef = new Map(snapshot.messages.map((row, i) => [row.ref, i]));
  const covering: CompressionBlock[] = [];
  for (const block of snapshot.blocks) {
    const start = byRef.get(block.start_ref)!;
    const end = byRef.get(block.end_ref)!;
    for (let i = start; i <= end; i++) covering[i] = block;
  }

  const active = buildSessionProjection(entries);
  const visible = new Map<string, AgentMessage>();
  const retained = new Map<string, AgentMessage | undefined>();
  const summaries = new Map<number, Array<{ kind: 'compaction' | 'branch'; bytes: number }>>();
  // Seat Pi summaries just before the next retained raw row. A native summary
  // has no m-ref or b-ref; never impute its weight or provenance to a block.
  let next = snapshot.messages.length;
  for (let i = active.entries.length - 1; i >= 0; i--) {
    const { sourceEntry, messages } = active.entries[i];
    const index = byId.get(sourceEntry.id);
    if (index !== undefined) {
      next = index;
      retained.set(sourceEntry.id, messages[0]);
      if (!snapshot.messages[index].archived && messages[0])
        visible.set(sourceEntry.id, messages[0]);
      continue;
    }
    for (const message of messages) {
      if (message.role !== 'compactionSummary' && message.role !== 'branchSummary') continue;
      const list = summaries.get(next) ?? [];
      list.push({
        kind: message.role === 'compactionSummary' ? 'compaction' : 'branch',
        bytes: Buffer.byteLength(message.summary),
      });
      summaries.set(next, list);
    }
  }

  const latestUser = snapshot.messages.findLastIndex((row) => row.realUser);
  const rows: ContextProjectionMessageRow[] = snapshot.messages.map((row, i) => {
    const block = covering[i];
    const projected = retained.get(row.entryId);
    const contextChange = !retained.has(row.entryId)
      ? 'compacted'
      : !projected
        ? 'deleted'
        : projected !== row.message
          ? 'replaced'
          : undefined;
    return {
      ref: row.ref,
      role: row.message.role,
      realUser: Boolean(row.realUser),
      archived: row.archived,
      ...(i === latestUser ? { protected: true } : {}),
      ...(contextChange ? { contextChange } : {}),
      ...(block ? { blockId: block.id, summaryBefore: block.start_ref === row.ref } : {}),
      ...displayText(
        contextChange === 'deleted' || contextChange === 'replaced' ? projected : row.message
      ),
      ...(Number.isFinite(row.timestamp) ? { timestamp: row.timestamp } : {}),
      rawTokens: 0,
      projectedTokens: 0,
    };
  });
  const commits = projectionEvidence(entries, snapshot, rows, visible);
  const pieces: ContextProjectionPiece[] = [];
  const blockPieces = new Map<string, number[]>();
  const rawPrefix = [0];
  let index = 0;
  while (index <= rows.length) {
    for (const summary of summaries.get(index)?.reverse() ?? []) {
      pieces.push({
        index: pieces.length,
        startIndex: index,
        endIndex: index - 1,
        startRef: '',
        endRef: '',
        blockId: null,
        hasSummary: false,
        nativeSummary: summary.kind,
        rawTokens: 0,
        projectedTokens: tokens(summary.bytes),
        rawClasses: [],
        projectedClasses: [{ key: 'history', bytes: summary.bytes }],
        messageCount: 0,
        pendingCalls: 0,
      });
    }
    if (index === rows.length) break;
    const startIndex = index;
    const first = rows[index];
    const block = covering[index];
    const raw = weights();
    const projected = weights();
    let projectedTokens = 0;
    let pendingCalls = 0;
    if (block) {
      const indices = blockPieces.get(block.id) ?? [];
      indices.push(pieces.length);
      blockPieces.set(block.id, indices);
      if (first.summaryBefore) {
        const bytes = Buffer.byteLength(block.summary);
        projected.add('history', bytes);
        projectedTokens += tokens(bytes);
      }
    }
    do {
      const row = rows[index];
      const source = snapshot.messages[index];
      const message = visible.get(source.entryId);
      row.rawTokens = measure(source.message, undefined, undefined, undefined, raw.add);
      if (message)
        row.projectedTokens = measure(
          message,
          undefined,
          undefined,
          snapshot.committedCalls,
          projected.add
        );
      rawPrefix.push(rawPrefix[index] + row.rawTokens);
      projectedTokens += row.projectedTokens;
      pendingCalls += row.calls?.filter((call) => call.pending).length ?? 0;
      index++;
    } while (
      index < rows.length &&
      !summaries.has(index) &&
      covering[index] === block &&
      (block || !rows[index].realUser)
    );
    pieces.push({
      index: pieces.length,
      startIndex,
      endIndex: index - 1,
      startRef: first.ref,
      endRef: rows[index - 1].ref,
      blockId: block?.id ?? null,
      hasSummary: Boolean(first.summaryBefore),
      rawTokens: rawPrefix[index] - rawPrefix[startIndex],
      projectedTokens,
      rawClasses: raw.classes(),
      projectedClasses: projected.classes(),
      messageCount: index - startIndex,
      pendingCalls,
      ...(latestUser >= startIndex && latestUser < index
        ? { protectedRef: rows[latestUser].ref }
        : {}),
    });
  }

  const { samples } = snapshot.budget;
  const last = samples.at(-1);
  const supersededBlocks = snapshot.allBlocks.filter((block) => !blockPieces.has(block.id));
  return {
    conversationId,
    rawCount: rows.length,
    visibleCount: visible.size,
    activeBlockCount: snapshot.blocks.length,
    supersededBlockCount: supersededBlocks.length,
    pendingCalls: pieces.reduce((sum, piece) => sum + piece.pendingCalls, 0),
    rawTokens: rawPrefix[rows.length],
    projectedTokens: pieces.reduce((sum, piece) => sum + piece.projectedTokens, 0),
    workingState: snapshot.working,
    blocks: snapshot.blocks,
    supersededBlocks,
    blockStats: snapshot.allBlocks.map((block) => {
      const start = byRef.get(block.start_ref)!;
      const end = byRef.get(block.end_ref)! + 1;
      return {
        blockId: block.id,
        rawTokens: rawPrefix[end] - rawPrefix[start],
        summaryTokens: tokens(Buffer.byteLength(block.summary)),
        messageCount: end - start,
        pieceIndices: blockPieces.get(block.id) ?? [],
        superseded: !blockPieces.has(block.id),
        commit: commits.get(block.id) ?? null,
      };
    }),
    pieces,
    messages: rows,
    calibration: {
      calibrated: Boolean(last),
      sampleCount: samples.length,
      ...(last ? { lastActual: last.actual, lastLocal: last.local } : {}),
    },
  };
}
