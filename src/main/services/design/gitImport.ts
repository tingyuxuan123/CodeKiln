import { lstat, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  isDesignBundleRelPath,
  isDesignSyncManifest,
  isDesignSyncText,
  isSyncableDesignRelPath,
} from '@shared/design/gitSync';
import { parseDesignGitUrl } from '@shared/design/gitUrl';
import { sourceDesignFile } from '@shared/design/sourceBundle';
import type { DesignFailure, DesignGitImportError, DesignProjectEntry } from '@shared/types/design';
import { isErrno, MAX_FILE_BYTES, MAX_LIST_FILES } from './errors';
import { fail, Git, lines, SyncError } from './gitSyncRepo';
import { runCommand } from './process';

export function importFailure(error: DesignGitImportError): DesignFailure {
  const code =
    error === 'invalid_url' ? 'INVALID_ARGUMENT' : error === 'cancelled' ? 'ABORTED' : 'FAILED';
  return { ok: false, code, error };
}

/** Only reuse a registered direct child of our workspace. Never adopt a pre-existing directory. */
export async function findImportedProject(
  root: string,
  projects: DesignProjectEntry[],
  url: string,
  signal: AbortSignal
) {
  for (const project of projects) {
    signal.throwIfAborted();
    if (path.dirname(project.path) !== root) continue;
    const dir = project.path;
    try {
      if (
        (await realpath(dir)) !== dir ||
        !(await lstat(path.join(dir, '.git'))).isDirectory() ||
        !(await lstat(path.join(dir, '.git', 'config'))).isFile()
      )
        continue;
      const git = new Git(dir, signal);
      const origin = await git.run(['remote', 'get-url', '--all', 'origin']);
      const matches = (raw: string) =>
        parseDesignGitUrl(raw)?.url.replace(/\/$/, '') === url.replace(/\/$/, '');
      if (!matches(origin)) continue;
      const push = await git.run(['remote', 'get-url', '--push', '--all', 'origin']);
      if (matches(push) && (await git.refs(false)).remote === 'origin') return project;
    } catch {
      /* An inaccessible project cannot prevent importing a different one. */
    }
  }
  return null;
}

async function clone(dir: string, url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  // Keep the network transfer separate from checkout. A repository may include links,
  // private design caches or submodules which must never be materialized in the workspace.
  try {
    await runCommand(
      'git',
      [
        '-c',
        `core.hooksPath=${os.devNull}`,
        '-c',
        'core.fsmonitor=false',
        'clone',
        '--no-checkout',
        '--no-recurse-submodules',
        '--no-local',
        '--single-branch',
        '--no-tags',
        '--origin',
        'origin',
        '--',
        url,
        '.',
      ],
      {
        cwd: dir,
        signal,
        timeoutMs: 120000,
        env: {
          LC_ALL: 'C',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: 'https:ssh',
          SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
          GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
          GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
        },
      }
    );
  } catch (error) {
    if (signal.aborted) fail('cancelled');
    if (isErrno(error, 'ENOENT')) fail('no_git');
    if (
      error instanceof Error &&
      /authentication failed|could not read (username|password)|permission denied|terminal prompts disabled|host key verification failed|returned error: (401|403)/i.test(
        error.message
      )
    )
      fail('auth_failed');
    fail('network_error');
  }
}

const metadata =
  /^(?:\.gitignore|\.gitattributes|README(?:\.[\w-]+)*|LICENSE(?:\.\w+)?|DESIGN\.md)$/i;
async function checkTree(git: Git, head: string) {
  const listing = lines(await git.run(['ls-tree', '-lrz', head]));
  if (listing.length > MAX_LIST_FILES) fail('unsafe_path');
  const seen = new Map<string, string>();
  const texts = new Map<string, string>();
  let designs = false;
  const themes = new Set<string>();
  const frames = new Set<string>();
  let unsupported = false;
  for (const row of listing) {
    const entry = /^(100644|100755) blob ([a-f0-9]+) +([0-9]+)\t(.+)$/.exec(row);
    if (!entry || Number(entry[3]) > MAX_FILE_BYTES) fail('unsafe_path');
    const name = entry[4];
    // Reject aliases even when only a parent directory differs in case/normalization.
    let current = '';
    for (const part of name.split('/')) {
      current += `/${part}`;
      const key = current.normalize('NFC').toLowerCase();
      if (seen.has(key) && seen.get(key) !== current) fail('unsafe_path');
      seen.set(key, current);
    }
    if (metadata.test(name)) continue;
    const match = /^((?:designs\/)?[^/]+\.vetd)\/(.+)$/.exec(name);
    if (!match) {
      unsupported = true;
      continue;
    }
    const [, bundle, rel] = match;
    if (!isDesignBundleRelPath(bundle) || !isSyncableDesignRelPath(rel)) fail('unsafe_path');
    if (rel === 'design.json') designs = true;
    const source = sourceDesignFile(name);
    if (source) (source.kind === 'theme' ? themes : frames).add(source.bundle);
    if (isDesignSyncText(rel)) texts.set(name, entry[2]);
  }
  if (!designs && ![...themes].some((dir) => frames.has(dir))) return false;
  if (unsupported) fail('unsafe_path');
  const blobs = await git.blobs(new Set(texts.values()));
  for (const [name, oid] of texts) {
    const data = blobs.get(oid);
    if (!data) fail('unsafe_path');
    const text = data.toString();
    if (/^<{7}(?: |$)/m.test(text)) fail('unsafe_path');
    if (name.endsWith('.vetd/design.json')) {
      let doc: unknown;
      try {
        doc = JSON.parse(text);
      } catch {
        fail('unsafe_path');
      }
      if (!isDesignSyncManifest(doc) || doc.type !== 'vetta-design') fail('unsafe_path');
    }
  }
  return true;
}

export async function cloneDesignRepository(dir: string, url: string, signal: AbortSignal) {
  await clone(dir, url, signal);
  const git = new Git(dir, signal);
  const refs = await git.refs(false);
  if (!(await checkTree(git, refs.head))) throw new NoDesigns();
  await git.run(['read-tree', '-m', '-u', refs.head]);
  signal.throwIfAborted();
}
class NoDesigns extends Error {}

export function importError(error: unknown, signal: AbortSignal): DesignFailure {
  if (signal.aborted) return importFailure('cancelled');
  if (error instanceof NoDesigns) return importFailure('no_designs');
  if (error instanceof SyncError) {
    switch (error.code) {
      case 'no_git':
      case 'cancelled':
      case 'busy':
      case 'auth_failed':
      case 'network_error':
      case 'no_remote':
      case 'unsafe_path':
        return importFailure(error.code);
    }
  }
  return importFailure('git_error');
}
