import { describe, expect, it } from 'vitest';

import { MemoryError, type MemoryWriteRequest } from './types';
import { parseMemoryWriteRequest, validateWrite } from './validate';

const noteCreate: MemoryWriteRequest = {
  scope: 'project',
  project_id: 'proj-1',
  op: 'create',
  entry: { kind: 'note', title: 'scratch', body: 'hello', sources: ['m00001'] },
};

const ruleCreate: MemoryWriteRequest = {
  scope: 'global',
  op: 'create',
  reason: '用户明确要求',
  entry: {
    kind: 'user_rule',
    title: '不要推送 main',
    body: '发布前确认',
    sources: ['m00001'],
    quote: '不要直接推 main',
    quote_ref: 's1234/m00002',
    why_long_term: '长期发布纪律',
    audience: 'both',
  },
};

const proposalCreate: MemoryWriteRequest = {
  scope: 'project',
  project_id: 'proj-1',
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
};

function expectCode(fn: () => unknown, code: string, message?: RegExp) {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(MemoryError);
  expect((caught as MemoryError).code).toBe(code);
  if (message) expect((caught as MemoryError).message).toMatch(message);
}

describe('parseMemoryWriteRequest', () => {
  it('rejects non-roundtrippable Unicode and references outside the kind contract', () => {
    for (const change of [{ body: 'a\ud800b' }, { title: 'a\udc00' }])
      expectCode(
        () => parseMemoryWriteRequest({ ...noteCreate, entry: { ...noteCreate.entry, ...change } }),
        'InvalidArguments'
      );
    for (const change of [{ quote_ref: 'not-a-ref' }, { quote: 'text' }, { why_long_term: 'why' }])
      expectCode(
        () =>
          parseMemoryWriteRequest({
            ...proposalCreate,
            entry: { ...proposalCreate.entry, ...change },
          }),
        'InvalidArguments'
      );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...ruleCreate,
          entry: { ...ruleCreate.entry, evidence: ['invalid'] },
        }),
      'InvalidArguments'
    );
  });
  it('accepts the three live write contracts without adding absent optional keys', () => {
    expect(parseMemoryWriteRequest(noteCreate)).toEqual(noteCreate);
    expect(parseMemoryWriteRequest(ruleCreate)).toEqual(ruleCreate);
    expect(parseMemoryWriteRequest(proposalCreate)).toEqual(proposalCreate);
    const minimal = parseMemoryWriteRequest({
      scope: 'project',
      op: 'create',
      entry: { kind: 'note', title: 't', body: '' },
    });
    expect('project_id' in minimal).toBe(false);
    expect('reason' in minimal).toBe(false);
    expect('sources' in (minimal.entry ?? {})).toBe(false);
  });

  it('rejects non-objects, unknown fields and wrong types with field paths', () => {
    for (const raw of [null, undefined, [], 'x', 1]) {
      expectCode(() => parseMemoryWriteRequest(raw), 'InvalidArguments');
    }
    expectCode(
      () => parseMemoryWriteRequest({ ...noteCreate, extra: true }),
      'InvalidArguments',
      /extra/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...noteCreate,
          entry: { ...noteCreate.entry, status: 'active' },
        }),
      'InvalidArguments',
      /entry\.status/
    );
    expectCode(
      () => parseMemoryWriteRequest({ ...noteCreate, op: 'remove' }),
      'InvalidArguments',
      /op/
    );
    expectCode(
      () => parseMemoryWriteRequest({ ...noteCreate, scope: 'team' }),
      'InvalidArguments',
      /scope/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...noteCreate,
          entry: { ...noteCreate.entry, sources: 'm00001' },
        }),
      'InvalidArguments',
      /entry\.sources/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...noteCreate,
          entry: { ...noteCreate.entry, sources: [''] },
        }),
      'InvalidArguments',
      /entry\.sources\[0\]/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({ ...ruleCreate, entry: { ...ruleCreate.entry, audience: 'all' } }),
      'InvalidArguments',
      /entry\.audience/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...noteCreate,
          entry: { ...noteCreate.entry, title: 1 },
        }),
      'InvalidArguments',
      /entry\.title/
    );
  });

  it('enforces note-only project scope and rejects every rule/proposal field on a note', () => {
    expectCode(
      () => parseMemoryWriteRequest({ ...noteCreate, scope: 'global', project_id: undefined }),
      'ScopeDenied'
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...noteCreate,
          op: 'update',
          id: 'n0001',
          expected_hash: 'h',
          entry: noteCreate.entry,
          scope: 'global',
          project_id: undefined,
        }),
      'ScopeDenied'
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          scope: 'global',
          op: 'invalidate',
          id: 'n0001',
          expected_hash: 'h',
        }),
      'ScopeDenied'
    );
    for (const [field, value] of [
      ['applies', 'all'],
      ['quote', 'q'],
      ['quote_ref', 'm00002'],
      ['why_long_term', 'why'],
      ['audience', 'main'],
      ['backends', ['codex']],
      ['evidence', ['m00001']],
    ] as const) {
      expectCode(
        () =>
          parseMemoryWriteRequest({
            ...noteCreate,
            entry: { ...noteCreate.entry, [field]: value },
          }),
        'InvalidArguments',
        new RegExp(`entry\\.${field}`)
      );
    }
  });

  it('validates note title length/control characters and body', () => {
    expectCode(
      () =>
        parseMemoryWriteRequest({ ...noteCreate, entry: { ...noteCreate.entry, title: '   ' } }),
      'InvalidArguments',
      /entry\.title/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...noteCreate,
          entry: { ...noteCreate.entry, title: 'a'.repeat(81) },
        }),
      'InvalidArguments',
      /entry\.title/
    );
    expect(
      parseMemoryWriteRequest({
        ...noteCreate,
        entry: { ...noteCreate.entry, title: 'a'.repeat(80) },
      })
    ).toBeTruthy();
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...noteCreate,
          entry: { ...noteCreate.entry, title: 'bad\nline' },
        }),
      'InvalidArguments',
      /entry\.title/
    );
    expectCode(
      () => parseMemoryWriteRequest({ ...noteCreate, entry: { ...noteCreate.entry, body: 1 } }),
      'InvalidArguments',
      /entry\.body/
    );
  });

  it('创建时先指出应省略的字段，不引导调用方编造 ID 或哈希', () => {
    for (const fields of [{ id: 'new' }, { expected_hash: ' ' }, { id: 1, expected_hash: 2 }]) {
      expectCode(
        () => parseMemoryWriteRequest({ ...noteCreate, ...fields }),
        'InvalidArguments',
        /create.*omit id.*expected_hash/i
      );
    }
    expect(
      parseMemoryWriteRequest({ ...noteCreate, id: undefined, expected_hash: undefined })
    ).toEqual(noteCreate);
  });

  it('修改时只接受真实短 ID，不接受完整引用或多余前导零', () => {
    const update = { ...noteCreate, op: 'update', expected_hash: 'h', id: 'n0001' };
    expect(parseMemoryWriteRequest(update)).toEqual(update);
    for (const id of ['project:proj-1:n0001', 'n00001']) {
      expectCode(
        () => parseMemoryWriteRequest({ ...update, id }),
        'InvalidArguments',
        /memory ID.*n0001/i
      );
    }
  });

  it('validates create/update/invalidate envelope and identifiers', () => {
    expectCode(
      () => parseMemoryWriteRequest({ ...noteCreate, id: 'n0001' }),
      'InvalidArguments',
      /id/
    );
    expectCode(
      () => parseMemoryWriteRequest({ ...noteCreate, expected_hash: 'h' }),
      'InvalidArguments',
      /expected_hash/
    );
    expectCode(
      () => parseMemoryWriteRequest({ ...noteCreate, entry: undefined }),
      'InvalidArguments',
      /entry/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          scope: 'project',
          op: 'update',
          id: 'n0001',
          entry: noteCreate.entry,
        }),
      'InvalidArguments',
      /expected_hash/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          scope: 'project',
          op: 'update',
          expected_hash: 'h',
          entry: noteCreate.entry,
        }),
      'InvalidArguments',
      /id/
    );
    for (const id of ['', 'n', 'n001', 'n0000', 'x0001', 'n0001a', 'n-001']) {
      expectCode(
        () =>
          parseMemoryWriteRequest({
            scope: 'project',
            op: 'invalidate',
            id,
            expected_hash: 'h',
          }),
        'InvalidArguments',
        /id/
      );
    }
    expectCode(
      () =>
        parseMemoryWriteRequest({
          scope: 'project',
          op: 'invalidate',
          id: 'n0001',
          expected_hash: 'h',
          entry: noteCreate.entry,
        }),
      'InvalidArguments',
      /entry/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          scope: 'project',
          op: 'update',
          id: 'q0001',
          expected_hash: 'h',
          entry: noteCreate.entry,
        }),
      'InvalidArguments',
      /entry\.kind/
    );
    const withoutProject = parseMemoryWriteRequest({ ...noteCreate, project_id: undefined });
    expect('project_id' in withoutProject).toBe(false);
    expect(withoutProject).toEqual({
      scope: 'project',
      op: 'create',
      entry: noteCreate.entry,
    });
  });

  it('validates project_id and allows project scope omission', () => {
    expectCode(
      () => parseMemoryWriteRequest({ ...noteCreate, scope: 'global', project_id: 'proj-1' }),
      'InvalidArguments',
      /project_id/
    );
    for (const project_id of ['', ' ', '../x', 'a/b', 'a\\b', '.', '..', 'bad\u0000id']) {
      expectCode(
        () => parseMemoryWriteRequest({ ...noteCreate, project_id }),
        'InvalidArguments',
        /omit project_id/i
      );
    }
    const omitted = parseMemoryWriteRequest({ ...noteCreate, project_id: undefined });
    expect('project_id' in omitted).toBe(false);
  });

  it('enforces user_rule create-only and all mandatory fields', () => {
    for (const op of ['update', 'invalidate'] as const) {
      expectCode(
        () =>
          parseMemoryWriteRequest({
            scope: 'global',
            op,
            id: 'u0001',
            expected_hash: 'h',
            ...(op === 'update' ? { entry: ruleCreate.entry } : {}),
            reason: 'r',
          }),
        'ScopeDenied',
        /user rule/i
      );
    }
    expectCode(
      () =>
        parseMemoryWriteRequest({
          scope: 'global',
          op: 'update',
          id: 'u0001',
          expected_hash: 'h',
          entry: { ...ruleCreate.entry, kind: 'note' },
        }),
      'ScopeDenied'
    );
    for (const field of [
      'quote',
      'quote_ref',
      'why_long_term',
      'audience',
      'sources',
      'reason',
    ] as const) {
      if (field === 'reason') {
        expectCode(
          () => parseMemoryWriteRequest({ ...ruleCreate, reason: '  ' }),
          'InvalidArguments',
          /reason/
        );
      } else {
        const entry = { ...ruleCreate.entry } as Record<string, unknown>;
        delete entry[field];
        expectCode(
          () =>
            parseMemoryWriteRequest({
              ...ruleCreate,
              entry: entry as unknown as MemoryWriteRequest['entry'],
            }),
          'InvalidArguments',
          new RegExp(`entry\\.${field}`)
        );
      }
    }
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...ruleCreate,
          entry: { ...ruleCreate.entry, sources: [] },
        }),
      'InvalidArguments',
      /entry\.sources/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...ruleCreate,
          entry: { ...ruleCreate.entry, why_long_term: ' ' },
        }),
      'InvalidArguments',
      /entry\.why_long_term/
    );
  });

  it('enforces proposal required fields, backend list and archived/lesson denial', () => {
    for (const field of ['audience', 'backends', 'evidence', 'sources', 'reason'] as const) {
      if (field === 'reason') {
        expectCode(
          () => parseMemoryWriteRequest({ ...proposalCreate, reason: '' }),
          'InvalidArguments',
          /reason/
        );
      } else {
        const entry = { ...proposalCreate.entry } as Record<string, unknown>;
        delete entry[field];
        expectCode(
          () =>
            parseMemoryWriteRequest({
              ...proposalCreate,
              entry: entry as unknown as MemoryWriteRequest['entry'],
            }),
          'InvalidArguments',
          new RegExp(`entry\\.${field}`)
        );
      }
    }
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...proposalCreate,
          entry: { ...proposalCreate.entry, backends: ['unknown'] },
        }),
      'InvalidArguments',
      /entry\.backends/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...proposalCreate,
          entry: { ...proposalCreate.entry, backends: [] },
        }),
      'InvalidArguments',
      /entry\.backends/
    );
    expectCode(
      () =>
        parseMemoryWriteRequest({
          ...proposalCreate,
          entry: { ...proposalCreate.entry, evidence: [] },
        }),
      'InvalidArguments',
      /entry\.evidence/
    );
    expect(
      parseMemoryWriteRequest({ ...proposalCreate, scope: 'global', project_id: undefined })
    ).toBeTruthy();
    for (const kind of ['lesson', 'fact', 'procedure'] as const) {
      expectCode(
        () =>
          parseMemoryWriteRequest({
            ...proposalCreate,
            entry: { ...proposalCreate.entry, kind },
          }),
        'ScopeDenied',
        new RegExp(kind)
      );
    }
    for (const id of ['u0001', 'e0001', 'f0001', 'p0001']) {
      expectCode(
        () =>
          parseMemoryWriteRequest({
            scope: 'project',
            op: 'invalidate',
            id,
            expected_hash: 'h',
            reason: 'r',
          }),
        'ScopeDenied'
      );
    }
    expectCode(
      () =>
        parseMemoryWriteRequest({
          scope: 'project',
          op: 'invalidate',
          id: 'q0001',
          expected_hash: 'h',
        }),
      'InvalidArguments',
      /reason/
    );
  });

  it('accepts proposal update with matching id prefix and requires reason', () => {
    const req: MemoryWriteRequest = {
      scope: 'project',
      project_id: 'proj-1',
      op: 'update',
      id: 'q0001',
      expected_hash: 'hash',
      reason: 'update',
      entry: proposalCreate.entry,
    };
    expect(parseMemoryWriteRequest(req)).toEqual(req);
    expectCode(
      () => parseMemoryWriteRequest({ ...req, reason: undefined }),
      'InvalidArguments',
      /reason/
    );
  });
});

describe('validateWrite', () => {
  it('re-parses raw input and returns void for valid requests', () => {
    expect(validateWrite(noteCreate)).toBeUndefined();
    expect(validateWrite(ruleCreate)).toBeUndefined();
    expect(validateWrite(proposalCreate)).toBeUndefined();
    expectCode(() => validateWrite(null as unknown as MemoryWriteRequest), 'InvalidArguments');
    const bad = { ...noteCreate, entry: { ...noteCreate.entry, extra: 1 } };
    expectCode(() => validateWrite(bad as MemoryWriteRequest), 'InvalidArguments');
    expectCode(
      () =>
        validateWrite({
          ...noteCreate,
          entry: { kind: 'note', title: 'scratch', body: 'hello', applies: 'x' },
        }),
      'InvalidArguments',
      /entry\.applies/
    );
  });

  it('requires the exact quote substring of a real user input when quoteSource is given', () => {
    validateWrite(ruleCreate, { isRealUserInput: true, text: '请记住：不要直接推 main，谢谢' });
    expectCode(
      () => validateWrite(ruleCreate, { isRealUserInput: false, text: '不要直接推 main' }),
      'InvalidArguments',
      /real user/i
    );
    expectCode(
      () => validateWrite(ruleCreate, { isRealUserInput: true, text: '不要直接推 MAIN' }),
      'InvalidArguments',
      /quote/
    );
    expectCode(
      () => validateWrite(ruleCreate, { isRealUserInput: true, text: '不要直接推main' }),
      'InvalidArguments'
    );
    expectCode(
      () => validateWrite(ruleCreate, { isRealUserInput: true, text: '不要直接 推 main' }),
      'InvalidArguments'
    );
  });
});
