import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  GitAction,
  GitActionRequest,
  GitInspection,
  GitInspectRequest,
  GitLine,
} from '@shared/types/gitTools';
import { GitOperationError, type GitRepository } from './gitVersionControl';

const stale = () =>
  new GitOperationError('stale-file', 'The file changed. Refresh and review your selection.');
const unsupported = () =>
  new GitOperationError('unsupported', 'This file cannot be edited line by line.');
const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const conflictPattern = () =>
  /^<<<<<<< [^\n]*\n([\s\S]*?)(?:^\|{7} [^\n]*\n[\s\S]*?)?^=======\r?\n([\s\S]*?)^>>>>>>> [^\n]*(?:\n|$)/gm;

// Never accept patch text over IPC. Git locates the changed spans, and both sides
// must round trip exactly before exposing them as individually selectable lines.
export async function inspectLines(
  git: GitRepository,
  file: string,
  scope: GitInspectRequest['scope']
) {
  git.checkPath(file);
  const inspection: GitInspection = { snapshot: '', hunks: [], conflicts: [] };
  if (scope === 'conflict') {
    const index = (await git.write(['ls-files', '-u', '-z', '--', file])).toString();
    if (
      !index ||
      index
        .split('\0')
        .filter(Boolean)
        .some((row) => !/^100(644|755) /.test(row) || row.slice(row.indexOf('\t') + 1) !== file)
    )
      throw stale();
    const original = git.workingText(file);
    inspection.conflicts = Array.from(original.matchAll(conflictPattern()), (match) => ({
      offset: match.index,
      current: match[1],
      incoming: match[2],
    }));
    inspection.snapshot = digest(file, scope, index, original);
    return { inspection, original, mode: '', edits: [] };
  }
  const staged = scope === 'staged';
  const { oldText, newText } = await git.fileDiff(file, staged);
  const index = (await git.write(['ls-files', '--stage', '-z', '--', file])).toString();
  const mode = index.slice(0, 6);
  if (!/^100(644|755)$/.test(mode) || index.slice(index.indexOf('\t') + 1) !== `${file}\0`)
    throw unsupported();
  const raw = (
    await git.write([
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--unified=0',
      '--inter-hunk-context=0',
      ...(staged ? ['--cached'] : []),
      '--',
      file,
    ])
  ).toString();
  if (/^new file mode |^deleted file mode |^old mode /m.test(raw)) throw unsupported();
  const before = split(oldText),
    after = split(newText);
  const edits: (string | GitLine)[] = [];
  let pos = 0,
    id = 0;
  for (const match of raw.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const removed = Number(match[2] ?? 1),
      added = Number(match[4] ?? 1);
    const left = Number(match[1]) - (removed ? 1 : 0),
      right = Number(match[3]) - (added ? 1 : 0);
    if (left < pos || left + removed > before.length || right + added > after.length) throw stale();
    edits.push(before.slice(pos, left).join(''));
    const lines: GitLine[] = [];
    for (let i = 0; i < removed; i++)
      lines.push({ id: id++, added: false, number: left + i + 1, text: before[left + i] });
    for (let i = 0; i < added; i++)
      lines.push({ id: id++, added: true, number: right + i + 1, text: after[right + i] });
    if (id > 100000) throw unsupported();
    for (const line of lines) edits.push(line);
    inspection.hunks.push(lines);
    pos = left + removed;
  }
  edits.push(before.slice(pos).join(''));
  if (
    !id ||
    edits.map((row) => (typeof row === 'string' ? row : row.added ? row.text : '')).join('') !==
      newText
  )
    throw unsupported();
  inspection.snapshot = digest(file, scope, index, raw, oldText, newText);
  return { inspection, edits, mode, original: newText };
}

function digest(...parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export async function editLines(
  git: GitRepository,
  expected: GitActionRequest['expected'],
  action: Extract<GitAction, { kind: 'lines' | 'resolve' }>
) {
  const file = action.path;
  const scope =
    action.kind === 'resolve' ? 'conflict' : action.mode === 'unstage' ? 'staged' : 'unstaged';
  const { inspection, original, edits, mode } = await inspectLines(git, file, scope);
  if (action.snapshot !== inspection.snapshot) throw stale();
  if (action.kind === 'resolve') {
    let i = 0;
    if (inspection.conflicts.length !== action.choices.length) throw stale();
    const next = original.replace(conflictPattern(), (_, ours: string, theirs: string) => {
      const choice = action.choices[i++];
      return choice === 'both' ? ours + theirs : choice === 'current' ? ours : theirs;
    });
    if (/^(?:<{7}|>{7}|={7}|\|{7})(?: |\r?$)/m.test(next))
      throw new GitOperationError('conflict', 'Resolve Git conflicts before committing.');
    if (next !== original) replaceText(git, file, original, next);
    await git.write(['add', '--', file]);
    return;
  }
  const selected = new Set(action.lines);
  const reverse = action.mode === 'discard' || action.mode === 'unstage';
  let count = 0;
  const next = edits
    .map((row) => {
      if (typeof row === 'string') return row;
      const picked = selected.has(row.id);
      if (picked) count++;
      return (picked !== reverse) === row.added ? row.text : '';
    })
    .join('');
  if (!count || count !== selected.size) throw stale();
  if (action.mode === 'discard') return replaceText(git, file, original, next);
  const oid = (await git.write(['hash-object', '-w', '--stdin'], undefined, next))
    .toString()
    .trim();
  const entry = `${mode},${oid},${file}`;
  if (action.mode === 'commit') await git.commitLines(action.message ?? '', expected, file, entry);
  else await git.write(['update-index', '--cacheinfo', entry]);
}

function replaceText(git: GitRepository, file: string, original: string, next: string) {
  git.authorizeWrite();
  const target = git.checkPath(file);
  const info = lstatSync(target);
  if (!info.isFile() || info.nlink !== 1) throw unsupported();
  const temp = path.join(path.dirname(target), `.codekiln-${randomUUID()}`);
  writeFileSync(temp, next, { flag: 'wx', mode: info.mode & 0o777 });
  try {
    if (git.workingText(file) !== original) throw stale();
    renameSync(temp, target);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}
