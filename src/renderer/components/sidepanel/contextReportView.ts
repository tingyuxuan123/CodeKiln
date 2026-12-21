import { COMPRESSION_PERCENT, WARNING_PERCENT } from '@shared/contextEngine/budgetCalibration';
import type { ContextReport, ContextReportItem } from '@shared/contextMemoryIpc';
import type { ContextOccupancy } from '@shared/types/agent';
import type { TFunction } from '@/i18n';
import type { ContextMapClass, ContextMapKind } from './contextMapTreemap';

const labels = {
  policy: 'System & policy',
  tools: 'Tool definitions',
  memory: 'Memory',
  history: 'History & summary',
  conversation: 'Conversation content',
  results: 'Tool results',
  runtime: 'Runtime & wrapper',
} satisfies Record<ContextMapKind, string>;

interface Row {
  key: ContextMapKind;
  label: string;
  count: number;
  tokens: number;
}

function itemRow({ kind, name, count, tokens }: ContextReportItem, t: TFunction): Row {
  const row = (key: ContextMapKind, label: string) => ({ key, label, count, tokens });
  switch (kind) {
    case 'system':
      return row('policy', t('Core rules'));
    case 'definition':
      return row('tools', name || t('Tool definitions'));
    case 'result':
      return row('results', name || t('Unmatched tool result'));
    case 'summary':
      return row('history', name || t('Compaction summary'));
    case 'memory':
      return row('memory', t('Memory'));
    case 'call':
      return row('conversation', t('Call {{tool}}', { tool: name ?? '—' }));
    case 'userText':
      return row('conversation', t('User text'));
    case 'modelText':
      return row('conversation', t('Model text'));
    case 'image':
      return row('conversation', t('Image'));
    case 'thinking':
      return row('conversation', t('Thinking blocks'));
    case 'runtime':
      return row('runtime', t('Runtime context'));
    case 'wrapper':
      return row('runtime', t('Message wrappers'));
  }
}

/** Largest-remainder allocation keeps the displayed integers additive, including
 * when the SDK's anchored total is smaller than its estimated fixed buckets. */
function allocate(rows: Row[], target: number): Row[] {
  const sum = rows.reduce((total, row) => total + row.tokens, 0);
  if (!sum || target <= 0) return [];
  if (sum === target) return rows;
  const shares = rows.map((row) => (row.tokens * target) / sum);
  const result = rows.map((row, i) => ({ ...row, tokens: Math.floor(shares[i]) }));
  const remaining = target - result.reduce((total, row) => total + row.tokens, 0);
  const order = shares
    .map((n, i) => ({ i, remainder: n % 1 }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { i } of order.slice(0, remaining)) result[i].tokens++;
  return result.filter((row) => row.tokens > 0);
}

function budgetRows(local: Row[], occupancy: ContextOccupancy, t: TFunction): Row[] {
  const b = occupancy.buckets;
  const fixed = (key: ContextMapKind, label: string, tokens: number): Row => ({
    key,
    label: t(label),
    tokens,
    count: 1,
  });
  const split = (items: Row[], fallback: Row) =>
    items.length ? allocate(items, fallback.tokens) : [fallback];
  // Tools and summaries have their own worker buckets. Calls, results and
  // protocol wrapping are subdivisions of conversation, never extra cost.
  const history = local.filter((r) => r.key === 'history');
  const conversation = local.filter(
    (r) =>
      r.key === 'conversation' ||
      r.key === 'results' ||
      r.key === 'runtime' ||
      (r.key === 'history' && !b.compaction)
  );
  const rows = [
    fixed('policy', 'Core rules', b.system),
    fixed('policy', 'Enabled instructions', b.instructions),
    fixed('policy', 'Enabled skills', b.skills),
    ...split(
      local.filter((r) => r.key === 'tools'),
      fixed('tools', 'Tool definitions', b.tools)
    ),
    fixed('memory', 'Memory', b.projectMemory),
    ...split(history, fixed('history', 'Compaction summary', b.compaction)),
    ...(b.conversation
      ? split(conversation, fixed('conversation', 'Conversation content', b.conversation))
      : conversation),
    fixed('runtime', 'Reminders', b.reminders),
  ].filter((row) => row.tokens > 0);
  // Providers can report less than just the fixed prompt. The residual history
  // bucket is then zero, not evidence that every message and result is gone.
  if (!b.conversation && conversation.length) return rows;
  return allocate(rows.length ? rows : local, occupancy.used);
}

export function contextReportView(
  report: ContextReport | undefined,
  occupancy: ContextOccupancy | undefined,
  t: TFunction
) {
  const local = report?.items.map((item) => itemRow(item, t)) ?? [];
  const preview = report?.nextPreview;
  const rows = preview
    ? allocate(
        preview.partitions.flatMap(({ name, tokens }) => {
          const items = local.filter(
            (row) =>
              row.key === name &&
              (name !== 'tools' ||
                !preview.restricted ||
                row.label === 'compress_context' ||
                row.label === 'context_outline')
          );
          return items.length
            ? allocate(items, tokens)
            : [{ key: name, label: t(labels[name]), count: 1, tokens }];
        }),
        preview.budget.estimate
      )
    : occupancy?.used
      ? budgetRows(local, occupancy, t)
      : local;
  const classes: ContextMapClass[] = [];
  for (const key of Object.keys(labels) as ContextMapKind[]) {
    const items = rows
      .filter((row) => row.key === key)
      .map(({ label, tokens, count }) => ({ label, tokens, count }));
    if (items.length)
      classes.push({
        key,
        label: t(labels[key]),
        items,
        tokens: items.reduce((n, item) => n + item.tokens, 0),
      });
  }
  const estimate = rows.reduce((total, row) => total + row.tokens, 0);
  const capacity =
    preview?.budget.capacity ?? occupancy?.autonomous?.capacity ?? occupancy?.contextWindow ?? 0;
  const warningPercent = preview || occupancy?.autonomous ? WARNING_PERCENT : 70;
  const warnings = [...(report?.warnings ?? [])];
  if (!preview && occupancy?.used && estimate !== occupancy.used)
    warnings.push(
      t(
        'Reported usage ({{tokens}} tokens) does not cover the breakdown. Showing local estimates.',
        { tokens: occupancy.used.toLocaleString('en-US') }
      )
    );
  if (occupancy?.compactionModelMismatch)
    warnings.push(t('Current summary was produced by another model family'));
  if (occupancy?.autonomousUnavailable)
    warnings.push(t('Context projection is unavailable. Showing the fallback estimate.'));
  const zone = preview?.budget.zone ?? occupancy?.autonomous?.zone;
  const percent = capacity > 0 ? (100 * estimate) / capacity : 0;
  if (preview && !preview.budget.allowed)
    warnings.push(
      t('Even a compression request cannot fit. Compact manually or shorten the input.')
    );
  else if (preview?.restricted ?? occupancy?.autonomous?.restricted)
    warnings.push(t('Only context compression tools are available.'));
  else if (zone === 'high' || (!zone && percent >= COMPRESSION_PERCENT))
    warnings.push(t('Context is nearly full. Consider compacting it.'));
  else if (zone === 'warning' || (!zone && percent >= warningPercent))
    warnings.push(t('Context usage is high.'));
  return {
    warnings,
    contextMap: {
      estimate,
      capacity,
      classes,
      warningPercent,
      compressionPercent: COMPRESSION_PERCENT,
    },
  };
}
