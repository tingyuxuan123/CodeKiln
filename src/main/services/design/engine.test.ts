import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Header, Pax } from 'tar';
import { afterEach, expect, it, vi } from 'vitest';
import { designResourcePaths } from './paths';

vi.mock('./appPaths', () => ({ getDesignPaths: vi.fn() }));

import { getDesignPaths } from './appPaths';
import { DesignEngineService, materializeEngine, spawnableNpm, validBuildOutput } from './engine';
import { designDirectory } from './roots';

vi.mock('./roots', () => ({ designDirectory: vi.fn(), resolveDesignRoot: vi.fn() }));

const temps: string[] = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});
it('未预装依赖时给出 prepare 提示，不隐式联网安装引擎', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'design-engine-'));
  temps.push(dir);
  const paths = designResourcePaths({
    packaged: false,
    appPath: dir,
    resourcesPath: dir,
    userDataPath: path.join(dir, 'data'),
  });
  await mkdir(paths.engineTemplate, { recursive: true });
  await writeFile(path.join(paths.engineTemplate, 'package-lock.json'), '{}');
  await expect(materializeEngine(paths)).rejects.toMatchObject({
    code: 'ENGINE_UNAVAILABLE',
    message: expect.stringContaining('pnpm design:prepare'),
  });
});
it('Windows 的 npm.cmd 改走 Node 执行 npm-cli.js，不再直接 spawn 批处理', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'design-npm-'));
  temps.push(dir);
  await mkdir(path.join(dir, 'node_modules/npm/bin'), { recursive: true });
  await writeFile(path.join(dir, 'node_modules/npm/bin/npm-cli.js'), '');
  const npmCmd = path.join(dir, 'npm.cmd');
  await writeFile(npmCmd, '@echo off\n');
  const args = ['install', 'recharts@2', '--no-audit', '--no-fund'];
  const launch = await spawnableNpm(npmCmd, args, 'win32', 'C:\\app\\electron.exe');
  expect(launch).toEqual({
    file: 'C:\\app\\electron.exe',
    args: [path.join(dir, 'node_modules/npm/bin/npm-cli.js'), ...args],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  });
});
it('找不到同目录 npm-cli.js 时给出可读错误，不回退到 shell', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'design-npm-'));
  temps.push(dir);
  const npmCmd = path.join(dir, 'npm.cmd');
  await writeFile(npmCmd, '@echo off\n');
  await expect(
    spawnableNpm(npmCmd, ['install'], 'win32', 'C:\\app\\electron.exe')
  ).rejects.toMatchObject({ code: 'NPM_UNAVAILABLE' });
});
it('macOS/Linux 仍直接执行 PATH 里的 npm', async () => {
  await expect(spawnableNpm('/usr/local/bin/npm', ['install', 'x'], 'darwin')).resolves.toEqual({
    file: '/usr/local/bin/npm',
    args: ['install', 'x'],
    env: {},
  });
});
it('并发物化复用且模板内容变化会升级目录，不改旧引擎', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'design-engine-'));
  temps.push(dir);
  const paths = designResourcePaths({
    packaged: false,
    appPath: dir,
    resourcesPath: dir,
    userDataPath: path.join(dir, 'data'),
  });
  await mkdir(path.join(paths.engineTemplate, 'node_modules/vite/bin'), { recursive: true });
  await writeFile(path.join(paths.engineTemplate, 'node_modules/vite/bin/vite.js'), 'vite');
  // Unprivileged Windows cannot create file symlinks (and npm there writes .cmd shims instead);
  // keep the rest of the materialization contract running on every platform.
  const linked = await symlink(
    'bin/vite.js',
    path.join(paths.engineTemplate, 'node_modules/vite/cli')
  ).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (process.platform === 'win32' && error.code === 'EPERM') return false;
      throw error;
    }
  );
  await writeFile(path.join(paths.engineTemplate, 'package-lock.json'), '{}');
  const [a, b] = await Promise.all([materializeEngine(paths), materializeEngine(paths)]);
  expect(a).toEqual(b);
  if (linked)
    expect(await readlink(path.join(a.root, 'node_modules/vite/cli'))).toBe('bin/vite.js');
  await writeFile(path.join(paths.engineTemplate, 'package-lock.json'), '{"version":2}');
  const c = await materializeEngine(paths);
  expect(c.root).not.toBe(a.root);
  expect(await readFile(path.join(a.root, 'package-lock.json'), 'utf8')).toBe('{}');
});

function tarFile(
  name: string,
  data: string,
  type: 'File' | 'SymbolicLink' | 'Link' | 'FIFO' = 'File'
) {
  const header = new Header({
    path: name,
    mode: 0o644,
    type,
    size: Buffer.byteLength(data),
    linkpath: type === 'Link' || type === 'SymbolicLink' ? '../other' : '',
  });
  const block = Buffer.alloc(512);
  const pax = header.encode(block) ? new Pax({ path: name }).encode() : Buffer.alloc(0);
  const body = Buffer.alloc(Math.ceil(Buffer.byteLength(data) / 512) * 512);
  body.write(data);
  return Buffer.concat([pax, block, body]);
}

const viteFile = 'node_modules/vite/bin/vite.js';
async function archivedFixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'design-归档 cache-'));
  temps.push(dir);
  const paths = designResourcePaths({
    packaged: true,
    appPath: dir,
    resourcesPath: dir,
    userDataPath: path.join(dir, 'data'),
  });
  await mkdir(paths.engineTemplate, { recursive: true });
  await mkdir(paths.engineBase, { recursive: true });
  await writeFile(path.join(paths.engineTemplate, 'package-lock.json'), '{}');
  await mkdir(path.join(paths.engineTemplate, 'src'));
  await writeFile(path.join(paths.engineTemplate, 'vite.config.mjs'), 'config');
  await writeFile(path.join(paths.engineTemplate, 'src/main.tsx'), 'source');
  await writeFile(path.join(paths.engineTemplate, 'index.html'), 'entry');
  const tar = path.join(paths.engineTemplate, 'node_modules.tar');
  async function replace(files: Buffer[], vite = 'vite') {
    const bytes = Buffer.concat([
      tarFile(viteFile, vite),
      tarFile('node_modules/vite/dist/node/cli.js', 'cli'),
      tarFile('node_modules/esbuild/lib/main.js', 'esbuild'),
      ...files,
      Buffer.alloc(1024),
    ]);
    await writeFile(tar, bytes);
    await writeFile(`${tar}.sha256`, `${createHash('sha256').update(bytes).digest('hex')}\n`);
  }
  await replace([]);
  return { paths, tar, replace };
}

it('离线展开归档，复用依赖但隔离模板版本；相同锁文件也能识别依赖变更', async () => {
  const { paths, replace } = await archivedFixture();
  const long = `node_modules/@vendor/package/${'长'.repeat(36)}.js`;
  await replace([tarFile(long, 'unicode')]);
  const [a, b] = await Promise.all([materializeEngine(paths), materializeEngine(paths)]);
  expect(a).toEqual(b);
  expect(a.version).toMatch(/^[a-f0-9]{20}$/);
  expect(await readFile(path.join(a.root, long), 'utf8')).toBe('unicode');
  expect(await readdir(a.root)).not.toContain('node_modules.tar');
  const dep = await realpath(path.join(a.root, 'node_modules'));
  await writeFile(path.join(dep, 'reuse-check'), 'keep');
  await writeFile(path.join(paths.engineTemplate, 'style.css'), '/* new template */');
  const c = await materializeEngine(paths);
  expect(c.root).not.toBe(a.root);
  expect(await realpath(path.join(c.root, 'node_modules'))).toBe(dep);
  expect(await readFile(path.join(c.root, 'node_modules/reuse-check'), 'utf8')).toBe('keep');
  await replace([], 'vite v2');
  const d = await materializeEngine(paths);
  expect(d.root).not.toBe(c.root);
  expect(await readFile(path.join(d.root, viteFile), 'utf8')).toBe('vite v2');
  expect(await readFile(path.join(a.root, viteFile), 'utf8')).toBe('vite');
});

it('损坏的缓存或中断留下的目录可恢复，重新使用时不重复解包', async () => {
  const { paths } = await archivedFixture();
  const a = await materializeEngine(paths);
  const modules = await realpath(path.join(a.root, 'node_modules'));
  await writeFile(path.join(a.root, viteFile), 'xxxx');
  expect(await materializeEngine(paths)).toEqual(a);
  expect(await readFile(path.join(a.root, viteFile), 'utf8')).toBe('vite');
  await rm(path.join(path.dirname(modules), '.ready'));
  await writeFile(path.join(modules, 'partial'), 'incomplete');
  await materializeEngine(paths);
  expect(await readdir(modules)).not.toContain('partial');
  await rm(path.join(a.root, 'node_modules'), { recursive: true });
  await materializeEngine(paths);
  expect(await readFile(path.join(a.root, viteFile), 'utf8')).toBe('vite');
});

it('只修复损坏的模板或依赖；配置丢失不重复展开，Vite 实现丢失会重新展开', async () => {
  const { paths } = await archivedFixture();
  const { root } = await materializeEngine(paths);
  const marker = path.join(root, 'node_modules/reuse-check');
  await writeFile(marker, 'keep');
  await rm(path.join(root, 'vite.config.mjs'));
  await materializeEngine(paths);
  expect(await readFile(path.join(root, 'vite.config.mjs'), 'utf8')).toBe('config');
  expect(await readFile(marker, 'utf8')).toBe('keep');
  await rm(path.join(root, 'node_modules/vite/dist/node/cli.js'));
  await materializeEngine(paths);
  expect(await readFile(path.join(root, 'node_modules/vite/dist/node/cli.js'), 'utf8')).toBe('cli');
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('拒绝篡改的 TAR，失败后可干净重试，不能让残缺依赖通过就绪检查', async () => {
  const { paths, tar, replace } = await archivedFixture();
  const bytes = await readFile(tar);
  bytes[512] ^= 1;
  await writeFile(tar, bytes);
  await expect(materializeEngine(paths)).rejects.toMatchObject({ code: 'ENGINE_UNAVAILABLE' });
  await replace([]);
  const a = await materializeEngine(paths);
  expect(await readFile(path.join(a.root, viteFile), 'utf8')).toBe('vite');
  expect(
    (await readdir(paths.engineBase, { recursive: true })).filter((x) => x.includes('.staging-'))
  ).toEqual([]);
});

it('依赖归档只接受 node_modules 下不冲突的普通文件，拒绝 Windows 别名和链接', async () => {
  const { paths, replace } = await archivedFixture();
  const valid = await materializeEngine(paths);
  expect(await readFile(path.join(valid.root, viteFile), 'utf8')).toBe('vite');
  await rm(paths.engineBase, { recursive: true });
  await mkdir(paths.engineBase);
  for (const bad of [
    [tarFile('node_modules/../outside', 'bad')],
    [tarFile('/outside', 'bad')],
    [tarFile('node_modules/C:/outside', 'bad')],
    [tarFile('node_modules/a\\b', 'bad')],
    [tarFile('node_modules/foo:ads', 'bad')],
    [tarFile('node_modules/CON.txt', 'bad')],
    [tarFile('node_modules/pkg. /index', 'bad')],
    [tarFile('node_modules/VITE/bin/vite.js', 'bad')],
    [tarFile('node_modules/alias', '', 'SymbolicLink')],
    [tarFile('node_modules/link', '', 'Link')],
    [tarFile('node_modules/pipe', '', 'FIFO')],
    [tarFile('node_modules/vite', 'conflict')],
    [tarFile('node_modules/file', 'conflict'), tarFile('node_modules/file/sub', 'bad')],
  ]) {
    await replace(bad);
    await expect(materializeEngine(paths)).rejects.toMatchObject({ code: 'ENGINE_UNAVAILABLE' });
  }
  const entries = await readdir(paths.engineBase, { recursive: true });
  expect(entries.some((name) => /outside|\.staging-|\.ready|vite\.js/.test(name))).toBe(false);
});
it('build 不能 emptyOutDir 擦掉设计包或普通项目路径', () => {
  expect(validBuildOutput('a.vetd', 'a.vetd/.vetd-build')).toBe(true);
  expect(validBuildOutput('a.vetd', 'a.vetd')).toBe(false);
  expect(validBuildOutput('a.vetd', 'a.vetd/frames')).toBe(false);
  expect(validBuildOutput('a.vetd', '../dist')).toBe(false);
});
it('并发 start 等同一就绪信号再复用，停一个 owner 不影响另一个', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'design-engine-live-'));
  temps.push(dir);
  const paths = designResourcePaths({
    packaged: false,
    appPath: dir,
    resourcesPath: dir,
    userDataPath: path.join(dir, 'data'),
  });
  await mkdir(path.join(paths.engineTemplate, 'node_modules/vite/bin'), { recursive: true });
  await writeFile(path.join(paths.engineTemplate, 'package-lock.json'), '{}');
  await writeFile(
    path.join(paths.engineTemplate, 'node_modules/vite/bin/vite.js'),
    `const http=require('http');const args=process.argv;const port=Number(args[args.indexOf('--port')+1]);setTimeout(()=>http.createServer((_,r)=>r.end('ready')).listen(port,'127.0.0.1'),250);`
  );
  const design = path.join(dir, 'a.vetd');
  await mkdir(design);
  vi.mocked(getDesignPaths).mockReturnValue(paths);
  vi.mocked(designDirectory).mockResolvedValue(design);
  const starting = Promise.withResolvers<void>();
  const service = new DesignEngineService((_owner, _channel, event) => {
    if (event && typeof event === 'object' && 'phase' in event && event.phase === 'starting')
      starting.resolve();
  });
  try {
    const first = service.request(1, {
      op: 'start',
      root: { kind: 'project', projectId: 'p' },
      designRel: 'a.vetd',
    });
    await starting.promise;
    let secondReady = false;
    const second = service
      .request(2, { op: 'start', root: { kind: 'project', projectId: 'p' }, designRel: 'a.vetd' })
      .then((value) => {
        secondReady = true;
        return value;
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(secondReady).toBe(false);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    if (!('engineId' in a)) throw new Error('No engine');
    await service.request(1, { op: 'stop', engineId: a.engineId });
    expect(service.registered(2, a.engineId)).not.toBeNull();
    await service.request(2, { op: 'stop', engineId: a.engineId });
    expect(service.registered(2, a.engineId)).toBeNull();
    expect(await service.request(2, { op: 'status', engineId: a.engineId })).toMatchObject({
      status: { running: false },
    });
  } finally {
    service.dispose();
  }
});
