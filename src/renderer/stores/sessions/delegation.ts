import type { AgentRunStatus } from '@shared/types/agent';
import { parseAgentNotification } from '@/components/chat/agentNotification';
import type { TimelineItem } from './timeline';

type Tool = Extract<TimelineItem, { kind: 'tool' }>;
type Run = {
  agentId: string;
  runId: string;
  status: AgentRunStatus;
  startedAt?: number;
  durationMs?: number;
  text?: string;
  summary?: string;
  tools?: number;
};

export type DelegationBranch = Run & {
  key: string;
  operation: 'spawn' | 'send';
  title?: string;
  task?: string;
  model?: string;
  role?: string;
};
export interface Delegation {
  branches: DelegationBranch[];
  rows: Tool[];
  turnRunning: boolean;
  hasFollowingText: boolean;
}

export type DelegationCall = { turn: number; output: string | null } & (
  | { dispatch: Omit<DelegationBranch, 'key' | 'task'> }
  | { targets: string[]; agentId?: string; runs: Run[] }
);

const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && !/[\s\0]/.test(v);
const label = (v: unknown) => (typeof v === 'string' ? v.trim() || undefined : undefined);
const active = (status: AgentRunStatus) =>
  status === 'running' ||
  status === 'queued' ||
  status === 'validating' ||
  status === 'awaiting_input';

function readRun(value: unknown): Run | undefined {
  if (!record(value) || value.error != null || value.requestBudgetStop) return;
  const { agentId, runId, status, createdAt, startedAt, finishedAt } = value;
  if (!id(agentId) || !id(runId)) return;
  if (
    status !== 'queued' &&
    status !== 'running' &&
    status !== 'validating' &&
    status !== 'awaiting_input' &&
    status !== 'succeeded' &&
    status !== 'failed' &&
    status !== 'cancelled' &&
    status !== 'interrupted'
  )
    return;
  const start = startedAt ?? createdAt;
  if (
    (start != null && !Number.isFinite(start)) ||
    (finishedAt != null && !Number.isFinite(finishedAt))
  )
    return;
  const run: Run = { agentId, runId, status };
  if (typeof start === 'number') run.startedAt = start;
  if (typeof finishedAt === 'number' && typeof start === 'number') {
    if (finishedAt < start) return;
    run.durationMs = finishedAt - start;
  }
  if (typeof value.text === 'string') run.text = value.text;
  return run;
}

function readWait(json: unknown): Run[] | undefined {
  if (!record(json) || json.error != null || !Array.isArray(json.runs) || !json.runs.length) return;
  // Interrupted or timed-out waits have their own user-visible explanation in SubagentResult.
  if (
    (json.timedOut !== undefined && json.timedOut !== false) ||
    (json.interrupted !== undefined && json.interrupted !== false)
  )
    return;
  const runs = json.runs.map(readRun);
  if (!runs.every((run): run is Run => !!run)) return;
  if (new Set(runs.map((run) => run.runId)).size !== runs.length) return;
  if (
    json.pending !== undefined &&
    (!Array.isArray(json.pending) ||
      !json.pending.every(
        (p) => record(p) && runs.some((run) => run.agentId === p.agentId && run.runId === p.runId)
      ))
  )
    return;
  return runs;
}

/** Read before send's delivery-only JSON is stripped from ordinary ToolRow output. */
export function delegationCall(
  args: unknown,
  receipt: { head: string; value: Record<string, unknown> } | null,
  output: string | null,
  turn: number,
  agents: ReadonlyMap<string, string>
): DelegationCall | undefined {
  if (!record(args) || receipt?.head || (output !== null && !receipt)) return;
  const { operation } = args;
  const json = receipt?.value;
  if (json && (json.error != null || json.ok === false || json.isError === true)) return;
  if (operation === 'spawn' || operation === 'send') {
    if (!json && output === null) {
      if (operation === 'spawn') {
        const parts = [label(args.name), label(args.description)].filter(
          (part): part is string => !!part
        );
        const title = [...new Set(parts)].join(' · ') || undefined;
        return {
          turn,
          output,
          dispatch: {
            agentId: '',
            runId: '',
            status: 'running',
            operation: 'spawn',
            title,
            role: label(args.agent_type),
            model: label(args.model),
          },
        };
      }
      if (!id(args.agentId)) return;
      return {
        turn,
        output,
        dispatch: {
          agentId: args.agentId,
          runId: '',
          status: 'running',
          operation: 'send',
          title: agents.get(args.agentId),
        },
      };
    }
    const run = readRun(json);
    if (!json || !run || (operation === 'send' && args.agentId !== run.agentId)) return;
    if (json.report !== undefined) {
      const waited = readWait(json.report);
      if (
        waited?.length !== 1 ||
        waited[0].agentId !== run.agentId ||
        waited[0].runId !== run.runId
      )
        return;
      Object.assign(run, waited[0]);
    }
    return {
      turn,
      output,
      dispatch: {
        ...run,
        operation,
        title: agents.get(run.agentId),
        role: label(args.agent_type),
        model: record(json.selection) ? label(json.selection.model) : undefined,
      },
    };
  }
  if (operation !== 'wait' && operation !== 'report') return;
  const { runId, runIds, agentId } = args;
  if (
    (agentId !== undefined && !id(agentId)) ||
    (runId !== undefined && !id(runId)) ||
    (runIds !== undefined &&
      (!Array.isArray(runIds) || !runIds.length || !runIds.every(id) || runId !== undefined))
  )
    return;
  const targets: string[] = runIds ?? (runId ? [runId] : []);
  if ((!targets.length && !agentId) || new Set(targets).size !== targets.length) return;
  const call = { turn, output, targets, agentId };
  if (!json) return { ...call, runs: [] };
  if (operation === 'wait') {
    const runs = readWait(json);
    return runs && { ...call, runs };
  }
  const run = readRun(json.run);
  if (!run || (json.text != null && typeof json.text !== 'string')) return;
  const value = json.value;
  const summary =
    label(json.summary) ??
    (record(value) ? (label(value.summary) ?? label(value.conclusion)) : label(value));
  if (summary) run.summary = summary;
  if (typeof json.text === 'string' && json.text.trim()) run.text = json.text;
  return { ...call, runs: [run] };
}

/** Validate the whole request and receipt before changing even one branch. */
function absorb(batch: Delegation, call: Extract<DelegationCall, { targets: string[] }>): boolean {
  const find = (runId: string) => batch.branches.find((b) => b.runId === runId);
  const targets = call.targets.length
    ? call.targets.map(find)
    : batch.branches.filter((b) => b.agentId === call.agentId);
  if (
    !targets.length ||
    (!call.targets.length && targets.length !== 1) ||
    targets.some((b) => !b || (call.agentId && b.agentId !== call.agentId))
  )
    return false;
  if (!call.runs.length) return true; // A live, still blocking wait.
  if (call.runs.length !== targets.length) return false;
  for (const run of call.runs) {
    const branch = find(run.runId);
    if (
      !branch ||
      !targets.includes(branch) ||
      branch.agentId !== run.agentId ||
      (!active(branch.status) && branch.status !== run.status)
    )
      return false;
  }
  for (const run of call.runs) Object.assign(find(run.runId)!, run);
  return true;
}

const AGENT_NOTIFICATION = /^<agent-notification>([\s\S]*)<\/agent-notification>\s*$/;

/** Only the display projection is folded. No mutation of the streaming cache or the source rows. */
export function mergeDelegations(items: TimelineItem[], running: boolean): TimelineItem[] {
  if (!items.some((item) => item.kind === 'tool' && item.delegationCall)) return items;
  const result: TimelineItem[] = [];
  const lastUser = items.findLastIndex(
    (row) => row.kind === 'user' && !row.deliveryState && !AGENT_NOTIFICATION.test(row.text)
  );
  const byRun = new Map<string, DelegationBranch>();
  let beforeText: Delegation[] = [];
  let batch: Delegation | undefined;
  let dispatching = false;
  for (const [index, item] of items.entries()) {
    if (item.kind === 'user' && !item.deliveryState) {
      const body = AGENT_NOTIFICATION.exec(item.text)?.[1];
      if (!body) {
        beforeText = [];
      } else {
        // A completion notice is not a human turn reset: keep it visible and borrow exact Run facts.
        for (const notice of parseAgentNotification(body) || []) {
          const branch = byRun.get(notice.runId);
          if (
            !branch ||
            branch.agentId !== notice.agentId ||
            (!active(branch.status) && branch.status !== notice.status)
          )
            continue;
          branch.status = notice.status;
          branch.text ??= notice.report;
          branch.durationMs ??= notice.usage.durationMs;
          branch.tools = notice.usage.toolUses;
        }
      }
    }
    if (item.kind === 'text' && item.text.trim()) {
      for (const earlier of beforeText) earlier.hasFollowingText = true;
      beforeText = [];
    }
    if (item.kind === 'tool' && item.delegationCall) {
      const call = item.delegationCall;
      if (batch?.rows[0].delegationCall?.turn !== call.turn) batch = undefined;
      if ('dispatch' in call) {
        const { dispatch } = call;
        const existing = dispatch.runId
          ? batch?.branches.find((b) => b.runId === dispatch.runId)
          : undefined;
        if (!batch || !dispatching) {
          batch = {
            branches: [],
            rows: [],
            turnRunning: running && index > lastUser,
            hasFollowingText: false,
          };
          result.push({ ...item, delegation: batch });
          beforeText.push(batch);
          dispatching = true;
        } else if (existing) {
          if (
            dispatch.operation === 'send' &&
            existing.agentId === dispatch.agentId &&
            active(existing.status)
          ) {
            existing.operation = 'send';
            existing.task = item.sentMessage;
            existing.status = dispatch.status;
            existing.durationMs = dispatch.durationMs ?? existing.durationMs;
            existing.text = dispatch.text ?? existing.text;
            batch.rows.push(item);
          } else {
            result.push(item);
            batch = undefined;
          }
          continue;
        }
        const branch: DelegationBranch = {
          ...dispatch,
          key: item.key,
          task: item.sentMessage,
          startedAt: dispatch.startedAt ?? item.startedAt ?? undefined,
        };
        batch.branches.push(branch);
        batch.rows.push(item);
        if (branch.runId) byRun.set(branch.runId, branch);
        continue;
      }
      if (batch && absorb(batch, call)) {
        batch.rows.push(item);
        dispatching = false;
        continue;
      }
    }
    dispatching = false;
    if (item.kind !== 'thinking') batch = undefined;
    result.push(item);
  }
  return result;
}
