import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DREAMING_MARKER,
  DREAMING_SOP_MD,
  dreamingRoot,
  dreamRunDir,
  dreamStateDir,
  dreamWriteScope,
  ensureDreamingWorkspace,
} from './workspace';

const tempDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'enso-dream-ws-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('dreaming workspace', () => {
  it('initializes marker, git repo, gitignore, and sop.md idempotently', async () => {
    const userData = makeTmp();
    const root = await ensureDreamingWorkspace(userData);
    expect(root).toBe(dreamingRoot(userData));
    expect(existsSync(path.join(root, DREAMING_MARKER))).toBe(true);
    expect(existsSync(path.join(root, '.git'))).toBe(true);
    expect(readFileSync(path.join(root, '.gitignore'), 'utf8')).toContain('runs/');
    expect(readFileSync(path.join(root, 'sop.md'), 'utf8')).toBe(DREAMING_SOP_MD);

    // User edits to sop.md are preserved on subsequent calls.
    writeFileSync(path.join(root, 'sop.md'), 'custom user sop\n', 'utf8');
    await ensureDreamingWorkspace(userData);
    expect(readFileSync(path.join(root, 'sop.md'), 'utf8')).toBe('custom user sop\n');
  });

  it('refuses to adopt an existing directory without .enso-dreaming marker', async () => {
    const userData = makeTmp();
    mkdirSync(dreamingRoot(userData), { recursive: true });
    await expect(ensureDreamingWorkspace(userData)).rejects.toThrow(/\.enso-dreaming/);
  });

  it('derives validated state dir, run dir, and candidate-only writeScope', () => {
    const key = 'a'.repeat(64);
    expect(dreamStateDir('/data', key)).toContain(key);
    expect(dreamRunDir('/data', key, 'run-123')).toContain(
      path.join('runs', key.slice(0, 12), 'run-123')
    );
    expect(dreamWriteScope(key, 'run-123')).toEqual([
      `runs/${key.slice(0, 12)}/run-123/candidate/*.md`,
    ]);
    expect(() => dreamStateDir('/data', 'bad')).toThrow();
    expect(() => dreamRunDir('/data', key, '../escape')).toThrow();
  });
});
