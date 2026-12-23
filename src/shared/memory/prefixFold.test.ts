import { describe, expect, it } from 'vitest';

import {
  capPageChanges,
  computeMemoryChanges,
  diffWikiPages,
  ERROR_CHAR_CAP,
  foldNotifiedState,
  GLOBAL_REDACTED,
  isMemoryChanges,
  isMemoryPrefix,
  type MemoryChange,
  type MemoryPrefix,
  PAGE_SLUG_CAP,
  redactMemoryChanges,
  renderMemoryChangeNotice,
  renderMemorySnapshot,
  residentBasis,
  SECRET_MASKED_ERROR,
  SECRET_MASKED_SUMMARY,
  SUMMARY_CHAR_CAP,
  sanitizeNoticeText,
  UNRECOGNIZED_NOTICE,
  WIKI_LINE_CHAR_CAP,
} from './prefixFold';
import type {
  Audience,
  MemoryEntry,
  MemoryResident,
  ResidentWiki,
  StoredEntry,
  StoredPage,
  WikiPageHeader,
} from './types';

const H = (c: string) => c.repeat(64);
const H1 = H('1');
const H2 = H('2');
const CV1 = H('a');
const CV2 = H('b');

function stored(
  id: string,
  refScope: string,
  overrides: Partial<MemoryEntry> = {},
  contentHash: string = H1
): StoredEntry {
  const entry: MemoryEntry = {
    id,
    scope: refScope === 'global' ? 'global' : 'project',
    kind: id.startsWith('e') ? 'lesson' : 'user_rule',
    title: 'title',
    body: 'body',
    sources: [],
    status: 'active',
    created_session: 'session',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
  return {
    entry,
    ref: `${refScope}:${id}`,
    content_hash: contentHash,
    raw: `raw-${id}`,
  };
}

function wikiPage(
  scope: string,
  projectKey: string | undefined,
  slug: string,
  title: string,
  summary: string,
  listed = true,
  contentHash = H('c')
): StoredPage {
  const header: WikiPageHeader = { title, summary, listed, sources: [] };
  return {
    ref: `${scope === 'global' ? 'global' : `project:${projectKey}`}:wiki/${slug}`,
    slug,
    header,
    body: `body-${slug}`,
    raw: `raw-${slug}`,
    content_hash: contentHash,
    staleSources: [],
  };
}

function residentWiki(
  scope: 'global' | 'project',
  projectKey: string | undefined,
  version: number,
  contentVersion: string,
  summary: string,
  pages: StoredPage[]
): ResidentWiki {
  return {
    scope,
    ...(projectKey === undefined ? {} : { projectKey }),
    meta: {
      version,
      content_version: contentVersion,
      origin: 'test',
      run_id: 'run',
      manifest_revision: 1,
      summary,
      published_at: '2026-01-01T00:00:00.000Z',
    },
    pages,
    consumed: {},
  };
}

function resident(overrides: Partial<MemoryResident> = {}): MemoryResident {
  return { rules: [], wikis: [], warnings: [], failedRuleRefs: [], ...overrides };
}

it('uses manual rule bodies in snapshots and notices, but prefers real quotes', () => {
  const current = resident({
    rules: [
      stored('u0001', 'global', { audience: 'both', body: '手动录入' }),
      stored('u0002', 'global', { audience: 'main', quote: '', body: '空引文' }),
      stored('u0003', 'global', { audience: 'both', quote: '用户原话', body: '模型转述' }),
    ],
  });
  const snapshot = renderMemorySnapshot(current);
  for (const text of ['手动录入', '空引文', '用户原话']) expect(snapshot).toContain(text);
  expect(snapshot).not.toContain('模型转述');
  expect(computeMemoryChanges(residentBasis(resident()), current, [])).toMatchObject([
    { action: 'added', ref: 'global:u0001', text: '手动录入' },
    { action: 'added', ref: 'global:u0002', text: '空引文' },
    { action: 'added', ref: 'global:u0003', text: '用户原话' },
  ]);
});

function sampleResident() {
  return resident({
    rules: [
      stored('u0001', 'global', {
        audience: 'both',
        quote: '不要推送 main',
        applies: '发布任务',
      }),
      stored(
        'e0001',
        'project:proj',
        {
          audience: 'main',
          body: '先写测试',
          applies: '所有任务',
        },
        H2
      ),
      stored('u0002', 'global', { audience: 'worker', quote: '只给子代理' }),
      stored('u0003', 'project:proj', { audience: 'worker', quote: '项目子代理专用' }),
    ],
    wikis: [
      residentWiki('global', undefined, 1, CV1, 'global summary', [
        wikiPage('global', undefined, 'release', '发布', '说明', true, H('c')),
        wikiPage('global', undefined, 'hidden', '隐藏', '不展示', false, H('d')),
      ]),
      residentWiki('project', 'proj', 2, CV2, 'project summary', [
        wikiPage('project', 'proj', 'flow', '流程', '项目说明', true, H('e')),
      ]),
    ],
  });
}

describe('renderMemorySnapshot and residentBasis', () => {
  it('renders main/both rules and listed wiki TOC, skipping empty sections and worker rules', () => {
    const snapshot = renderMemorySnapshot(sampleResident());
    expect(snapshot).toBe(
      [
        '<memory_snapshot>',
        '[user_rules]',
        '[{"ref":"global:u0001","scope":"global","text":"不要推送 main","applies":"发布任务"}]',
        '[accepted_lessons]',
        '[{"ref":"project:proj:e0001","scope":"project:proj","text":"先写测试","applies":"所有任务"}]',
        '[global_wiki]',
        '- [发布](global:wiki/release) — 说明',
        '[project_wiki]',
        'project:proj',
        '- [流程](project:proj:wiki/flow) — 项目说明',
        '</memory_snapshot>',
      ].join('\n')
    );
    expect(snapshot).not.toContain('只给子代理');
    expect(snapshot).not.toContain('项目子代理专用');
    expect(snapshot).not.toContain('不展示');
  });

  it('returns an empty string when every section is empty', () => {
    expect(renderMemorySnapshot(resident())).toBe('');
    expect(
      renderMemorySnapshot(
        resident({ rules: [stored('u0001', 'global', { audience: 'worker', quote: 'x' })] })
      )
    ).toBe('');
  });

  it('captures a JSON-serializable basis with rule hashes, wiki content versions and sections', () => {
    const input = sampleResident();
    const basis = residentBasis(input);
    expect(basis.rules).toEqual([
      {
        ref: 'global:u0001',
        scope: 'global',
        kind: 'user_rule',
        text: '不要推送 main',
        content_hash: H1,
        applies: '发布任务',
      },
      {
        ref: 'project:proj:e0001',
        scope: 'project:proj',
        kind: 'lesson',
        text: '先写测试',
        content_hash: H2,
        applies: '所有任务',
      },
    ]);
    expect(basis.wikis).toEqual({
      global: {
        content_version: CV1,
        pages: [
          { slug: 'release', content_hash: H('c') },
          { slug: 'hidden', content_hash: H('d') },
        ],
      },
      'project:proj': {
        content_version: CV2,
        pages: [{ slug: 'flow', content_hash: H('e') }],
      },
    });
    expect(basis.sections.map(([name]) => name)).toEqual([
      'user_rules',
      'accepted_lessons',
      'global_wiki',
      'project_wiki',
    ]);
    expect(JSON.parse(JSON.stringify(basis))).toEqual(basis);
    const prefix: MemoryPrefix = {
      state: 'frozen',
      text: renderMemorySnapshot(input),
      basis,
      since: 12,
    };
    expect(isMemoryPrefix(prefix)).toBe(true);
    expect(isMemoryPrefix({ ...prefix, extra: true })).toBe(false);
  });

  it('marks a missing lesson applies as an empty string and keeps units consistent', () => {
    const input = resident({
      rules: [
        stored('e0001', 'project:proj', {
          audience: 'main',
          body: '教训正文',
          applies: undefined,
        }),
      ],
    });
    expect(residentBasis(input).rules[0].applies).toBe('');
    expect(renderMemorySnapshot(input)).toContain(
      '{"ref":"project:proj:e0001","scope":"project:proj","text":"教训正文","applies":""}'
    );
  });
});

describe('isMemoryPrefix and isMemoryChanges strict validation', () => {
  const basis = residentBasis(sampleResident());

  it('accepts every valid prefix state', () => {
    expect(isMemoryPrefix({ state: 'unfrozen' })).toBe(true);
    expect(isMemoryPrefix({ state: 'frozen_empty', basis, since: 0 })).toBe(true);
    expect(isMemoryPrefix({ state: 'frozen', text: 'x', basis, since: 7 })).toBe(true);
  });

  it('rejects extra fields, missing fields and malformed basis data', () => {
    const bad: unknown[] = [
      null,
      [],
      { state: 'other' },
      { state: 'unfrozen', basis },
      { state: 'frozen_empty', basis },
      { state: 'frozen_empty', basis, since: -1 },
      { state: 'frozen_empty', basis, since: 1.5 },
      { state: 'frozen', basis, since: 0 },
      { state: 'frozen', text: 3, basis, since: 0 },
      {
        state: 'frozen_empty',
        basis: { ...basis, extra: 1 },
        since: 0,
      },
      {
        state: 'frozen_empty',
        basis: { ...basis, rules: [{ ...basis.rules[0], kind: 'lesson' }] },
        since: 0,
      },
      {
        state: 'frozen_empty',
        basis: { ...basis, rules: [{ ...basis.rules[0], scope: 'project:proj' }] },
        since: 0,
      },
      {
        state: 'frozen_empty',
        basis: { ...basis, rules: [{ ...basis.rules[0], extra: 1 }] },
        since: 0,
      },
      {
        state: 'frozen_empty',
        basis: { ...basis, sections: [['only-one']] },
        since: 0,
      },
      {
        state: 'frozen_empty',
        basis: { ...basis, sections: [[1, 'x']] },
        since: 0,
      },
      {
        state: 'frozen_empty',
        basis: {
          ...basis,
          wikis: {
            global: { content_version: CV1, pages: [{ slug: 'Bad_Slug', content_hash: H1 }] },
          },
        },
        since: 0,
      },
      {
        state: 'frozen_empty',
        basis: { ...basis, wikis: { 'project:': { content_version: CV1 } } },
        since: 0,
      },
    ];
    for (const value of bad) expect(isMemoryPrefix(value)).toBe(false);
  });

  it('accepts valid rule and wiki changes including capped page details', () => {
    const changes: MemoryChange[] = [
      {
        kind: 'rule',
        ref: 'project:proj:u0001',
        action: 'added',
        content_hash: H1,
        text: '新规则',
        applies: '发布',
      },
      { kind: 'rule', ref: 'global:e0002', action: 'removed' },
      {
        kind: 'wiki',
        ref: 'project:proj',
        action: 'updated',
        content_hash: CV2,
        version: 3,
        text: '摘要',
        pages: {
          added: ['a0', 'a1', 'a2', 'a3'],
          updated: ['u0', 'u1'],
          removed: ['r0', 'r1'],
          more: 2,
        },
      },
      {
        kind: 'wiki',
        ref: 'global',
        action: 'updated',
        version: 1,
      },
      { kind: 'wiki', ref: 'global', action: 'removed' },
    ];
    expect(isMemoryChanges(changes)).toBe(true);
  });

  it('rejects forged fields, bad refs, non-rule ids, uncapped or inconsistent tuples', () => {
    const baseRule: MemoryChange = {
      kind: 'rule',
      ref: 'global:u0001',
      action: 'updated',
      content_hash: H1,
      text: '规则',
    };
    const baseWiki: MemoryChange = {
      kind: 'wiki',
      ref: 'project:proj',
      action: 'updated',
      content_hash: CV1,
      version: 2,
      text: '摘要',
      pages: { added: ['a'], updated: [], removed: [], more: 0 },
    };
    const bad: unknown[] = [
      null,
      {},
      [null],
      [{ ...baseRule, action: 'deleted' }],
      [{ ...baseRule, extra: true }],
      [{ ...baseRule, ref: 'project:proj:n0001' }],
      [{ ...baseRule, ref: 'u0001' }],
      [{ ...baseRule, text: undefined }],
      [{ ...baseRule, action: 'removed' }],
      [{ ...baseRule, content_hash: '' }],
      [{ kind: 'rule', ref: 'global:u0001', action: 'removed', text: 'x' }],
      [{ ...baseWiki, ref: 'other' }],
      [{ ...baseWiki, version: 0 }],
      [{ ...baseWiki, version: '2' }],
      [{ ...baseWiki, extra: 'x' }],
      [{ ...baseWiki, pages: { added: ['a'], updated: [], removed: [] } }],
      [{ ...baseWiki, pages: { added: ['a'], updated: [], removed: [], more: 1 } }],
      [
        {
          ...baseWiki,
          pages: {
            added: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
            updated: [],
            removed: [],
            more: 0,
          },
        },
      ],
      [
        {
          ...baseWiki,
          pages: { added: ['a', 'a'], updated: [], removed: [], more: 0 },
        },
      ],
      [
        {
          ...baseWiki,
          pages: { added: ['Bad_Slug'], updated: [], removed: [], more: 0 },
        },
      ],
      [{ ...baseWiki, action: 'removed', version: 2 }],
    ];
    for (const value of bad) expect(isMemoryChanges(value)).toBe(false);
  });
});

describe('sanitizeNoticeText, diffWikiPages and capPageChanges', () => {
  it('collapses whitespace/control characters, caps with ellipsis and masks secrets', () => {
    expect(
      sanitizeNoticeText(
        'first line\nsecond line\t\tthird\u0007\n',
        SUMMARY_CHAR_CAP,
        SECRET_MASKED_SUMMARY
      )
    ).toBe('first line second line third');
    const long = sanitizeNoticeText('x'.repeat(300), SUMMARY_CHAR_CAP, SECRET_MASKED_SUMMARY);
    expect(Array.from(long)).toHaveLength(SUMMARY_CHAR_CAP);
    expect(long.endsWith('…')).toBe(true);
    for (const secret of [
      '更新了密钥sk-1234567890abcdef123456',
      '配置ghp_1234567890abcdef123456',
      '泄露AKIAIOSFODNN7EXAMPLE说明',
      'key\nsk-abcdefghijklmnopqrstuvwxyz',
    ]) {
      expect(sanitizeNoticeText(secret, SUMMARY_CHAR_CAP, SECRET_MASKED_SUMMARY)).toBe(
        SECRET_MASKED_SUMMARY
      );
    }
    expect(
      sanitizeNoticeText(
        'please ask-1234567890abcdef123456 for help',
        SUMMARY_CHAR_CAP,
        SECRET_MASKED_SUMMARY
      )
    ).toBe('please ask-1234567890abcdef123456 for help');
    expect(sanitizeNoticeText('bad', ERROR_CHAR_CAP, SECRET_MASKED_ERROR)).toBe('bad');
  });

  it('diffs wiki pages by slug and content hash in sorted order', () => {
    const before = [
      { slug: 'keep', content_hash: H('1') },
      { slug: 'move', content_hash: H('2') },
      { slug: 'gone', content_hash: H('3') },
    ];
    const after = [
      { slug: 'keep', content_hash: H('1') },
      { slug: 'move', content_hash: H('4') },
      { slug: 'born', content_hash: H('5') },
    ];
    expect(diffWikiPages(before, after)).toEqual({
      added: ['born'],
      updated: ['move'],
      removed: ['gone'],
      more: 0,
    });
  });

  it('caps persisted slugs at eight in display order and counts the overflow', () => {
    const capped = capPageChanges({
      added: Array.from({ length: 12 }, (_, index) => `page-${String(index).padStart(2, '0')}`),
      updated: ['u0'],
      removed: ['r0'],
      more: 0,
    });
    expect(capped.added).toHaveLength(PAGE_SLUG_CAP);
    expect(capped.updated).toEqual([]);
    expect(capped.removed).toEqual([]);
    expect(capped.more).toBe(6);
    expect(
      capPageChanges({
        added: ['a'],
        updated: ['b'],
        removed: ['c'],
        more: 5,
      })
    ).toEqual({ added: ['a'], updated: ['b'], removed: ['c'], more: 0 });
  });
});

describe('computeMemoryChanges', () => {
  it('reports rule additions, updates and removals except failed rule files', () => {
    const basis = residentBasis(
      resident({
        rules: [
          stored('u0001', 'global', { audience: 'both', quote: 'old' }, H1),
          stored('u0002', 'global', { audience: 'both', quote: 'removed' }, H2),
          stored('e0009', 'project:proj', { audience: 'main', body: 'broken rule' }, H1),
        ],
      })
    );
    const current = resident({
      rules: [
        stored('u0001', 'global', { audience: 'main', quote: 'new' }, H2),
        stored('u0003', 'project:proj', { audience: 'worker', quote: 'hidden from main' }),
        stored('e0002', 'project:proj', { audience: 'both', body: 'new lesson', applies: '' }, H2),
      ],
    });
    const changes = computeMemoryChanges(basis, current, ['project:proj:e0009']);
    expect(changes).toEqual([
      {
        kind: 'rule',
        ref: 'global:u0001',
        action: 'updated',
        content_hash: H2,
        text: 'new',
      },
      { kind: 'rule', ref: 'global:u0002', action: 'removed' },
      {
        kind: 'rule',
        ref: 'project:proj:e0002',
        action: 'added',
        content_hash: H2,
        text: 'new lesson',
        applies: '',
      },
    ]);
    expect(isMemoryChanges(changes)).toBe(true);
    const withoutFailure = computeMemoryChanges(basis, current, []);
    expect(withoutFailure).toContainEqual({
      kind: 'rule',
      ref: 'project:proj:e0009',
      action: 'removed',
    });
  });

  it('collapses wiki versions into one sanitized notice with capped page details', () => {
    const beforePages = [
      wikiPage('project', 'proj', 'keep', 'keep', '', true, H('1')),
      wikiPage('project', 'proj', 'move', 'move', '', true, H('2')),
      wikiPage('project', 'proj', 'gone', 'gone', '', true, H('3')),
      wikiPage('project', 'proj', 'gone-2', 'gone-2', '', true, H('3')),
    ];
    const basis = residentBasis(
      resident({
        wikis: [residentWiki('project', 'proj', 1, CV1, 'old', beforePages)],
      })
    );
    const afterPages = [
      wikiPage('project', 'proj', 'keep', 'keep', '', true, H('1')),
      wikiPage('project', 'proj', 'move', 'move', '', true, H('9')),
      ...Array.from({ length: 6 }, (_, index) =>
        wikiPage('project', 'proj', `new-${index}`, `new-${index}`, '', true, H('4'))
      ),
    ];
    const changes = computeMemoryChanges(
      basis,
      resident({
        wikis: [
          residentWiki(
            'project',
            'proj',
            5,
            CV2,
            '更新了密钥sk-1234567890abcdef123456',
            afterPages
          ),
        ],
      }),
      []
    );
    expect(changes).toHaveLength(1);
    const wiki = changes[0];
    expect(wiki).toMatchObject({
      kind: 'wiki',
      ref: 'project:proj',
      action: 'updated',
      version: 5,
      content_hash: CV2,
      text: SECRET_MASKED_SUMMARY,
    });
    if (wiki.kind !== 'wiki') throw new Error('expected wiki change');
    expect(wiki.pages).toEqual({
      added: ['new-0', 'new-1', 'new-2', 'new-3', 'new-4', 'new-5'],
      updated: ['move'],
      removed: ['gone'],
      more: 1,
    });
    expect(isMemoryChanges(changes)).toBe(true);
    expect(renderMemoryChangeNotice(changes)).not.toContain('sk-1234567890abcdef123456');
  });

  it('notifies a wiki only when content exists and content_version changed', () => {
    const emptyBasis = residentBasis(resident());
    const empty = resident({
      wikis: [residentWiki('project', 'proj', 1, '', '', [])],
    });
    expect(computeMemoryChanges(emptyBasis, empty, [])).toEqual([]);
    const current = computeMemoryChanges(
      emptyBasis,
      resident({
        wikis: [
          residentWiki('global', undefined, 2, CV1, 'first publish', [
            wikiPage('global', undefined, 'intro', 'intro', 'intro'),
          ]),
        ],
      }),
      []
    );
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ kind: 'wiki', ref: 'global', action: 'added', version: 2 });
    expect(isMemoryChanges(current)).toBe(true);
  });
});

describe('foldNotifiedState', () => {
  const notice = (change: MemoryChange) => ({ memory_change: [change] });
  const assistantCall = (callId: string, name: string) => ({
    role: 'assistant',
    content: [{ type: 'toolCall', id: callId, name, arguments: {} }],
  });
  const receipt = {
    state: 'created',
    id: 'u0001',
    ref: 'project:proj:u0001',
    content_hash: H1,
    registration: { audience: 'both' as Audience, ref: 'project:proj:u0001', content_hash: H1 },
  };
  const toolResult = (callId: string, name: string, details: unknown, isError = false) => ({
    role: 'toolResult',
    toolCallId: callId,
    toolName: name,
    isError,
    content: [
      { type: 'text', text: typeof details === 'string' ? details : JSON.stringify(details) },
    ],
    details,
  });

  it('folds notices at or after the watermark and ignores earlier or compressed notices', () => {
    const basis = residentBasis(
      resident({
        rules: [stored('u0001', 'global', { audience: 'both', quote: 'old' }, H1)],
      })
    );
    const update: MemoryChange = {
      kind: 'rule',
      ref: 'global:u0001',
      action: 'updated',
      content_hash: H2,
      text: 'new',
    };
    const messages = [
      { messageSeq: 2, ref: 'm00002', message: { role: 'user', content: 'x' }, ...notice(update) },
      { messageSeq: 5, ref: 'm00005', message: { role: 'user', content: 'x' }, ...notice(update) },
    ];
    const folded = foldNotifiedState(basis, 5, messages, new Set());
    expect(folded.rules[0].content_hash).toBe(H2);
    expect(folded.rules[0].text).toBe('new');
    const compressed = foldNotifiedState(basis, 5, messages, new Set(['m00005']));
    expect(compressed.rules[0].content_hash).toBe(H1);
    const beforeWatermark = foldNotifiedState(basis, 6, messages, new Set());
    expect(beforeWatermark.rules[0].content_hash).toBe(H1);
    // Purity: the frozen basis is never mutated.
    expect(basis.rules[0].content_hash).toBe(H1);
  });

  it('re-notifies after a compressed removal notice while the rule is actually gone', () => {
    const basis = residentBasis(
      resident({
        rules: [stored('u0001', 'global', { audience: 'both', quote: 'keep' }, H1)],
      })
    );
    const removal: MemoryChange = { kind: 'rule', ref: 'global:u0001', action: 'removed' };
    const messages = [
      { messageSeq: 4, ref: 'm00004', message: { role: 'user', content: 'x' }, ...notice(removal) },
    ];
    const removedOnDisk = resident({ rules: [] });
    expect(
      computeMemoryChanges(foldNotifiedState(basis, 0, messages, new Set()), removedOnDisk, [])
    ).toEqual([]);
    const reNotified = computeMemoryChanges(
      foldNotifiedState(basis, 0, messages, new Set(['m00004'])),
      removedOnDisk,
      []
    );
    expect(reNotified).toEqual([{ kind: 'rule', ref: 'global:u0001', action: 'removed' }]);
  });

  it('folds verified memory_write receipts but rejects wrong tools, errors, bad receipts and worker audience', () => {
    const basis = residentBasis(resident());
    const current = resident({
      rules: [stored('u0001', 'project:proj', { audience: 'both', quote: 'quoted rule' }, H1)],
    });
    const messages = [
      { messageSeq: 1, message: assistantCall('call-1', 'memory_write') },
      { messageSeq: 2, ref: 'm00002', message: toolResult('call-1', 'memory_write', receipt) },
    ];
    expect(
      computeMemoryChanges(foldNotifiedState(basis, 0, messages, new Set()), current, [])
    ).toEqual([]);
    // A notice arriving before the freeze watermark never folds.
    expect(
      computeMemoryChanges(foldNotifiedState(basis, 2, messages, new Set()), current, [])
    ).toHaveLength(1);
    expect(
      computeMemoryChanges(
        foldNotifiedState(
          basis,
          0,
          [{ ...messages[0], ref: 'm00001' }, messages[1]],
          new Set(['m00001'])
        ),
        current,
        []
      )
    ).toHaveLength(1);
    expect(
      computeMemoryChanges(
        foldNotifiedState(basis, 0, [{ ...messages[0], messageSeq: 3 }, messages[1]], new Set()),
        current,
        []
      )
    ).toHaveLength(1);
    expect(
      computeMemoryChanges(foldNotifiedState(basis, 10, messages, new Set()), current, [])[0]
    ).toMatchObject({ kind: 'rule', ref: 'project:proj:u0001', action: 'added' });
    // Pairing tool call must be memory_write.
    const wrongTool = [
      { messageSeq: 1, message: assistantCall('call-1', 'other_tool') },
      { messageSeq: 2, ref: 'm00002', message: toolResult('call-1', 'memory_write', receipt) },
    ];
    expect(
      computeMemoryChanges(foldNotifiedState(basis, 0, wrongTool, new Set()), current, [])
    ).toEqual([
      {
        kind: 'rule',
        ref: 'project:proj:u0001',
        action: 'added',
        content_hash: H1,
        text: 'quoted rule',
      },
    ]);
    // isError blocks folding.
    const errored = [
      { messageSeq: 1, message: assistantCall('call-1', 'memory_write') },
      {
        messageSeq: 2,
        ref: 'm00002',
        message: toolResult('call-1', 'memory_write', receipt, true),
      },
    ];
    expect(
      computeMemoryChanges(foldNotifiedState(basis, 0, errored, new Set()), current, [])
    ).toHaveLength(1);
    // Invalid receipt shape is rejected by isMemoryReceipt.
    const badReceipt = { ...receipt, content_hash: 'bad' };
    const invalid = [
      { messageSeq: 1, message: assistantCall('call-1', 'memory_write') },
      { messageSeq: 2, ref: 'm00002', message: toolResult('call-1', 'memory_write', badReceipt) },
    ];
    expect(
      computeMemoryChanges(foldNotifiedState(basis, 0, invalid, new Set()), current, [])
    ).toHaveLength(1);
    // Worker-audience registrations do not prove the main session saw the rule.
    const workerReceipt = {
      ...receipt,
      registration: { ...receipt.registration, audience: 'worker' as Audience },
    };
    const worker = [
      { messageSeq: 1, message: assistantCall('call-1', 'memory_write') },
      {
        messageSeq: 2,
        ref: 'm00002',
        message: toolResult('call-1', 'memory_write', workerReceipt),
      },
    ];
    expect(
      computeMemoryChanges(foldNotifiedState(basis, 0, worker, new Set()), current, [])
    ).toHaveLength(1);
  });

  it('folds wiki notices by content version so they are not duplicated until the next change', () => {
    const v1 = resident({
      wikis: [
        residentWiki('project', 'proj', 1, CV1, 'v1', [
          wikiPage('project', 'proj', 'a', 'A', 'a', true, H('1')),
        ]),
      ],
    });
    const basis = residentBasis(v1);
    const v3 = resident({
      wikis: [
        residentWiki('project', 'proj', 3, CV2, 'v3', [
          wikiPage('project', 'proj', 'a', 'A-updated', 'a2', true, H('2')),
          wikiPage('project', 'proj', 'b', 'B', 'b', true, H('3')),
        ]),
      ],
    });
    const changes = computeMemoryChanges(basis, v3, []);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: 'wiki', ref: 'project:proj', version: 3 });
    const messages = [
      {
        messageSeq: 9,
        ref: 'm00009',
        message: { role: 'user', content: '[Memory Change]' },
        memory_change: changes,
      },
    ];
    expect(computeMemoryChanges(foldNotifiedState(basis, 5, messages, new Set()), v3, [])).toEqual(
      []
    );
    // Covered notice is resent.
    const resent = computeMemoryChanges(
      foldNotifiedState(basis, 5, messages, new Set(['m00009'])),
      v3,
      []
    );
    expect(resent).toHaveLength(1);
  });
});

describe('renderMemoryChangeNotice', () => {
  it('renders rule updates and invalidations in one line', () => {
    const text = renderMemoryChangeNotice([
      {
        kind: 'rule',
        ref: 'project:proj:u0001',
        action: 'updated',
        content_hash: H1,
        text: '新规则',
        applies: '发布',
      },
      { kind: 'rule', ref: 'global:u0002', action: 'removed' },
    ]);
    const [line, ...rest] = text.split('\n');
    expect(rest).toEqual([]);
    expect(line.startsWith('[Memory Change] Rules updated: ')).toBe(true);
    expect(line).toContain('project:proj:u0001');
    expect(line).toContain('新规则');
    expect(line).toContain('发布');
    expect(line).toContain('; Rules invalidated: ["global:u0002"]');
  });

  it('renders old-format detail-less wiki lines and enriched page details', () => {
    expect(
      renderMemoryChangeNotice([
        { kind: 'wiki', ref: 'project:proj', action: 'updated', version: 3 },
      ])
    ).toBe('[wiki] project:proj updated to v0003; search with search_context when needed');
    const empty = renderMemoryChangeNotice([
      {
        kind: 'wiki',
        ref: 'project:proj',
        action: 'updated',
        version: 4,
        text: 'recheck only',
        pages: { added: [], updated: [], removed: [], more: 0 },
      },
    ]);
    expect(empty).toContain('[wiki] project:proj updated to v0004: recheck only');
    expect(empty).toContain('no page changes (only digests or reviews recorded)');
    expect(empty).toContain(
      'Search with search_context or read pages with read_context when needed'
    );
    const detailed = renderMemoryChangeNotice([
      {
        kind: 'wiki',
        ref: 'project:proj',
        action: 'updated',
        version: 5,
        text: '摘要',
        pages: { added: ['a', 'b'], updated: ['c'], removed: ['d'], more: 2 },
        error: 'publish.toml unreadable',
      },
    ]);
    expect(detailed).toContain('added a, b; updated c; removed d (+2 more pages)');
    expect(detailed).toContain(' (failed to read the change summary: publish.toml unreadable)');
  });

  it('keeps the retrieval guidance inside the 400-character single-line cap', () => {
    const longKey = 'k'.repeat(120);
    const text = renderMemoryChangeNotice([
      {
        kind: 'wiki',
        ref: `project:${longKey}`,
        action: 'updated',
        version: 12345,
        text: 'x'.repeat(500),
        pages: {
          added: ['a', 'b', 'c'],
          updated: ['d', 'e'],
          removed: ['f'],
          more: 100,
        },
        error: 'e'.repeat(300),
      },
    ]);
    expect(text).not.toContain('\n');
    expect(Array.from(text).length).toBeLessThanOrEqual(WIKI_LINE_CHAR_CAP);
    expect(
      text.endsWith('Search with search_context or read pages with read_context when needed')
    ).toBe(true);
    expect(text).toContain('…');
    const secret = renderMemoryChangeNotice([
      {
        kind: 'wiki',
        ref: 'project:proj',
        action: 'updated',
        version: 6,
        text: '更新了密钥sk-1234567890abcdef123456',
      },
    ]);
    expect(secret).toContain(SECRET_MASKED_SUMMARY);
    expect(secret).not.toContain('sk-1234567890abcdef123456');
    const secretError = renderMemoryChangeNotice([
      {
        kind: 'wiki',
        ref: 'project:proj',
        action: 'updated',
        version: 6,
        error: 'ghp_1234567890abcdef123456',
      },
    ]);
    expect(secretError).toContain(SECRET_MASKED_ERROR);
    expect(secretError).not.toContain('ghp_1234567890abcdef123456');
  });
});

describe('redactMemoryChanges', () => {
  it('returns the safe placeholder for bad or unrecognized structures', () => {
    for (const bad of [
      null,
      undefined,
      'text',
      {},
      [{ kind: 'rule', ref: 'global:u0001', action: 'updated', text: 'x' }],
      [
        {
          kind: 'rule',
          ref: 'global:u0001',
          action: 'updated',
          content_hash: H1,
          text: 'x',
          extra: true,
        },
      ],
    ]) {
      expect(redactMemoryChanges(bad)).toBe(UNRECOGNIZED_NOTICE);
    }
  });

  it('replaces global rule bodies and drops global invalidations while keeping project content', () => {
    const text = redactMemoryChanges([
      {
        kind: 'rule',
        ref: 'global:u0001',
        action: 'updated',
        content_hash: H1,
        text: 'global secret body',
        applies: 'global applies',
      },
      { kind: 'rule', ref: 'global:u0002', action: 'removed' },
      {
        kind: 'rule',
        ref: 'project:proj:u0003',
        action: 'updated',
        content_hash: H2,
        text: 'project body',
        applies: 'project applies',
      },
    ]);
    expect(text).toContain(GLOBAL_REDACTED);
    expect(text).not.toContain('global secret body');
    expect(text).not.toContain('global applies');
    expect(text).not.toContain('global:u0002');
    expect(text).toContain('project body');
    expect(text).toContain('project applies');
  });

  it('redacts all-global-only notices into a stable placeholder without leaking content', () => {
    const text = redactMemoryChanges([{ kind: 'rule', ref: 'global:u0002', action: 'removed' }]);
    expect(text).toContain(GLOBAL_REDACTED);
    expect(text).not.toContain('global:u0002');
    const update = redactMemoryChanges([
      {
        kind: 'rule',
        ref: 'global:u0001',
        action: 'updated',
        content_hash: H1,
        text: 'top secret global rule',
      },
    ]);
    expect(update).toContain(GLOBAL_REDACTED);
    expect(update).not.toContain('top secret global rule');
  });

  it('drops global wiki details and keeps only authorized project wiki details', () => {
    const text = redactMemoryChanges([
      {
        kind: 'wiki',
        ref: 'global',
        action: 'updated',
        version: 4,
        content_hash: CV1,
        text: 'global wiki secret summary',
        pages: { added: ['global-secret-slug'], updated: [], removed: [], more: 0 },
        error: 'global-secret-error',
      },
      {
        kind: 'wiki',
        ref: 'project:proj',
        action: 'updated',
        version: 2,
        content_hash: CV2,
        text: 'project summary',
        pages: { added: ['flow'], updated: [], removed: [], more: 0 },
        error: 'project error maybe',
      },
    ]);
    expect(text).toContain('[wiki] global updated to v0004');
    expect(text).not.toContain('global wiki secret summary');
    expect(text).not.toContain('global-secret-slug');
    expect(text).not.toContain('global-secret-error');
    expect(text).toContain('project summary');
    expect(text).toContain('added flow');
  });
});
