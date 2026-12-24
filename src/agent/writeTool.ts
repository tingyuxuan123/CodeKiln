import { isUtf8 } from 'node:buffer';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AgentToolResult } from '@earendil-works/pi-agent-core';
import { createWriteToolDefinition, type WriteOperations } from '@earendil-works/pi-coding-agent';
import { APPLY_PATCH_LIMITS } from './applyPatch/limits';
import { createLocalApplyPatchIo } from './applyPatch/localIo';
import type { PatchIo } from './applyPatch/types';
import { toPosixRemotePath } from './ssh/posixPath';

const localWrite: WriteOperations = {
  async mkdir(dir) {
    await mkdir(dir, { recursive: true });
  },
  writeFile,
};

interface RemoteWrite {
  operations: WriteOperations;
  inspect: PatchIo['inspect'];
}

/** 只把完整文本附在原始结果上，不能用截断或替换解码的旧内容冒充快照。 */
export function withTurnDiff(
  result: AgentToolResult<unknown>,
  before: Buffer | undefined,
  after: string | undefined
): AgentToolResult<unknown> {
  if (
    !before ||
    after === undefined ||
    before.length > APPLY_PATCH_LIMITS.fileBytes ||
    Buffer.byteLength(after) > APPLY_PATCH_LIMITS.fileBytes ||
    !isUtf8(before) ||
    before.includes(0) ||
    after.includes('\0')
  )
    return result;
  const details = typeof result.details === 'object' ? result.details : undefined;
  const turnDiff = { oldText: before.toString('utf8'), newText: after.toWellFormed() };
  return { ...result, details: { ...details, turnDiff } };
}

async function readBefore(path: string, remote?: RemoteWrite, signal?: AbortSignal) {
  // 复用 apply_patch 对普通文件的有界读取；POSIX 本机反斜杠是文件名，不能按补丁分隔符改写。
  if (!remote && process.platform !== 'win32' && path.includes('\\')) return;
  const io = remote ?? createLocalApplyPatchIo(dirname(path));
  const target = remote ? toPosixRemotePath(path) : path;
  const entry = await io.inspect(target, APPLY_PATCH_LIMITS.fileBytes, signal, 5_000);
  if (entry.kind === 'missing') return Buffer.alloc(0);
  return entry.kind === 'file' ? entry.raw : undefined;
}

export function createSnapshotWriteTool(cwd: string, remote?: RemoteWrite) {
  const base = createWriteToolDefinition(cwd);
  const operations = remote?.operations ?? localWrite;
  return {
    ...base,
    async execute(...args: Parameters<typeof base.execute>) {
      const signal = args[2];
      let before: Buffer | undefined;
      let after: string | undefined;
      const tool = createWriteToolDefinition(cwd, {
        operations: {
          mkdir: (dir) => operations.mkdir(dir),
          async writeFile(path, content) {
            // 此时 SDK 已创建父目录并持有同路径的 mutation queue。快照失败不能否决原写入。
            before = await readBefore(path, remote, signal).catch(() => undefined);
            if (signal?.aborted) throw new Error('Operation aborted');
            await operations.writeFile(path, content);
            after = content;
          },
        },
      });
      const result = await tool.execute(...args);
      return withTurnDiff(result, before, after);
    },
  };
}
