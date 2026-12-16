import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IPC_CHANNELS } from '@shared/types';
import type { ProjectAuthority } from '@shared/types/agent';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerAssetHandlers } from './assets';

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  project: vi.fn<(id: string) => ProjectAuthority | undefined>(),
  settings: vi.fn<() => Record<string, unknown> | undefined>(),
  plugins: vi.fn<() => string[]>(),
  importable: vi.fn(),
  root: '',
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => mocks.root, getPath: () => mocks.root },
  ipcMain: { handle: mocks.handle },
}));
vi.mock('./agent', () => ({ getSourceAuthorityRegistry: () => ({ project: mocks.project }) }));
vi.mock('./settings', () => ({ readSettings: vi.fn() }));
vi.mock('../services/assetScan', () => ({ readImportableSkills: mocks.importable }));
vi.mock('../services/agentHost', () => ({
  agentDataDir: () => path.join(mocks.root, 'agent'),
  readSettingsState: mocks.settings,
  menuPluginSkillPaths: mocks.plugins,
}));

let projectRoot: string;
const projectId = 'new-project';
const design = { name: 'vetta-ui-design', description: 'Design canvas' };
const bundledDesign = { ...design, bundled: true };

beforeEach(() => {
  mocks.root = mkdtempSync(path.join(tmpdir(), 'enso-skill-preview-'));
  projectRoot = path.join(mocks.root, 'project');
  const home = path.join(mocks.root, 'home');
  const skill = path.join(mocks.root, 'resources/design/skills', design.name);
  for (const dir of [projectRoot, home, skill]) mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(skill, 'SKILL.md'),
    `---\nname: ${design.name}\ndescription: ${design.description}\n---\n`
  );
  vi.stubEnv('HOME', home);
  mocks.handle.mockClear();
  mocks.settings.mockReset();
  mocks.plugins.mockReturnValue([]);
  mocks.importable.mockReturnValue([]);
  mocks.project.mockImplementation((id) =>
    id === projectId
      ? { projectId, canonicalPath: projectRoot, kind: 'local', state: 'active', version: 1 }
      : undefined
  );
  registerAssetHandlers();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(mocks.root, { recursive: true, force: true });
});

async function preview(id: unknown = projectId): Promise<unknown> {
  const handler = mocks.handle.mock.calls.find(
    ([channel]) => channel === IPC_CHANNELS.ASSETS_LIST_PROJECT_SKILLS
  )?.[1];
  return handler({}, id);
}

async function catalog(id: unknown = projectId) {
  const handler = mocks.handle.mock.calls.find(
    ([channel]) => channel === IPC_CHANNELS.ASSETS_LIST_SKILL_CATALOG
  )?.[1];
  expect(handler).toBeTypeOf('function');
  return handler({}, id);
}

function skill(root: string, name: string, description: string) {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n`
  );
  return dir;
}

it('清单包含项目和全局同名来源；停用按项目隔离，斜杠菜单回退到未关闭的来源', async () => {
  skill(path.join(projectRoot, '.agents/skills'), 'review', 'local');
  skill(path.join(mocks.root, 'home/.agents/skills'), 'review', 'shared');
  const first = await catalog();
  expect(first.ok).toBe(true);
  expect(first.skills).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'review', scope: 'project', description: 'local' }),
      expect.objectContaining({ name: 'review', scope: 'global', description: 'shared' }),
      expect.objectContaining({ ...design, scope: 'global' }),
    ])
  );
  const local = first.skills.find((s: { scope: string }) => s.scope === 'project');
  const global = first.skills.find((s: { description: string }) => s.description === 'shared');
  expect(local.id).not.toBe(global.id);
  expect(local.id).not.toContain(projectRoot);
  mocks.settings.mockReturnValue({ disabledSkillKeys: [local.id] });
  expect((await catalog()).skills).toEqual(first.skills);
  expect(await preview()).toContainEqual({ name: 'review', description: 'shared' });
  mocks.project.mockImplementation((id) => ({
    projectId: id,
    canonicalPath: projectRoot,
    kind: 'local',
    state: 'active',
    version: 1,
  }));
  expect(await preview('other')).toContainEqual({ name: 'review', description: 'local' });
  mocks.settings.mockReturnValue({ disabledSkillKeys: [local.id, global.id] });
  expect(await preview()).toEqual([bundledDesign]);
  expect(await preview('other')).toContainEqual({ name: 'review', description: 'local' });
  expect(
    (await catalog(null)).skills.map((s: { description: string }) => s.description).sort()
  ).toEqual(['Design canvas', 'shared']);
});

it('同一目录下的同名回退项也能看到并关闭，不让未展示的技能接替', async () => {
  const root = path.join(projectRoot, '.cursor/skills');
  skill(root, 'review', 'first');
  const other = skill(root, 'second', 'second');
  writeFileSync(path.join(other, 'SKILL.md'), '---\nname: review\ndescription: second\n---\n');
  const state = { loadHarnessAssets: true, designEnabled: false };
  mocks.settings.mockReturnValue(state);
  const { skills } = await catalog();
  expect(skills.map((item: { description: string }) => item.description).sort()).toEqual([
    'first',
    'second',
  ]);
  mocks.settings.mockReturnValue({
    ...state,
    disabledSkillKeys: skills.map((item: { id: string }) => item.id),
  });
  expect(await preview()).toEqual([]);
});

it('相同名字但不同文件的外部技能不被全局自动发现项遮掉', async () => {
  skill(path.join(mocks.root, 'home/.agents/skills'), 'review', 'shared');
  const dir = skill(path.join(mocks.root, 'external'), 'review', 'external');
  mocks.importable.mockReturnValue([
    { name: 'review', description: 'external', path: dir, groupName: 'Codex' },
  ]);
  expect((await catalog()).skills).toContainEqual(
    expect.objectContaining({ name: 'review', importPath: dir })
  );
});

it('登记过的同一文件不重复展示，禁用后自动发现不能把它加回来', async () => {
  const dir = skill(path.join(mocks.root, 'home/.agents/skills'), 'check', 'shared');
  mocks.settings.mockReturnValue({
    skills: [{ id: 'registered', name: 'check', path: dir, enabled: false }],
  });
  expect((await catalog()).skills).toHaveLength(1);
  expect(await preview()).toEqual([bundledDesign]);
});

it('插件、内置与独立的项目工具目录开关均参与清单和菜单过滤', async () => {
  mocks.plugins.mockReturnValue([skill(path.join(mocks.root, 'plugin'), 'lint', 'plugin')]);
  skill(path.join(projectRoot, '.cursor/skills'), 'cursor-rule', 'harness');
  const state = { loadLocalSkills: false, loadHarnessAssets: true };
  mocks.settings.mockReturnValue(state);
  const { skills } = await catalog();
  expect(skills.map((s: { name: string }) => s.name).sort()).toEqual([
    'cursor-rule',
    'lint',
    design.name,
  ]);
  expect(await preview()).toHaveLength(3);
  mocks.settings.mockReturnValue({
    ...state,
    disabledSkillKeys: skills.map((s: { id: string }) => s.id),
  });
  expect(await preview()).toEqual([]);
  expect((await catalog()).skills).toHaveLength(3);
});

it('可导入项不自动出现在聊天菜单，去掉与自动发现和已登记项的重叠', async () => {
  const dir = skill(path.join(mocks.root, 'external'), 'inspect', 'other');
  const other = skill(path.join(mocks.root, 'home/.agents/skills'), 'current', 'shared');
  const item = { path: dir, name: 'inspect', description: 'other', groupName: 'Codex' };
  mocks.importable.mockReturnValue([item, { ...item, path: other, name: 'current' }]);
  expect((await catalog()).skills.filter((s: { importPath?: string }) => s.importPath)).toEqual([
    expect.objectContaining({ name: 'inspect', scope: 'global', source: 'Codex', importPath: dir }),
  ]);
  expect(await preview()).not.toContainEqual(expect.objectContaining({ name: 'inspect' }));
  mocks.settings.mockReturnValue({
    skills: [{ id: 'import', name: 'inspect', path: dir, enabled: true }],
  });
  expect((await catalog()).skills).not.toContainEqual(expect.objectContaining({ name: 'inspect' }));
  expect(await preview()).toContainEqual({ name: 'inspect', description: 'other' });
});

it('清单拒绝未知项目、伪造目录，不把 SSH / 临时项目路径当作扫描根', async () => {
  for (const bad of [projectRoot, 'unknown', '', { projectId, path: projectRoot }]) {
    expect(await catalog(bad)).toMatchObject({ ok: false });
  }
  skill(path.join(projectRoot, '.agents/skills'), 'secret', 'private');
  for (const kind of ['ssh', 'scratch'] as const) {
    mocks.project.mockReturnValue({
      projectId,
      kind,
      state: 'active',
      canonicalPath: projectRoot,
      version: 1,
    });
    expect((await catalog()).skills).toEqual([expect.objectContaining(design)]);
  }
});

it('新项目未启动 worker 时就从内置资源返回设计技能', async () => {
  expect(await preview()).toEqual([bundledDesign]);
});

it('项目本地技能扫描关闭后仍可发现设计技能；设计功能关闭后不再预览', async () => {
  mocks.settings.mockReturnValue({ loadLocalSkills: false });
  expect(await preview()).toEqual([bundledDesign]);
  mocks.settings.mockReturnValue({ loadLocalSkills: false, designEnabled: false });
  expect(await preview()).toEqual([]);
});

it('不把 Renderer 提供的路径或 SSH 项目当成本机项目', async () => {
  expect(await preview(projectRoot)).toEqual([]);
  mocks.project.mockReturnValue({
    projectId,
    canonicalPath: projectRoot,
    kind: 'ssh',
    state: 'active',
    version: 1,
  });
  expect(await preview()).toEqual([]);
});

it('临时会话只列内置技能，不扫描 scratch 共用父目录', async () => {
  const local = path.join(projectRoot, '.agents/skills/other-chat-skill');
  mkdirSync(local, { recursive: true });
  writeFileSync(
    path.join(local, 'SKILL.md'),
    '---\nname: other-chat-skill\ndescription: private\n---\n'
  );
  mocks.project.mockReturnValue({
    projectId,
    canonicalPath: projectRoot,
    kind: 'scratch',
    state: 'active',
    version: 1,
  });
  expect(await preview()).toEqual([bundledDesign]);
});
