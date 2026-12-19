import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import * as mod from './wikiStore';

const key = 'a'.repeat(64),
  scope = `project:${key}`,
  ref = `${scope}:wiki/intro`;
const raw = `+++\ntitle = "Intro"\nsummary = "Test"\nlisted = true\nsources = ["${scope}:n0001"]\n+++\nOriginal body\n`;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 4 });
});
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'memory-wiki-'));
  dirs.push(dir);
  const store = new mod.WikiStore(dir);
  const root = join(dir, 'knowledge-memory', 'projects', key);
  await mkdir(join(root, 'notes'), { recursive: true });
  const note = join(root, 'notes', 'n0001.md');
  await writeFile(note, 'source');
  const commit = {
    scope: 'project' as const,
    projectKey: key,
    runId: 'r1',
    origin: 'manual',
    summary: 'test',
    manifestRevision: 1,
    pages: { intro: raw },
    consumed: { n0001: hash('source') },
  };
  return { dir, root, store, note, commit };
}
it('commits immutable wiki bytes, invalidates stale sources, rejects a stale base and preserves old versions', async () => {
  const { store, root, note, commit } = await setup();
  expect(await store.readWikiVersion('project', key)).toBeUndefined();
  const v1 = await store.commitWikiVersion(commit);
  expect(v1).toMatchObject({ version: 1, content_version: hash(`intro\0${raw}\0`) });
  expect(await readFile(join(root, 'wiki', 'CURRENT'), 'utf8')).toMatch(/^v0001/);
  expect((await store.readWikiPage(ref)).staleSources).toEqual([]);
  await writeFile(note, 'edited');
  expect((await store.readWikiPage(ref)).staleSources).toEqual([
    { ref: `${scope}:n0001`, reason: 'modified' },
  ]);
  await expect(store.commitWikiVersion({ ...commit, runId: 'r2' })).rejects.toMatchObject({
    code: 'Conflict',
  });
  const v2 = await store.commitWikiVersion({
    ...commit,
    runId: 'r2',
    base: 1,
    pages: { intro: `${raw}more` },
  });
  expect(v2.version).toBe(2);
  expect((await store.readWikiPage(ref, 1)).raw).toBe(raw);
  expect((await store.readWikiPage(ref)).raw).toBe(`${raw}more`);
  await rm(note);
  expect((await store.readWikiPage(ref)).staleSources[0].reason).toBe('deleted');
  await writeFile(join(root, 'wiki', 'versions', 'v0002', 'pages', 'intro.md'), `${raw}tampered`);
  await expect(store.readWikiPage(ref)).rejects.toMatchObject({ code: 'InvalidFile' });
});
it('rejects secret content, malformed CURRENT and unsafe components without leaking path data', async () => {
  const { store, dir, root, commit } = await setup();
  const invalid: Record<string, string>[] = [
    { intro: raw.replace(`${scope}:n0001`, 'notes/n0001.md') },
    { intro: raw.replace(`${scope}:n0001`, 'm00001') },
    { intro: raw.replace(`${scope}:n0001`, `project:${'b'.repeat(64)}:n0001`) },
    { '../oops': raw },
    { intro: `${raw}sk-${'a'.repeat(40)}` },
    { intro: 'no header' },
  ];
  for (const pages of invalid)
    await expect(store.commitWikiVersion({ ...commit, pages })).rejects.toThrow();
  await expect(store.readWikiVersion('project', '..')).rejects.toThrow();
  await mkdir(join(root, 'wiki'), { recursive: true });
  await writeFile(join(root, 'wiki', 'CURRENT'), '../x');
  await expect(store.readWikiVersion('project', key)).rejects.toMatchObject({
    code: 'InvalidFile',
  });
  await rm(join(root, 'wiki'), { recursive: true });
  await symlink(dir, join(root, 'wiki'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(store.commitWikiVersion(commit)).rejects.toThrow();
  await expect(readFile(join(dir, 'CURRENT'))).rejects.toMatchObject({ code: 'ENOENT' });
});
