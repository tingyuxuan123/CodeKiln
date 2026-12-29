import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { type BudgetReport, COMPRESSION_PERCENT, WARNING_PERCENT } from '@shared/contextEngine';
import type { RequestManifest } from '@shared/contextEngine/requestManifest';
import { Type } from 'typebox';
import type { SessionContextSnapshot } from '../contextEngine/ledger';
import { countUnansweredToolCalls } from '../contextEngine/queryEngine';
import { createStatusPager, type StatusItem } from './contextStatusPage';

const TARGETS = ['last_sent', 'next_preview', 'both'] as const;
const SECTIONS = ['partitions', 'protected', 'ranges', 'largest', 'tasks'] as const;
const STATUS_PARAMETERS = Type.Object(
  {
    target: Type.Optional(Type.String({ enum: TARGETS, description: 'Defaults to both.' })),
    include: Type.Optional(
      Type.Array(Type.String({ enum: SECTIONS }), {
        maxItems: SECTIONS.length,
        uniqueItems: true,
        description: 'Omit for all sections; [] returns counters and boundaries only.',
      })
    ),
    cursor: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 128,
        description: 'Opaque next_cursor. Repeat the same target and include to read the snapshot.',
      })
    ),
  },
  { additionalProperties: false }
);

interface StatusArguments {
  target?: (typeof TARGETS)[number];
  include?: (typeof SECTIONS)[number][];
  cursor?: string;
}

function invalid(field: string): never {
  throw new Error(`InvalidArguments: invalid context_status ${field}`);
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (value.length > 4096) invalid('JSON');
  try {
    return JSON.parse(value);
  } catch {
    invalid('JSON');
  }
}

function normalizeStatusArguments(raw: unknown): StatusArguments {
  const value = parseJson(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('object');
  const out: StatusArguments = {};
  for (const [key, field] of Object.entries(value)) {
    if (key !== 'target' && key !== 'include' && key !== 'cursor') invalid('field');
    if (typeof field === 'string' && field.length > 128) invalid(key);
    if (field == null || (typeof field === 'string' && !field.trim())) continue;
    if (key === 'include') {
      const list = parseJson(field);
      if (!Array.isArray(list) || list.length > SECTIONS.length) invalid(key);
      const parts = new Set<string>();
      for (const item of list) {
        if (typeof item !== 'string' || item.length > 128) invalid(key);
        const part = item.trim();
        if (!SECTIONS.some((section) => section === part)) invalid(key);
        parts.add(part);
      }
      // 固定顺序绑定语义相同的查询，显式 [] 与省略不同。
      out.include = SECTIONS.filter((part) => parts.has(part));
    } else {
      if (typeof field !== 'string') invalid(key);
      if (key === 'target')
        out.target = TARGETS.find((target) => target === field.trim()) ?? invalid(key);
      else out.cursor = field.trim();
    }
  }
  return out;
}

function coveredSpans(
  messages: SessionContextSnapshot['messages'],
  blocks: SessionContextSnapshot['blocks']
) {
  const index = new Map(messages.map((message, position) => [message.ref, position]));
  const covered = new Array<boolean>(messages.length).fill(false);
  const activeRanges = blocks.map((block) => {
    const start = index.get(block.start_ref);
    const end = index.get(block.end_ref);
    const valid = start !== undefined && end !== undefined && start <= end;
    if (valid) {
      for (let position = start; position <= end; position += 1) covered[position] = true;
    }
    return {
      block_id: block.id,
      active: true,
      start_ref: block.start_ref,
      end_ref: block.end_ref,
      covered_message_count: valid ? end - start + 1 : 0,
      topic: block.topic,
    };
  });
  const uncompressedRanges: {
    start_ref: string;
    end_ref: string;
    message_count: number;
  }[] = [];
  for (let position = 0; position < messages.length; ) {
    if (covered[position]) {
      position += 1;
      continue;
    }
    const start = position;
    while (position + 1 < messages.length && !covered[position + 1]) position += 1;
    uncompressedRanges.push({
      start_ref: messages[start].ref,
      end_ref: messages[position].ref,
      message_count: position - start + 1,
    });
    position += 1;
  }
  return { activeRanges, uncompressedRanges, coveredCount: covered.filter(Boolean).length };
}

interface ContextStatus {
  report: BudgetReport;
  top: { ref: string; tokens: number }[];
  restricted: boolean;
  cacheReadRatio?: number;
  lastSent?: RequestManifest;
  nextPreview?: RequestManifest;
}

// Never spread the underlying measurement or manifest into a model-visible tool result.
function budgetView(b: BudgetReport): BudgetReport {
  return {
    method: b.method,
    localEstimate: b.localEstimate,
    calibrated: b.calibrated,
    calibrationStatus: b.calibrationStatus,
    calibrationNote: b.calibrationNote,
    estimate: b.estimate,
    capacity: b.capacity,
    safetyMargin: b.safetyMargin,
    toolReserve: b.toolReserve,
    occupancy: b.occupancy,
    zone: b.zone,
    remaining: b.remaining,
    allowed: b.allowed,
  };
}

function manifestView(manifest: RequestManifest | undefined, partitions: boolean, sent: boolean) {
  if (!manifest) return null;
  return {
    revision: manifest.revision,
    budget: budgetView(manifest.budget),
    restricted: manifest.restricted,
    ...(partitions && {
      partitions: manifest.partitions.map(({ name, tokens }) => ({ name, tokens })),
      partitions_total: manifest.partitions.length,
    }),
    ...(sent && {
      actual_input: manifest.actualInput ?? null,
      cached_read: manifest.cachedRead ?? null,
      cache_write: manifest.cacheWrite ?? null,
    }),
  };
}

function topFive(rows: ContextStatus['top']) {
  return [...rows]
    .sort((left, right) => right.tokens - left.tokens)
    .slice(0, 5)
    .map(({ ref, tokens }) => ({ ref, tokens }));
}

function statusDocument(
  current: SessionContextSnapshot,
  status: ContextStatus,
  args: StatusArguments
) {
  const { messages, blocks, working } = current;
  const include = args.include ?? SECTIONS;
  const showSent = args.target !== 'next_preview';
  const showPreview = args.target !== 'last_sent';
  const sent = showSent ? status.lastSent : undefined;
  const preview =
    showPreview && status.nextPreview?.revision === current.revision
      ? status.nextPreview
      : undefined;
  const legacySource = showSent && showPreview && !status.lastSent && !status.nextPreview;
  const report = preview?.budget ?? sent?.budget ?? (legacySource ? status.report : undefined);
  const { activeRanges, uncompressedRanges, coveredCount } = coveredSpans(messages, blocks);
  const boundary = current.currentGroup
    ? (messages.find((message) => message.group === current.currentGroup)?.ref ?? null)
    : null;
  const latestUser = messages.findLast((message) => message.realUser ?? message.role === 'user');
  const warnings: string[] = [];
  if (report?.zone === 'high' || report?.zone === 'warning') {
    warnings.push(`Context occupancy ${report.zone}; compress settled ranges before continuing.`);
  }
  const items: StatusItem[] = [];
  const totals: Record<string, number> = {};
  function add(section: string, values: unknown[], target?: StatusItem['target']) {
    const key = `${section}_total`;
    totals[key] = (totals[key] ?? 0) + values.length;
    for (const value of values)
      items.push(target ? { section, target, value } : { section, value });
  }
  if (include.includes('ranges')) {
    add('active_ranges', activeRanges);
    add('uncompressed_ranges', uncompressedRanges);
  }
  if (include.includes('tasks')) {
    const pending = working.todos.filter((todo) => todo.status === 'open' && todo.before_delivery);
    add(
      'before_delivery_intents',
      pending.map(({ id, body }) => ({ ref: `todo/${id}`, body, status: 'open' }))
    );
    add('intent_reminders', []);
    const count = current.deliveryTodoIds?.length ?? pending.length;
    if (count)
      warnings.push(
        `Check ${count} current before-delivery todo(s) at final handoff, not while yielding for automatic updates.`
      );
  }
  if (include.includes('protected')) {
    add(
      'protected_records',
      latestUser ? [{ ref: latestUser.ref, protection_reasons: ['latest_real_user'] }] : []
    );
  }
  if (include.includes('largest')) {
    add('largest', legacySource ? topFive(status.top) : []);
    if (sent) add('largest', topFive(sent.largest), 'last_sent');
    if (preview) add('largest', topFive(preview.largest), 'next_preview');
  }
  const header = {
    snapshot_revision: current.revision,
    ...(showSent && {
      last_sent: manifestView(sent, include.includes('partitions'), true),
      actual_minus_estimate:
        sent?.actualInput == null ? null : sent.actualInput - sent.budget.estimate,
      cache_read_ratio:
        sent?.actualInput && sent.cachedRead != null
          ? sent.cachedRead / sent.actualInput
          : legacySource
            ? (status.cacheReadRatio ?? null)
            : null,
    }),
    ...(showPreview && {
      next_preview: manifestView(preview, include.includes('partitions'), false),
      next_preview_status: preview ? 'ready' : 'unavailable',
    }),
    calibration_status: report?.calibrationStatus ?? null,
    warning_occupancy: WARNING_PERCENT / 100,
    compression_occupancy: COMPRESSION_PERCENT / 100,
    warnings,
    pending_tool_results: countUnansweredToolCalls(current),
    compress_must_end_before: boundary,
    compress_end_limit: boundary,
    latest_real_user_ref: latestUser?.ref ?? null,
    last_ref: messages.at(-1)?.ref ?? null,
    block_counts: {
      active: blocks.length,
      inactive: Math.max(0, current.allBlocks.length - blocks.length),
    },
    message_counts: {
      raw: messages.length,
      visible: messages.length - coveredCount + blocks.length,
    },
    working_state: { revision: working.revision, todos: working.todos.length },
    ...totals,
    total: items.length,
  };
  if (args.target || args.include) return { header, items };
  const b = status.report;
  const legacy = {
    budget: budgetView(b),
    partitions: {
      local_estimate: b.localEstimate,
      estimate: b.estimate,
      capacity: b.capacity,
      safety_margin: b.safetyMargin,
      tool_reserve: b.toolReserve,
      remaining: b.remaining,
      occupancy: b.occupancy,
      zone: b.zone,
      allowed: b.allowed,
      restricted: status.restricted,
    },
    calibration: {
      status: b.calibrationStatus,
      calibrated: b.calibrated,
      note: b.calibrationNote,
      method: b.method,
    },
    restricted: status.restricted,
    largest: topFive(status.top),
    active_ranges: activeRanges,
    uncompressed_ranges: uncompressedRanges,
    working_state: { ...header.working_state, goal: working.goal, notes: working.notes },
  };
  return { header, items, legacy };
}

export function createContextStatusTool(options: {
  snapshot: () => SessionContextSnapshot;
  status: () => ContextStatus;
}): ToolDefinition {
  const page = createStatusPager();
  return {
    name: 'context_status',
    label: 'Context status',
    description:
      'Inspect the last sent request and separate next preview, usage, calibration, protected refs, ranges, largest blocks and before-delivery todos. Cursor pages keep the first snapshot; omit cursor to refresh. Every compress_context range must end before compress_must_end_before (compress_end_limit) AND exclude latest_real_user_ref.',
    promptSnippet:
      'context_status: inspect occupancy, calibration, cache ratio, largest blocks, active/uncompressed ranges and compress_end_limit',
    parameters: STATUS_PARAMETERS,
    executionMode: 'sequential',
    prepareArguments: normalizeStatusArguments,
    async execute(_toolCallId, rawParams) {
      const params = normalizeStatusArguments(rawParams);
      const current = options.snapshot();
      const query = JSON.stringify([params.target ?? 'both', params.include ?? SECTIONS]);
      const payload = page(current, query, params.cursor, () =>
        statusDocument(current, options.status(), params)
      );
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
        details: structuredClone(payload),
      };
    },
  };
}
