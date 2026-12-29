import { parseApprovalReviewRecord } from '@shared/approvalReviewRecord';
import type { BudgetReport } from '@shared/contextEngine';
import { pluginArtifactsFromToolDetails } from '@shared/extensionPlugins/artifacts';
import { PLUGIN_MESSAGE_TYPE, parsePluginMessageSource } from '@shared/extensionPlugins/protocol';
import { parsePluginToolName } from '@shared/extensionPlugins/toolName';
import { fileChangeStats } from '@shared/fileChangeStats';
import {
  GLOBAL_REDACTED,
  isMemoryChanges,
  redactMemoryChanges,
  UNRECOGNIZED_NOTICE,
} from '@shared/memory/prefixFold';
import {
  formatSkillChain,
  parseSkillInvocation,
  restoreSkillCommands,
  splitSkillCommandPrefix,
} from '@shared/skillCommands';
import type { ContextOccupancy } from '@shared/types/agent';
import {
  isBackgroundTaskId,
  type ProjectedCodemodeCall,
  type ProjectedMessage,
  type ProjectedPart,
  parseShellFailure,
  projectDesignCards,
  type TodoItem,
} from '@shared/types/agent';
import {
  PROJECTED_APPLY_PATCH_PATH_COUNT_LIMIT,
  PROJECTED_APPLY_PATCH_PATH_TEXT_LIMIT,
  PROJECTED_FILE_CHANGE_LIMIT,
  PROJECTED_FILE_TEXT_LIMIT,
  type ProjectedApplyPatchOutcome,
  type ProjectedEditDiff,
  type ProjectedFileChange,
} from '@shared/types/fileChanges';
import { stripUserImageProcessingHints } from '@shared/userImageHints';
import type { SessionContextSnapshot } from './contextEngine/ledger';
import { isLegacyMemoryReviewMessage } from './legacyMemoryReviewHistory';

/** 渲染层单段文本上限。worker 里模型上下文仍是全文，只截投影。 */
export const PROJECTED_TEXT_LIMIT = PROJECTED_FILE_TEXT_LIMIT;
export { PROJECTED_FILE_CHANGE_LIMIT } from '@shared/types/fileChanges';

const TODO_STATUSES = ['pending', 'in_progress', 'completed'];
const MEMORY_QUERY_TOOLS = new Set(['search_context', 'context_outline', 'read_context']);
const MEMORY_PREFIX_TYPES = new Set(['enso.memory-prefix', 'memory-prefix', 'memory_prefix']);
const MEMORY_CHANGE_TYPES = new Set(['enso.memory-change', 'memory-change', 'memory_change']);
const MEMORY_WRITE_SAFE_TOP_KEYS = new Set(['scope', 'project_id', 'op', 'id', 'expected_hash']);
const MEMORY_WRITE_SAFE_ENTRY_KEYS = new Set(['kind', 'audience']);
const GLOBAL_QUERY_CONTENT_KEYS = new Set([
  'text',
  'preview',
  'summary',
  'title',
  'body',
  'content',
  'quote',
  'why_long_term',
  'reason',
  'applies',
  'snippet',
]);
const GLOBAL_MEMORY_PLACEHOLDER = GLOBAL_REDACTED;
const REDACTED_GLOBAL_REF = 'global:redacted';
const GLOBAL_REF_PATTERN = /^global:[^\s]{1,256}$/;
const MEMORY_NOTICE_LINE_PATTERN =
  /^(?:\[Memory Change\] (?:Rules updated|Rules invalidated):|\[wiki\] (?:global|project:[^\s]+) updated to v\d{4})/;
const PROJECTED_MARKER_LINE_PATTERN = /^(?:〔[^〕]{1,64}〕|\[(?:m|b)\d+\])$/;

function memoryCustomKind(value: Record<string, unknown>): 'prefix' | 'change' | undefined {
  if (value.role !== 'custom' || typeof value.customType !== 'string') return undefined;
  const type = value.customType;
  const lower = type.toLowerCase();
  if (
    MEMORY_PREFIX_TYPES.has(type) ||
    lower.includes('memory-prefix') ||
    lower.includes('memory_prefix')
  )
    return 'prefix';
  if (
    MEMORY_CHANGE_TYPES.has(type) ||
    lower.includes('memory-change') ||
    lower.includes('memory_change')
  )
    return 'change';
  return undefined;
}

function memoryChangePayload(value: Record<string, unknown>): {
  found: boolean;
  changes?: unknown;
} {
  const holders: unknown[] = [value.details, value.data, value.metadata, value];
  for (const holder of holders) {
    if (!isRecord(holder)) continue;
    if (isRecord(holder.metadata)) holders.push(holder.metadata);
    if (isRecord(holder.data)) holders.push(holder.data);
  }
  for (const holder of holders) {
    if (!isRecord(holder)) continue;
    if ('memory_change' in holder) return { found: true, changes: holder.memory_change };
    if ('memoryChange' in holder) return { found: true, changes: holder.memoryChange };
  }
  for (const holder of holders) {
    if (!isRecord(holder)) continue;
    if (holder.version === 1 && 'changes' in holder)
      return { found: true, changes: holder.changes };
  }
  return { found: false };
}

function recordText(value: Record<string, unknown>): string {
  const content = value.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) =>
      isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? part.text : ''
    )
    .join('\n');
}

function isMemoryChangeNotice(value: Record<string, unknown>): boolean {
  if (memoryCustomKind(value) === 'change') return true;
  if (memoryChangePayload(value).found) return true;
  if (value.role !== 'user' && value.role !== 'custom') return false;
  const lines = recordText(value)
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return false;
  if (MEMORY_NOTICE_LINE_PATTERN.test(lines[0] ?? '')) return true;
  if (lines[1] !== undefined && PROJECTED_MARKER_LINE_PATTERN.test(lines[0] ?? ''))
    return MEMORY_NOTICE_LINE_PATTERN.test(lines[1]);
  return false;
}

function projectMemoryChangeNotice(value: Record<string, unknown>): ProjectedMessage {
  const payload = memoryChangePayload(value).changes;
  let text = UNRECOGNIZED_NOTICE;
  try {
    if (isMemoryChanges(payload)) text = redactMemoryChanges(payload);
  } catch {
    text = UNRECOGNIZED_NOTICE;
  }
  const projected: ProjectedMessage = {
    role: typeof value.role === 'string' ? value.role : 'custom',
    content: [{ type: 'text', text: capText(text) }],
  };
  if (typeof value.timestamp === 'number') projected.timestamp = value.timestamp;
  if (typeof value.entryId === 'string' && value.entryId.trim()) projected.entryId = value.entryId;
  return projected;
}

function stripMemorySnapshot(text: string): string {
  if (!text.includes('<memory_snapshot')) return text;
  let result = text.replace(/<memory_snapshot\b[^>]*>[\s\S]*?<\/memory_snapshot>/gi, '');
  const open = /<memory_snapshot\b[^>]*>/i.exec(result);
  if (open) result = result.slice(0, open.index);
  return result.trim();
}

function sanitizeProjectedText(text: string): string {
  return stripMemorySnapshot(text);
}

function redactGlobalRefStrings(value: unknown): unknown {
  if (typeof value === 'string')
    return GLOBAL_REF_PATTERN.test(value) ? REDACTED_GLOBAL_REF : value;
  if (Array.isArray(value)) return value.map(redactGlobalRefStrings);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) out[key] = redactGlobalRefStrings(nested);
  return out;
}

function redactMemoryWriteEntry(value: unknown): unknown {
  if (typeof value === 'string') return GLOBAL_MEMORY_PLACEHOLDER;
  if (Array.isArray(value)) return value.map(redactMemoryWriteEntry);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (MEMORY_WRITE_SAFE_ENTRY_KEYS.has(key) && typeof nested === 'string') out[key] = nested;
    else if (typeof nested === 'string') out[key] = GLOBAL_MEMORY_PLACEHOLDER;
    else if (Array.isArray(nested))
      out[key] = nested.map((item) =>
        typeof item === 'string' ? GLOBAL_MEMORY_PLACEHOLDER : redactMemoryWriteEntry(item)
      );
    else if (isRecord(nested)) out[key] = redactMemoryWriteEntry(nested);
    else out[key] = nested;
  }
  return out;
}

function projectMemoryWriteArguments(cloned: unknown): unknown {
  if (isRecord(cloned)) {
    if (cloned.scope === 'project') return redactGlobalRefStrings(cloned);
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(cloned)) {
      if (key === 'entry') out[key] = redactMemoryWriteEntry(nested);
      else if (MEMORY_WRITE_SAFE_TOP_KEYS.has(key) && typeof nested === 'string') out[key] = nested;
      else if (typeof nested === 'string') out[key] = GLOBAL_MEMORY_PLACEHOLDER;
      else if (Array.isArray(nested))
        out[key] = nested.map((item) =>
          typeof item === 'string' ? GLOBAL_MEMORY_PLACEHOLDER : redactMemoryWriteEntry(item)
        );
      else if (isRecord(nested)) out[key] = redactMemoryWriteEntry(nested);
      else out[key] = nested;
    }
    return out;
  }
  return typeof cloned === 'string' ? GLOBAL_MEMORY_PLACEHOLDER : cloned;
}

function isGlobalQueryRecord(value: Record<string, unknown>): boolean {
  const ref =
    typeof value.ref === 'string'
      ? value.ref
      : isRecord(value.identity) && typeof value.identity.ref === 'string'
        ? value.identity.ref
        : isRecord(value.target) && typeof value.target.ref === 'string'
          ? value.target.ref
          : undefined;
  if (ref?.startsWith('global:')) return true;
  const identity = isRecord(value.identity) ? value.identity : undefined;
  if (identity && (identity.origin === 'global' || identity.scope === 'global')) return true;
  if (value.origin === 'global' || value.scope === 'global') {
    return (
      'record_type' in value ||
      'preview' in value ||
      'text' in value ||
      'snippets' in value ||
      'pages' in value ||
      'ref' in value ||
      'identity' in value
    );
  }
  return typeof value.ref === 'string' && value.ref === 'global';
}

function redactGlobalQueryValue(
  value: unknown,
  inGlobal = false
): { value: unknown; redacted: boolean } {
  if (Array.isArray(value)) {
    let redacted = false;
    const next = value.map((item) => {
      const child = redactGlobalQueryValue(item, inGlobal);
      if (child.redacted) redacted = true;
      return child.value;
    });
    return { value: next, redacted };
  }
  if (!isRecord(value)) return { value, redacted: false };
  const scoped = inGlobal || isGlobalQueryRecord(value);
  let redacted = false;
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (typeof nested === 'string') {
      if ((scoped || key === 'ref') && GLOBAL_REF_PATTERN.test(nested)) {
        out[key] = REDACTED_GLOBAL_REF;
        redacted = true;
      } else if (scoped && GLOBAL_QUERY_CONTENT_KEYS.has(key)) {
        out[key] = GLOBAL_MEMORY_PLACEHOLDER;
        redacted = true;
      } else {
        out[key] = nested;
      }
      continue;
    }
    if (!scoped && (key === 'sources' || key === 'evidence') && Array.isArray(nested)) {
      let changed = false;
      out[key] = nested.map((item) => {
        if (typeof item === 'string' && GLOBAL_REF_PATTERN.test(item)) {
          changed = true;
          return REDACTED_GLOBAL_REF;
        }
        const child = redactGlobalQueryValue(item, scoped);
        if (child.redacted) changed = true;
        return child.value;
      });
      if (changed) redacted = true;
      continue;
    }
    const child = redactGlobalQueryValue(nested, scoped);
    if (child.redacted) redacted = true;
    out[key] = child.value;
  }
  return { value: out, redacted };
}

function redactMemoryQueryContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.map((part) => {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') return part;
    const text = part.text.trimStart();
    if (!text.startsWith('{') && !text.startsWith('['))
      return { ...part, text: sanitizeProjectedText(part.text) };
    let parsed: unknown;
    try {
      parsed = JSON.parse(part.text);
    } catch {
      return { ...part, text: sanitizeProjectedText(part.text) };
    }
    const redacted = redactGlobalQueryValue(parsed);
    if (!redacted.redacted) return part;
    return { ...part, text: JSON.stringify(redacted.value) };
  });
}

function projectToolCallArguments(name: string, value: unknown): unknown {
  // 先断开源引用、截断循环，再让记忆脱敏遍历这棵有界的树。
  const cloned = capJson(value);
  if (name === 'memory_write') return projectMemoryWriteArguments(cloned);
  if (MEMORY_QUERY_TOOLS.has(name)) return redactGlobalRefStrings(cloned);
  return cloned;
}

function projectSnapshot(oldText: string, newText: string): ProjectedEditDiff {
  const stats = fileChangeStats(oldText, newText);
  const truncated = oldText.length > PROJECTED_TEXT_LIMIT || newText.length > PROJECTED_TEXT_LIMIT;
  return {
    stats,
    oldText: capText(oldText),
    newText: capText(newText),
    ...(truncated ? { truncated: true } : {}),
  };
}

function projectEditDiff(value: unknown, name: 'edit' | 'write'): ProjectedEditDiff | null {
  if (!isRecord(value)) return null;
  const snapshot = value.turnDiff;
  if (
    isRecord(snapshot) &&
    typeof snapshot.oldText === 'string' &&
    typeof snapshot.newText === 'string'
  ) {
    return projectSnapshot(snapshot.oldText, snapshot.newText);
  }
  // 旧 hashline 的 diff 是新全文；SDK 块编辑的同名字段仅为局部展示文本。
  return name === 'edit' && typeof value.oldText === 'string' && typeof value.diff === 'string'
    ? projectSnapshot(value.oldText, value.diff)
    : null;
}

/** apply_patch details 的实际落盘操作；截断文本明确标记，禁止下游当完整快照。 */
function projectFileChanges(value: unknown): ProjectedFileChange[] | null {
  if (
    !isRecord(value) ||
    value.kind !== 'apply_patch' ||
    (value.status !== 'success' && value.status !== 'partial' && value.status !== 'failed') ||
    !Array.isArray(value.fileChanges)
  ) {
    return null;
  }
  return value.fileChanges.slice(0, PROJECTED_FILE_CHANGE_LIMIT).flatMap((item) => {
    if (
      !isRecord(item) ||
      typeof item.path !== 'string' ||
      item.path.length === 0 ||
      item.path.length > PROJECTED_APPLY_PATCH_PATH_TEXT_LIMIT ||
      typeof item.oldText !== 'string' ||
      typeof item.newText !== 'string' ||
      (item.type !== 'add' && item.type !== 'update' && item.type !== 'delete')
    ) {
      return [];
    }
    return [
      {
        path: item.path,
        type: item.type,
        ...projectSnapshot(item.oldText, item.newText),
      },
    ];
  });
}

function projectApplyPatchOutcome(
  value: unknown,
  fileChanges: ProjectedFileChange[]
): ProjectedApplyPatchOutcome | null {
  if (
    !isRecord(value) ||
    value.kind !== 'apply_patch' ||
    (value.status !== 'success' && value.status !== 'partial' && value.status !== 'failed')
  ) {
    return null;
  }
  const lists = [value.applied, value.failed, value.unattempted, value.uncertain];
  if (
    lists.some(
      (list) =>
        !Array.isArray(list) ||
        list.some(
          (path) =>
            typeof path !== 'string' ||
            path.length === 0 ||
            path.length > PROJECTED_APPLY_PATCH_PATH_TEXT_LIMIT
        )
    )
  ) {
    return null;
  }
  const [applied, failed, unattempted, uncertain] = lists as string[][];
  const allPaths = [...applied, ...failed, ...unattempted, ...uncertain];
  if (
    allPaths.length > PROJECTED_APPLY_PATCH_PATH_COUNT_LIMIT ||
    new Set(allPaths).size !== allPaths.length ||
    applied.length !== fileChanges.length ||
    applied.some((path, index) => path !== fileChanges[index]?.path)
  ) {
    return null;
  }
  const error = typeof value.error === 'string' && value.error.length > 0 ? value.error : null;
  const input = typeof value.input === 'string' && value.input.length > 0 ? value.input : null;
  if (
    (value.status === 'success' &&
      (error !== null ||
        input !== null ||
        failed.length > 0 ||
        unattempted.length > 0 ||
        uncertain.length > 0)) ||
    (value.status === 'partial' && (applied.length === 0 || error === null)) ||
    (value.status === 'failed' && (applied.length > 0 || error === null))
  ) {
    return null;
  }
  const errorTruncated = error !== null && error.length > PROJECTED_TEXT_LIMIT;
  const inputTruncated = input !== null && input.length > PROJECTED_TEXT_LIMIT;
  return {
    status: value.status,
    applied: [...applied],
    failed: [...failed],
    unattempted: [...unattempted],
    uncertain: [...uncertain],
    ...(error !== null ? { error: capText(error) } : {}),
    ...(errorTruncated ? { errorTruncated: true as const } : {}),
    ...(input !== null ? { input: capText(input) } : {}),
    ...(inputTruncated ? { inputTruncated: true as const } : {}),
  };
}

export function projectAutonomousContext(
  snapshot: SessionContextSnapshot,
  report: BudgetReport,
  restricted: boolean
): NonNullable<ContextOccupancy['autonomous']> {
  const { goal, revision, notes, todos } = snapshot.working;
  return {
    blocks: snapshot.blocks.map(({ id, start_ref, end_ref, topic, summary, supersedes }) => ({
      id,
      start_ref,
      end_ref,
      topic,
      summary,
      supersedes: [...supersedes],
    })),
    working: {
      goal,
      revision,
      notes,
      todos: todos.map(({ id, body, status, before_delivery }) => ({
        id,
        body,
        status,
        before_delivery,
      })),
    },
    ...(snapshot.deliveryTodoIds && { deliveryTodoIds: [...snapshot.deliveryTodoIds] }),
    zone: report.zone,
    capacity: report.capacity,
    remaining: report.remaining,
    calibrated: report.calibrated,
    restricted,
  };
}

/** todo 工具 toolResult.details 的清单快照（白名单校验，脏数据丢弃） */
function projectTodos(value: unknown): TodoItem[] | null {
  if (!isRecord(value) || !Array.isArray(value.todos)) return null;
  const todos = value.todos.filter(
    (item): item is TodoItem =>
      isRecord(item) &&
      typeof item.content === 'string' &&
      TODO_STATUSES.includes(item.status as string)
  );
  return todos.map((item) => ({ content: item.content, status: item.status }));
}

/**
 * 把 pi 的 AgentMessage 投影为渲染层可见的白名单结构。
 * 白名单克隆同时承担脱敏：未列出的字段（provider 原始数据等）不会出 worker。
 * 脏输入返回 null，不抛。
 */
export function projectMessage(value: unknown): ProjectedMessage | null {
  if (!isRecord(value) || typeof value.role !== 'string') return null;
  if (isLegacyMemoryReviewMessage(value)) return null;
  if (memoryCustomKind(value) === 'prefix') return null;
  if (isMemoryChangeNotice(value)) return projectMemoryChangeNotice(value);

  const rawContent =
    value.role === 'toolResult' &&
    typeof value.toolName === 'string' &&
    MEMORY_QUERY_TOOLS.has(value.toolName)
      ? redactMemoryQueryContent(value.content)
      : value.content;
  const projected: ProjectedMessage = {
    role: value.role,
    content: projectContent(rawContent, value.role === 'user'),
  };
  if (value.role === 'user' && typeof value.entryId === 'string' && value.entryId.trim()) {
    projected.entryId = value.entryId;
  }
  if (typeof value.toolName === 'string') projected.toolName = value.toolName;
  if (value.role === 'custom' && value.customType === PLUGIN_MESSAGE_TYPE) {
    const source = parsePluginMessageSource(value.details);
    if (source) projected.pluginSource = source;
  }
  if (
    value.role === 'toolResult' &&
    typeof value.toolName === 'string' &&
    parsePluginToolName(value.toolName)
  ) {
    const artifacts = pluginArtifactsFromToolDetails(value.details);
    if (artifacts.length) projected.pluginArtifacts = artifacts;
  }
  if (typeof value.toolCallId === 'string') projected.toolCallId = value.toolCallId;
  if (typeof value.isError === 'boolean') projected.isError = value.isError;
  if (typeof value.stopReason === 'string') projected.stopReason = value.stopReason;
  if (typeof value.errorMessage === 'string') projected.errorMessage = value.errorMessage;
  if (typeof value.timestamp === 'number') projected.timestamp = value.timestamp;
  if (value.role === 'assistant' && typeof value.model === 'string') projected.model = value.model;
  if (value.role === 'compactionSummary') {
    // pi 的 compaction 消息用 summary 字段而不是 content
    if (typeof value.summary === 'string') {
      projected.content = [{ type: 'text', text: capText(sanitizeProjectedText(value.summary)) }];
    }
    if (typeof value.tokensBefore === 'number') projected.tokensBefore = value.tokensBefore;
    if (value.fromHook === true) projected.verified = true;
    if (value.compactionSource === 'memory') projected.memory = true;
  }
  const usage = projectUsage(value.usage);
  if (usage) projected.usage = usage;
  if (typeof value.ttft === 'number') projected.ttft = value.ttft;
  if (typeof value.duration === 'number') projected.duration = value.duration;
  if (
    value.role === 'toolResult' &&
    value.isError === true &&
    ['bash', 'powershell', 'task_output'].includes(String(value.toolName)) &&
    isRecord(value.details)
  ) {
    const failure = parseShellFailure(value.details.shellFailure);
    if (failure) projected.shellFailure = failure;
  }
  if (
    value.role === 'toolResult' &&
    (value.toolName === 'bash' || value.toolName === 'powershell') &&
    isRecord(value.details) &&
    isBackgroundTaskId(value.details.backgroundTaskId)
  ) {
    projected.backgroundTaskId = value.details.backgroundTaskId;
  }
  if (value.role === 'toolResult' && isRecord(value.details)) {
    const approvalReview = parseApprovalReviewRecord(value.details.approvalReview);
    if (approvalReview) projected.approvalReview = approvalReview;
  }
  if (
    value.role === 'toolResult' &&
    (value.toolName === 'todo' || value.toolName === 'working_state_update')
  ) {
    const todos = projectTodos(value.details);
    if (todos) projected.todos = todos;
  }
  if (
    value.role === 'toolResult' &&
    typeof value.toolName === 'string' &&
    value.toolName.startsWith('vetd_') &&
    isRecord(value.details)
  ) {
    const cards = projectDesignCards(value.details.cards);
    if (cards) projected.designCards = cards;
  }
  if (value.role === 'toolResult' && (value.toolName === 'edit' || value.toolName === 'write')) {
    const editDiff = projectEditDiff(value.details, value.toolName);
    if (editDiff) projected.editDiff = editDiff;
  }
  if (value.role === 'toolResult' && value.toolName === 'apply_patch') {
    const fileChanges = projectFileChanges(value.details);
    if (fileChanges) {
      projected.fileChanges = fileChanges;
      const applyPatchOutcome = projectApplyPatchOutcome(value.details, fileChanges);
      if (applyPatchOutcome) projected.applyPatchOutcome = applyPatchOutcome;
    }
  }
  if (value.role === 'toolResult' && value.toolName === 'codemode' && isRecord(value.details)) {
    const calls = projectCodemodeCalls(value.details.calls);
    if (calls) projected.codemodeCalls = calls;
  }
  if (value.role === 'toolResult' && value.toolName === 'subagent' && isRecord(value.details)) {
    const details = value.details as { modelId?: unknown; outputTokens?: unknown; steps?: unknown };
    projected.subagentMeta = {
      ...(typeof details.modelId === 'string' ? { modelId: details.modelId } : {}),
      ...(typeof details.outputTokens === 'number' ? { outputTokens: details.outputTokens } : {}),
      ...(typeof details.steps === 'number' ? { steps: details.steps } : {}),
    };
  }
  return projected;
}

/** 只保留四个 token 计数，cost 等其余字段不出 worker */
function projectUsage(value: unknown): ProjectedMessage['usage'] | null {
  if (!isRecord(value)) return null;
  const num = (key: string): number =>
    typeof value[key] === 'number' ? (value[key] as number) : 0;
  return {
    input: num('input'),
    output: num('output'),
    cacheRead: num('cacheRead'),
    cacheWrite: num('cacheWrite'),
  };
}

function isImagePart(
  part: Record<string, unknown>
): part is { type: 'image'; data: string; mimeType: string } {
  return (
    part.type === 'image' && typeof part.data === 'string' && typeof part.mimeType === 'string'
  );
}

/** 只判断流式 assistant 是否已离开思考阶段，不复制正文、图片或工具参数。 */
export function hasAssistantOutput(message: unknown): boolean {
  if (!isRecord(message)) return false;
  const visible = (text: unknown) => {
    if (typeof text !== 'string') return false;
    const clean = sanitizeProjectedText(text);
    // capText 超限后会追加可见的省略号。
    return clean.length > PROJECTED_TEXT_LIMIT || /\S/.test(clean);
  };
  const { content } = message;
  if (typeof content === 'string') return visible(content);
  return (
    Array.isArray(content) &&
    content.some(
      (part) =>
        isRecord(part) &&
        (part.type === 'toolCall' ||
          isImagePart(part) ||
          (part.type === 'text' && visible(part.text)))
    )
  );
}

function projectContent(content: unknown, user: boolean): ProjectedPart[] {
  // user 消息的 content 可以是纯字符串
  if (typeof content === 'string')
    return [
      {
        type: 'text',
        text: user
          ? capUserText(sanitizeProjectedText(content))
          : capText(sanitizeProjectedText(content)),
      },
    ];
  if (!Array.isArray(content)) return [];
  const stripImageHints = user && content.some((part) => isRecord(part) && isImagePart(part));
  return content.map((part) => projectPart(part, user, stripImageHints));
}

function projectPart(part: unknown, user: boolean, stripImageHints = false): ProjectedPart {
  if (!isRecord(part)) return { type: 'unknown' };
  switch (part.type) {
    case 'text': {
      const raw = typeof part.text === 'string' ? sanitizeProjectedText(part.text) : '';
      return {
        type: 'text',
        text: user
          ? capUserText(stripImageHints ? stripUserImageProcessingHints(raw) : raw)
          : capText(raw),
      };
    }
    case 'thinking':
      return {
        type: 'thinking',
        text: capText(
          typeof part.thinking === 'string' ? sanitizeProjectedText(part.thinking) : ''
        ),
      };
    case 'toolCall': {
      const projected: ProjectedPart = {
        type: 'toolCall',
        id: typeof part.id === 'string' ? part.id : '',
        name: typeof part.name === 'string' ? part.name : '',
      };
      if ('arguments' in part) {
        projected.arguments =
          projected.name === 'enso_app'
            ? projectEnsoAppReference(part.arguments)
            : projectToolCallArguments(projected.name, part.arguments);
      }
      return projected;
    }
    case 'image':
      if (isImagePart(part)) {
        return { type: 'image', data: part.data, mimeType: part.mimeType };
      }
      return { type: 'unknown' };
    default:
      return { type: 'unknown' };
  }
}

/** enso_app raw params 只活在执行内存；jsonl/live 投影仅保留无秘密的 capability id。 */
function projectEnsoAppReference(value: unknown): unknown {
  if (!isRecord(value) || typeof value.capability_id !== 'string') return undefined;
  return { capability_id: value.capability_id };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function capText(text: string): string {
  return text.length <= PROJECTED_TEXT_LIMIT ? text : `${text.slice(0, PROJECTED_TEXT_LIMIT)}\n…`;
}

/** Shrink disposable skill bodies, never the user task, inside the existing text budget. */
function capUserText(text: string): string {
  if (text.length <= PROJECTED_TEXT_LIMIT || !text.includes(' content-length="'))
    return capText(text);
  const parsed = parseSkillInvocation(text);
  if (!parsed) return capText(text);
  const { prefix } = splitSkillCommandPrefix(text);
  const render = (bodyLimit: number) =>
    prefix +
    formatSkillChain(
      parsed.commands,
      parsed.blocks.map((block) => ({
        ...block,
        content:
          block.content.length <= bodyLimit
            ? block.content
            : bodyLimit >= 2
              ? `${block.content.slice(0, bodyLimit - 2)}\n…`
              : '',
      })),
      parsed.rest
    );
  let result = render(0);
  // Metadata/task alone cannot fit: fall back to the bounded original command+task,
  // not a broken partial XML block. Ordinary user text still has the same limit.
  if (result.length > PROJECTED_TEXT_LIMIT) return capText(prefix + restoreSkillCommands(text));
  let low = 0;
  let high = PROJECTED_TEXT_LIMIT;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = render(middle);
    if (candidate.length <= PROJECTED_TEXT_LIMIT) {
      result = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  return result;
}

const MAX_JSON_DEPTH = 32;

/** 只跟踪当前祖先链。不可表示的值在对象中省略，在数组中保留 null 占位。 */
function capJson(input: unknown): unknown {
  const ancestors = new Set<object>();
  function visit(value: unknown, key: string, depth: number, applyToJSON = true): unknown {
    if (typeof value === 'string') return capText(value);
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value !== 'object' || depth >= MAX_JSON_DEPTH || ancestors.has(value))
      return undefined;
    try {
      // 与 JSON 一样，Date 等对象的 toJSON 只在该位置调用一次（可返回自身）。
      if (applyToJSON && 'toJSON' in value) {
        const toJSON = value.toJSON;
        if (typeof toJSON === 'function') return visit(toJSON.call(value, key), key, depth, false);
      }
      ancestors.add(value);
      if (Array.isArray(value)) {
        const out: unknown[] = [];
        for (let i = 0; i < value.length; i++) {
          out.push(visit(value[i], String(i), depth + 1) ?? null);
        }
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const name of Object.keys(value)) {
        if (name === '__proto__') continue;
        const nested = visit(Reflect.get(value, name), name, depth + 1);
        if (nested !== undefined) out[name] = nested;
      }
      return out;
    } catch {
      // 第三方参数可能带会抛错的 getter 或 toJSON。
      return undefined;
    } finally {
      ancestors.delete(value);
    }
  }
  return visit(input, '', 0);
}

/** pi codemode details.calls → 时间线摘要；args 是预览，取常见路径类字段做 summary */
function projectCodemodeCalls(raw: unknown): ProjectedCodemodeCall[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const calls = raw.flatMap((entry): ProjectedCodemodeCall[] => {
    if (!isRecord(entry) || typeof entry.name !== 'string' || !entry.name) return [];
    const args = isRecord(entry.args) ? entry.args : undefined;
    const hint = args?.path ?? args?.command ?? args?.pattern ?? args?.query;
    return [
      {
        name: entry.name,
        ok: entry.status === 'ok',
        ...(entry.status !== 'ok' && typeof entry.error === 'string' ? { error: entry.error } : {}),
        ...(entry.status === 'cancelled' && typeof entry.error !== 'string'
          ? { error: 'cancelled' }
          : {}),
        ...(typeof hint === 'string' && hint ? { summary: hint.slice(0, 80) } : {}),
      },
    ];
  });
  return calls.length > 0 ? calls : undefined;
}
