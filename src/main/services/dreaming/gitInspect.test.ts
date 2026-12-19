import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  gitDiffBytes,
  gitLsTreeBytes,
  isCommitObject,
  listBranchCandidates,
  readRefTip,
} from './gitInspect';

const tempDirs: string[] = [];
function makeRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'enso-dream-git-'));
  tempDirs.push(dir);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });
  git('init', '--initial-branch=main');
  writeFileSync(path.join(dir, 'a.txt'), 'one\n', 'utf8');
  git('add', 'a.txt');
  git('commit', '-m', 'init');
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('gitInspect', () => {
  it('returns null for non-git directories', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'enso-dream-nongit-'));
    tempDirs.push(dir);
    expect(await listBranchCandidates(dir)).toBeNull();
  });

  it('lists local branches, marks single branch reliable, and excludes enso/ruagent branches', async () => {
    const repo = makeRepo();
    execFileSync('git', ['-C', repo, 'branch', 'enso/internal']);
    execFileSync('git', ['-C', repo, 'branch', 'ruagent/internal']);
    const single = await listBranchCandidates(repo);
    expect(single).toEqual({ candidates: ['refs/heads/main'], reliable: true });

    execFileSync('git', ['-C', repo, 'branch', 'feature']);
    const multi = await listBranchCandidates(repo);
    expect(multi?.reliable).toBe(false);
    expect(multi?.candidates).toEqual(['refs/heads/main', 'refs/heads/feature']);
  });

  it('reads ref tip, checks commit object, diffs, and lists tree', async () => {
    const repo = makeRepo();
    const first = (await readRefTip(repo, 'refs/heads/main'))!;
    expect(await isCommitObject(repo, first)).toBe(true);
    expect(await isCommitObject(repo, '0'.repeat(40))).toBe(false);

    writeFileSync(path.join(repo, 'a.txt'), 'two\n', 'utf8');
    execFileSync('git', ['-C', repo, 'add', 'a.txt']);
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-m',
      'second',
    ]);
    const second = (await readRefTip(repo, 'refs/heads/main'))!;
    const diff = (await gitDiffBytes(repo, first, second)).toString('utf8');
    expect(diff).toContain('-one');
    expect(diff).toContain('+two');

    const tree = (await gitLsTreeBytes(repo, second)).toString('utf8');
    expect(tree).toContain('a.txt');
  });
});
