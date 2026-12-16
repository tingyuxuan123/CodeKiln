import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DefaultPackageManager, loadSkills } from '@earendil-works/pi-coding-agent';
import type { ProjectSkillPreview, SkillCatalogItem, SkillEntry } from '@shared/types/assets';
import { parse as parseYaml } from 'yaml';
import { resolveHarnessSkillRoots } from '../../../agent/harnessAssets';
import { createProjectSettingsManager } from '../../../agent/projectCode';
import {
  globalSkillKey,
  projectSkillFingerprint,
  selectEnabledSkills,
} from '../../../agent/skillSelection';

const HOME = os.homedir();

export interface DiscoveredSkill {
  name: string;
  description: string;
  path: string;
  /** 分组展示名：应用名或插件名 */
  groupName: string;
}

export function displayPath(target: string): string {
  const relative = path.relative(HOME, target);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return `~/${relative.split(path.sep).join('/')}`;
  }
  return target;
}

/** 解析 SKILL.md 头部的 YAML frontmatter */
function readFrontmatter(file: string): Record<string, unknown> | null {
  const raw = fs.readFileSync(file, 'utf8');
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (!match) return null;
  try {
    const parsed = parseYaml(match[1]);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** 扫描一个 skills 根目录下的所有 <name>/SKILL.md */
export function readSkillsRoot(root: string, groupName: string): DiscoveredSkill[] {
  if (!fs.existsSync(root)) return [];
  const skills: DiscoveredSkill[] = [];

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    // Dirent.isDirectory() 不跟随 symlink；应用包技能常以链接装进 ~/.claude/skills
    if (!(entry.isDirectory() || entry.isSymbolicLink())) continue;
    const skillDir = path.join(root, entry.name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;

    const meta = readFrontmatter(skillFile);
    skills.push({
      name: asText(meta?.name) || entry.name,
      description: asText(meta?.description),
      path: skillDir,
      groupName,
    });
  }

  return skills;
}

interface SkillScanOptions {
  agentDir: string;
  trustedProjectCode?: readonly string[];
  includeLocal?: boolean;
  includeHarness?: boolean;
  globalOnly?: boolean;
  additionalSkillPaths?: readonly string[];
  pluginSkillPaths?: readonly string[];
  registered?: readonly SkillEntry[];
  disabledSkillKeys?: readonly string[];
}

interface SkillRoot {
  path: string;
  scope: SkillCatalogItem['scope'];
  source?: string;
}

/** Preserve SDK precedence and the scope declared by settings/packages, even outside cwd. */
async function skillRoots(cwd: string, options: SkillScanOptions): Promise<SkillRoot[]> {
  const { agentDir } = options;
  const roots: SkillRoot[] = [];
  if (options.includeLocal !== false) {
    const { settingsManager } = createProjectSettingsManager(
      cwd,
      agentDir,
      options.trustedProjectCode ?? []
    );
    if (options.globalOnly) settingsManager.setProjectTrusted(false);
    const resolved = await new DefaultPackageManager({ cwd, agentDir, settingsManager }).resolve(
      async () => 'skip'
    );
    for (const entry of resolved.skills) {
      if (!entry.enabled) continue;
      const project = entry.metadata.scope === 'project';
      if (project && options.globalOnly) continue;
      roots.push({ path: entry.path, scope: project ? 'project' : 'global' });
    }
  }
  for (const skill of options.registered ?? []) {
    if (skill.enabled !== false)
      roots.push({ path: skill.path, scope: 'global', source: skill.source });
  }
  for (const dir of options.pluginSkillPaths ?? [])
    roots.push({ path: dir, scope: 'global', source: 'Plugin' });
  for (const dir of options.additionalSkillPaths ?? [])
    roots.push({ path: dir, scope: 'global', source: 'Built-in' });
  if (!options.globalOnly && options.includeHarness) {
    for (const dir of resolveHarnessSkillRoots(cwd)) roots.push({ path: dir, scope: 'project' });
  }
  return roots;
}

/** Expansion is per root here so a shadowed global skill remains independently manageable. */
export async function listSkillCatalog(
  cwd: string,
  projectId: string | null,
  options: SkillScanOptions,
  importable: DiscoveredSkill[]
): Promise<SkillCatalogItem[]> {
  const result: SkillCatalogItem[] = [];
  const files = new Set<string>();
  const registeredNames = new Set<string>();
  for (const skill of options.registered ?? []) {
    files.add(globalSkillKey(path.join(skill.path, 'SKILL.md')));
    if (typeof skill.name === 'string') registeredNames.add(skill.name.trim().toLowerCase());
  }
  const roots = await skillRoots(cwd, { ...options, registered: [], globalOnly: !projectId });
  for (const root of roots) {
    const { skills, diagnostics } = loadSkills({
      cwd,
      agentDir: options.agentDir,
      skillPaths: [root.path],
      includeDefaults: false,
    });
    // A directory root can itself contain multiple copies of one skill. Any loser the
    // worker could promote after a toggle must also have its own row in the catalog.
    for (const { collision } of diagnostics) {
      if (collision?.resourceType !== 'skill') continue;
      const [other] = loadSkills({
        cwd,
        agentDir: options.agentDir,
        skillPaths: [collision.loserPath],
        includeDefaults: false,
      }).skills;
      if (other?.name === collision.name) skills.push(other);
    }
    for (const { name, description, filePath } of skills) {
      const fileKey = globalSkillKey(filePath);
      if (files.has(fileKey)) continue;
      files.add(fileKey);
      const project = root.scope === 'project';
      const location = project
        ? path.relative(cwd, filePath).split(path.sep).join('/')
        : displayPath(filePath);
      const source = root.source ?? location.match(/(?:^|\/)(\.[\w-]+\/skills)\//)?.[1] ?? 'Local';
      result.push({
        id: project ? `project:${projectId}:${projectSkillFingerprint(cwd, filePath)}` : fileKey,
        scope: root.scope,
        name,
        description,
        source,
        location,
      });
    }
  }
  for (const skill of importable) {
    const key = skill.name.trim().toLowerCase();
    if (!key || !skill.description || registeredNames.has(key) || !path.isAbsolute(skill.path))
      continue;
    const file = path.join(skill.path, 'SKILL.md');
    const id = globalSkillKey(file);
    if (files.has(id) || !fs.existsSync(file)) continue;
    files.add(id);
    result.push({
      id,
      scope: 'global',
      name: skill.name,
      description: skill.description,
      source: skill.groupName,
      location: displayPath(file),
      importPath: skill.path,
    });
  }
  return result;
}

/** Pre-spawn slash menu: same order, selection and name collisions as the worker. */
export async function listProjectSkills(
  cwd: string,
  options: SkillScanOptions
): Promise<ProjectSkillPreview[]> {
  const { agentDir } = options;
  const skillPaths = (await skillRoots(cwd, options)).map((root) => root.path);
  const loaded = loadSkills({ cwd, agentDir, skillPaths, includeDefaults: false });
  return selectEnabledSkills(loaded, cwd, agentDir, options.disabledSkillKeys ?? []).skills.map(
    ({ name, description, filePath }) => {
      const bundled = options.additionalSkillPaths?.some((root) => {
        const relative = path.relative(root, filePath);
        return (
          relative === '' ||
          (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
        );
      });
      return { name, description, ...(bundled ? { bundled: true as const } : {}) };
    }
  );
}
