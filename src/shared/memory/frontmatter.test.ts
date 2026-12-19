import { describe, expect, it } from 'vitest';

import { decodeEntry, decodeWikiPage, encodeEntry, encodeWikiPage } from './frontmatter';
import { type MemoryEntry, MemoryError, type WikiPageHeader } from './types';

const entry: MemoryEntry = {
  id: 'u0001',
  scope: 'project',
  kind: 'user_rule',
  title: '不要推送 main',
  body: '第一行\n第二行\n+++\n依然属于正文',
  sources: ['m00001'],
  status: 'active',
  quote: '不要直接推 main',
  quote_ref: 's1234/m00002',
  why_long_term: '长期发布纪律',
  applies: '发布任务',
  audience: 'both',
  backends: ['claude_code', 'codex'],
  evidence: ['m00001', 'global:wiki/release'],
  created_session: 'session-1',
  created_at: '2026-01-02T03:04:05.000Z',
  updated_at: '2026-01-02T03:04:05.000Z',
  reason: '用户明确要求',
  accepted_as: 'global:u0009',
  rejected: false,
};

describe('entry frontmatter', () => {
  it('encodes and decodes every field with body preserved byte for byte', () => {
    expect(decodeEntry(encodeEntry(entry))).toEqual(entry);
  });

  it('round-trips a minimal note and preserves CRLF body and empty body', () => {
    const note: MemoryEntry = {
      id: 'n0001',
      scope: 'project',
      kind: 'note',
      title: 'scratch',
      body: 'a\r\nb\r\n',
      sources: [],
      status: 'invalid',
      created_session: '',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    };
    expect(decodeEntry(encodeEntry(note))).toEqual(note);
    const empty = { ...note, body: '' };
    expect(decodeEntry(encodeEntry(empty))).toEqual(empty);
  });

  it('accepts a UTF-8 BOM and escapes quoted TOML strings deterministically', () => {
    const tricky = { ...entry, title: '引号 " 与反斜杠 \\ 以及换行\n' };
    const raw = encodeEntry(tricky);
    expect(raw.startsWith('+++\n')).toBe(true);
    expect(decodeEntry(`\ufeff${raw}`)).toEqual(tricky);
    expect(encodeEntry(tricky)).toBe(raw);
  });

  it('rejects malformed delimiters and invalid TOML as InvalidFile', () => {
    for (const bad of ['', 'not frontmatter', '+++\nid = "x"\n', '+++\nbroken = [\n+++\nbody']) {
      expect(() => decodeEntry(bad)).toThrow(MemoryError);
      try {
        decodeEntry(bad);
      } catch (error) {
        expect((error as MemoryError).code).toBe('InvalidFile');
      }
    }
  });

  it('denies unknown keys and wrong field types', () => {
    const raw = encodeEntry(entry);
    for (const header of [
      'extra = 1\n',
      'id = "n0001"\nkind = "note"\nscope = "project"\ntitle = "t"\nstatus = "active"\nsources = []\ncreated_session = ""\ncreated_at = "t"\nupdated_at = "t"\nunknown = true\n',
      'id = "n0001"\nkind = "mystery"\nscope = "project"\ntitle = "t"\nstatus = "active"\nsources = []\ncreated_session = ""\ncreated_at = "t"\nupdated_at = "t"\n',
      'id = "n0001"\nkind = "note"\nscope = "project"\ntitle = "t"\nstatus = "active"\nsources = [1]\ncreated_session = ""\ncreated_at = "t"\nupdated_at = "t"\n',
      'id = "n0001"\nkind = "note"\nscope = "project"\ntitle = "t"\nstatus = "active"\nsources = []\ncreated_session = ""\ncreated_at = "t"\nupdated_at = "t"\nrejected = "yes"\n',
      'kind = "note"\nscope = "project"\ntitle = "t"\nstatus = "active"\nsources = []\ncreated_session = ""\ncreated_at = "t"\nupdated_at = "t"\n',
    ]) {
      expect(() => decodeEntry(`+++\n${header}+++\nbody`)).toThrowError(MemoryError);
      expect(() =>
        decodeEntry(raw.replace('kind = "user_rule"', 'kind = "user_rule"\nunknown = 1'))
      ).toThrow();
    }
  });
});

describe('wiki page frontmatter', () => {
  const header: WikiPageHeader = {
    title: '发布流程',
    summary: '一句话摘要 " 含引号',
    listed: true,
    sources: ['project:k:n0001', 'project:k:wiki/other'],
  };

  it('round-trips header and body without touching body lines', () => {
    const raw = encodeWikiPage(header, 'line1\n+++\nline3');
    expect(decodeWikiPage(raw)).toEqual({ header, body: 'line1\n+++\nline3' });
  });

  it('defaults optional wiki fields like legacy pages and rejects unknown keys', () => {
    expect(decodeWikiPage('+++\ntitle = "only"\n+++\nbody')).toEqual({
      header: { title: 'only', summary: '', listed: false, sources: [] },
      body: 'body',
    });
    expect(() => decodeWikiPage('+++\ntitle = "x"\nextra = 1\n+++\n')).toThrowError(MemoryError);
    expect(() => decodeWikiPage('+++\nsummary = "x"\n+++\n')).toThrowError(MemoryError);
    expect(() => decodeWikiPage('+++\ntitle = "x"\nlisted = "true"\n+++\n')).toThrowError(
      MemoryError
    );
    expect(() => decodeWikiPage('+++\ntitle = "x"\nsources = "m1"\n+++\n')).toThrowError(
      MemoryError
    );
  });
});
