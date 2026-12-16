import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { loadSkills } from '@earendil-works/pi-coding-agent';

const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');

/** Same physical file via multiple app symlinks is one global switch. */
export function globalSkillKey(file: string): string {
  let canonical: string;
  try {
    canonical = realpathSync(file);
  } catch {
    canonical = path.resolve(file);
  }
  return `global:${fingerprint(canonical)}`;
}

/** A project-relative key also works in its other checkouts. Main scopes it to a project ID. */
export function projectSkillFingerprint(cwd: string, file: string): string {
  return fingerprint(path.relative(cwd, file).split(path.sep).join('/'));
}

/** Pi resolves name collisions before skillsOverride. Recover the next eligible file only
 * if its winner was disabled. Only consider collision paths supplied by Pi itself. */
export function selectEnabledSkills(
  base: ReturnType<typeof loadSkills>,
  cwd: string,
  agentDir: string,
  disabledKeys: readonly string[]
): ReturnType<typeof loadSkills> {
  if (!disabledKeys.length) return base;
  const disabled = new Set(disabledKeys);
  const enabled = (file: string) =>
    !disabled.has(globalSkillKey(file)) &&
    !disabled.has(`project:${projectSkillFingerprint(cwd, file)}`);
  const skills = base.skills.filter((skill) => enabled(skill.filePath));
  if (skills.length === base.skills.length) return base;
  const taken = new Set(skills.map((skill) => skill.name));
  for (const { collision } of base.diagnostics) {
    if (
      collision?.resourceType !== 'skill' ||
      taken.has(collision.name) ||
      !enabled(collision.loserPath)
    )
      continue;
    const [fallback] = loadSkills({
      cwd,
      agentDir,
      includeDefaults: false,
      skillPaths: [collision.loserPath],
    }).skills;
    if (fallback && fallback.name === collision.name) {
      skills.push(fallback);
      taken.add(fallback.name);
    }
  }
  return { skills, diagnostics: base.diagnostics };
}
