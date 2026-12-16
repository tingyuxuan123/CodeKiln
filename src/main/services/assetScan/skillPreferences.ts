import path from 'node:path';
import { normalizeDisabledSkillKeys } from '@shared/skillPreferences';
import type { Preset, SkillEntry } from '@shared/types/assets';
import { globalSkillKey } from '../../../agent/skillSelection';

export function registeredSkills(state: Record<string, unknown> | undefined): SkillEntry[] {
  if (!Array.isArray(state?.skills)) return [];
  return state.skills.filter(
    (item): item is SkillEntry =>
      item && typeof item.id === 'string' && typeof item.path === 'string' && !!item.path
  );
}

/** Never pass another project's choices to a worker. Registered files keep their existing
 * explicit preset semantics even when the same file is also auto-discovered. */
export function sessionDisabledSkillKeys(
  state: Record<string, unknown> | undefined,
  projectId?: string,
  preset?: Preset
): string[] {
  const keys = new Set<string>();
  const prefix = `project:${projectId}:`;
  for (const key of normalizeDisabledSkillKeys(state?.disabledSkillKeys)) {
    if (key.startsWith('global:')) keys.add(key);
    else if (projectId && key.startsWith(prefix)) keys.add(`project:${key.slice(prefix.length)}`);
  }
  for (const skill of registeredSkills(state)) {
    const enabled = preset ? preset.skillIds.includes(skill.id) : skill.enabled !== false;
    if (enabled && keys.size === 0) continue;
    const key = globalSkillKey(path.join(skill.path, 'SKILL.md'));
    if (enabled) keys.delete(key);
    else if (!preset) keys.add(key);
  }
  return [...keys];
}
