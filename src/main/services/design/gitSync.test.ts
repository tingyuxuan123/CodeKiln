import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DesignGitSyncRequest, DesignGitSyncResult } from '@shared/types/design';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesignGitSyncService } from './gitSync';

const projects = new Map<string, string>();
vi.mock('./roots', async () => {
  const { realpath } = await import('node:fs/promises');
  const root = ({ projectId }: { projectId: string }) => realpath(projects.get(projectId) ?? '');
  return {
    resolveDesignRoot: async (ref: { projectId: string }) => ({ ref, path: await root(ref) }),
    designDirectory: async (ref: { projectId: string }, rel: string) =>
      realpath(path.join(await root(ref), rel)),
  };
});
let temp: string;
let service: DesignGitSyncService;
const designRel = 'designs/A 商城.vetd';
const home = 'frames/首页.tsx';
const detail = 'frames/detail.tsx';
const other = 'B.vetd/theme.css';
function git(id: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: projects.get(id),
    encoding: 'utf8',
    stdio: 'pipe',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull },
  }).trim();
}
const file = (id: string, rel: string) => path.join(projects.get(id) ?? '', rel);
async function put(id: string, rel: string, content: string | Buffer) {
  await mkdir(path.dirname(file(id, rel)), { recursive: true });
  await writeFile(file(id, rel), content);
}
const edit = (id: string, rel: string, content: string | Buffer) =>
  put(id, `${designRel}/${rel}`, content);
const read = (rel: string) => readFile(file('dev', `${designRel}/${rel}`), 'utf8');
const manifest = (x = 0, y = 0, zoom = 1) =>
  JSON.stringify({
    version: 1,
    type: 'vetta-design',
    canvas: { x: 0, y: 0, zoom },
    frames: [
      { id: '首页', file: home, title: '主页', x },
      { id: 'detail', file: detail, title: '详情', x: y },
    ],
  });
type WithoutRoot<T> = T extends unknown ? Omit<T, 'root'> : never;
function call(id: string, req: WithoutRoot<DesignGitSyncRequest>) {
  return service.request(7, { root: { kind: 'project', projectId: id }, ...req });
}
const publish = () => call('ui', { op: 'publish', designRel });
function success(result: DesignGitSyncResult) {
  if (!result.ok) throw new Error(result.error);
  return result;
}
async function preview() {
  const value = success(await call('dev', { op: 'previewPull', designRel })).preview;
  if (!value) throw new Error('Missing preview');
  return value;
}
const apply = (previewId: string, resolutions?: Record<string, 'remote' | 'local'>) =>
  call('dev', { op: 'applyPull', designRel, previewId, resolutions });
const commit = (id: string) => {
  git(id, 'add', '-A');
  git(id, 'commit', '-qm', 'edit');
};
beforeEach(async () => {
  temp = await mkdtemp(path.join(os.tmpdir(), 'design-git-'));
  vi.stubEnv('GIT_CONFIG_GLOBAL', os.devNull);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  projects.set('tmp', temp);
  git('tmp', 'init', '--bare', '-b', 'main', 'remote.git');
  for (const id of ['ui', 'dev']) {
    projects.set(id, path.join(temp, id));
    git('tmp', 'clone', 'remote.git', id);
    git(id, 'config', 'user.name', 'Tester');
    git(id, 'config', 'user.email', 'test@example.invalid');
    git(id, 'config', 'core.autocrlf', 'false');
    if (id === 'ui') {
      await edit(id, 'design.json', manifest());
      await edit(id, home, 'home\n');
      await edit(id, detail, 'detail');
      await put(id, other, 'base');
      commit(id);
      git(id, 'push', '-u', 'origin', 'main');
    }
  }
  service = new DesignGitSyncService();
}, 30000);
afterEach(async () => {
  service.dispose();
  vi.unstubAllEnvs();
  projects.clear();
  await rm(temp, { recursive: true, force: true });
});

describe('设计同步 · 临时远端与双端克隆', { timeout: 30000 }, () => {
  it('原样发布和同步交付图片与说明，不带入私有文件和程序', async () => {
    const files = new Map([
      ['交付/主流程预览.png', Buffer.from([137, 80, 78, 71, 0, 255])],
      ['交付/完整设计图/01-角色入口/01．新增-我的-双角色入口.png', Buffer.from([0, 255, 42])],
      ['交付/待产品确认.md', Buffer.from('# 待产品确认\n')],
    ]);
    for (const [rel, data] of files) await edit('ui', rel, data);
    await edit('ui', '交付/.history/预览.png', 'private');
    await edit('ui', '交付/完整设计图/程序.js', 'program');
    const status = success(await call('ui', { op: 'status', designRel })).status;
    expect(status?.localChanges.map((c) => c.rel).sort()).toEqual([...files.keys()].sort());
    success(await publish());
    const plan = await preview();
    expect(plan.mode).toBe('fast_forward');
    success(await apply(plan.previewId));
    for (const [rel, data] of files)
      expect(await readFile(file('dev', `${designRel}/${rel}`))).toEqual(data);
    await expect(read('交付/.history/预览.png')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(read('交付/完整设计图/程序.js')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(git('dev', 'status', '--porcelain')).toBe('');
  });
  it('只发布当前包，保留其他暂存和私有文件，拉取真实图片并推进分支', async () => {
    await put('ui', other, '未完成');
    git('ui', 'add', other);
    await edit('ui', home, '欢迎');
    await edit('ui', 'assets/hero.png', Buffer.from([0, 255, 23]));
    await edit('ui', '.moonvy.json', 'secret');
    await edit('ui', '.history/HEAD', 'secret');
    await edit('ui', 'assets/.notes.json', 'secret');
    expect(
      success(await call('ui', { op: 'status', designRel }))
        .status?.localChanges.map((c) => c.rel)
        .sort()
    ).toEqual(['assets/hero.png', home]);
    expect(await publish()).toMatchObject({ ok: true });
    expect(git('ui', 'diff', '--cached', '--name-only')).toEqual(other);
    expect(git('ui', 'log', '-1', '--format=%s')).toContain('主页');
    expect(git('ui', 'ls-tree', '-r', '--name-only', 'HEAD')).not.toMatch(/history|moonvy|notes/);
    expect(await call('dev', { op: 'status', designRel, fetch: true })).toMatchObject({
      ok: true,
      status: { state: 'behind', behindCount: 1, remoteHead: { author: 'Tester' } },
    });
    const plan = await preview();
    expect(plan.mode).toBe('fast_forward');
    expect(success(await apply(plan.previewId)).updated).toContainEqual(
      expect.objectContaining({ rel: home, label: '主页' })
    );
    expect(await read(home)).toBe('欢迎');
    expect(await readFile(file('dev', `${designRel}/assets/hero.png`))).toEqual(
      Buffer.from([0, 255, 23])
    );
    expect(git('dev', 'status', '--porcelain')).toBe('');
    expect(git('dev', 'rev-parse', 'HEAD')).toBe(git('ui', 'rev-parse', 'HEAD'));
    expect(await publish()).toMatchObject({ ok: false, error: 'nothing_to_publish' });
  });
  it('不同画板与不同坐标自动合并，保留未提交现场和本地视口', async () => {
    await edit('ui', home, 'UI');
    await edit('ui', 'design.json', manifest(10, 0, 2));
    success(await publish());
    await edit('dev', detail, 'dev');
    await edit('dev', 'design.json', manifest(0, 15));
    expect(await call('dev', { op: 'publish', designRel })).toEqual({ ok: false, error: 'behind' });
    const plan = await preview();
    expect(plan).toMatchObject({ mode: 'auto_merge', conflicts: [] });
    success(await apply(plan.previewId));
    expect(await read(home)).toBe('UI');
    expect(await read(detail)).toBe('dev');
    expect(JSON.parse(await read('design.json'))).toEqual(JSON.parse(manifest(10, 15)));
    expect(git('dev', 'diff', '--name-only')).toContain('detail.tsx');
    expect(git('dev', 'diff', '--cached', '--name-only')).toBe('');
  });
  it.each(['local', 'remote'] as const)(
    '同画板源码与坐标共同决议 %s，缺失、额外、过期决议均不改盘',
    async (choice) => {
      await edit('ui', home, 'UI');
      await edit('ui', 'design.json', manifest(5, 4));
      success(await publish());
      await edit('dev', home, 'dev');
      await edit('dev', 'design.json', manifest(7));
      const plan = await preview();
      expect(plan.conflicts.map((c) => c.rel)).toEqual([home]);
      expect(await apply(plan.previewId)).toMatchObject({ ok: false, error: 'conflict' });
      expect(await apply(plan.previewId, { [home]: choice, [detail]: 'remote' })).toMatchObject({
        ok: false,
      });
      expect(await read(home)).toBe('dev');
      await edit('dev', home, 'newer');
      expect(await apply(plan.previewId, { [home]: choice })).toEqual({
        ok: false,
        error: 'stale_preview',
      });
      expect(await read(home)).toBe('newer');
      success(await apply((await preview()).previewId, { [home]: choice }));
      expect(await read(home)).toBe(choice === 'remote' ? 'UI' : 'newer');
      expect(JSON.parse(await read('design.json'))).toEqual(
        JSON.parse(manifest(choice === 'remote' ? 5 : 7, 4))
      );
      expect(git('dev', 'ls-files', '-u')).toBe('');
    }
  );
  it('真实分叉通过双亲提交合并，失败不遗留合并状态', async () => {
    await edit('ui', home, 'UI');
    success(await publish());
    await edit('dev', home, 'dev');
    commit('dev');
    const plan = await preview();
    expect(plan.mode).toBe('conflict');
    const head = git('dev', 'rev-parse', 'HEAD');
    git('dev', 'config', 'user.name', '');
    expect(await apply(plan.previewId, { [home]: 'remote' })).toMatchObject({
      ok: false,
      error: 'identity_required',
    });
    expect(await read(home)).toBe('dev');
    expect(git('dev', 'status', '--porcelain')).toBe('');
    git('dev', 'config', 'user.name', 'Tester');
    success(await apply(plan.previewId, { [home]: 'remote' }));
    expect(git('dev', 'log', '-1', '--format=%P')).toBe(
      `${head} ${git('ui', 'rev-parse', 'HEAD')}`
    );
    expect(await read(home)).toBe('UI');
    expect(git('dev', 'status', '--porcelain')).toBe('');
    success(await call('dev', { op: 'publish', designRel }));
  });
  it('画廊只快进，保护本地同名文件和未授权文件', async () => {
    const rel = 'new-app.vetd/design.json';
    await put('ui', rel, manifest());
    commit('ui');
    git('ui', 'push');
    const pull = () => call('dev', { op: 'pullProject' });
    await put('dev', rel, 'mine');
    expect(await pull()).toMatchObject({ ok: false, error: 'project_conflict' });
    expect(await readFile(file('dev', rel), 'utf8')).toBe('mine');
    await rm(file('dev', rel));
    success(await pull());
    expect(await readFile(file('dev', rel), 'utf8')).toBe(manifest());
    await put('ui', 'new-app.vetd/.notes.json', 'secret');
    await put('ui', 'app.ts', 'code');
    commit('ui');
    git('ui', 'push');
    expect(await pull()).toMatchObject({ ok: false, error: 'unsafe_path' });
    await expect(readFile(file('dev', 'app.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('拒绝包内和远端的符号链接，保护外部文件', async () => {
    const link = file('ui', `${designRel}/assets`);
    await symlink(temp, link, 'junction');
    expect(await publish()).toEqual({ ok: false, error: 'unsafe_path' });
    await rm(link);
    const blob = git('ui', 'hash-object', '-w', other);
    git(
      'ui',
      'update-index',
      '--add',
      '--cacheinfo',
      '120000',
      blob,
      `${designRel}/assets/icon.png`
    );
    git('ui', 'commit', '-m', 'bad');
    git('ui', 'push');
    expect(await call('dev', { op: 'previewPull', designRel })).toMatchObject({
      ok: false,
      error: 'unsafe_path',
    });
  });
  it('重复请求按仓库串行，关闭取消请求，断网仍能读取本地修改', async () => {
    await edit('ui', home, 'UI');
    const results = await Promise.all([publish(), publish()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, error: 'nothing_to_publish' });
    expect(git('ui', 'rev-list', '--count', 'HEAD')).toBe('2');
    await edit('dev', home, 'local');
    git('dev', 'remote', 'set-url', 'origin', path.join(temp, 'missing-secret'));
    const status = await call('dev', { op: 'status', designRel, fetch: true });
    expect(status).toMatchObject({
      ok: true,
      status: { state: 'offline', reason: 'network_error', localChanges: [{ rel: home }] },
    });
    expect(JSON.stringify(status)).not.toContain('missing-secret');
    const pending = call('dev', { op: 'status', designRel, fetch: true });
    service.releaseOwner(7);
    expect(await pending).toEqual({ ok: false, error: 'cancelled' });
  });
  it('无仓库、脱离分支、无上游时入口不可用', async () => {
    expect(await call('tmp', { op: 'status' })).toMatchObject({
      ok: true,
      status: { state: 'unavailable', reason: 'not_repo' },
    });
    git('dev', 'checkout', '--detach');
    expect(await call('dev', { op: 'status', designRel })).toMatchObject({
      ok: true,
      status: { reason: 'detached_head' },
    });
    git('ui', 'remote', 'remove', 'origin');
    expect(await call('ui', { op: 'status', designRel })).toMatchObject({
      ok: true,
      status: { reason: 'no_remote' },
    });
  });
});

describe('画板源码和布局共用同步决议', { timeout: 30000 }, () => {
  it.each(['布局', '源码'] as const)(
    '本地删画板、远端只改%s，选择远端应完整恢复画板',
    async (part) => {
      if (part === '布局') await edit('ui', 'design.json', manifest(100));
      else await edit('ui', home, '新源码');
      success(await publish());
      await rm(file('dev', `${designRel}/${home}`));
      const doc = JSON.parse(manifest(0, 44));
      doc.frames.shift();
      await edit('dev', 'design.json', JSON.stringify(doc));
      const plan = await preview();
      expect(plan.conflicts.map((c) => c.rel)).toEqual([home]);
      const result = success(await apply(plan.previewId, { [home]: 'remote' }));
      expect(await read(home)).toBe(part === '布局' ? 'home\n' : '新源码');
      expect(JSON.parse(await read('design.json'))).toEqual(
        JSON.parse(manifest(part === '布局' ? 100 : 0, 44))
      );
      expect(result.updated).toContainEqual(expect.objectContaining({ rel: home, label: '主页' }));
    }
  );

  it('仅布局更新时列出实际变动的画板，保留本地的画板不算已更新', async () => {
    await edit('ui', 'design.json', manifest(15, 20));
    success(await publish());
    await edit('dev', 'design.json', manifest(10));
    const plan = await preview();
    const boards = (list: typeof plan.incoming) =>
      list.filter((item) => item.kind === 'frame').map((item) => item.label);
    expect(boards(plan.incoming)).toEqual(['主页', '详情']);
    expect(plan.conflicts.map((item) => item.rel)).toEqual([home]);
    const result = success(await apply(plan.previewId, { [home]: 'local' }));
    expect(boards(result.updated ?? [])).toEqual(['详情']);
    expect(JSON.parse(await read('design.json'))).toEqual(JSON.parse(manifest(10, 20)));
  });

  it('远端只移动画板，本地删除后选择保留本地，不能复活画板', async () => {
    await edit('ui', 'design.json', manifest(30));
    success(await publish());
    await rm(file('dev', `${designRel}/${home}`));
    const doc = JSON.parse(manifest());
    doc.frames.shift();
    await edit('dev', 'design.json', JSON.stringify(doc));
    const result = success(await apply((await preview()).previewId, { [home]: 'local' }));
    await expect(read(home)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.parse(await read('design.json'))).toEqual(doc);
    expect(result.updated?.some((c) => c.rel === home)).toBe(false);
  });
});

it('准备好发布时若切到同一提交的其他分支，拒绝移动新分支或推送', async () => {
  const { Git } = await import('./gitSyncRepo');
  const commit = Git.prototype.commit;
  const old = git('ui', 'rev-parse', 'HEAD');
  const spy = vi.spyOn(Git.prototype, 'commit').mockImplementationOnce(async function (
    this: InstanceType<typeof Git>,
    ...args
  ) {
    const result = await commit.call(this, ...args);
    git('ui', 'switch', '-c', 'elsewhere');
    return result;
  });
  try {
    await edit('ui', home, 'ui');
    expect(await publish()).toMatchObject({ ok: false, error: 'stale_preview' });
    expect(git('ui', 'rev-parse', 'HEAD')).toBe(old);
    expect(git('ui', 'rev-parse', 'origin/main')).toBe(old);
  } finally {
    spy.mockRestore();
  }
}, 30000);

it('拒绝发布仅存在于中间合并提交的私有文件', async () => {
  const head = git('ui', 'rev-parse', 'HEAD');
  const tree = git('ui', 'rev-parse', 'HEAD^{tree}');
  const side = git('ui', 'commit-tree', tree, '-m', 'side', '-p', head);
  const privateFile = `${designRel}/.notes.json`;
  await put('ui', privateFile, 'mine');
  git('ui', 'add', privateFile);
  const merge = git(
    'ui',
    'commit-tree',
    git('ui', 'write-tree'),
    '-m',
    'merge',
    '-p',
    head,
    '-p',
    side
  );
  const next = git('ui', 'commit-tree', tree, '-m', 'remove', '-p', merge, '-p', head);
  git('ui', 'rm', '--cached', privateFile);
  git('ui', 'update-ref', 'HEAD', next, head);
  expect(await publish()).toMatchObject({ ok: false, error: 'project_conflict' });
  expect(git('ui', 'rev-parse', 'origin/main')).toBe(head);
}, 30000);
