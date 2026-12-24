import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeEntry, encodeEntry } from '@shared/memory/frontmatter';
import {
  type MemoryEntry,
  MemoryError,
  type MemoryWriteRequest,
  type QuoteSource,
} from '@shared/memory/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupLinks, linkDirSync, linkFileSync } from '../../../../test/helpers/windowsLink';
import { selectDreamNotes } from '../dreaming/prepareRun';
import { MemoryService } from './store';
import { computeWorkerRules } from './workerRules';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { wrapFsSync } = await import('../../../../test/helpers/windowsLink');
  return wrapFsSync(actual);
});
vi.mock('node:fs/promises', async (original) => {
  const { wrapFsPromises } = await import('../../../../test/helpers/windowsLink');
  return wrapFsPromises(await original<typeof import('node:fs/promises')>());
});

const KEY = 'a'.repeat(64);
const OTHER_KEY = 'b'.repeat(64);
const sha = (raw: string) => createHash('sha256').update(raw, 'utf8').digest('hex');
const roots: string[] = [];

function setup() {
  const userData = realpathSync(mkdtempSync(join(tmpdir(), 'memory-store-')));
  roots.push(userData);
  const service = new MemoryService(userData);
  const projectRoot = join(userData, 'knowledge-memory', 'projects', KEY);
  const globalRoot = join(userData, 'knowledge-memory', 'global');
  return { userData, service, projectRoot, globalRoot };
}

afterEach(() => {
  cleanupLinks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const defaultSources: Record<string, QuoteSource> = {
  m00001: {
    isRealUserInput: true,
    text: '请记住：不要直接推 main，谢谢；先写测试再改代码。',
  },
  m00002: { isRealUserInput: true, text: '先写测试再改代码。' },
};

const resolver = (sources?: Record<string, QuoteSource>) => {
  const map = sources ?? defaultSources;
  return async (ref: string): Promise<QuoteSource | undefined> => map[ref];
};

const write = (
  service: MemoryService,
  request: Omit<MemoryWriteRequest, 'created_session'> & { created_session?: string },
  sources?: Record<string, QuoteSource>
) =>
  service.write(
    { ...request, created_session: request.created_session ?? 'session-1' },
    resolver(sources)
  );

const noteRequest = (
  overrides: Partial<Omit<MemoryWriteRequest, 'created_session'>> = {}
): Omit<MemoryWriteRequest, 'created_session'> => ({
  scope: 'project',
  project_id: KEY,
  op: 'create',
  entry: { kind: 'note', title: 'scratch note', body: 'hello', sources: ['m00001'] },
  ...overrides,
});

const ruleRequest = (
  overrides: Partial<Omit<MemoryWriteRequest, 'created_session'>> = {}
): Omit<MemoryWriteRequest, 'created_session'> => ({
  scope: 'global',
  op: 'create',
  reason: '用户明确要求',
  entry: {
    kind: 'user_rule',
    title: '不要推送 main',
    body: '发布前确认',
    sources: ['m00001'],
    quote: '不要直接推 main',
    quote_ref: 'm00001',
    why_long_term: '长期发布纪律',
    audience: 'both',
  },
  ...overrides,
});

const proposalRequest = (
  overrides: Partial<Omit<MemoryWriteRequest, 'created_session'>> = {}
): Omit<MemoryWriteRequest, 'created_session'> => ({
  scope: 'project',
  project_id: KEY,
  op: 'create',
  reason: '形成候选教训',
  entry: {
    kind: 'proposal',
    title: '教训候选',
    body: '先写测试',
    sources: ['m00001'],
    audience: 'worker',
    backends: ['claude_code', 'codex'],
    evidence: ['m00001'],
  },
  ...overrides,
});

describe('MemoryService.createManual', () => {
  const rule = {
    scope: 'project',
    projectKey: KEY,
    kind: 'user_rule',
    title: '  发布  ',
    body: '  先检查日志\n再发布。  ',
  } as const;

  it('stores active rules without fabricated quotes, feeds both audiences and supports revoke', async () => {
    const { service, projectRoot } = setup();
    const project = await service.createManual({ ...rule, applies: '  上线  ' });
    const global = await service.createManual({
      ...rule,
      scope: 'global',
      projectKey: undefined,
      audience: 'main',
      applies: '   ',
      body: '全局要求',
    });
    const raw = readFileSync(join(projectRoot, 'user-rules', 'u0001.md'), 'utf8');
    expect(project).toMatchObject({
      state: 'created',
      id: 'u0001',
      ref: `project:${KEY}:u0001`,
      content_hash: sha(raw),
    });
    const entry = decodeEntry(raw);
    expect(entry).toMatchObject({
      kind: 'user_rule',
      title: '发布',
      body: '先检查日志\n再发布。',
      status: 'active',
      sources: [],
      created_session: 'user',
      audience: 'both',
      applies: '上线',
    });
    expect(entry.created_at).toBe(entry.updated_at);
    expect(entry).not.toHaveProperty('quote');
    expect(entry).not.toHaveProperty('quote_ref');
    expect(global.ref).toBe('global:u0001');
    expect((await service.list('global'))[0]?.entry).not.toHaveProperty('applies');
    const resident = await service.scanResident(KEY);
    expect(resident.rules.map((item) => item.ref).sort()).toEqual([global.ref, project.ref]);
    const worker = computeWorkerRules(resident).text;
    expect(worker).toContain(entry.body);
    expect(worker).not.toContain('全局要求');
    await service.revoke('project', KEY, project.id);
    expect((await service.scanResident(KEY)).rules.map((item) => item.ref)).toEqual([global.ref]);
  });

  it('shares ID allocation with model writes and offers manual project notes to dreaming', async () => {
    const { service } = setup();
    const manual = await service.createManual({ ...rule, kind: 'note', title: '🌲'.repeat(80) });
    const model = await write(service, noteRequest());
    expect([manual.id, model.id]).toEqual(['n0001', 'n0002']);
    const notes = await service.list('project', KEY);
    const selection = selectDreamNotes(notes, KEY);
    expect(selection.consume[manual.id]).toBe(manual.content_hash);
    const note = selection.byId.get(manual.id)?.entry;
    expect(note).toMatchObject({ kind: 'note', created_session: 'user', sources: [] });
    expect(note).not.toHaveProperty('audience');
  });

  it('rejects malformed manual inputs and secrets before writing any entry', async () => {
    const { service } = setup();
    await expect(
      service.createManual({ ...rule, scope: 'global', projectKey: undefined, kind: 'note' })
    ).rejects.toMatchObject({ code: 'ScopeDenied' });
    for (const patch of [
      { kind: 'lesson' },
      { scope: 'other' },
      { projectKey: '../bad' },
      { projectKey: undefined },
      { title: '   ' },
      { title: '🌲'.repeat(41) },
      { kind: 'note', title: '文'.repeat(81) },
      { title: 'a\nb' },
      { title: 'a\ud800' },
      { body: '  ' },
      { body: '\udfff' },
      { body: 'x'.repeat(65537) },
      { audience: 'other' },
      { applies: 'x'.repeat(81) },
      { applies: 'a\u0080b' },
      { applies: 'a\udfff' },
      { kind: 'note', applies: '' },
      { kind: 'note', audience: 'both' },
    ]) {
      await expect(service.createManual({ ...rule, ...patch } as never)).rejects.toMatchObject({
        code: 'InvalidArguments',
      });
    }
    for (const field of ['title', 'body', 'applies']) {
      await expect(
        service.createManual({ ...rule, [field]: `sk-${'z'.repeat(18)}` })
      ).rejects.toMatchObject({ code: 'SecretDetected' });
    }
    expect(await service.list('global')).toEqual([]);
    expect(await service.list('project', KEY)).toEqual([]);
    await expect(
      write(service, ruleRequest({ entry: { ...ruleRequest().entry!, quote_ref: undefined } }))
    ).rejects.toMatchObject({ code: 'InvalidArguments' });
  });
});

describe('MemoryService.write/list/preciseRead', () => {
  it('creates notes with incrementing IDs and stamps server-owned metadata', async () => {
    const { userData, service, projectRoot } = setup();
    const first = await write(service, noteRequest());
    expect(first).toMatchObject({
      state: 'created',
      id: 'n0001',
      ref: `project:${KEY}:n0001`,
    });
    expect(first.content_hash).toBe(
      sha(readFileSync(join(projectRoot, 'notes', 'n0001.md'), 'utf8'))
    );
    const second = await write(
      service,
      noteRequest({ entry: { kind: 'note', title: 'second', body: 'world' } })
    );
    expect(second.id).toBe('n0002');
    expect(readdirSync(join(projectRoot, 'notes')).sort()).toEqual(['n0001.md', 'n0002.md']);

    const file = join(projectRoot, 'notes', 'n0001.md');
    const entry = decodeEntry(readFileSync(file, 'utf8'));
    expect(entry).toMatchObject({
      id: 'n0001',
      scope: 'project',
      kind: 'note',
      status: 'active',
      created_session: 'session-1',
      sources: ['m00001'],
    });
    expect(entry.created_at).toBe(entry.updated_at);

    const listed = await service.list('project', KEY);
    expect(listed.map((item) => item.ref)).toEqual([
      `project:${KEY}:n0001`,
      `project:${KEY}:n0002`,
    ]);
    expect(listed[0]).toMatchObject({
      ref: `project:${KEY}:n0001`,
      content_hash: first.content_hash,
    });
    const read = await service.preciseRead(`project:${KEY}:n0001`);
    expect('entry' in read && read.entry).toEqual(entry);
    expect('entry' in read && read.raw).toBe(readFileSync(file, 'utf8'));
    expect(readdirSync(join(projectRoot, 'notes')).every((name) => !name.startsWith('.'))).toBe(
      true
    );
    expect(existsSync(join(projectRoot, 'memory.lock'))).toBe(false);
    expect(userData).toBeTruthy();
  });

  it('requires created_session, strips it before strict validation, and keeps the original creator on update', async () => {
    const { service } = setup();
    await expect(
      service.write(
        noteRequest() as unknown as MemoryWriteRequest & { created_session: string },
        resolver()
      )
    ).rejects.toMatchObject({ code: 'InvalidArguments' });
    await expect(
      service.write({ ...noteRequest(), extra: true, created_session: 's' } as never, resolver())
    ).rejects.toMatchObject({ code: 'InvalidArguments' });
    await expect(
      write(service, noteRequest({ project_id: 'not-a-project-key' }))
    ).rejects.toMatchObject({ code: 'InvalidArguments' });

    const created = await write(service, noteRequest());
    const updated = await service.write(
      {
        scope: 'project',
        project_id: KEY,
        op: 'update',
        id: 'n0001',
        expected_hash: created.content_hash,
        entry: { kind: 'note', title: 'changed', body: 'body two', sources: ['m00002'] },
        created_session: 'session-2',
      },
      resolver()
    );
    expect(updated.state).toBe('updated');
    expect(updated.content_hash).not.toBe(created.content_hash);
    const read = await service.preciseRead(`project:${KEY}:n0001`);
    if (!('entry' in read)) throw new Error('expected entry');
    expect(read.entry).toMatchObject({
      title: 'changed',
      body: 'body two',
      created_session: 'session-1',
      created_at: read.entry.created_at,
      status: 'active',
    });
    expect(read.entry.created_session).toBe('session-1');
    expect(read.entry.updated_at >= read.entry.created_at).toBe(true);
  });

  it('rejects stale expected_hash with a read_with hint and leaves disk untouched', async () => {
    const { service } = setup();
    const created = await write(service, noteRequest());
    const updated = await write(service, {
      scope: 'project',
      project_id: KEY,
      op: 'update',
      id: 'n0001',
      expected_hash: created.content_hash,
      entry: { kind: 'note', title: 'v2', body: 'two' },
    });
    let caught: unknown;
    try {
      await write(service, {
        scope: 'project',
        project_id: KEY,
        op: 'update',
        id: 'n0001',
        expected_hash: created.content_hash,
        entry: { kind: 'note', title: 'stale', body: 'three' },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MemoryError);
    const conflict = caught as MemoryError;
    expect(conflict.code).toBe('Conflict');
    expect(conflict.message).toMatch(/snapshot_revision.*expected_hash/);
    expect(conflict.read_with).toContain(`project:${KEY}:n0001`);
    expect(conflict.read_with).toContain('read_context');
    const read = await service.preciseRead(`project:${KEY}:n0001`);
    expect('entry' in read && read.entry.body).toBe('two');
    expect('entry' in read && read.content_hash).toBe(updated.content_hash);
  });

  it('invalidates notes as unchanged on repeat and keeps archived/unknown refs honest', async () => {
    const { service, projectRoot } = setup();
    const created = await write(service, noteRequest());
    const invalidated = await write(service, {
      scope: 'project',
      project_id: KEY,
      op: 'invalidate',
      id: 'n0001',
      expected_hash: created.content_hash,
    });
    expect(invalidated.state).toBe('invalidated');
    const again = await write(service, {
      scope: 'project',
      project_id: KEY,
      op: 'invalidate',
      id: 'n0001',
      expected_hash: invalidated.content_hash,
    });
    expect(again).toMatchObject({ state: 'unchanged', content_hash: invalidated.content_hash });
    const read = await service.preciseRead(`project:${KEY}:n0001`);
    expect('entry' in read && read.entry.status).toBe('invalid');

    await expect(
      write(service, {
        scope: 'project',
        project_id: KEY,
        op: 'update',
        id: 'n9999',
        expected_hash: created.content_hash,
        entry: { kind: 'note', title: 'missing', body: '' },
      })
    ).rejects.toMatchObject({ code: 'UnknownRef' });
    await expect(service.preciseRead(`project:${KEY}:n9999`)).rejects.toMatchObject({
      code: 'UnknownRef',
    });

    writeFileSync(join(projectRoot, 'notes', 'n0001.md'), '+++\nbroken = [\n+++\nbody');
    await expect(service.preciseRead(`project:${KEY}:n0001`)).rejects.toMatchObject({
      code: 'InvalidFile',
    });
    await expect(
      write(service, {
        scope: 'project',
        project_id: KEY,
        op: 'update',
        id: 'n0001',
        expected_hash: invalidated.content_hash,
        entry: { kind: 'note', title: 'x', body: '' },
      })
    ).rejects.toMatchObject({ code: 'InvalidFile' });
  });

  it('scopes notes to projects and keeps global and project lists isolated', async () => {
    const { service, globalRoot, projectRoot } = setup();
    await expect(
      write(service, noteRequest({ scope: 'global', project_id: undefined }))
    ).rejects.toMatchObject({
      code: 'ScopeDenied',
    });
    const globalRule = await write(service, ruleRequest());
    expect(globalRule.ref).toBe('global:u0001');
    expect(globalRule.registration).toEqual({
      audience: 'both',
      ref: 'global:u0001',
      content_hash: globalRule.content_hash,
    });
    await write(service, noteRequest());
    expect((await service.list('global')).map((item) => item.ref)).toEqual(['global:u0001']);
    expect((await service.list('project', KEY)).map((item) => item.ref)).toEqual([
      `project:${KEY}:n0001`,
    ]);
    expect((await service.list('project', OTHER_KEY)).length).toBe(0);
    expect(existsSync(globalRoot)).toBe(true);
    expect(existsSync(projectRoot)).toBe(true);
  });
});

describe('write contracts and secret scan', () => {
  it('enforces user_rule exact quote, unresolved refs and the create-only rule', async () => {
    const { service, globalRoot } = setup();
    const text = '请记住：不要直接推 main，谢谢';
    const created = await write(service, ruleRequest(), {
      m00001: { isRealUserInput: true, text },
    });
    expect(created.state).toBe('created');
    const read = await service.preciseRead('global:u0001');
    if (!('entry' in read)) throw new Error('expected entry');
    expect(read.entry).toMatchObject({ quote: '不要直接推 main', quote_ref: 'm00001' });

    for (const [sources, code] of [
      [{ m00001: { isRealUserInput: false, text } }, 'InvalidArguments'],
      [{ m00001: { isRealUserInput: true, text: '不要直接推 MAIN' } }, 'InvalidArguments'],
      [{}, 'UnknownRef'],
    ] as const) {
      await expect(
        write(service, ruleRequest({ reason: 'another' }), sources)
      ).rejects.toMatchObject({
        code,
      });
    }
    await expect(
      write(service, ruleRequest({ scope: 'project', project_id: KEY }))
    ).resolves.toMatchObject({ id: 'u0001', ref: `project:${KEY}:u0001` });
    expect(readdirSync(join(globalRoot, 'user-rules'))).toEqual(['u0001.md']);

    await expect(
      write(service, {
        scope: 'global',
        op: 'update',
        id: 'u0001',
        expected_hash: created.content_hash,
        reason: 'try update',
        entry: ruleRequest().entry,
      })
    ).rejects.toMatchObject({ code: 'ScopeDenied' });
    await expect(
      write(service, {
        scope: 'global',
        op: 'invalidate',
        id: 'u0001',
        expected_hash: created.content_hash,
        reason: 'try revoke',
      })
    ).rejects.toMatchObject({ code: 'ScopeDenied' });
  });

  it('rejects unresolved sources/evidence and lessons/facts/procedures writes', async () => {
    const { service } = setup();
    await expect(
      write(
        service,
        noteRequest({ entry: { kind: 'note', title: 'bad', body: '', sources: ['m404'] } })
      )
    ).rejects.toMatchObject({ code: 'UnknownRef' });
    await expect(
      write(
        service,
        proposalRequest({
          entry: {
            kind: 'proposal',
            title: 'bad evidence',
            body: '',
            sources: ['m00001'],
            audience: 'both',
            backends: ['codex'],
            evidence: ['m404'],
          },
        })
      )
    ).rejects.toMatchObject({ code: 'UnknownRef' });
    for (const kind of ['lesson', 'fact', 'procedure'] as const) {
      await expect(
        write(
          service,
          proposalRequest({
            entry: {
              kind,
              title: 'denied',
              body: '',
              sources: ['m00001'],
              audience: 'both',
              backends: ['codex'],
              evidence: ['m00001'],
            },
          })
        )
      ).rejects.toMatchObject({ code: 'ScopeDenied' });
    }
  });

  it('scans secrets before writing and never echoes the secret', async () => {
    const { service, projectRoot } = setup();
    const secret = `sk-${'A'.repeat(24)}`;
    let caught: unknown;
    try {
      await write(
        service,
        noteRequest({ entry: { kind: 'note', title: 'key', body: `更新了${secret}` } })
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MemoryError);
    expect((caught as MemoryError).code).toBe('SecretDetected');
    expect((caught as MemoryError).message).not.toContain(secret);
    expect(existsSync(join(projectRoot, 'notes', 'n0001.md'))).toBe(false);
  });
});

describe('decide, revoke and crash recovery', () => {
  it('accepts a proposal into a lesson, marks accepted_as, and is idempotent', async () => {
    const { service, projectRoot } = setup();
    const proposal = await write(service, proposalRequest());
    expect(proposal.proposal_created).toBe(true);

    const accepted = await service.decide('project', KEY, 'q0001', true);
    expect(accepted).toMatchObject({
      accepted: true,
      id: 'q0001',
      ref: `project:${KEY}:q0001`,
      proposal_ref: `project:${KEY}:q0001`,
      lesson_ref: `project:${KEY}:e0001`,
    });
    const lessonRead = await service.preciseRead(`project:${KEY}:e0001`);
    if (!('entry' in lessonRead)) throw new Error('expected lesson entry');
    expect(lessonRead.entry).toMatchObject({
      kind: 'lesson',
      status: 'active',
      title: '教训候选',
      body: '先写测试',
      audience: 'worker',
      backends: ['claude_code', 'codex'],
    });
    expect(lessonRead.entry.sources).toEqual(['m00001', `project:${KEY}:q0001`]);
    const proposalRead = await service.preciseRead(`project:${KEY}:q0001`);
    if (!('entry' in proposalRead)) throw new Error('expected proposal entry');
    expect(proposalRead.entry).toMatchObject({
      status: 'invalid',
      accepted_as: `project:${KEY}:e0001`,
    });

    const repeat = await service.decide('project', KEY, 'q0001', true);
    expect(repeat).toMatchObject({
      state: 'unchanged',
      accepted: true,
      lesson_ref: `project:${KEY}:e0001`,
    });
    expect(readdirSync(join(projectRoot, 'lessons'))).toEqual(['e0001.md']);

    await expect(service.decide('project', KEY, 'q0001', false)).rejects.toMatchObject({
      code: 'Conflict',
    });
    await expect(service.decide('project', KEY, 'n0001', true)).rejects.toMatchObject({
      code: 'InvalidArguments',
    });
    await expect(service.decide('project', KEY, 'q9999', true)).rejects.toMatchObject({
      code: 'UnknownRef',
    });
  });

  it('rejects a proposal and refuses a later accept', async () => {
    const { service, projectRoot } = setup();
    await write(service, proposalRequest());
    const rejected = await service.decide('project', KEY, 'q0001', false);
    expect(rejected).toMatchObject({ accepted: false, state: 'invalidated' });
    const read = await service.preciseRead(`project:${KEY}:q0001`);
    if (!('entry' in read)) throw new Error('expected proposal entry');
    expect(read.entry).toMatchObject({ status: 'invalid', rejected: true });
    expect(existsSync(join(projectRoot, 'lessons'))).toBe(false);
    const repeat = await service.decide('project', KEY, 'q0001', false);
    expect(repeat).toMatchObject({ state: 'unchanged', accepted: false });
    await expect(service.decide('project', KEY, 'q0001', true)).rejects.toMatchObject({
      code: 'Conflict',
    });
  });

  it('recovers an accept interrupted after the lesson file was written', async () => {
    const { service, projectRoot } = setup();
    await write(service, proposalRequest());
    const proposalRead = await service.preciseRead(`project:${KEY}:q0001`);
    if (!('entry' in proposalRead)) throw new Error('expected proposal entry');
    const orphan: MemoryEntry = {
      ...proposalRead.entry,
      id: 'e0001',
      kind: 'lesson',
      status: 'active',
      sources: [...proposalRead.entry.sources, `project:${KEY}:q0001`],
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    mkdirSync(join(projectRoot, 'lessons'), { recursive: true });
    writeFileSync(join(projectRoot, 'lessons', 'e0001.md'), encodeEntry(orphan));

    const accepted = await service.decide('project', KEY, 'q0001', true);
    expect(accepted).toMatchObject({
      accepted: true,
      lesson_ref: `project:${KEY}:e0001`,
    });
    expect(readdirSync(join(projectRoot, 'lessons'))).toEqual(['e0001.md']);
    const finalProposal = await service.preciseRead(`project:${KEY}:q0001`);
    expect('entry' in finalProposal && finalProposal.entry.accepted_as).toBe(
      `project:${KEY}:e0001`
    );
  });

  it('revokes user rules and lessons only and reports unchanged on repeats', async () => {
    const { service, projectRoot } = setup();
    await write(service, ruleRequest());
    await write(service, proposalRequest());
    await service.decide('project', KEY, 'q0001', true);

    const revokedRule = await service.revoke('global', undefined, 'u0001');
    expect(revokedRule).toMatchObject({ state: 'invalidated', ref: 'global:u0001' });
    const again = await service.revoke('global', undefined, 'u0001');
    expect(again).toMatchObject({ state: 'unchanged', ref: 'global:u0001' });
    const revokedLesson = await service.revoke('project', KEY, 'e0001');
    expect(revokedLesson).toMatchObject({ state: 'invalidated', ref: `project:${KEY}:e0001` });

    for (const ref of ['global:u0001', `project:${KEY}:e0001`]) {
      const [scope, keyOrId, maybeId] = ref.split(':');
      const id = scope === 'project' ? maybeId : keyOrId;
      const read =
        scope === 'project'
          ? await service.preciseRead(`project:${keyOrId}:${id}`)
          : await service.preciseRead(`global:${id}`);
      expect('entry' in read && read.entry.status).toBe('invalid');
    }
    await expect(service.revoke('project', KEY, 'n0001')).rejects.toMatchObject({
      code: 'InvalidArguments',
    });
    await expect(service.revoke('project', KEY, 'q0001')).rejects.toMatchObject({
      code: 'InvalidArguments',
    });
    await expect(service.revoke('project', KEY, 'e9999')).rejects.toMatchObject({
      code: 'UnknownRef',
    });
    expect(existsSync(join(projectRoot, 'lessons', 'e0001.md'))).toBe(true);
  });
});

describe('locking and path security', () => {
  it('maps a held memory.lock to Conflict and lets the retry succeed', async () => {
    const { service, projectRoot } = setup();
    mkdirSync(projectRoot, { recursive: true });
    writeFileSync(join(projectRoot, 'memory.lock'), '{"pid":1}');
    let caught: unknown;
    try {
      await write(service, noteRequest());
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MemoryError);
    expect((caught as MemoryError).code).toBe('Conflict');
    expect((caught as MemoryError).message).toContain('lock_held');
    expect(existsSync(join(projectRoot, 'notes', 'n0001.md'))).toBe(false);
    rmSync(join(projectRoot, 'memory.lock'));
    await expect(write(service, noteRequest())).resolves.toMatchObject({ id: 'n0001' });
  });

  it('rejects concurrent writers while a write holds the scope lock', async () => {
    const { service } = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const slow = service.write({ ...noteRequest(), created_session: 'session-1' }, async (ref) => {
      entered();
      await gate;
      return resolver()(ref);
    });
    await started;
    await expect(write(service, noteRequest())).rejects.toMatchObject({ code: 'Conflict' });
    release();
    await expect(slow).resolves.toMatchObject({ id: 'n0001' });
    await expect(write(service, noteRequest())).resolves.toMatchObject({ id: 'n0002' });
  });

  it('refuses symlinked storage and entry files without touching their targets', async () => {
    const { userData, service, projectRoot } = setup();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'memory-outside-')));
    roots.push(outside);
    mkdirSync(join(userData, 'knowledge-memory', 'projects'), { recursive: true });
    linkDirSync(outside, join(userData, 'knowledge-memory', 'projects', OTHER_KEY));
    await expect(write(service, noteRequest({ project_id: OTHER_KEY }))).rejects.toMatchObject({
      code: 'ScopeDenied',
    });
    expect(readdirSync(outside)).toEqual([]);

    await write(service, noteRequest());
    const target = join(outside, 'target.md');
    writeFileSync(target, 'outside');
    linkFileSync(target, join(projectRoot, 'notes', 'n0002.md'));
    await expect(service.preciseRead(`project:${KEY}:n0002`)).rejects.toMatchObject({
      code: 'ScopeDenied',
    });
    await expect(
      write(service, {
        scope: 'project',
        project_id: KEY,
        op: 'update',
        id: 'n0002',
        expected_hash: 'x',
        entry: { kind: 'note', title: 'x', body: 'y' },
      })
    ).rejects.toMatchObject({ code: 'ScopeDenied' });
    await expect(write(service, noteRequest())).resolves.toMatchObject({ id: 'n0003' });
    expect(readFileSync(target, 'utf8')).toBe('outside');
  });

  it('rejects malformed references and invalid scope keys', async () => {
    const { service } = setup();
    for (const ref of [
      '',
      'project:../x:n0001',
      `project:${KEY}:bad`,
      'm00001',
      'global:wiki/..',
    ]) {
      await expect(service.preciseRead(ref)).rejects.toMatchObject({ code: 'InvalidArguments' });
    }
    await expect(service.list('project', 'bad')).rejects.toMatchObject({
      code: 'InvalidArguments',
    });
    await expect(service.scanResident('bad')).rejects.toMatchObject({ code: 'InvalidArguments' });
  });
});

describe('scanResident, precise wiki reads and failure isolation', () => {
  it('returns active rules from both scopes, wiki metadata and failed rule refs without notes', async () => {
    const { userData, service, projectRoot, globalRoot } = setup();
    await write(service, ruleRequest());
    await write(service, ruleRequest({ scope: 'project', project_id: KEY, reason: '项目规则' }));
    await write(service, proposalRequest());
    await service.decide('project', KEY, 'q0001', true);
    await write(service, noteRequest());
    await write(
      service,
      ruleRequest({
        reason: 'worker only',
        entry: {
          ...(ruleRequest().entry as NonNullable<MemoryWriteRequest['entry']>),
          audience: 'worker',
        },
      })
    );
    mkdirSync(join(globalRoot, 'user-rules'), { recursive: true });
    writeFileSync(join(globalRoot, 'user-rules', 'u0003.md'), 'not frontmatter');

    const noteRaw = readFileSync(join(projectRoot, 'notes', 'n0001.md'), 'utf8');
    const page = `+++\ntitle = "Intro"\nsummary = "Test"\nlisted = true\nsources = ["project:${KEY}:n0001"]\n+++\nBody\n`;
    await service.commitWikiVersion({
      scope: 'project',
      projectKey: KEY,
      origin: 'manual',
      runId: 'r1',
      summary: 'test wiki',
      manifestRevision: 1,
      pages: { intro: page },
      consumed: { n0001: sha(noteRaw) },
    });

    const resident = await service.scanResident(KEY);
    expect(resident.rules.map((rule) => rule.ref)).toEqual([
      'global:u0001',
      'global:u0002',
      `project:${KEY}:u0001`,
      `project:${KEY}:e0001`,
    ]);
    expect(resident.failedRuleRefs).toEqual(['global:u0003']);
    expect(resident.warnings.some((warning) => warning.includes('global:u0003'))).toBe(true);
    expect(resident.wikis.map((wiki) => wiki.scope)).toEqual(['project']);
    expect(resident.wikis[0].meta.version).toBe(1);
    expect(resident.wikis[0].pages[0].slug).toBe('intro');

    await expect(service.preciseRead('global:u0003')).rejects.toMatchObject({
      code: 'InvalidFile',
    });
    // A symlinked notes directory is never enumerated by the hot resident path.
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'memory-notes-')));
    roots.push(outside);
    rmSync(join(projectRoot, 'notes'), { recursive: true, force: true });
    linkDirSync(outside, join(projectRoot, 'notes'));
    await expect(service.scanResident(KEY)).resolves.toMatchObject({
      failedRuleRefs: ['global:u0003'],
    });
    expect(userData).toBeTruthy();
  });

  it('reads wiki pages precisely and reports stale sources after a note changes', async () => {
    const { service, projectRoot } = setup();
    await write(service, noteRequest());
    const notePath = join(projectRoot, 'notes', 'n0001.md');
    const noteRaw = readFileSync(notePath, 'utf8');
    const page = `+++\ntitle = "Intro"\nsummary = "Test"\nlisted = true\nsources = ["project:${KEY}:n0001"]\n+++\nOriginal body\n`;
    await service.commitWikiVersion({
      scope: 'project',
      projectKey: KEY,
      origin: 'manual',
      runId: 'r1',
      summary: 'test wiki',
      manifestRevision: 1,
      pages: { intro: page },
      consumed: { n0001: sha(noteRaw) },
    });
    const fresh = await service.preciseRead(`project:${KEY}:wiki/intro`);
    if (!('slug' in fresh)) throw new Error('expected page');
    expect(fresh).toMatchObject({
      ref: `project:${KEY}:wiki/intro`,
      slug: 'intro',
      content_hash: sha(page),
      staleSources: [],
    });
    writeFileSync(notePath, `${noteRaw}\nchanged`);
    const stale = await service.preciseRead(`project:${KEY}:wiki/intro`);
    if (!('slug' in stale)) throw new Error('expected page');
    expect(stale.staleSources).toEqual([{ ref: `project:${KEY}:n0001`, reason: 'modified' }]);
    await expect(service.preciseRead(`project:${KEY}:wiki/missing`)).rejects.toMatchObject({
      code: 'UnknownRef',
    });
  });

  it('keeps rules when wiki CURRENT is corrupt and warns instead', async () => {
    const { service, projectRoot } = setup();
    await write(service, ruleRequest({ scope: 'project', project_id: KEY }));
    mkdirSync(join(projectRoot, 'wiki'), { recursive: true });
    writeFileSync(join(projectRoot, 'wiki', 'CURRENT'), '../x');
    const resident = await service.scanResident(KEY);
    expect(resident.rules.map((rule) => rule.ref)).toEqual([`project:${KEY}:u0001`]);
    expect(resident.wikis).toEqual([]);
    expect(resident.warnings.length).toBeGreaterThan(0);
  });
});

describe('read guards and write generation checks', () => {
  const manualRule = (id: string, body: string): MemoryEntry => ({
    id,
    scope: 'global',
    kind: 'user_rule',
    title: 'manual',
    body,
    status: 'active',
    sources: ['m00001'],
    created_session: 'manual',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    quote: 'x',
    quote_ref: 'm00001',
    why_long_term: 'w',
    audience: 'both',
    reason: 'r',
  });

  it('secret-scans and size-limits hand-edited entry files before resident or precise reads', async () => {
    const { service, globalRoot, projectRoot } = setup();
    await write(service, ruleRequest());
    const secret = `sk-${'B'.repeat(24)}`;
    const rulesDir = join(globalRoot, 'user-rules');
    writeFileSync(
      join(rulesDir, 'u0002.md'),
      encodeEntry({ ...manualRule('u0002', `更新了${secret}`), quote: '更新了' })
    );
    writeFileSync(
      join(rulesDir, 'u0003.md'),
      encodeEntry(manualRule('u0003', 'a'.repeat(4 * 1024 * 1024)))
    );

    const resident = await service.scanResident(KEY);
    expect(resident.rules.map((rule) => rule.ref)).toEqual(['global:u0001']);
    expect(resident.failedRuleRefs).toEqual(['global:u0002', 'global:u0003']);
    expect(resident.warnings).toHaveLength(2);
    await expect(service.preciseRead('global:u0002')).rejects.toMatchObject({
      code: 'SecretDetected',
    });
    await expect(service.preciseRead('global:u0003')).rejects.toMatchObject({
      code: 'InvalidFile',
    });

    await write(service, noteRequest());
    const notePath = join(projectRoot, 'notes', 'n0001.md');
    const note = await service.preciseRead(`project:${KEY}:n0001`);
    if (!('entry' in note)) throw new Error('expected note entry');
    const template = encodeEntry({ ...note.entry, body: '' });
    const bodyLength = 4 * 1024 * 1024 - Buffer.byteLength(template, 'utf8');
    const exact = `${template}${'c'.repeat(bodyLength)}`;
    expect(Buffer.byteLength(exact, 'utf8')).toBe(4 * 1024 * 1024);
    writeFileSync(notePath, exact);
    const boundary = await service.preciseRead(`project:${KEY}:n0001`);
    expect('entry' in boundary && boundary.entry.body.length).toBe(bodyLength);
  });

  it('aborts create/update before rename when assertCurrent fails and cleans temp files', async () => {
    const { service, projectRoot } = setup();
    const notesDir = join(projectRoot, 'notes');
    const request = { ...noteRequest(), created_session: 'session-1' };
    await expect(
      service.write(request, resolver(), () => {
        throw new Error('generation lost');
      })
    ).rejects.toThrow('generation lost');
    expect(existsSync(join(notesDir, 'n0001.md'))).toBe(false);
    expect(
      existsSync(notesDir) ? readdirSync(notesDir).filter((name) => name.includes('.tmp')) : []
    ).toEqual([]);

    let checks = 0;
    const created = await service.write(request, resolver(), () => {
      checks += 1;
    });
    expect(checks).toBe(1);
    const before = readFileSync(join(notesDir, 'n0001.md'), 'utf8');
    await expect(
      service.write(
        {
          scope: 'project',
          project_id: KEY,
          op: 'update',
          id: 'n0001',
          expected_hash: created.content_hash,
          entry: { kind: 'note', title: 'new', body: 'body two' },
          created_session: 'session-1',
        },
        resolver(),
        () => {
          throw new Error('stale generation');
        }
      )
    ).rejects.toThrow('stale generation');
    expect(readFileSync(join(notesDir, 'n0001.md'), 'utf8')).toBe(before);
    expect(readdirSync(notesDir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('checks assertCurrent after async source resolution so a revoked generation cannot commit', async () => {
    const { service, projectRoot } = setup();
    let valid = true;
    let checks = 0;
    await expect(
      service.write(
        { ...noteRequest(), created_session: 'session-1' },
        async (ref) => {
          valid = false;
          return resolver()(ref);
        },
        () => {
          checks += 1;
          if (!valid) throw new Error('generation revoked');
        }
      )
    ).rejects.toThrow('generation revoked');
    expect(checks).toBe(1);
    expect(existsSync(join(projectRoot, 'notes', 'n0001.md'))).toBe(false);
  });
});
