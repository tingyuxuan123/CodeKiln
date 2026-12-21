import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { getCurrentSystemMessage, getSystemMessageText } from '@earendil-works/pi-ai';
import { buildSessionProjection, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { BUDGET_SAMPLE_LIMIT, estimateLocalTokens } from '@shared/contextEngine';
import type { ContextReportItem, ContextReportResult } from '@shared/contextMemoryIpc';
import { readContextSnapshot } from '../../agent/contextEngine/ledger';
import { measure, tokens, toolName } from './contextProjectionMetrics';

type Kind = ContextReportItem['kind'];
type Add = (kind: Kind, tokens: number, name?: string) => void;

function lastUsage(message: AgentMessage | undefined) {
  if (message?.role !== 'assistant' || !message.usage) return undefined;
  const number = (value: number) => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);
  const input = number(message.usage.input);
  const cachedRead = number(message.usage.cacheRead);
  const cacheWrite = number(message.usage.cacheWrite);
  if (input === undefined) return undefined;
  const actualInput = input + (cachedRead ?? 0) + (cacheWrite ?? 0);
  return actualInput > 0 ? { actualInput, cachedRead, cacheWrite } : undefined;
}

/** Reconstruct the active branch without opening or mutating the session. The
 * Pi projection owns context edits/compaction; the Enso ledger owns stable refs,
 * range summaries, working state and the most recent calibration window. */
export function buildContextReport(
  conversationId: string,
  entries: SessionEntry[]
): ContextReportResult {
  const snapshot = readContextSnapshot(entries);
  const active = buildSessionProjection(entries);
  const byId = new Map(snapshot.messages.map((m) => [m.entryId, m]));
  const calls = new Map<string, string>();
  const items = new Map<string, ContextReportItem>();
  const largest: Array<{ ref: string; tokens: number }> = [];
  const add: Add = (kind, value, name) => {
    if (value <= 0) return;
    const key = `${kind}:${name ?? ''}`;
    const item = items.get(key) ?? { kind, ...(name ? { name } : {}), count: 0, tokens: 0 };
    item.count++;
    item.tokens += value;
    items.set(key, item);
  };
  let system: ReturnType<typeof getCurrentSystemMessage>;
  let overhead = 0;
  const samples = snapshot.budget.samples;
  const last = samples.at(-1);
  const series = samples.map((s) => s.estimatedBeforeSend);
  let projectedTokens = 0;
  let visibleCount = 0;
  let running = 0;
  const summaries = new Map(snapshot.blocks.map((block) => [block.start_ref, block]));
  const appendSummary = (summary: string, ref?: string) => {
    const size = tokens(Buffer.byteLength(summary));
    add('summary', size, ref);
    if (ref) largest.push({ ref, tokens: size });
    projectedTokens += size;
    running += size;
  };
  // Autonomous summaries preceding a native compaction's retained range are
  // still part of the request (see projectContextMessages).
  const retained = new Set(active.entries.map((entry) => entry.sourceEntry.id));
  for (const msg of snapshot.messages) {
    const block = summaries.get(msg.ref);
    if (block && !retained.has(msg.entryId)) appendSummary(block.summary, block.id);
  }
  for (const { sourceEntry, messages } of active.entries) {
    const row = byId.get(sourceEntry.id);
    if (row?.archived) {
      const block = summaries.get(row.ref);
      if (block) appendSummary(block.summary, block.id);
      continue;
    }
    for (const message of messages) {
      if (message.role === 'system') {
        // System patches may add or remove tools between requests. Only the
        // latest state belongs in the map, but older points keep their own cost.
        system = getCurrentSystemMessage(system ? [system, message] : [message]);
        if (system && !last) {
          overhead =
            tokens(Buffer.byteLength(getSystemMessageText(system))) +
            (system.toolsAdded ?? []).reduce((sum, tool) => sum + estimateLocalTokens(tool), 0);
        }
        continue;
      }
      if (message.role === 'compactionSummary' || message.role === 'branchSummary') {
        appendSummary(message.summary);
        continue;
      }
      if (message.role === 'custom') {
        const size = estimateLocalTokens(message.content);
        add('runtime', size);
        running += size;
        continue;
      }
      if (!row) continue;
      // Ordinary sessions lack saved forecasts. Show a separately labelled
      // reconstruction of the visible prefix, never the response's actual usage.
      if (
        !last &&
        message.role === 'assistant' &&
        message.stopReason !== 'error' &&
        message.stopReason !== 'aborted' &&
        running + overhead > 0
      ) {
        series.push(running + overhead);
      }
      const size = measure(message, add, calls, snapshot.committedCalls);
      const wrapper = estimateLocalTokens({ role: message.role, content: [] });
      add('wrapper', wrapper);
      projectedTokens += size;
      running += size + wrapper;
      visibleCount++;
      if (size > 0) largest.push({ ref: row.ref, tokens: size });
    }
  }
  if (system) {
    add('system', tokens(Buffer.byteLength(getSystemMessageText(system))));
    for (const tool of system.toolsAdded ?? []) {
      const name = toolName(tool.name);
      if (name) add('definition', estimateLocalTokens(tool), name);
    }
  }
  const latest = snapshot.messages.findLast(
    ({ message }) =>
      message.role === 'assistant' &&
      message.stopReason !== 'error' &&
      message.stopReason !== 'aborted'
  );
  const workingState = snapshot.working;
  const open = workingState.todos.filter((todo) => todo.status === 'open');
  if (workingState.goal || workingState.notes || open.length) {
    add(
      'runtime',
      estimateLocalTokens({ goal: workingState.goal, notes: workingState.notes, todos: open })
    );
  }
  return {
    ok: true,
    workingState,
    blocks: snapshot.blocks.map(({ id, topic }) => ({ id, topic })),
    report: {
      conversationId,
      lastSent: snapshot.lastSent,
      nextPreview: snapshot.nextPreview,
      rawCount: snapshot.messages.length,
      visibleCount,
      rawTokens: snapshot.messages.reduce((sum, row) => sum + measure(row.message), 0),
      projectedTokens,
      activeBlockCount: snapshot.blocks.length,
      supersededBlockCount: snapshot.allBlocks.length - snapshot.blocks.length,
      items: [...items.values()],
      lastRequest: lastUsage(latest?.message),
      largest:
        snapshot.nextPreview?.largest ??
        largest.sort((a, b) => b.tokens - a.tokens || a.ref.localeCompare(b.ref)).slice(0, 5),
      series: series.slice(-BUDGET_SAMPLE_LIMIT),
      seriesSource: last ? 'recorded' : 'reconstructed',
      calibration: {
        calibrated: Boolean(last),
        sampleCount: samples.length,
        ...(last ? { lastActual: last.actual, lastLocal: last.local } : {}),
      },
      beforeDeliveryIntents: open.filter((todo) => todo.before_delivery),
      // Like ruagent, there is no longer a task-return reminder queue.
      intentReminders: [],
      warnings: [],
    },
  };
}
