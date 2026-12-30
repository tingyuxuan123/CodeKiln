import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileSearch, fuzzyScore, listFiles, searchFiles } from './fileSearch';

function execGit(args: string[], cwd: string): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

describe('fuzzyScore', () => {
  it('子序列按序命中才得分，乱序为 0', () => {
    expect(fuzzyScore('abc', 'a1b2c3')).toBeGreaterThan(0);
    expect(fuzzyScore('cba', 'a1b2c3')).toBe(0);
  });

  it('连续命中比离散命中分高', () => {
    expect(fuzzyScore('chat', 'ChatView.tsx')).toBeGreaterThan(fuzzyScore('chat', 'c-h-a-t.txt'));
  });

  it('空查询恒为 1', () => {
    expect(fuzzyScore('', 'anything')).toBe(1);
  });
});

describe('listFiles / searchFiles', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'enso-fsearch-'));
    fs.mkdirSync(path.join(tmp, 'src', 'components'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(tmp, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'components', 'ChatView.tsx'), '');
    fs.writeFileSync(path.join(tmp, 'src', 'index.ts'), '');
    fs.writeFileSync(path.join(tmp, 'node_modules', 'pkg', 'index.js'), '');
    fs.writeFileSync(path.join(tmp, '.git', 'HEAD'), '');
    fs.writeFileSync(path.join(tmp, 'README.md'), '');
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('忽略 node_modules 与 .git', async () => {
    const files = await listFiles(tmp);
    expect(files).toContain(path.join('src', 'index.ts'));
    expect(files.some((f) => f.includes('node_modules'))).toBe(false);
    expect(files.some((f) => f.includes('.git'))).toBe(false);
  });

  it('模糊搜索按文件名优先命中', async () => {
    const results = await searchFiles(tmp, 'chatview');
    expect(results[0]?.relativePath).toBe(path.join('src', 'components', 'ChatView.tsx'));
  });

  it('空查询返回浅层文件在前', async () => {
    const results = await searchFiles(tmp, '');
    const paths = results.map((hit) => hit.relativePath);
    expect(paths).toContain('README.md');
    expect(paths).toContain('src/');
  });

  it('目录不存在时不崩，返回空', async () => {
    expect(await searchFiles(path.join(tmp, 'nope'), 'x')).toEqual([]);
  });

  it('混搜目录候选，相对路径带尾 /', async () => {
    const byName = Object.fromEntries(
      (await searchFiles(tmp, 'src', 20)).map((hit) => [hit.relativePath, hit])
    );
    expect(byName['src/']).toEqual({ relativePath: 'src/', name: 'src' });
    expect(byName['src/components/']).toEqual({
      relativePath: 'src/components/',
      name: 'components',
    });
    expect(byName[path.join('src', 'index.ts')]?.name).toBe('index.ts');
  });

  it('目录名精确命中排在同名前缀文件前面', async () => {
    const results = await searchFiles(tmp, 'src', 20);
    expect(results[0]?.relativePath).toBe('src/');
  });
});

describe('文件引用搜索', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'enso-fsearch-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('不列出 .DS_Store', async () => {
    fs.writeFileSync(path.join(tmp, '.DS_Store'), '');
    fs.writeFileSync(path.join(tmp, 'README.md'), '');
    const files = await listFiles(tmp);
    expect(files.some((file) => file.includes('.DS_Store'))).toBe(false);
    expect((await searchFiles(tmp, '')).map((hit) => hit.name)).not.toContain('.DS_Store');
  });

  it('按完整文件名命中深层 Kotlin 源文件', async () => {
    const dir = path.join(
      tmp,
      'app',
      'src',
      'main',
      'java',
      'com',
      'example',
      'feature',
      'ui',
      'screen'
    );
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'Func.kt'), '');
    fs.writeFileSync(path.join(tmp, 'README.md'), '');
    const results = await searchFiles(tmp, 'Func.kt');
    expect(results[0]?.name).toBe('Func.kt');
  });

  it('git 仓库遵循 gitignore', async () => {
    fs.writeFileSync(path.join(tmp, '.gitignore'), 'build/\n*.class\n.DS_Store\n');
    const sourceDir = path.join(tmp, 'src', 'main', 'java', 'com', 'example');
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, 'Func.kt'), '');
    fs.mkdirSync(path.join(tmp, 'build', 'intermediates'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'build', 'intermediates', 'out.txt'), '');
    fs.writeFileSync(path.join(tmp, 'App.class'), '');
    fs.writeFileSync(path.join(tmp, '.DS_Store'), '');
    fs.writeFileSync(path.join(tmp, 'README.md'), '');
    execGit(['init'], tmp);
    const files = await listFiles(tmp);
    expect(files).toContain(path.join('src', 'main', 'java', 'com', 'example', 'Func.kt'));
    expect(files.some((file) => file === 'build' || file.startsWith(`build${path.sep}`))).toBe(
      false
    );
    expect(files).not.toContain('App.class');
    expect(files.some((file) => file.includes('.DS_Store'))).toBe(false);
    expect((await searchFiles(tmp, 'src')).map((hit) => hit.relativePath)).toContain('src/');
  });

  it('同根并发只加载一次，三秒内复用，过期先返回旧列表并单飞刷新', async () => {
    execGit(['init'], tmp);
    fs.writeFileSync(path.join(tmp, 'foo.ts'), '');
    let now = 0;
    const git = vi.fn(
      async (root: string, args: string[]) =>
        (await promisify(execFile)('git', args, { cwd: root })).stdout
    );
    const search = createFileSearch({ now: () => now, git });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => search.searchFiles(tmp, 'foo'))
    );
    for (const hits of results) expect(hits[0]).toEqual({ relativePath: 'foo.ts', name: 'foo.ts' });
    expect(git.mock.calls.map(([, args]) => args.slice(0, 2))).toEqual([
      ['--no-optional-locks', 'rev-parse'],
      ['--no-optional-locks', 'ls-files'],
    ]);
    fs.writeFileSync(path.join(tmp, 'bar.ts'), '');
    now = 2999;
    expect(await search.searchFiles(tmp, 'bar')).toEqual([]);
    expect(git).toHaveBeenCalledTimes(2);
    now = 3000;
    expect(await search.searchFiles(tmp, 'bar')).toEqual([]);
    expect(await search.searchFiles(tmp, 'bar')).toEqual([]);
    await vi.waitFor(async () =>
      expect((await search.searchFiles(tmp, 'bar'))[0]?.name).toBe('bar.ts')
    );
    expect(git).toHaveBeenCalledTimes(4);
  });

  it('九个根独立缓存，命中刷新 LRU 顺序，只淘汰最久未用的根', async () => {
    const search = createFileSearch({ now: () => 0 });
    const roots = Array.from({ length: 9 }, (_, i) => {
      const root = path.join(tmp, String(i));
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, `${i}.ts`), '');
      return root;
    });
    for (const [i, root] of roots.slice(0, 8).entries()) {
      expect(await search.listFiles(root)).toEqual([`${i}.ts`]);
      fs.writeFileSync(path.join(root, 'new.ts'), '');
    }
    expect(await search.listFiles(roots[0])).toEqual(['0.ts']);
    await search.listFiles(roots[8]);
    expect(await search.listFiles(roots[0])).toEqual(['0.ts']);
    expect(await search.listFiles(roots[1])).toContain('new.ts');
    expect(await search.listFiles(roots[2])).toContain('new.ts');
  });
});
