import { type MemoryChange, UNRECOGNIZED_NOTICE } from '@shared/memory/prefixFold';
import { describe, expect, it } from 'vitest';
import {
  projectParentHistoryAll,
  projectParentHistoryPage,
  projectParentHistoryTail,
} from './sessionHistoryTail';

const H1 = '1'.repeat(64);
const H2 = '2'.repeat(64);
const GLOBAL_SECRET = 'GLOBAL_SECRET_HISTORY_13579';
const PROJECT_BODY = 'PROJECT_HISTORY_VISIBLE_2468';

describe('memory history projection redaction', () => {
  const changes: MemoryChange[] = [
    {
      kind: 'rule',
      ref: 'global:u0001',
      action: 'updated',
      content_hash: H1,
      text: GLOBAL_SECRET,
    },
    {
      kind: 'rule',
      ref: 'project:proj:u0002',
      action: 'updated',
      content_hash: H2,
      text: PROJECT_BODY,
    },
  ];
  const assistant = (text: string, timestamp: number, contentExtra: unknown[] = []) => ({
    type: 'message',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text }, ...contentExtra],
      timestamp,
    },
  });
  const user = (text: string, timestamp: number) => ({
    type: 'message',
    message: { role: 'user', content: [{ type: 'text', text }], timestamp },
  });
  const searchResult = JSON.stringify({
    snapshot_revision: 'rev',
    total: 2,
    next_cursor: null,
    items: [
      {
        identity: {
          ref: 'global:wiki/secret-history-slug',
          record_type: 'wiki',
          origin: 'global',
          visibility: 'visible',
        },
        matched_terms: 1,
        match_count: 1,
        snippets: [{ part: 0, text: GLOBAL_SECRET, line_start: 1, line_end: 1, partial: false }],
      },
      {
        identity: {
          ref: 'project:proj:n0001',
          record_type: 'note',
          origin: 'project',
          visibility: 'visible',
        },
        matched_terms: 1,
        match_count: 1,
        snippets: [{ part: 0, text: PROJECT_BODY, line_start: 1, line_end: 1, partial: false }],
      },
    ],
  });
  const branch = [
    user('ordinary question', 1),
    assistant('working', 2, [
      {
        type: 'toolCall',
        id: 'call-1',
        name: 'memory_write',
        arguments: {
          scope: 'global',
          op: 'create',
          entry: { kind: 'user_rule', title: GLOBAL_SECRET, body: GLOBAL_SECRET },
        },
      },
    ]),
    {
      type: 'custom',
      customType: 'enso.memory-prefix',
      data: {
        version: 1,
        prefix: {
          state: 'frozen',
          text: `<memory_snapshot>\n[user_rules]\n${GLOBAL_SECRET}\n</memory_snapshot>`,
          basis: { rules: [], wikis: {}, sections: [] },
          since: 0,
        },
      },
    },
    {
      type: 'custom',
      customType: 'enso.memory-change',
      data: { version: 1, messageSeq: 4, memory_change: changes },
    },
    {
      type: 'message',
      message: {
        role: 'toolResult',
        toolName: 'search_context',
        toolCallId: 'call-2',
        content: [{ type: 'text', text: searchResult }],
        timestamp: 3,
      },
    },
    {
      type: 'custom_message',
      customType: 'enso.memory-change',
      display: true,
      content: `[Memory Change] raw ${GLOBAL_SECRET}`,
      details: { version: 1, memory_change: changes },
    },
    {
      type: 'custom_message',
      customType: 'enso.memory-change',
      display: true,
      content: `[Memory Change] unverified ${GLOBAL_SECRET}`,
    },
    {
      type: 'custom_message',
      customType: 'enso.memory-prefix',
      display: true,
      content: `<memory_snapshot>${GLOBAL_SECRET}</memory_snapshot>`,
    },
    user(`follow up <memory_snapshot>${GLOBAL_SECRET}</memory_snapshot>`, 4),
  ];

  it('all/tail/page projections never expose global content or frozen prefixes', () => {
    const all = projectParentHistoryAll(branch as never);
    const tail = projectParentHistoryTail(branch as never);
    const page = projectParentHistoryPage(branch as never, 100);
    for (const messages of [all, tail.messages, page.messages]) {
      const json = JSON.stringify(messages);
      expect(json).not.toContain(GLOBAL_SECRET);
      expect(json).not.toContain('secret-history-slug');
      expect(json).toContain(PROJECT_BODY);
    }
    expect(all.map((m) => m.content[0])).toContainEqual({
      type: 'text',
      text: 'ordinary question',
    });
    expect(JSON.stringify(all.filter((m) => m.role === 'custom'))).toContain(UNRECOGNIZED_NOTICE);
  });
});
