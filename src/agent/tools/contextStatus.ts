import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { BudgetReport } from '@shared/contextEngine';
import { Type } from 'typebox';
import type { SessionContextSnapshot } from '../contextEngine/ledger';

const STATUS_PARAMETERS = Type.Object({}, { additionalProperties: false });

function normalizeStatusArguments(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  return { ...(raw as Record<string, unknown>) };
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

export function createContextStatusTool(options: {
  snapshot: () => SessionContextSnapshot;
  status: () => {
    report: BudgetReport;
    top: { ref: string; tokens: number }[];
    restricted: boolean;
    cacheReadRatio?: number;
  };
}): ToolDefinition {
  return {
    name: 'context_status',
    label: 'Context status',
    description:
      'Read the current context budget report: partition occupancy, calibration status, cache read ratio, the five largest projected blocks, active and uncompressed ranges, working state, and compress_end_limit (the first ref of the current response group: every compress_context range must end before it).',
    promptSnippet:
      'context_status: inspect occupancy, calibration, cache ratio, largest blocks, active/uncompressed ranges and compress_end_limit',
    parameters: STATUS_PARAMETERS,
    executionMode: 'sequential',
    prepareArguments: normalizeStatusArguments as unknown as ToolDefinition['prepareArguments'],
    async execute(_toolCallId, rawParams) {
      const params = normalizeStatusArguments(rawParams);
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        throw new Error('InvalidArguments: context_status takes an empty object');
      }
      if (Object.keys(params as Record<string, unknown>).length > 0) {
        throw new Error('InvalidArguments: context_status takes an empty object');
      }
      const current = options.snapshot();
      const status = options.status();
      const report = status.report;
      const { activeRanges, uncompressedRanges, coveredCount } = coveredSpans(
        current.messages,
        current.blocks
      );
      const currentGroupStart =
        current.currentGroup === undefined
          ? undefined
          : current.messages.find((message) => message.group === current.currentGroup);
      const latestRealUser = current.messages.findLast(
        (message) => message.realUser ?? message.role === 'user'
      );
      const largest = [...status.top]
        .sort((left, right) => right.tokens - left.tokens)
        .slice(0, 5)
        .map(({ ref, tokens }) => ({ ref, tokens }));
      const activeBlockCount = current.blocks.length;
      const payload = {
        snapshot_revision: current.revision,
        budget: report,
        partitions: {
          local_estimate: report.localEstimate,
          estimate: report.estimate,
          capacity: report.capacity,
          safety_margin: report.safetyMargin,
          tool_reserve: report.toolReserve,
          remaining: report.remaining,
          occupancy: report.occupancy,
          zone: report.zone,
          allowed: report.allowed,
          restricted: status.restricted,
        },
        calibration: {
          status: report.calibrationStatus,
          calibrated: report.calibrated,
          note: report.calibrationNote,
          method: report.method,
        },
        calibration_status: report.calibrationStatus,
        cache_read_ratio: status.cacheReadRatio ?? null,
        largest,
        active_ranges: activeRanges,
        uncompressed_ranges: uncompressedRanges,
        compress_end_limit: currentGroupStart?.ref ?? null,
        restricted: status.restricted,
        block_counts: {
          active: activeBlockCount,
          inactive: Math.max(0, current.allBlocks.length - activeBlockCount),
        },
        message_counts: {
          raw: current.messages.length,
          visible: current.messages.length - coveredCount + activeBlockCount,
        },
        latest_real_user_ref: latestRealUser?.ref ?? null,
        last_ref: current.messages.at(-1)?.ref ?? null,
        working_state: {
          revision: current.working.revision,
          goal: current.working.goal,
          notes: current.working.notes,
          todos: current.working.todos.length,
        },
      };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
        details: payload,
      };
    },
  };
}
