import type { AgentSession, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ChildProfileToolOptions } from '@shared/childProfileTools';
import {
  type CollaborationPolicy,
  isModelStrength,
  normalizeCollaboration,
} from '@shared/collaboration';
import type {
  AgentControlToolRequest,
  AgentControlToolResponse,
  AgentTypeSpawnConfig,
  AgentWaitReceipt,
  SubagentModelOption,
} from '@shared/types/agent';
import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  parseAgentControlToolRequest,
} from '@shared/types/agent';
import {
  agentTypeCapabilitySummary,
  DELEGATION_CAPABILITY_GUIDANCE,
} from './agentTypeCapabilities';
import { type BlockingWait, detachedWaitNote } from './backgroundTasks';
import { CHILD_THINKING_LEVELS, resolveChildThinkingInput } from './childReasoning';
import { subagentModelGuide } from './subagentModelGuide';

export interface UnifiedSubagentDeps {
  agentTypes: AgentTypeSpawnConfig[];
  models: SubagentModelOption[];
  collaboration?: Partial<CollaborationPolicy>;
  /** 与本会话 child 工具装配同源，不扩大任何权限。 */
  childToolProfile?: ChildProfileToolOptions;
  invoke(
    request: AgentControlToolRequest,
    signal?: AbortSignal,
    detach?: AbortSignal
  ): Promise<AgentControlToolResponse>;
  /** 登记阻塞等待，供插话 / 用户「不等了」提前结束 */
  trackWait?(toolCallId: string): BlockingWait;
}

const WAIT_TIMEOUT_NOTE =
  'The wait timed out; this is not a failure. Pending Runs keep going and you will be notified automatically when each finishes — continue other work instead of waiting again.';
const REPORT_RETRIEVAL_NOTE =
  'Wait receipts contain Run status, not the child findings. For a completed Run, call subagent operation=report with its runId to read text/value, even if the task Agent is closed. Do not repeat wait/list to retrieve findings.';

/** 后台回执的知识边界：通知到达前模型对结果一无所知 */
const BACKGROUND_RECEIPT_NOTE =
  'The subagent is working in the background. You will be notified automatically when the Run completes. ' +
  'You know nothing about its results until that notification arrives — do not report, assume, or predict them; continue other work or respond to the user in the meantime. ' +
  'If the user asks for progress, say it is still running. Do not duplicate its work on the same files or topics. ' +
  'agentId and runId are internal ids — do not mention them to the user.';

/** schema 校验前把超限的 timeoutMs 截到上限，不报错 */
function clampWaitTimeout(params: unknown): unknown {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return params;
  const record = params as Record<string, unknown>;
  if (typeof record.timeoutMs !== 'number' || !Number.isFinite(record.timeoutMs)) return params;
  const timeoutMs = Math.min(AGENT_WAIT_MAX_MS, Math.max(0, Math.round(record.timeoutMs)));
  return timeoutMs === record.timeoutMs ? params : { ...record, timeoutMs };
}

function waitReceiptOf(value: unknown): AgentWaitReceipt | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as { report?: unknown; timedOut?: unknown };
  if (typeof record.timedOut === 'boolean') return record as unknown as AgentWaitReceipt;
  const report = record.report as { timedOut?: unknown } | undefined;
  return typeof report?.timedOut === 'boolean' ? (report as AgentWaitReceipt) : undefined;
}

const OPERATIONS = ['spawn', 'send', 'wait', 'report', 'list', 'message', 'stop', 'dismiss'];

const OPERATION_FIELDS: Record<string, readonly string[]> = {
  spawn: [
    'mode',
    'name',
    'description',
    'prompt',
    'agent_type',
    'model',
    'strength',
    'modelReason',
    'thinking',
    'wait',
    'timeoutMs',
    'schema',
    'gate',
  ],
  send: ['agentId', 'message', 'delivery', 'expectedRunId', 'wait', 'timeoutMs', 'schema', 'gate'],
  wait: ['runId', 'runIds', 'until', 'timeoutMs'],
  report: ['runId'],
  stop: ['runId'],
  dismiss: ['agentId'],
  list: ['status', 'cursor', 'limit'],
  message: ['to', 'text'],
};
const DECLARED_FIELDS = new Set(['operation', ...Object.values(OPERATION_FIELDS).flat()]);

/** 未传 agent_type 时 Main 派发 worker（与 selectHiredAgentType / workflow 同口径） */
const DEFAULT_AGENT_TYPE = 'worker';

function invalidParams(reason: string): Error {
  return new Error(`invalid subagent parameters: ${reason}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 模型常把可选字段填成空串：视为未传，而不是整条请求作废 */
function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function nonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** schema 被序列化成 JSON 字符串时先解析；解析不出对象就指明字段 */
function normalizeSchema(value: unknown): unknown {
  if (value === undefined || isPlainObject(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (isPlainObject(parsed)) return parsed;
    } catch {
      // 落到下面统一报错
    }
  }
  throw invalidParams('schema must be a JSON Schema object.');
}

function checkGate(value: unknown): void {
  if (value === undefined) return;
  if (
    !isPlainObject(value) ||
    Object.keys(value).some((key) => key !== 'commandRef') ||
    !nonEmptyText(value.commandRef)
  ) {
    throw invalidParams(
      'gate must be an object like {"commandRef": "<command id>"}; shell text or argv is not accepted.'
    );
  }
}

/** Agent 与 Run 是两种身份：按操作指出该用哪个，并点名用错的那个 */
function requireRunId(operation: string, params: Record<string, unknown>): void {
  if (nonEmptyText(params.runId)) return;
  const misuse = params.agentId !== undefined ? ', not agentId' : '';
  throw invalidParams(
    `${operation} requires runId (the Run id from a spawn/send receipt)${misuse}.`
  );
}

function requireAgentId(operation: string, params: Record<string, unknown>): void {
  if (nonEmptyText(params.agentId)) return;
  const misuse = params.runId !== undefined ? ', not runId' : '';
  throw invalidParams(
    `${operation} requires agentId (the Agent id from the spawn receipt)${misuse}.`
  );
}

function collaborationGuidance(policy: CollaborationPolicy, distinctModels: number): string[] {
  if (policy.mode === 'off')
    return [
      'Automatic collaboration is off. Work inline. Use only wait/report/list/stop/dismiss for existing agents.',
    ];
  return [
    policy.mode === 'deep'
      ? 'Deep collaboration: for consequential or ambiguous work, obtain independent analyses or competing hypotheses before sharing conclusions. Give each the same evidence and success criteria, not the other answer. Resolve disagreements with a discriminating test or source, not a vote.'
      : 'Smart collaboration: keep small work inline. For complex, risky or cross-module work identify independent subtasks, delegate only where a second perspective or parallel work adds value. Assign disjoint write scopes, then integrate and verify against explicit acceptance criteria.',
    distinctModels < 2
      ? 'Do not claim cross-model verification when only one eligible model is available. Independent roles are not necessarily different models.'
      : policy.preferDifferent
        ? 'Prefer complementary models for separate tasks and a different eligible model for independent verification. Respect user selection rules and fixed bindings; never sacrifice suitability just for diversity.'
        : 'Choose by task fit and user selection rules, not model diversity.',
    ...(policy.review
      ? [
          'For important changes, request an independent read-only review after implementation, with the actual change, acceptance criteria and evidence. Require concrete findings or an explicit clean result. If unavailable, verify locally and disclose that limitation.',
        ]
      : []),
    policy.maxRevisions === 0
      ? 'No automatic rework. Report unresolved issues to the user.'
      : `For confirmed blocking findings, send bounded fixes to the implementer and recheck with the reviewer. Stop on success, repeated findings, new scope, or after ${policy.maxRevisions} follow-up Run(s) per coworker per user request. Never create replacements to evade limits.`,
    policy.peerMessages
      ? 'For necessary coordination, give coworkers their peer names. Use peer messages for specific evidence only, after any independent first pass. Avoid reply loops.'
      : 'Direct peer messaging is disabled. Relay necessary information yourself.',
    `At most ${policy.maxParallel} concurrent delegated agents${policy.maxRuns ? ` and ${policy.maxRuns} new Runs per user request` : ''}. Steering an active Run is not a new Run. Respect budget refusals; do not retry or loop.`,
  ];
}

export function createUnifiedSubagentTool(deps: UnifiedSubagentDeps): ToolDefinition {
  const policy = normalizeCollaboration(deps.collaboration);
  const enabled = policy.mode !== 'off';
  const defaultMode = policy.reuse ? 'coworker' : 'task';
  const offHelp =
    'Automatic collaboration is off. Only wait, report, list, stop and dismiss are available for existing agents.';
  const operations = enabled ? OPERATIONS : ['wait', 'report', 'list', 'stop', 'dismiss'];
  const strengths = [...new Set(deps.models.flatMap((model) => model.strengths ?? []))];
  const modelNames = deps.models.map((model) => model.name);
  const modelInputFor = (raw: unknown, level?: unknown) => {
    const name = typeof raw === 'string' ? raw.trim() : undefined;
    const exact = name && modelNames.includes(name);
    const parsed = resolveChildThinkingInput(
      exact ? undefined : name,
      typeof level === 'string' ? level : undefined
    );
    return exact ? { ...parsed, modelName: name } : parsed;
  };
  const modelGuide = subagentModelGuide(deps.models);
  const typeNames = deps.agentTypes.map((agentType) => agentType.name);
  const defaultAgentType = deps.agentTypes.find((type) => type.name === DEFAULT_AGENT_TYPE);
  const parsed = (operation: string, candidate: Record<string, unknown>) => {
    const request = parseAgentControlToolRequest(candidate);
    if (!request) throw invalidParams(`check the ${operation} fields against the tool schema.`);
    return request;
  };
  const normalize = (params: Record<string, unknown>): AgentControlToolRequest | null => {
    const operation = params.operation;
    if (typeof operation !== 'string' || !OPERATIONS.includes(operation)) {
      throw invalidParams(`operation must be one of: ${OPERATIONS.join(', ')}.`);
    }
    if (!operations.includes(operation))
      throw invalidParams('Automatic collaboration is disabled.');
    checkGate(params.gate);
    const schema = normalizeSchema(params.schema);
    if (operation === 'spawn') {
      const agentTypeName = typeof params.agent_type === 'string' ? params.agent_type : undefined;
      const agentType = agentTypeName
        ? deps.agentTypes.find((candidate) => candidate.name === agentTypeName)
        : defaultAgentType;
      if (agentTypeName && !agentType) {
        throw new Error(
          `unknown agent_type "${agentTypeName}". Available: [${typeNames.join(', ')}]`
        );
      }
      const { modelName, thinking } = modelInputFor(params.model, params.thinking);
      if (modelName && !deps.models.some((model) => model.name === modelName)) {
        throw new Error(`unknown model "${modelName}". Available: [${modelNames.join(', ')}]`);
      }
      if (agentType && agentType.allowModelOverride === false && modelName) {
        throw new Error(`agent_type "${agentType.name}" does not allow custom model selection.`);
      }
      if (agentType?.allowModelOverride && !modelName) {
        throw new Error(
          `agent_type "${agentType.name}" requires a model. Available: [${modelNames.join(', ')}]`
        );
      }
      const description = typeof params.description === 'string' ? params.description.trim() : '';
      const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : '';
      const name = optionalText(params.name)?.trim() ?? '';
      const label =
        description ||
        name ||
        prompt
          .split('\n')
          .map((line) => line.trim())
          .find(Boolean)
          ?.slice(0, 80) ||
        '';
      if (!label || !prompt) {
        const missing = [label ? '' : 'description', prompt ? '' : 'prompt'].filter(Boolean);
        throw new Error(`spawn requires non-empty ${missing.join(' and ')}`);
      }
      const candidate = {
        operation,
        mode: params.mode ?? defaultMode,
        ...(name ? { name } : {}),
        description: label,
        prompt,
        ...(agentTypeName ? { agentType: agentTypeName } : {}),
        ...(modelName ? { model: modelName } : {}),
        ...(thinking ? { thinking } : {}),
        wait: params.wait ?? false,
        ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
        ...(schema !== undefined ? { schema } : {}),
        ...(params.gate !== undefined ? { gate: params.gate } : {}),
      };
      return parsed(operation, candidate);
    }
    if (operation === 'send') {
      requireAgentId(operation, params);
      if (!nonEmptyText(params.message)) throw invalidParams('send requires a non-empty message.');
      const expectedRunId = optionalText(params.expectedRunId);
      return parsed(operation, {
        operation,
        agentId: params.agentId,
        message: params.message,
        delivery: params.delivery ?? 'auto',
        ...(expectedRunId ? { expectedRunId } : {}),
        wait: params.wait ?? false,
        ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
        ...(schema !== undefined ? { schema } : {}),
        ...(params.gate !== undefined ? { gate: params.gate } : {}),
      });
    }
    if (operation === 'wait') {
      const runIds = Array.isArray(params.runIds)
        ? params.runIds
        : params.runId !== undefined
          ? [params.runId]
          : [];
      if (runIds.length === 0) {
        const misuse = params.agentId !== undefined ? ', not agentId' : '';
        throw invalidParams(
          `wait requires runId or runIds (Run ids from spawn/send receipts)${misuse}.`
        );
      }
      if (!runIds.every(nonEmptyText)) throw invalidParams('runIds must be non-empty strings.');
      if (new Set(runIds).size !== runIds.length) throw invalidParams('runIds must be distinct.');
      return parsed(operation, {
        operation,
        runIds,
        until: params.until ?? 'all',
        ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
      });
    }
    if (operation === 'report' || operation === 'stop') {
      requireRunId(operation, params);
      return parsed(operation, { operation, runId: params.runId });
    }
    if (operation === 'dismiss') {
      requireAgentId(operation, params);
      return parsed(operation, { operation, agentId: params.agentId });
    }
    if (operation === 'list') {
      const cursor = optionalText(params.cursor);
      return parsed(operation, {
        operation,
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(cursor ? { cursor } : {}),
        limit: params.limit ?? 20,
      });
    }
    if (operation === 'message') {
      if (!nonEmptyText(params.to) || !nonEmptyText(params.text)) {
        throw invalidParams('message requires non-empty to (an agentId) and text.');
      }
      return parsed(operation, { operation, to: params.to, text: params.text });
    }
    return null;
  };
  const prepare = (input: unknown): Record<string, unknown> => {
    if (!isPlainObject(input)) throw invalidParams('parameters must be an object.');
    const params = { ...(clampWaitTimeout(input) as Record<string, unknown>) };
    if (params.operation === undefined || params.operation === null) {
      if (!nonEmptyText(params.description) || !nonEmptyText(params.prompt)) {
        throw invalidParams(
          'subagent requires operation. To spawn, pass operation:"spawn" with non-empty description and prompt.'
        );
      }
      params.operation = 'spawn';
    } else if (typeof params.operation !== 'string' || !OPERATIONS.includes(params.operation)) {
      throw invalidParams(
        `unknown operation ${JSON.stringify(params.operation)}. Expected one of: ${OPERATIONS.join(', ')}.`
      );
    }
    // 只归一已声明可选键的占位；未知键即使为空也不能绕过 schema 白名单。
    for (const [key, value] of Object.entries(params)) {
      if (
        key !== 'operation' &&
        DECLARED_FIELDS.has(key) &&
        (value === null || value === undefined || (typeof value === 'string' && !value.trim()))
      ) {
        delete params[key];
      }
    }
    if (typeof params.agent_type === 'string') params.agent_type = params.agent_type.trim();
    // Resolve a user-configured unique match *before* pi checks the model enum.
    // These two fields only annotate the receipt, never grant permissions or cross into Main.
    if (params.operation === 'spawn') {
      if (params.modelReason !== undefined) {
        if (typeof params.modelReason !== 'string' || !deps.models.length)
          throw invalidParams('modelReason must describe a model choice.');
        params.modelReason = params.modelReason.trim().replace(/\s+/g, ' ');
        if (String(params.modelReason).length > 160)
          throw invalidParams('modelReason exceeds 160 characters.');
      }
      if (params.strength !== undefined) {
        const strength = typeof params.strength === 'string' ? params.strength.trim() : undefined;
        if (!isModelStrength(strength) || !strengths.includes(strength))
          throw invalidParams('Unknown model strength.');
        const type = deps.agentTypes.find(
          (entry) => entry.name === (params.agent_type ?? DEFAULT_AGENT_TYPE)
        );
        if (!type?.allowModelOverride)
          throw invalidParams('This agent type does not allow strength-based model selection.');
        const matches = deps.models.filter((model) => model.strengths?.includes(strength));
        if (params.model === undefined && matches.length === 1) params.model = matches[0].name;
        const proposed = modelInputFor(params.model).modelName;
        if (!matches.some((model) => model.name === proposed))
          throw invalidParams(
            `Choose an exact model for strength ${strength}: ${matches.map((model) => model.name).join(', ')}.`
          );
        params.strength = strength;
      }
    }
    // 平面 schema 可能让模型在后台派发时也填上等待时限；它不限制子代理运行时间。
    if (
      (params.operation === 'spawn' || params.operation === 'send') &&
      params.wait !== true &&
      typeof params.timeoutMs === 'number' &&
      Number.isFinite(params.timeoutMs)
    )
      delete params.timeoutMs;
    if (
      Array.isArray(params.runIds) &&
      params.runIds.length === 0 &&
      (params.operation !== 'wait' || nonEmptyText(params.runId))
    )
      delete params.runIds;
    const request = normalize(params);
    if (!request) throw invalidParams('operation is unavailable.');
    const allowed = OPERATION_FIELDS[request.operation] ?? [];
    const extra = Object.keys(params).filter(
      (key) => key !== 'operation' && !allowed.includes(key)
    );
    if (extra.length) {
      throw invalidParams(
        `${request.operation} does not accept ${extra.join(', ')}. Allowed fields: operation, ${allowed.join(', ')}. No action was dispatched.`
      );
    }
    if (request.operation === 'wait' && params.runId !== undefined && params.runIds !== undefined) {
      throw invalidParams('wait accepts runId or runIds, not both.');
    }
    if (request.operation === 'spawn') {
      params.description = request.description;
      params.prompt = request.prompt;
      if (request.model) params.model = request.model;
      if (request.thinking) params.thinking = request.thinking;
    }
    if (
      (request.operation === 'spawn' || request.operation === 'send') &&
      request.schema !== undefined
    ) {
      params.schema = request.schema;
    }
    return params;
  };
  return {
    name: 'subagent',
    label: 'Subagent',
    description: !enabled
      ? offHelp
      : 'Every call must pass operation, including operation:"spawn". Spawn requires non-empty description and prompt parameters; omit both for every other operation. ' +
        `Create and control delegated agents. Default mode=${defaultMode}. Coworker preserves context for follow-up Runs; task is one-shot. ` +
        'All operations are Main-authorized. Spawning and sending are asynchronous unless wait:true; ' +
        'you are notified automatically when a Run finishes.',
    promptSnippet: !enabled
      ? `subagent: ${offHelp}`
      : 'subagent: always pass operation (operation:"spawn" to spawn). spawn requires non-empty description and prompt. Other operations omit both. ' +
        `Spawn task/coworker agents, list owned agents, send Runs or bound messages, wait/report/stop a Run, or dismiss an Agent. Default spawn mode=${defaultMode} and wait=false. Finished Runs notify you automatically.`,
    promptGuidelines: !enabled
      ? collaborationGuidance(policy, 0)
      : [
          ...collaborationGuidance(
            policy,
            new Set(deps.models.map(({ config }) => config.modelId)).size
          ),
          'spawn requires non-empty description and prompt. Omit both for every other operation.',
          DELEGATION_CAPABILITY_GUIDANCE,
          'Agent and Run are different identities: use runId for wait/report/stop and agentId for send/dismiss.',
          'wait returns status only; use operation=report with runId to read the completed child findings. report works even after a task Agent closes. Never repeat wait/list to retrieve report text.',
          ...(policy.reuse
            ? [
                'Default to mode=coworker for delegated work that may need review or iteration. Use explicit mode=task only for genuinely one-shot work: it closes after one Run and cannot receive follow-ups.',
              ]
            : []),
          ...(policy.reuse
            ? [
                'For revisions, failed reviews, or user feedback on the same work, use send with the same agentId so the coworker retains its context; do not spawn a replacement. If you lost its id, use list to find the existing coworker before spawning a replacement. Create a new Agent only for unrelated work or when the original is closed, unavailable, or lacks the required capabilities.',
              ]
            : [
                'Prefer one-shot tasks for isolated work; do not assume past coworker context is needed.',
              ]),
          "When not to use: if the target is already known, use the direct tool (read for a known path, grep for a specific symbol). Reserve subagents for open-ended work that spans many files, independent work that can run in parallel, or tasks matching an agent type. Once you've delegated a search, don't also run it yourself.",
          'Default to doing the work yourself in this thread: a few reads, one search, a short edit, or a single check is faster inline than delegating. Do not fan out several subagents for one small task, and keep the count low — one well-briefed subagent beats several thin ones. When independent subagents should run in parallel, spawn them all in the same message.',
          'Brief a subagent like a smart colleague who just walked into the room: it has not seen this conversation. State the goal and why, what you already learned or ruled out, and the expected answer shape and length (e.g. "report in under 200 words").',
          'Subagents run in the background and you are notified automatically with a result summary when a Run finishes. Do not wait (wait operation or wait:true) unless your very next step cannot proceed without that result; keep working or reply to the user meanwhile. Do not sleep, poll, or call report/wait on a running Run just to check progress.',
          "Don't race: after launching a background Run you know nothing about its results. Never fabricate or predict them in any form — not as prose, summary, or structured output. The completion notification arrives in a later turn; it is never something you write yourself. If the user asks before it lands, say the subagent is still running — give status, not a guess.",
          'The user may not see the subagent result in full — relay what matters in your own reply.',
          `wait defaults to ${AGENT_WAIT_DEFAULT_MS / 60_000} minutes and is capped at ${AGENT_WAIT_MAX_MS / 60_000}. A timeout or a user interruption is not a failure and never stops the Run; the receipt lists each pending Run's progress. Use stop or dismiss explicitly to end a Run.`,
          'Use send delivery=auto to steer a running Run or start an idle coworker Run; delivery=next queues a new coworker Run.',
          ...(policy.reuse
            ? [
                'Keep a coworker available across parent turns while reviewing its work or awaiting user feedback. Do not dismiss it merely because a Run ended or you replied to the user. Dismiss when the user accepts the work, abandons it, or moves to unrelated work with no further need for that coworker; an idle coworker keeps its session open until dismissed.',
              ]
            : []),
          'gate.commandRef is a Main-authorized command id, not shell text or argv.',
          'Unknown gate ids fail the run and nothing is executed.',
          ...(modelNames.length > 0
            ? [
                `model must be copied exactly from the model enum: ${modelNames.join(', ')}. Short names are rejected.`,
                'For selectable models, give a short user-facing modelReason in the user’s language describing the relevant capability, not private reasoning or task content.',
                ...(strengths.length
                  ? [
                      'When applicable, use strength to route by a configured specialty. A unique match resolves model automatically; for ties also supply the exact matching model. Omit strength on fixed/inherited roles.',
                    ]
                  : []),
                ...(modelGuide
                  ? [
                      `Pick model by the user's selection rules and match the delegated work to them: ${modelGuide}.`,
                    ]
                  : []),
                ...(defaultAgentType?.allowModelOverride && !strengths.length
                  ? [
                      `spawn without agent_type uses ${DEFAULT_AGENT_TYPE}, which also requires model.`,
                    ]
                  : []),
              ]
            : []),
        ],
    parameters: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          enum: operations,
        },
        mode: {
          type: 'string',
          enum: ['task', 'coworker'],
          description: policy.reuse
            ? 'Default coworker: retains context for review, revisions and later user feedback via send. Use task explicitly only for one-shot work; it closes after one Run.'
            : 'Default task: closes after one Run. Use coworker explicitly only for necessary follow-ups.',
        },
        name: { type: 'string' },
        description: {
          type: 'string',
          description: 'Required for spawn: non-empty short label of the delegated work.',
        },
        prompt: {
          type: 'string',
          description: 'Required for spawn: non-empty task instructions.',
        },
        ...(deps.agentTypes.length > 0
          ? {
              agent_type: {
                type: 'string',
                description: `Agent types and capability limits: ${deps.agentTypes
                  .map((type) => agentTypeCapabilitySummary(type, deps.childToolProfile))
                  .join('\n')}`,
              },
            }
          : {}),
        ...(deps.models.length > 0
          ? {
              ...(strengths.length
                ? {
                    strength: {
                      type: 'string',
                      enum: strengths,
                      description:
                        'Spawn only. User-tagged specialty; omit model only for a unique match on a selectable role.',
                    },
                  }
                : {}),
              modelReason: {
                type: 'string',
                maxLength: 160,
                description:
                  'Spawn only. Short public capability-based rationale for the selected model. No secrets, private reasoning or task text.',
              },
              model: {
                type: 'string',
                enum: modelNames,
                description:
                  'Exact model id from the model enum. Short names and guessed ids are rejected.' +
                  (modelGuide ? ` When to use each: ${modelGuide}.` : ''),
              },
            }
          : {}),
        thinking: { type: 'string', enum: [...CHILD_THINKING_LEVELS] },
        wait: { type: 'boolean', description: 'Default false. Only wait for this tool call.' },
        schema: { type: 'object' },
        gate: {
          type: 'object',
          description: 'Main command id, not a shell command. Unknown ids are rejected.',
          properties: { commandRef: { type: 'string' } },
          required: ['commandRef'],
          additionalProperties: false,
        },
        agentId: { type: 'string' },
        runId: { type: 'string' },
        runIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Distinct run ids. Duplicates are rejected.',
        },
        message: { type: 'string' },
        delivery: { type: 'string', enum: ['auto', 'steer', 'next'] },
        expectedRunId: { type: 'string' },
        until: { type: 'string', enum: ['all', 'any'] },
        timeoutMs: {
          type: 'integer',
          minimum: 0,
          maximum: AGENT_WAIT_MAX_MS,
          description: `Wait timeout in ms for wait, or spawn/send with wait:true. Default ${AGENT_WAIT_DEFAULT_MS}, capped at ${AGENT_WAIT_MAX_MS}.`,
        },
        status: { type: 'string', enum: ['creating', 'ready', 'active', 'parked', 'closed'] },
        cursor: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        to: { type: 'string' },
        text: { type: 'string' },
      },
      required: ['operation'],
      additionalProperties: false,
    } as unknown as ToolDefinition['parameters'],
    prepareArguments: prepare as ToolDefinition['prepareArguments'],
    async execute(toolCallId, params, signal) {
      const prepared = prepare(params);
      const request = normalize(prepared);
      if (!request) throw new Error('invalid subagent operation parameters');
      const waits =
        request.operation === 'wait' ||
        ((request.operation === 'spawn' || request.operation === 'send') && request.wait);
      const blocking = waits ? deps.trackWait?.(toolCallId) : undefined;
      // spawn/send 被 abort 时 invoker 只让 Main 打断附带的等待，仍等权威 receipt，不丢 agentId/runId
      let response: AgentControlToolResponse;
      try {
        response = blocking
          ? await deps.invoke(request, signal, blocking.signal)
          : await deps.invoke(request, signal);
      } finally {
        blocking?.untrack();
      }
      if (!response.ok) throw new Error(`${response.code}: ${response.error}`);
      const receipt = waits ? waitReceiptOf(response.value) : undefined;
      const detachedBy = blocking?.reason();
      const background =
        !waits &&
        (request.operation === 'spawn' || request.operation === 'send') &&
        (response.value as { status?: unknown } | undefined)?.status !== undefined;
      const note =
        receipt?.interrupted && detachedBy
          ? detachedWaitNote(detachedBy, 'subagent')
          : receipt?.timedOut
            ? WAIT_TIMEOUT_NOTE
            : background
              ? BACKGROUND_RECEIPT_NOTE
              : receipt
                ? REPORT_RETRIEVAL_NOTE
                : undefined;
      const selection =
        request.operation === 'spawn' && request.model
          ? {
              model: request.model,
              ...(prepared.strength ? { strength: prepared.strength } : {}),
              ...(prepared.modelReason ? { reason: prepared.modelReason } : {}),
            }
          : undefined;
      const value =
        (note || selection) && response.value && typeof response.value === 'object'
          ? { ...response.value, ...(note ? { note } : {}), ...(selection ? { selection } : {}) }
          : response.value;
      const serialized = JSON.stringify(value, null, 2);
      return {
        content: [{ type: 'text', text: serialized ?? 'null' }],
        details: value,
      };
    },
  };
}

export const COWORKER_IDLE_TOOL_CALLS = 20;

type IdleCoworker = { runIds: Set<string>; idle: number; nextAt: number; seen: boolean };

/**
 * 主 agent 自己用 subagent 雇的 coworker 闲置超过 threshold 次工具调用时提醒解雇。
 * worker 不知道 agentId：登记 spawn 回执，再按 Main 下发给子会话的 runId 找到它、看是否在跑。
 * 提醒后又被使用说明仍要留着，下次间隔翻倍，不再按初始阈值反复打扰。
 */
export class CoworkerIdleReminder {
  private readonly coworkers = new Map<string, IdleCoworker>();

  constructor(private readonly threshold = COWORKER_IDLE_TOOL_CALLS) {}

  /** 每次 subagent 调用返回后调用：spawn 登记、dismiss 注销，其余指向它的操作算使用 */
  observe(request: AgentControlToolRequest, response: AgentControlToolResponse): void {
    if (!response.ok) return;
    const { agentId, runId } = (response.value ?? {}) as { agentId?: unknown; runId?: unknown };
    if (request.operation === 'spawn') {
      if (request.mode === 'coworker' && typeof agentId === 'string' && typeof runId === 'string') {
        this.coworkers.set(agentId, {
          runIds: new Set([runId]),
          idle: 0,
          nextAt: this.threshold,
          seen: false,
        });
      }
      return;
    }
    if (request.operation === 'dismiss') {
      this.coworkers.delete(request.agentId);
      return;
    }
    const target =
      request.operation === 'send'
        ? request.agentId
        : request.operation === 'message'
          ? request.to
          : undefined;
    const runIds =
      request.operation === 'wait'
        ? request.runIds
        : request.operation === 'report' || request.operation === 'stop'
          ? [request.runId]
          : [];
    for (const [id, coworker] of this.coworkers) {
      if (id !== target && !runIds.some((run) => coworker.runIds.has(run))) continue;
      coworker.idle = 0;
      if (id === target && typeof runId === 'string') coworker.runIds.add(runId);
    }
  }

  /** SystemReminderRegistry 在主 agent 每次工具调用后调用；lookup 按 runId 找子会话 */
  take(
    lookup: (runIds: ReadonlySet<string>) => { name: string; running: boolean } | null
  ): string[] {
    const due: string[] = [];
    for (const [agentId, coworker] of this.coworkers) {
      const child = lookup(coworker.runIds);
      if (!child) {
        // 已解雇或会话已结束；子会话还没收到 Run 时先留着
        if (coworker.seen) this.coworkers.delete(agentId);
        continue;
      }
      coworker.seen = true;
      if (child.running) {
        coworker.idle = 0;
        continue;
      }
      coworker.idle += 1;
      if (coworker.idle <= coworker.nextAt) continue;
      coworker.nextAt = coworker.idle * 2;
      due.push(
        `- ${child.name} (agentId ${agentId}): idle for the last ${coworker.idle} tool calls`
      );
    }
    if (due.length === 0) return [];
    return [
      `These coworkers you spawned have not been used for a while:\n${due.join('\n')}\n\n` +
        'An idle coworker keeps its session open until dismissed. ' +
        'If you are reviewing its work or awaiting user feedback, keep it for follow-up work via send with the same agentId. ' +
        'Only when the user accepted or abandoned the work, or moved to unrelated work with no further need for it, call subagent with operation=dismiss and its agentId. ' +
        'Otherwise ignore this reminder. Do not mention this reminder to the user.',
    ];
  }
}

/** 从 pi 会话消息取最后一条 assistant 文本 */
export function lastAssistantText(session: AgentSession): string {
  const messages = session.messages as { role?: string; content?: unknown }[];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== 'assistant') continue;
    const content = message.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      const text = content
        .map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : ''))
        .join('');
      if (text.trim()) return text;
    }
  }
  return '';
}
