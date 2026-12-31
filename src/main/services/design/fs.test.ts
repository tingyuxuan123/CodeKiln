import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as files from './files';
import { designFsAtRoot } from './fs';
import * as security from './security';

const temps: string[] = [];
const root = { kind: 'project', projectId: 'fixture' } as const;
async function temp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'design-fs-'));
  temps.push(dir);
  return dir;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temps.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});

const edit = {
  root,
  op: 'replaceFrameSource',
  rel: 'a.vetd/frames/home.tsx',
  before: '图层\r\n',
  after: '新图层\r\n',
} as const;

async function frameFixture() {
  const dir = await temp();
  const file = path.join(dir, edit.rel);
  const frames = path.dirname(file);
  await mkdir(frames, { recursive: true });
  await writeFile(file, edit.before);
  return { dir, file, frames };
}

it('两个窗口不能取得同名新稿目录；包内子目录和项目内别名也不可用', async () => {
  const dir = await temp();
  const create = { op: 'reserveDesign', root, rel: 'designs/日历.vetd' } as const;
  const results = await Promise.all([designFsAtRoot(dir, create), designFsAtRoot(dir, create)]);
  expect(results).toEqual(
    expect.arrayContaining([
      { ok: true, created: true },
      { ok: true, created: false },
    ])
  );
  expect(await readdir(path.join(dir, 'designs'))).toEqual(['日历.vetd']);
  await expect(
    designFsAtRoot(dir, { ...create, rel: 'designs/日历.vetd/sub.vetd' })
  ).rejects.toThrow();
  await symlink(path.join(dir, 'designs', '日历.vetd'), path.join(dir, 'alias.vetd'), 'junction');
  await expect(designFsAtRoot(dir, { ...create, rel: 'alias.vetd' })).rejects.toThrow();
});

it('画板独占创建和条件删除在不同权威根之间串行，不误删另一窗口的更新', async () => {
  const { dir, file } = await frameFixture();
  const create = { op: 'createFrameSource', root, rel: edit.rel, after: 'new' } as const;
  const del = { op: 'deleteFrameSource', root, rel: edit.rel, before: edit.before } as const;
  expect(await designFsAtRoot(dir, create)).toEqual({ ok: true, replaced: false });
  const [write, remove] = await Promise.all([
    designFsAtRoot(dir, edit),
    designFsAtRoot(path.join(dir, 'a.vetd'), { ...del, rel: 'frames/home.tsx' }),
  ]);
  expect([write, remove].filter((r) => r.ok && 'replaced' in r && r.replaced)).toHaveLength(1);
  if (write.ok && 'replaced' in write && write.replaced) {
    expect(await readFile(file, 'utf8')).toBe(edit.after);
    expect(await designFsAtRoot(dir, { ...del, before: edit.after })).toEqual({
      ok: true,
      replaced: true,
    });
  }
  const results = await Promise.all([
    designFsAtRoot(dir, create),
    designFsAtRoot(dir, { ...create, after: 'other' }),
  ]);
  expect(results.filter((r) => r.ok && 'replaced' in r && r.replaced)).toHaveLength(1);
  expect(await designFsAtRoot(dir, del)).toEqual({ ok: true, replaced: false });
  expect(['new', 'other']).toContain(await readFile(file, 'utf8'));
});

it('并发主题修改只接受一个相同基线，普通项目根的 theme.css 不可替换', async () => {
  const { dir } = await frameFixture();
  const theme = { ...edit, op: 'replaceThemeCss', rel: 'a.vetd/theme.css' } as const;
  const file = path.join(dir, theme.rel);
  await writeFile(file, theme.before);
  const results = await Promise.all(
    ['a', 'b'].map((after) => designFsAtRoot(dir, { ...theme, after }))
  );
  const winners = results.map((r) => r.ok && 'replaced' in r && r.replaced);
  expect(winners.filter(Boolean)).toHaveLength(1);
  expect(await readFile(file, 'utf8')).toBe(winners[0] ? 'a' : 'b');
  await expect(designFsAtRoot(dir, { ...theme, rel: 'theme.css' })).rejects.toThrow();
});

it('同一文件在不同窗口和不同权威根中竞争同一基线，只有一次替换成功', async () => {
  const { dir, file, frames } = await frameFixture();
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      i % 2
        ? designFsAtRoot(dir, { ...edit, after: `edit-${i}` })
        : designFsAtRoot(path.join(dir, 'a.vetd'), {
            ...edit,
            root: { kind: 'session', sessionId: 'other-window' },
            rel: 'frames/home.tsx',
            after: `edit-${i}`,
          })
    )
  );
  const winners = results.map((r) => r.ok && 'replaced' in r && r.replaced);
  expect(winners.filter(Boolean)).toHaveLength(1);
  expect(await readFile(file, 'utf8')).toBe(`edit-${winners.indexOf(true)}`);
  expect(await readdir(frames)).toEqual(['home.tsx']);
});

it('临时文件写完才核对原文件，外部更新保留，冲突后清掉临时文件', async () => {
  const { dir, file, frames } = await frameFixture();
  vi.spyOn(files, 'readBounded').mockImplementationOnce(async (target) => {
    const staged = (await readdir(frames)).filter((name) => name !== 'home.tsx');
    expect(staged).toHaveLength(1);
    expect(await readFile(path.join(frames, staged[0]), 'utf8')).toBe(edit.after);
    await writeFile(file, '外部修改');
    return readFile(target);
  });
  expect(await designFsAtRoot(dir, edit)).toEqual({ ok: true, replaced: false });
  expect(await readFile(file, 'utf8')).toBe('外部修改');
  expect(await readdir(frames)).toEqual(['home.tsx']);
});

it('同路径普通写等待条件写，轮到它时必须重新校验路径，失败不会堵住队列', async () => {
  const { dir, file, frames } = await frameFixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(files, 'readBounded').mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    throw new Error('I/O failure');
  });
  const first = designFsAtRoot(dir, edit);
  await entered.promise;
  const checked = Promise.withResolvers<void>();
  const validate = security.checkedPath;
  const check = vi.spyOn(security, 'checkedPath');
  check.mockImplementationOnce(async (...args) => {
    const path = await validate(...args);
    checked.resolve();
    return path;
  });
  const second = designFsAtRoot(dir, {
    root,
    op: 'writeFile',
    rel: edit.rel,
    encoding: 'utf8',
    content: '过期',
  });
  await checked.promise;
  check.mockRejectedValueOnce(new Error('Path changed'));
  release.resolve();
  await expect(first).rejects.toThrow('I/O failure');
  await expect(second).rejects.toThrow('Path changed');
  expect(await readFile(file, 'utf8')).toBe(edit.before);
  expect(await readdir(frames)).toEqual(['home.tsx']);
  expect(await designFsAtRoot(dir, edit)).toEqual({ ok: true, replaced: true });
});

it('旧基线、已删除和二进制文件都不被覆盖', async () => {
  const { dir, file } = await frameFixture();
  const write = {
    root,
    op: 'writeFile',
    rel: edit.rel,
    encoding: 'utf8',
    content: '普通写',
  } as const;
  await Promise.all([designFsAtRoot(dir, edit), designFsAtRoot(dir, write)]);
  expect(await readFile(file, 'utf8')).toBe(write.content);
  expect(await designFsAtRoot(dir, edit)).toEqual({ ok: true, replaced: false });
  await writeFile(file, Buffer.from([255]));
  expect(await designFsAtRoot(dir, { ...edit, before: '�' })).toEqual({
    ok: true,
    replaced: false,
  });
  expect(await readFile(file)).toEqual(Buffer.from([255]));
  await rm(file);
  expect(await designFsAtRoot(dir, edit)).toEqual({ ok: true, replaced: false });
  expect(await readdir(path.dirname(file))).toEqual([]);
});

it('条件写不能经包内别名跳转到另一设计，也不能写非画框文件', async () => {
  const { dir, frames, file } = await frameFixture();
  await mkdir(path.join(dir, 'alias.vetd'));
  await symlink(frames, path.join(dir, 'alias.vetd', 'frames'), 'junction');
  for (const rel of ['alias.vetd/frames/home.tsx', 'a.vetd/theme.css', 'frames/home.tsx']) {
    await expect(designFsAtRoot(dir, { ...edit, rel })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
  }
  expect(await readFile(file, 'utf8')).toBe(edit.before);
});

it('并发新建同一风格只能成功一次，普通编辑仍可覆盖', async () => {
  const dir = await temp();
  const rel = 'design-resources/sample/theme.css';
  const create = { root, op: 'writeFile', rel, encoding: 'utf8', createOnly: true } as const;
  const bodies = ['A', 'B'];
  const results = await Promise.allSettled(
    bodies.map((content) => designFsAtRoot(dir, { ...create, content }))
  );
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const content = bodies[results.findIndex((result) => result.status === 'fulfilled')];
  expect(await designFsAtRoot(dir, { root, op: 'readFile', rel })).toMatchObject({ content });
  await designFsAtRoot(dir, { root, op: 'writeFile', rel, encoding: 'utf8', content: 'edited' });
  expect(await designFsAtRoot(dir, { root, op: 'readFile', rel })).toMatchObject({
    content: 'edited',
  });
});
it('只新建素材不能经软链接写入另一个设计包', async () => {
  const dir = await temp();
  await mkdir(path.join(dir, 'a.vetd'));
  const other = path.join(dir, 'b.vetd', 'assets');
  await mkdir(other, { recursive: true });
  await symlink(other, path.join(dir, 'a.vetd', 'assets'), 'junction');
  const request = {
    root,
    op: 'writeFile',
    rel: 'a.vetd/assets/new.png',
    content: 'QQ==',
    encoding: 'base64',
    createOnly: true,
  } as const;
  await expect(designFsAtRoot(dir, request)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(
    await designFsAtRoot(dir, { root, op: 'stat', rel: 'b.vetd/assets/new.png' })
  ).toMatchObject({ stat: null });
});
it('UTF-8 保持文本，坏 UTF-8 保持二进制，stat 不存在返回 null', async () => {
  const dir = await temp();
  await writeFile(path.join(dir, 'a'), '你好');
  await writeFile(path.join(dir, 'b'), Buffer.from([255, 254]));
  expect(await designFsAtRoot(dir, { root, op: 'readFile', rel: 'a' })).toMatchObject({
    content: '你好',
    encoding: 'utf8',
  });
  expect(await designFsAtRoot(dir, { root, op: 'readFile', rel: 'b' })).toMatchObject({
    content: '//4=',
    encoding: 'base64',
  });
  expect(await designFsAtRoot(dir, { root, op: 'stat', rel: 'missing' })).toEqual({
    ok: true,
    stat: null,
  });
});
it('遍历跳过隐藏项/默认目录/自定义目录/符号链接并精确匹配文件名', async () => {
  const dir = await temp();
  for (const sub of ['.hidden', 'node_modules', 'dist', 'ignored', 'src']) {
    await mkdir(path.join(dir, sub));
    await writeFile(path.join(dir, sub, 'design.json'), '{}');
  }
  await writeFile(path.join(dir, 'src', 'design.json.bak'), '{}');
  // 'junction' is the unprivileged Windows directory link; POSIX ignores the type.
  await symlink(path.join(dir, 'src'), path.join(dir, 'link'), 'junction');
  expect(
    await designFsAtRoot(dir, {
      root,
      op: 'listFilesRecursive',
      rel: '',
      names: ['design.json'],
      ignoredDirectories: ['ignored'],
    })
  ).toEqual({ ok: true, files: [{ name: 'design.json', rel: 'src/design.json' }] });
});
it('拒绝超大读取，不给普通项目文件写权限', async () => {
  const dir = await temp();
  const file = path.join(dir, 'big');
  await writeFile(file, '');
  await truncate(file, 32 * 1024 * 1024 + 1);
  await expect(
    designFsAtRoot(dir, { root, op: 'readBinaryFile', rel: 'big' })
  ).rejects.toMatchObject({ code: 'TOO_LARGE' });
  await expect(
    designFsAtRoot(dir, {
      root,
      op: 'writeFile',
      rel: 'package.json',
      content: '{}',
      encoding: 'utf8',
    })
  ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(
    await designFsAtRoot(dir, {
      root,
      op: 'writeFile',
      rel: 'a.vetd/frames/a.tsx',
      content: 'export default 1',
      encoding: 'utf8',
    })
  ).toEqual({ ok: true });
});
