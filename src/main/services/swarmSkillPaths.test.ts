import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('bundled /skill:swarm resource', () => {
  it('ships SKILL.md with disable-model-invocation: true and CodeKiln Swarm metadata', () => {
    const skillPath = path.resolve(process.cwd(), 'resources/skills/swarm/SKILL.md');
    expect(existsSync(skillPath)).toBe(true);
    const content = readFileSync(skillPath, 'utf8');
    expect(content).toContain('name: swarm');
    expect(content).toContain('disable-model-invocation: true');
    expect(content).toContain('codekiln-swarm:');
    expect(content).toContain('swarm_spawn');
    expect(content).toContain('swarm_land');
  });
});
