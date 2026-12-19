import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isValidBranchBinding } from '@shared/memory/dreamPolicy';

const execFileAsync = promisify(execFile);

export interface BranchCandidates {
  candidates: string[];
  reliable: boolean;
}

const MAX_GIT_OUTPUT_BYTES = 16 * 1024 * 1024;

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  return env;
}

async function runGit(
  root: string,
  args: string[]
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', ['-C', root, ...args], {
      env: cleanGitEnv(),
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
      encoding: 'utf8',
    });
    return { ok: true, stdout, stderr, code: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number | string };
    const code = typeof err.code === 'number' ? err.code : null;
    return {
      ok: false,
      stdout: typeof err.stdout === 'string' ? err.stdout : '',
      stderr: typeof err.stderr === 'string' ? err.stderr : String(error),
      code,
    };
  }
}

async function runGitBuffer(root: string, args: string[]): Promise<Buffer> {
  const { stdout } = await execFileAsync('git', ['-C', root, ...args], {
    env: cleanGitEnv(),
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    encoding: 'buffer',
  });
  return stdout;
}

export async function runGitChecked(root: string, args: string[]): Promise<string> {
  const result = await runGit(root, args);
  if (!result.ok) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim() || result.code}`);
  }
  return result.stdout;
}

export async function readRefTip(root: string, reference: string): Promise<string | undefined> {
  const result = await runGit(root, ['rev-parse', '--verify', '-q', reference]);
  if (result.ok) {
    const value = result.stdout.trim();
    return value.length > 0 ? value : undefined;
  }
  if (result.code === 1) return undefined;
  throw new Error(`git rev-parse ${reference} failed: ${result.stderr.trim()}`);
}

export async function isCommitObject(root: string, oid: string): Promise<boolean> {
  if (!/^[a-f0-9]{40,64}$/i.test(oid)) return false;
  const result = await runGit(root, ['cat-file', '-t', oid]);
  if (result.ok) return result.stdout.trim() === 'commit';
  if (result.code === 1 || result.code === 128) return false;
  throw new Error(`git cat-file -t ${oid} failed: ${result.stderr.trim()}`);
}

export async function gitDiffBytes(
  root: string,
  baseOid: string,
  headOid: string
): Promise<Buffer> {
  return runGitBuffer(root, ['diff', baseOid, headOid]);
}

export async function gitLsTreeBytes(root: string, oid: string): Promise<Buffer> {
  return runGitBuffer(root, ['ls-tree', '-r', oid]);
}

async function listRefs(root: string, pattern: string): Promise<string[]> {
  const out = await runGitChecked(root, ['for-each-ref', '--format=%(refname)', pattern]);
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * List local non-internal branch candidates for `notes_and_branch` dreaming.
 * Returns `null` when `root` is not inside a Git work tree.
 */
export async function listBranchCandidates(root: string): Promise<BranchCandidates | null> {
  const probe = await runGit(root, ['rev-parse', '--is-inside-work-tree']);
  if (!probe.ok || probe.stdout.trim() !== 'true') {
    if (probe.ok || probe.code === 128) return null;
    throw new Error(`git rev-parse failed: ${probe.stderr.trim()}`);
  }
  const branches = (await listRefs(root, 'refs/heads/'))
    .filter((reference) => isValidBranchBinding(reference))
    .sort();
  const remoteHeads = (await listRefs(root, 'refs/remotes/')).filter((reference) =>
    reference.endsWith('/HEAD')
  );
  const hits: string[] = [];
  for (const remoteHead of remoteHeads) {
    const targetResult = await runGit(root, ['symbolic-ref', '-q', remoteHead]);
    if (!targetResult.ok) continue;
    const target = targetResult.stdout.trim();
    if (!target.startsWith('refs/remotes/')) continue;
    const rest = target.slice('refs/remotes/'.length);
    const slash = rest.indexOf('/');
    if (slash === -1) continue;
    const localRef = `refs/heads/${rest.slice(slash + 1)}`;
    if (branches.includes(localRef) && !hits.includes(localRef)) {
      hits.push(localRef);
    }
  }
  const remoteHitCount = hits.length;
  const ordered = [...hits];
  if (ordered.length === 0) {
    const configured = await runGit(root, ['config', '--get', 'init.defaultBranch']);
    if (configured.ok) {
      const candidate = `refs/heads/${configured.stdout.trim()}`;
      if (branches.includes(candidate)) ordered.push(candidate);
    }
  }
  if (ordered.length === 0) {
    for (const preferred of ['refs/heads/main', 'refs/heads/master']) {
      if (branches.includes(preferred)) {
        ordered.push(preferred);
        break;
      }
    }
  }
  for (const branch of branches) {
    if (!ordered.includes(branch)) ordered.push(branch);
  }
  return {
    candidates: ordered,
    reliable: remoteHitCount === 1 || branches.length === 1,
  };
}
