import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PatchIo } from './applyPatch/types';
import { createSnapshotWriteTool } from './writeTool';

describe('write 文件快照', () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'enso-write-'));
  });
  afterEach(() => rm(cwd, { recursive: true, force: true }));

  it('创建父目录和新文件，并发覆盖同一路径时每次从原 SDK 队列中取得紧邻的旧内容', async () => {
    const path = 'dir/f.ts';
    const tool = createSnapshotWriteTool(cwd);
    const write = (content: string) =>
      tool.execute(content, { path, content }, undefined, undefined, {} as never);
    const [created, overwritten, emptied] = await Promise.all([
      write('first\r\n'),
      write('second\n'),
      write(''),
    ]);
    expect(created.details).toEqual({ turnDiff: { oldText: '', newText: 'first\r\n' } });
    expect(overwritten.details).toEqual({
      turnDiff: { oldText: 'first\r\n', newText: 'second\n' },
    });
    expect(emptied.details).toEqual({ turnDiff: { oldText: 'second\n', newText: '' } });
    expect(await readFile(join(cwd, path), 'utf8')).toBe('');
  });

  it('超限、二进制或无效 UTF-8 的旧内容不猜成新增，也不阻断覆盖', async () => {
    const path = join(cwd, 'f.ts');
    const tool = createSnapshotWriteTool(cwd);
    for (const old of [
      Buffer.alloc(4 * 1024 * 1024 + 1, 65),
      Buffer.from('a\0b'),
      Buffer.from([255]),
    ]) {
      await writeFile(path, old);
      const result = await tool.execute(
        'id',
        { path, content: 'ok' },
        undefined,
        undefined,
        {} as never
      );
      expect(result.details).toBeUndefined();
      expect(await readFile(path, 'utf8')).toBe('ok');
    }
  });

  it('SSH 只采集远端已确认的旧内容，读取失败或特殊文件不回退到本机同名文件', async () => {
    const path = join(cwd, 'f.ts');
    await writeFile(path, 'local');
    const written: string[] = [];
    const tool = (inspect: PatchIo['inspect']) =>
      createSnapshotWriteTool(cwd, {
        operations: {
          mkdir: async () => {},
          writeFile: async (_, text) => {
            written.push(text);
          },
        },
        inspect,
      });
    const write = (inspect: PatchIo['inspect'], content: string) =>
      tool(inspect).execute('id', { path, content }, undefined, undefined, {} as never);
    const first = await write(
      async (canonicalPath) => ({
        canonicalPath,
        kind: 'file',
        raw: Buffer.from('remote'),
      }),
      'updated'
    );
    expect(first.details).toEqual({ turnDiff: { oldText: 'remote', newText: 'updated' } });
    const unreadable = await write(async () => {
      throw new Error('unreadable');
    }, 'second');
    const special = await write(
      async (canonicalPath) => ({ canonicalPath, kind: 'other' }),
      'third'
    );
    expect(unreadable.details).toBeUndefined();
    expect(special.details).toBeUndefined();
    expect(written).toEqual(['updated', 'second', 'third']);
    expect(await readFile(path, 'utf8')).toBe('local');
  });

  it('补读旧内容期间取消，不再开始写入', async () => {
    const controller = new AbortController();
    const written: string[] = [];
    const tool = createSnapshotWriteTool(cwd, {
      operations: {
        mkdir: async () => {},
        writeFile: async (_, text) => {
          written.push(text);
        },
      },
      async inspect() {
        controller.abort();
        throw new Error('aborted');
      },
    });
    await expect(
      tool.execute(
        'cancel',
        { path: 'f', content: 'new' },
        controller.signal,
        undefined,
        {} as never
      )
    ).rejects.toThrow();
    expect(written).toEqual([]);
  });
});
