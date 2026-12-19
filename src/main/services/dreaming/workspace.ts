import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MemoryError } from '@shared/memory/types';
import { readRefTip, runGitChecked } from './gitInspect';

export const DREAMING_MARKER = '.enso-dreaming';

export const DREAMING_SOP_MD = `# Dreaming Working Rules

You are the main agent of this project's dream session. Your job is to digest scratch notes into the project's immutable wiki.

## Boundaries

- Change formal memory **only** through \`publish_wiki\`. Do not write to the wiki directory directly.
- Write candidate pages directly into this run's \`candidate/\` directory, one \`<slug>.md\` per page; slugs use lowercase letters, digits, and hyphens only.
- Each page starts with a TOML header wrapped in \`+++\`: \`title\` (1-80 chars), \`summary\` (<=80 chars), \`listed\` (boolean), \`sources\` (fully qualified refs such as \`project:<key>:n0001\`, \`project:<key>:wiki/<slug>\`, or \`s<sessionId>/m00001\`; bare \`m...\` refs are rejected).
- Do not modify the source project. Your file write scope is restricted to this run's \`candidate/*.md\`.
- \`inputs/\` is a frozen snapshot of this run's material (notes, base pages, and \`source.diff\` / \`source.tree\` in \`notes_and_branch\` mode). Treat it as authoritative.

## Editing Principles

- Prefer updating or merging into an existing base page on the same topic over creating a duplicate page; replace outdated statements instead of leaving old and new conclusions side by side.
- Record rationale, constraints, verification methods, and pitfalls the code and Git history do not show; avoid copying source code or change logs.
- If checking turns up no knowledge worth adding, leave pages unchanged and publish with the checked note IDs listed in \`consumed\`.

## \`listed\` (Resident Index)

- Pages with \`listed = true\` enter every session's resident memory snapshot (4000-character budget shared with global wiki).
- Keep \`listed = true\` only for current knowledge repeatedly reused in future work; set \`listed = false\` for historical records, one-off checks, or closed incidents.

## Procedure

1. Read the notes in \`inputs/notes/\` and the base pages in \`inputs/base_pages/\` (plus \`inputs/source.diff\` or \`inputs/source.tree\` when present).
2. Use the read-only query tools to verify details against the source project's sessions, tasks, and memory.
3. Update or create \`candidate/<slug>.md\` files directly inside this run's \`candidate/\` directory.
4. Call \`publish_wiki({ consumed, manifest_revision, summary })\`. Include every checked note ID in \`consumed\`, even ones left out of the wiki.
5. If \`publish_wiki\` returns a note conflict (\`notes_changed\`), re-read the refreshed \`inputs/notes/\`, adjust candidate pages if needed, and retry with the new \`manifest_revision\`.
`;

const SHIPPED_SOP_HASHES = new Set([
  createHash('sha256').update(DREAMING_SOP_MD, 'utf8').digest('hex'),
]);

export function dreamingRoot(userData: string): string {
  return path.join(userData, 'dreaming');
}

export function dreamStateDir(userData: string, projectKey: string): string {
  if (!/^[a-f0-9]{64}$/.test(projectKey)) {
    throw new MemoryError('ScopeDenied', 'Invalid project identity');
  }
  return path.join(userData, 'knowledge-memory', 'projects', projectKey, 'dream');
}

export function dreamRunDir(userData: string, projectKey: string, runId: string): string {
  if (!/^[a-f0-9]{64}$/.test(projectKey) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(runId)) {
    throw new MemoryError('ScopeDenied', 'Invalid dream run identity');
  }
  return path.join(dreamingRoot(userData), 'runs', projectKey.slice(0, 12), runId);
}

export function dreamWriteScope(projectKey: string, runId: string): string[] {
  return [`runs/${projectKey.slice(0, 12)}/${runId}/candidate/*.md`];
}

export function newDreamRunId(): string {
  return `run-${randomUUID().replace(/-/g, '')}`;
}

export async function atomicWriteText(target: string, content: string): Promise<void> {
  const dir = path.dirname(target);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${randomUUID()}.tmp`);
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

async function lstatMaybe(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function refreshSop(root: string): Promise<void> {
  const sopPath = path.join(root, 'sop.md');
  const meta = await lstatMaybe(sopPath);
  if (!meta) {
    await atomicWriteText(sopPath, DREAMING_SOP_MD);
    return;
  }
  if (meta.isSymbolicLink()) return;
  if (!meta.isFile()) {
    throw new MemoryError('InvalidFile', `${sopPath} is not a regular file`);
  }
  const current = await readFile(sopPath);
  const digest = createHash('sha256').update(current).digest('hex');
  if (SHIPPED_SOP_HASHES.has(digest)) {
    return;
  }
  // Preserve any user-modified sop.md untouched.
}

/**
 * Ensure `userData/dreaming/` exists as an isolated Git workspace marked with `.enso-dreaming`.
 * Refuses to adopt any pre-existing directory without the marker file.
 */
export async function ensureDreamingWorkspace(userData: string): Promise<string> {
  const root = dreamingRoot(userData);
  const marker = path.join(root, DREAMING_MARKER);
  const existingRoot = await lstatMaybe(root);
  const existingMarker = await lstatMaybe(marker);
  if (existingRoot && !existingMarker) {
    throw new Error(
      `${root} exists without ${DREAMING_MARKER}; refusing to adopt it as the dreaming workspace`
    );
  }
  if (!existingRoot) {
    await mkdir(root, { recursive: true, mode: 0o700 });
  }
  if (!existingMarker) {
    await writeFile(marker, 'codekiln dreaming workspace\n', 'utf8');
  }
  await mkdir(path.join(root, 'scripts'), { recursive: true, mode: 0o700 });
  await refreshSop(root);
  const gitignore = path.join(root, '.gitignore');
  if (!(await lstatMaybe(gitignore))) {
    await writeFile(gitignore, 'runs/\n', 'utf8');
  }
  const gitDir = path.join(root, '.git');
  if (!(await lstatMaybe(gitDir))) {
    await runGitChecked(root, ['init', '--initial-branch=main']);
  }
  if (!(await readRefTip(root, 'HEAD'))) {
    await runGitChecked(root, [
      '-c',
      'user.email=dreaming@codekiln',
      '-c',
      'user.name=CodeKiln Dreaming',
      'add',
      '-A',
    ]);
    await runGitChecked(root, [
      '-c',
      'user.email=dreaming@codekiln',
      '-c',
      'user.name=CodeKiln Dreaming',
      'commit',
      '-m',
      'dreaming workspace',
    ]);
  }
  return root;
}
