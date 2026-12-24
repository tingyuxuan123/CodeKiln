import path from 'node:path';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { type ConversationAuthority, parseChildConversationMetadata } from '@shared/types/agent';
import {
  PROJECTED_APPLY_PATCH_PATH_TEXT_LIMIT,
  PROJECTED_FILE_CHANGE_LIMIT,
  type TurnDiffRef,
  type TurnDiffRequest,
  type TurnDiffResult,
  type TurnDiffSnapshot,
} from '@shared/types/fileChanges';
import { readBoundedPiBranch } from './fileCitations';

const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_REFS = 1024;

interface TurnDiffDeps {
  sessionDir: string;
  conversation: (id: string) => ConversationAuthority | undefined;
  persistedConversation: (id: string) => Record<string, unknown> | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' && value.length <= limit && !!value.trim() && !value.includes('\0')
  );
}

export function parseTurnDiffRequest(raw: unknown): TurnDiffRequest | null {
  if (
    !record(raw) ||
    Object.keys(raw).some((key) => key !== 'conversationId' && key !== 'files') ||
    !validId(raw.conversationId, 256) ||
    !/^[\w-]+(?:::cw-[\w-]+)?$/.test(raw.conversationId) ||
    !Array.isArray(raw.files) ||
    !raw.files.length ||
    raw.files.length > PROJECTED_FILE_CHANGE_LIMIT
  )
    return null;
  const files: TurnDiffRef[][] = [];
  const seen = new Set<string>();
  for (const group of raw.files) {
    if (!Array.isArray(group) || !group.length || group.length + seen.size > MAX_REFS) return null;
    const refs: TurnDiffRef[] = [];
    for (const value of group) {
      if (
        !record(value) ||
        Object.keys(value).some((key) => key !== 'toolCallId' && key !== 'index')
      )
        return null;
      const { toolCallId, index } = value;
      if (
        !validId(toolCallId, 1024) ||
        typeof index !== 'number' ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= PROJECTED_FILE_CHANGE_LIMIT
      )
        return null;
      const key = `${index}:${toolCallId}`;
      if (seen.has(key)) return null;
      seen.add(key);
      refs.push({ toolCallId, index });
    }
    files.push(refs);
  }
  return { conversationId: raw.conversationId, files };
}

/** 根会话只认 Main 注册表；普通 child 还须有匹配的 typed 元数据，不能借用父日志。 */
function resolveSource(id: string, deps: TurnDiffDeps) {
  const isChild = id.includes('::cw-');
  const persisted = isChild ? deps.persistedConversation(id) : null;
  const child = parseChildConversationMetadata(persisted?.child);
  if (
    isChild &&
    (!child ||
      child.lockedProfileId ||
      child.agentTypeKey === 'agent:enso' ||
      (persisted?.id !== undefined && persisted.id !== id) ||
      persisted?.parentId !== child.parentId ||
      id !== `${child.parentId}::cw-${child.agentInstanceId}`)
  )
    return null;
  const rootId = child?.parentId ?? id;
  const root = deps.conversation(rootId);
  if (
    !root ||
    root.conversationId !== rootId ||
    root.kind !== 'root' ||
    root.superAssistant ||
    (root.lifecycle !== 'ready' && root.lifecycle !== 'ended') ||
    typeof root.sessionFile !== 'string'
  )
    return null;
  const file = child ? persisted?.sessionFile : root.sessionFile;
  if (typeof file !== 'string' || !file || path.basename(file).startsWith('enso-')) return null;
  return { file, parent: child ? root.sessionFile : undefined };
}

function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_TEXT_BYTES &&
    Buffer.byteLength(value) <= MAX_TEXT_BYTES &&
    !value.includes('\0')
  );
}

interface Call {
  name: string;
  args: unknown;
}

function landedChange(call: Call, raw: unknown, isError: unknown, index: number) {
  if (isError !== undefined && typeof isError !== 'boolean') return null;
  const details = record(raw) ? raw : {};
  let file: unknown;
  let snapshot: unknown;
  if (call.name === 'apply_patch') {
    if (
      details.kind !== 'apply_patch' ||
      !Array.isArray(details.fileChanges) ||
      (details.status !== 'partial' && (details.status !== 'success' || isError))
    )
      return null;
    const item: unknown = details.fileChanges[index];
    if (!record(item) || (item.type !== 'add' && item.type !== 'update' && item.type !== 'delete'))
      return null;
    file = item.path;
    if (
      details.applied !== undefined &&
      (!Array.isArray(details.applied) || details.applied[index] !== file)
    )
      return null;
    snapshot = item;
  } else {
    if (
      index !== 0 ||
      isError ||
      (call.name !== 'edit' && call.name !== 'write') ||
      !record(call.args)
    )
      return null;
    file = call.args.path;
    snapshot = details.turnDiff;
    // 旧 hashline 的 diff 是后全文。SDK replace 只有局部 diff，参数里的 oldText 也只是替换块。
    if (
      call.name === 'edit' &&
      snapshot === undefined &&
      !('edits' in call.args) &&
      !('oldText' in call.args)
    ) {
      if (file === undefined && typeof call.args.input === 'string') {
        file = /^\[(.+)#[0-9a-f]{4}\]\s*$/i.exec(
          call.args.input.trimStart().split('\n', 1)[0]
        )?.[1];
      }
      snapshot = { oldText: details.oldText, newText: details.diff };
    }
  }
  return validId(file, PROJECTED_APPLY_PATCH_PATH_TEXT_LIMIT) ? { file, snapshot } : null;
}

/** 分页可能只看到同一文件的一次操作；refs 用于验证归属和定位，不能当成完整操作列表。 */
function locate(files: TurnDiffRef[][], branch: SessionEntry[], fileKey: (file: string) => string) {
  const wanted = new Map<string, { group: number; index: number }[]>();
  files.forEach((refs, group) => {
    for (const { toolCallId, index } of refs) {
      const targets = wanted.get(toolCallId) ?? [];
      targets.push({ group, index });
      wanted.set(toolCallId, targets);
    }
  });
  const calls = new Map<string, Call>();
  const completed = new Set<string>();
  const anchors = new Map<number, { file: string; count: number }>();
  let turn = -1;
  let requestedTurn: number | undefined;
  for (const [position, entry] of branch.entries()) {
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'user') turn = position;
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type !== 'toolCall' || !wanted.has(block.id)) continue;
        requestedTurn ??= turn;
        if (turn < 0 || turn !== requestedTurn || calls.has(block.id)) return null;
        calls.set(block.id, { name: block.name, args: block.arguments });
      }
    }
    if (message.role !== 'toolResult') continue;
    const id = message.toolCallId;
    const targets = wanted.get(id);
    if (!targets) continue;
    const call = calls.get(id);
    if (!call || turn !== requestedTurn || completed.has(id) || call.name !== message.toolName)
      return null;
    completed.add(id);
    for (const { group, index } of targets) {
      const change = landedChange(call, message.details, message.isError, index);
      if (!change) continue;
      const file = fileKey(change.file);
      const previous = anchors.get(group);
      if (previous && previous.file !== file) continue;
      anchors.set(group, { file, count: (previous?.count ?? 0) + 1 });
    }
  }
  return {
    start: requestedTurn === undefined ? branch.length : requestedTurn + 1,
    paths: files.map((refs, group) => {
      const anchor = anchors.get(group);
      return anchor?.count === refs.length ? anchor.file : null;
    }),
  };
}

/** 只在已定位的 user 轮内按结果顺序取首旧尾新，不拼接别轮或查询工作区。 */
function collect(files: TurnDiffRef[][], branch: SessionEntry[], cwd: string): TurnDiffResult {
  const paths = /^[a-z]:[\\/]|^\\\\/i.test(cwd) ? path.win32 : path.posix;
  const fileKey = (file: string) => paths.resolve(cwd, file);
  const target = locate(files, branch, fileKey);
  if (!target) return { ok: false };
  const wanted = new Set(target.paths);
  const net = new Map<string, TurnDiffSnapshot | null>();
  const calls = new Map<string, Call>();
  for (let i = target.start; i < branch.length; i++) {
    const entry = branch[i];
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'user') break;
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type !== 'toolCall' || !['edit', 'write', 'apply_patch'].includes(block.name))
          continue;
        if (calls.has(block.id) || calls.size >= MAX_REFS) return { ok: false };
        calls.set(block.id, { name: block.name, args: block.arguments });
      }
    }
    if (message.role !== 'toolResult') continue;
    const call = calls.get(message.toolCallId);
    if (!call) continue;
    calls.delete(message.toolCallId);
    if (call.name !== message.toolName) return { ok: false };
    const details = message.details;
    const count =
      call.name === 'apply_patch' && record(details) && Array.isArray(details.fileChanges)
        ? details.fileChanges.length
        : 1;
    if (count > PROJECTED_FILE_CHANGE_LIMIT) return { ok: false };
    for (let index = 0; index < count; index++) {
      const change = landedChange(call, details, message.isError, index);
      if (!change) continue;
      const file = fileKey(change.file);
      if (!wanted.has(file)) continue;
      const previous = net.get(file);
      const { snapshot } = change;
      // 成功落盘却没有全文的旧工具不能忽略，否则会把可见的中间片段当成整轮。
      if (
        previous === null ||
        !record(snapshot) ||
        snapshot.truncated ||
        !validText(snapshot.oldText) ||
        !validText(snapshot.newText)
      ) {
        net.set(file, null);
        continue;
      }
      net.set(file, { oldText: previous?.oldText ?? snapshot.oldText, newText: snapshot.newText });
    }
  }
  let remaining = MAX_RESPONSE_BYTES;
  return {
    ok: true,
    files: target.paths.map((file) => {
      const snapshot = file && net.get(file);
      if (!snapshot) return null;
      const { oldText, newText } = snapshot;
      const bytes = Buffer.byteLength(oldText) + Buffer.byteLength(newText);
      if (bytes > remaining) return null;
      remaining -= bytes;
      return { oldText, newText };
    }),
  };
}

// 同一会话多张卡片同时补全文时共享在途读取；完成或失败后均不保留历史。
const inFlight = new Map<string, ReturnType<typeof readBoundedPiBranch>>();

export async function readTurnDiff(
  request: TurnDiffRequest,
  deps: TurnDiffDeps
): Promise<TurnDiffResult> {
  try {
    const source = resolveSource(request.conversationId, deps);
    if (!source) return { ok: false };
    const key = JSON.stringify([
      request.conversationId,
      deps.sessionDir,
      source.file,
      source.parent,
    ]);
    let reading = inFlight.get(key);
    if (!reading) {
      reading = readBoundedPiBranch(deps.sessionDir, source.file, {
        maxBytes: MAX_HISTORY_BYTES,
        parentFile: source.parent,
      }).finally(() => inFlight.delete(key));
      inFlight.set(key, reading);
    }
    const history = await reading;
    if (!history) return { ok: false };
    const current = resolveSource(request.conversationId, deps);
    if (current?.file !== source.file || current.parent !== source.parent) return { ok: false };
    return collect(request.files, history.branch, history.cwd);
  } catch {
    return { ok: false };
  }
}
