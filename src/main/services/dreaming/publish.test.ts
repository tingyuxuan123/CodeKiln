import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { encodeWikiPage } from '@shared/memory/frontmatter';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryService } from '../memory/store';
import { prepareDreamRun } from './prepareRun';
import { publishWikiForRun } from './publish';
import { formalManifestDir, loadRunManifest } from './reconcile';

const tempDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'enso-dream-pub-'));
  tempDirs.push(dir);
  return dir;
}
const key = 'c'.repeat(64);
const session = '11111111-1111-4111-8111-111111111111';

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('publishWikiForRun', () => {
  it('publishes an immutable version, refreshes on dependent note conflict, and is idempotent on retry', async () => {
    const userData = makeTmp();
    const memory = new MemoryService(userData);

    const n1 = await memory.write(
      {
        scope: 'project',
        project_id: key,
        op: 'create',
        entry: { kind: 'note', title: 'Auth note', body: 'Use JWT cookies.' },
        created_session: session,
      },
      async () => ({ isRealUserInput: false, text: '' })
    );
    const n2 = await memory.write(
      {
        scope: 'project',
        project_id: key,
        op: 'create',
        entry: { kind: 'note', title: 'Unrelated note', body: 'Nothing wiki-worthy.' },
        created_session: session,
      },
      async () => ({ isRealUserInput: false, text: '' })
    );

    const notes = await memory.list('project', key);
    const prepared = await prepareDreamRun({
      userData,
      projectKey: key,
      projectRoot: userData,
      runId: 'run-pub-1',
      notes,
    });

    // Write candidate wiki page citing n1.
    const pageRaw = encodeWikiPage(
      { title: 'Auth design', summary: 'Cookie auth rationale', listed: true, sources: [n1.ref] },
      'Cookie auth prevents XSS token theft.\n'
    );
    writeFileSync(path.join(prepared.runDir, 'candidate', 'auth.md'), pageRaw, 'utf8');

    // Modify unrelated n2 — should NOT block publishing only n1.
    await memory.write(
      {
        scope: 'project',
        project_id: key,
        op: 'update',
        id: n2.id,
        expected_hash: n2.content_hash,
        entry: { kind: 'note', title: 'Unrelated note', body: 'Updated unrelated.' },
        created_session: session,
      },
      async () => ({ isRealUserInput: false, text: '' })
    );

    // Modify dependent n1 — MUST trigger conflict refresh and bump revision.
    await memory.write(
      {
        scope: 'project',
        project_id: key,
        op: 'update',
        id: n1.id,
        expected_hash: n1.content_hash,
        entry: { kind: 'note', title: 'Auth note', body: 'Use HttpOnly SameSite cookies.' },
        created_session: session,
      },
      async () => ({ isRealUserInput: false, text: '' })
    );

    const deps = {
      memory,
      resolveSource: async (ref: string) => memory.preciseRead(ref),
    };
    const target = {
      userData,
      projectKey: key,
      runId: 'run-pub-1',
      runDir: prepared.runDir,
    };

    await expect(
      publishWikiForRun(deps, target, {
        consumed: [n1.id],
        manifest_revision: 0,
        summary: 'Initial auth wiki',
      })
    ).rejects.toThrow(/notes_changed/);

    const refreshedManifest = await loadRunManifest(formalManifestDir(userData, key, 'run-pub-1'));
    expect(refreshedManifest.revision).toBe(1);
    expect(
      readFileSync(path.join(prepared.runDir, 'inputs', 'notes', `${n1.id}.md`), 'utf8')
    ).toContain('HttpOnly SameSite cookies');

    // Re-publish with refreshed revision succeeds.
    const published = await publishWikiForRun(deps, target, {
      consumed: [n1.id],
      manifest_revision: 1,
      summary: 'Initial auth wiki',
    });
    expect(published.state).toBe('published');
    expect(published.version).toBe(1);

    // Retrying the same run is idempotent even with stale args.
    const retry = await publishWikiForRun(deps, target, {
      consumed: [],
      manifest_revision: 99,
      summary: 'anything',
    });
    expect(retry).toEqual({
      state: 'already_committed',
      version: 1,
      content_version: published.content_version,
    });
  });

  it('rejects secrets and enforces shared 4000-character TOC budget', async () => {
    const userData = makeTmp();
    const memory = new MemoryService(userData);
    const prepared = await prepareDreamRun({
      userData,
      projectKey: key,
      projectRoot: userData,
      runId: 'run-sec-1',
      notes: [],
    });
    const deps = { memory, resolveSource: async () => ({ ok: true }) };
    const target = { userData, projectKey: key, runId: 'run-sec-1', runDir: prepared.runDir };

    await expect(
      publishWikiForRun(deps, target, {
        consumed: [],
        manifest_revision: 0,
        summary: `leak sk-${'a'.repeat(32)}`,
      })
    ).rejects.toThrow(/secret pattern detected/i);

    // Add enough listed pages to exceed 4000 characters.
    for (let i = 0; i < 30; i += 1) {
      const raw = encodeWikiPage(
        {
          title: `Page ${i} ${'T'.repeat(50)}`,
          summary: 'S'.repeat(60),
          listed: true,
          sources: [],
        },
        'body\n'
      );
      writeFileSync(path.join(prepared.runDir, 'candidate', `page-${i}.md`), raw, 'utf8');
    }
    await expect(
      publishWikiForRun(deps, target, {
        consumed: [],
        manifest_revision: 0,
        summary: 'Too many listed pages',
      })
    ).rejects.toThrow(/4000/);
  });

  it('allows empty-change publish to record consumed notes', async () => {
    const userData = makeTmp();
    const memory = new MemoryService(userData);
    const n1 = await memory.write(
      {
        scope: 'project',
        project_id: key,
        op: 'create',
        entry: { kind: 'note', title: 'Scratch', body: 'Reviewed, not needed in wiki.' },
        created_session: session,
      },
      async () => ({ isRealUserInput: false, text: '' })
    );
    const prepared = await prepareDreamRun({
      userData,
      projectKey: key,
      projectRoot: userData,
      runId: 'run-empty-1',
      notes: await memory.list('project', key),
    });
    const result = await publishWikiForRun(
      { memory, resolveSource: async () => ({ ok: true }) },
      { userData, projectKey: key, runId: 'run-empty-1', runDir: prepared.runDir },
      { consumed: [n1.id], manifest_revision: 0, summary: 'Reviewed scratch note' }
    );
    expect(result.state).toBe('published');
    const wiki = await memory.readWikiVersion('project', key);
    expect(wiki?.consumed[n1.id]).toBe(n1.content_hash);
  });
});
