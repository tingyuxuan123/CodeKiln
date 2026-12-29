import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { type FileVersion, writeVersion } from './backend';

export interface FileUpdate {
  readonly path: string;
  readonly version: FileVersion | null;
  /** 目标的预期内容，null 表示不应存在。仅修补内部克隆基准时省略。 */
  readonly expected?: string | null;
}

export function contentIdOf(content: Buffer | null): string | null {
  return content ? createHash('sha1').update(content).digest('hex') : null;
}

async function unlessAbsent<T>(operation: Promise<T>): Promise<T | undefined> {
  try {
    return await operation;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

/** 快照不包含忽略文件、链接等。先核对整批真实目标，任何一项受阻都不能开始改写。 */
export async function prepareWrites(root: string, updates: readonly FileUpdate[], force = false) {
  const deletes = new Set(updates.filter((file) => !file.version).map((file) => file.path));
  const writes = updates.filter((file) => file.version);
  const targets = new Set(writes.map((file) => file.path));
  // 仅移除“目录变回文件”所需的目录，且其子项必须全部属于本批删除。
  const directories = new Set<string>();
  for (const path of deletes) {
    let parent = '';
    let replacing = false;
    for (const name of path.split('/').slice(0, -1)) {
      parent = parent ? `${parent}/${name}` : name;
      replacing ||= targets.has(parent);
      if (replacing) directories.add(parent);
    }
  }

  async function matches({ path, expected }: FileUpdate): Promise<boolean> {
    let part = '';
    for (const name of path.split('/')) {
      part = part ? `${part}/${name}` : name;
      const target = join(root, part);
      const info = await unlessAbsent(lstat(target));
      if (!info) return force || expected == null;
      if (info.isDirectory()) {
        if (part !== path) continue;
        return directories.has(part) && expected == null;
      }
      // 逐级 lstat，不能经父级链接写穿；允许本批先删除文件 a 再创建 a/b。
      if (!info.isFile()) return false;
      if (part !== path) return deletes.has(part) && expected == null;
      if (force || expected === undefined) return true;
      return expected !== null && contentIdOf(await readFile(target)) === expected;
    }
    return false;
  }

  async function check(): Promise<string[]> {
    const blocked: string[] = [];
    for (const file of updates) {
      if (!(await matches(file))) blocked.push(file.path);
    }
    if (blocked.length) return blocked;
    for (const dir of directories) {
      const names = await unlessAbsent(readdir(join(root, dir)));
      if (
        names?.some((name) => !deletes.has(`${dir}/${name}`) && !directories.has(`${dir}/${name}`))
      ) {
        blocked.push(dir);
      }
    }
    return blocked;
  }

  const blocked = await check();
  return {
    blocked,
    async apply(): Promise<string[]> {
      if (blocked.length) return blocked;
      // 备份、写落地记录等期间用户仍可保存文件，动手前再整批重验一次。
      const changed = await check();
      if (changed.length) return changed;
      for (const path of deletes) await writeVersion(root, path, null);
      // 子目录先行。即使预检后有人新增文件，rmdir 也不会递归删除它。
      for (const dir of [...directories].reverse()) await unlessAbsent(rmdir(join(root, dir)));
      for (const file of writes) {
        await writeVersion(root, file.path, file.version, !force && file.expected === null);
      }
      return [];
    },
  };
}
