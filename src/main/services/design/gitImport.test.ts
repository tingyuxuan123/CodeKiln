import { execFileSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SourceAuthorityRegistry } from '../sourceAuthorityRegistry';
import { DesignProjectsService } from './projects';
import { DesignStorage } from './storage';

let root: string;
let workspace: string;
let source: string;
let config: string;
let registry: SourceAuthorityRegistry;
let service: DesignProjectsService;
const url = 'git@design.test:team/studio.git';
const manifest = JSON.stringify({ type: 'vetta-design', version: 1, frames: [] });
function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}
async function add(rel: string, data: string | Buffer) {
  const file = path.join(source, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, data);
  git(source, 'add', '-f', '--', rel);
}
function commit() {
  git(source, 'commit', '-qm', 'fixtures');
}
function run(target = url, owner = 7) {
  return service.request({ op: 'importGit', url: target }, owner);
}
const list = () => readdir(workspace).catch(() => []);
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'design-import-')));
  source = path.join(root, 'remote');
  workspace = path.join(root, 'Designs');
  config = path.join(root, 'gitconfig');
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  // A real clone and upload-pack over a disposable local SSH transport. No network or user credentials.
  git(root, 'init', '-b', 'main', source);
  git(source, 'config', 'user.name', 'tester');
  git(source, 'config', 'user.email', 'tester@example.invalid');
  git(root, 'config', '--file', config, 'ssh.variant', 'ssh');
  const transport = path.join(root, 'transport.cjs');
  await writeFile(
    transport,
    `
    const {spawnSync}=require('node:child_process');
    const args=process.argv.slice(2);
    if(!args.includes("git@design.test")) process.exit(1);
    const result=spawnSync("git",["upload-pack",${JSON.stringify(source)}],{stdio:"inherit"});
    process.exit(result.status ?? 1);
  `
  );
  const quote = (value: string) => `'${value.replaceAll('\\', '/').replaceAll("'", "'\\\\''")}'`;
  git(
    root,
    'config',
    '--file',
    config,
    'core.sshCommand',
    `${quote(process.execPath)} ${quote(transport)}`
  );
  registry = new SourceAuthorityRegistry({ registryFile: path.join(root, 'authority.json') });
  service = new DesignProjectsService(
    workspace,
    registry,
    new DesignStorage(path.join(root, 'storage'))
  );
}, 20000);
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});
it('导入时保留设计交付目录的原始路径、预览图和说明', async () => {
  const files = new Map([
    ['交付/主流程预览.png', Buffer.from([137, 80, 78, 71, 0, 255])],
    ['交付/完整设计图/01-角色入口/01．新增-我的-双角色入口.png', Buffer.from([0, 255, 42])],
    ['交付/待产品确认.md', Buffer.from('# 待产品确认\n')],
  ]);
  await add('a.vetd/design.json', manifest);
  for (const [rel, data] of files) await add(`a.vetd/${rel}`, data);
  commit();
  const result = await run();
  expect(result).toMatchObject({ ok: true, reused: false });
  if (!result.ok || !('project' in result)) throw Error('missing project');
  for (const [rel, data] of files)
    expect(await readFile(path.join(result.project.path, 'a.vetd', rel))).toEqual(data);
  expect(git(result.project.path, 'status', '--porcelain')).toBe('');
}, 30000);
it('导入根和 designs 下的多份设计，保留上游并按源复用，重试不覆盖未提交修改', async () => {
  await add('README.md', 'team');
  await add('.gitattributes', '*.tsx text eol=lf');
  await add('designs/商城.vetd/design.json', manifest);
  await add('首页.vetd/frames/home.tsx', 'export default function Home(){return null}');
  commit();
  const first = await run();
  expect(first).toMatchObject({
    ok: true,
    reused: false,
    project: { path: path.join(workspace, 'studio') },
  });
  if (!first.ok || !('project' in first)) throw Error('missing project');
  const { projectId, path: destination } = first.project;
  expect(registry.project(projectId)?.canonicalPath).toBe(destination);
  expect(git(destination, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/main');
  expect(git(destination, 'config', '--get', 'remote.origin.url')).toBe(url);
  expect(git(destination, 'status', '--porcelain')).toBe('');
  expect(await readFile(path.join(destination, 'designs/商城.vetd/design.json'), 'utf8')).toBe(
    manifest
  );
  const local = path.join(destination, '首页.vetd/frames/home.tsx');
  await writeFile(local, 'work in progress');
  await service.request({ op: 'setArchived', projectId, archived: true });
  expect(await run()).toMatchObject({ ok: true, reused: true, project: first.project });
  expect(await readFile(local, 'utf8')).toBe('work in progress');
  expect(await service.request({ op: 'list' })).toMatchObject({
    projects: [first.project],
    archivedProjects: [],
  });
  expect(await list()).toEqual(['studio']);
}, 30000);
it('同名目录和现有链接均原样保留，不同来源不能共用同名仓库', async () => {
  await mkdir(path.join(workspace, 'studio'), { recursive: true });
  await writeFile(path.join(workspace, 'studio', 'mine'), 'keep');
  await symlink(source, path.join(workspace, 'studio-1'), 'junction');
  await add('designs/a.vetd/design.json', manifest);
  commit();
  expect(await run()).toMatchObject({
    ok: true,
    project: { path: path.join(workspace, 'studio-2') },
  });
  expect(await run('git@design.test:other/studio.git')).toMatchObject({
    ok: true,
    project: { path: path.join(workspace, 'studio-3') },
  });
  expect(await readFile(path.join(workspace, 'studio', 'mine'), 'utf8')).toBe('keep');
  expect(await realpath(path.join(workspace, 'studio-1'))).toBe(source);
}, 30000);
it.each([
  ['README.md', 'no_designs'],
  ['nested/sub/a.vetd/design.json', 'no_designs'],
  ['a.vetd/.history/HEAD', 'unsafe_path'],
  ['a.vetd/.moonvy.json', 'unsafe_path'],
  ['a.vetd/.notes.json', 'unsafe_path'],
  ['a.vetd/assets/alias.png', 'unsafe_path'],
  ['a.vetd/交付/alias.png', 'unsafe_path'],
  ['a.vetd/交付/.history/预览.png', 'unsafe_path'],
  ['a.vetd/交付/完整设计图/程序.js', 'unsafe_path'],
  ['a.vetd/frames/bad.tsx', 'unsafe_path'],
])(
  '不合格项目清理本次创建的目录且不登记 %s',
  async (rel, error) => {
    if (error === 'unsafe_path') await add('a.vetd/design.json', manifest);
    if (rel.endsWith('alias.png')) {
      const blob = git(source, 'hash-object', '-w', 'a.vetd/design.json');
      git(source, 'update-index', '--add', '--cacheinfo', '120000', blob, rel);
    } else
      await add(
        rel,
        rel.endsWith('tsx') ? '<<<<<<< HEAD\nlocal\n=======\nremote\n>>>>>>> incoming' : manifest
      );
    commit();
    expect(await run()).toMatchObject({ ok: false, error });
    expect(await list()).toEqual([]);
    expect(registry.rendererProjection().projects).toEqual([]);
  },
  30000
);
it('不接受磁盘来源或明文凭据，失败信息不泄漏命令、地址和凭据', async () => {
  for (const target of [
    source,
    `file://${source}`,
    'https://user:secret@design.test/design.git',
    '-u',
  ]) {
    expect(await run(target)).toMatchObject({ ok: false, error: 'invalid_url' });
  }
  await writeFile(
    path.join(root, 'transport.cjs'),
    'console.error("Authentication failed for https://user:secret@design.test/team");process.exit(1)'
  );
  const result = await run();
  expect(result).toMatchObject({ ok: false, error: 'auth_failed' });
  expect(JSON.stringify(result)).not.toMatch(/secret|design.test|git@/);
  expect(await list()).toEqual([]);
}, 30000);
it('注册失败只清理本次仓库，返回可重试结果', async () => {
  await add('a.vetd/design.json', manifest);
  commit();
  vi.spyOn(registry, 'createProject').mockReturnValue({ accepted: false, error: 'private path' });
  expect(await run()).toMatchObject({ ok: false, error: 'registration_failed' });
  expect(await list()).toEqual([]);
  expect(registry.rendererProjection().projects).toEqual([]);
}, 30000);
it.each(['cancel', 'close'])(
  '慢速克隆不阻塞画廊读取，同窗口可终止，其他窗口不可终止 %s',
  async (action) => {
    const marker = path.join(root, 'started');
    await writeFile(
      path.join(root, 'transport.cjs'),
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'running');setTimeout(()=>process.exit(1),8000)`
    );
    const pending = run();
    await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toBe('running'), {
      timeout: 5000,
    });
    expect(await service.request({ op: 'list' })).toMatchObject({ ok: true, projects: [] });
    await service.request({ op: 'cancelGitImport' }, 9);
    expect(await run()).toMatchObject({ ok: false, error: 'busy' });
    if (action === 'close') service.releaseOwner(7);
    else await service.request({ op: 'cancelGitImport' }, 7);
    expect(await pending).toMatchObject({ ok: false, error: 'cancelled' });
    expect(await list()).toEqual([]);
    expect(registry.rendererProjection().projects).toEqual([]);
  },
  30000
);

it('已移走项目的路径仍保留原身份，不会被另一个同名仓库接管', async () => {
  const prev = await service.request({ op: 'create', name: 'studio' });
  if (!prev.ok || !('project' in prev)) throw Error('missing fixture');
  await rm(prev.project.path, { recursive: true });
  await add('a.vetd/design.json', manifest);
  commit();
  expect(await run()).toMatchObject({
    ok: true,
    reused: false,
    project: {
      path: path.join(workspace, 'studio-1'),
      projectId: expect.not.stringMatching(prev.project.projectId),
    },
  });
  expect(registry.project(prev.project.projectId)?.canonicalPath).toBe(prev.project.path);
}, 30000);

it('复用时确认当前分支指向的同步和发布远端，保留已另设推送目标的工作树', async () => {
  await add('a.vetd/design.json', manifest);
  commit();
  expect(await run()).toMatchObject({ ok: true, reused: false });
  const original = path.join(workspace, 'studio');
  git(original, 'remote', 'set-url', '--push', 'origin', 'git@design.test:other/studio.git');
  expect(await run()).toMatchObject({
    ok: true,
    reused: false,
    project: { path: path.join(workspace, 'studio-1') },
  });
  expect(git(original, 'remote', 'get-url', '--push', 'origin')).toBe(
    'git@design.test:other/studio.git'
  );
}, 30000);

it('源码包需要同目录的主题与真实画板才能在画廊打开', async () => {
  await add('a.vetd/frames/home.tsx', 'export default function Home(){return null}');
  await add('b.vetd/theme.css', 'main{}');
  commit();
  expect(await run()).toMatchObject({ ok: false, error: 'no_designs' });
  await add('a.vetd/theme.css', 'main{}');
  commit();
  expect(await run()).toMatchObject({ ok: true, reused: false });
}, 30000);
