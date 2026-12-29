import { chmod, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SyncConflict, WorkingCopyKind } from './types';

export interface FileVersion {
  readonly content: Buffer;
  readonly executable: boolean;
}

export interface CopyState {
  readonly version: 1;
  readonly id: string;
  readonly kind: WorkingCopyKind;
  readonly coordinatorDir: string;
  readonly path: string;
  readonly cwd: string;
  readonly status: 'open' | 'discarded';
  readonly base: string;
  /** 无法嵌入冲突标记的文件，基准推进后仍须工蜂明确修改副本。 */
  readonly unresolved?: readonly Extract<SyncConflict, { kind: 'whole-file' }>[];
  readonly ownerId?: string;
  readonly discarded?: { readonly commit: string; readonly head: string };
}

export interface CopyChanges {
  readonly files: string[];
  /** 不可由普通文件读写表达的改动：相对路径 → 冻结版本标识。计入成果，但不能应用。 */
  readonly unsupported: ReadonlyMap<string, string>;
}

export interface CopyBackend {
  freezeCoordinator(): Promise<string>;
  freezeCopy(): Promise<string>;
  changed(from: string, to: string): Promise<CopyChanges>;
  read(frozen: string, relPath: string): Promise<FileVersion | null>;
  adoptBase(frozen: string): Promise<string>;
  release(frozen: string): Promise<void>;
  patchBase(
    files: ReadonlyArray<{ readonly path: string; readonly version: FileVersion | null }>
  ): Promise<string>;
  discard(): Promise<CopyState>;
  restore(): Promise<CopyState>;
  remove(): Promise<void>;
}

export async function writeVersion(
  root: string,
  relPath: string,
  version: FileVersion | null,
  exclusive = false
): Promise<void> {
  const target = join(root, relPath);
  if (version === null) {
    await rm(target, { force: true });
    return;
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, version.content, { flag: exclusive ? 'wx' : 'w' });
  const mode = (await stat(target)).mode & 0o777;
  const next = version.executable ? mode | 0o111 : mode & ~0o111;
  if (next !== mode) await chmod(target, next);
}

export function sameVersion(a: FileVersion | null, b: FileVersion | null): boolean {
  if (a === null || b === null) return a === b;
  return a.executable === b.executable && a.content.equals(b.content);
}

/** Git 同款二进制判定：前 8000 字节含 NUL。 */
export function looksBinary(content: Buffer): boolean {
  return content.subarray(0, 8000).includes(0);
}
