import { GLOBAL_REDACTED, type MemoryChange, UNRECOGNIZED_NOTICE } from '@shared/memory/prefixFold';
import { describe, expect, it } from 'vitest';
import { projectMessage } from './projection';

const H1 = '1'.repeat(64);
const H2 = '2'.repeat(64);
const GLOBAL_SECRET = 'GLOBAL_SECRET_BODY_987654';
const GLOBAL_TITLE = 'GLOBAL_SECRET_TITLE_123456';
const GLOBAL_SLUG = 'global-secret-slug';
const PROJECT_BODY = 'PROJECT_VISIBLE_BODY_24680';
const PROJECT_RULE_BODY = 'PROJECT_RULE_BODY_5566';
const PROJECT_WIKI_SUMMARY = 'PROJECT_WIKI_SUMMARY_7788';

describe('projectMessage memory redaction', () => {
  it('redacts global memory_write tool arguments while keeping structural fields', () => {
    const projected = projectMessage({
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 'call-global',
          name: 'memory_write',
          arguments: {
            scope: 'global',
            op: 'create',
            reason: `because ${GLOBAL_SECRET}`,
            entry: {
              kind: 'user_rule',
              title: GLOBAL_TITLE,
              body: GLOBAL_SECRET,
              quote: GLOBAL_SECRET,
              why_long_term: GLOBAL_SECRET,
              sources: ['global:wiki/secret-source'],
              evidence: [`global:${GLOBAL_SECRET}`],
              audience: 'main',
              applies: `always ${GLOBAL_SECRET}`,
              backends: ['openai'],
            },
          },
        },
      ],
    });
    const json = JSON.stringify(projected);
    expect(json).not.toContain(GLOBAL_SECRET);
    expect(json).not.toContain(GLOBAL_TITLE);
    expect(json).not.toContain('secret-source');
    const part = projected?.content[0];
    if (part?.type !== 'toolCall') throw new Error('Expected toolCall part');
    const args = part.arguments as Record<string, unknown>;
    expect(args.scope).toBe('global');
    expect(args.op).toBe('create');
    const entry = args.entry as Record<string, unknown>;
    expect(entry.kind).toBe('user_rule');
    expect(entry.audience).toBe('main');
  });

  it('keeps project memory_write arguments intact and only hides global refs inside them', () => {
    const args = {
      scope: 'project',
      project_id: 'proj',
      op: 'create',
      reason: 'user asked',
      entry: {
        kind: 'note',
        title: 'Project note',
        body: PROJECT_BODY,
        sources: ['project:proj:n0001', 'global:wiki/secret-source'],
        audience: 'both',
      },
    };
    const projected = projectMessage({
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'call-project', name: 'memory_write', arguments: args }],
    });
    const part = projected?.content[0];
    if (part?.type !== 'toolCall') throw new Error('Expected toolCall part');
    const redactedArgs = part.arguments as typeof args;
    expect(redactedArgs.entry.body).toBe(PROJECT_BODY);
    expect(redactedArgs.entry.title).toBe('Project note');
    expect(redactedArgs.reason).toBe('user asked');
    expect(redactedArgs.entry.sources[0]).toBe('project:proj:n0001');
    expect(JSON.stringify(projected)).not.toContain('secret-source');
  });

  it('redacts memory_write arguments whose scope is missing or malformed', () => {
    const projected = projectMessage({
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 'call-dirty',
          name: 'memory_write',
          arguments: { entry: { body: GLOBAL_SECRET, title: GLOBAL_TITLE } },
        },
      ],
    });
    expect(JSON.stringify(projected)).not.toContain(GLOBAL_SECRET);
    expect(JSON.stringify(projected)).not.toContain(GLOBAL_TITLE);
  });

  it('redacts global records returned by memory query tools and keeps project records', () => {
    const search = {
      snapshot_revision: 'rev',
      total: 3,
      next_cursor: null,
      items: [
        {
          identity: {
            ref: 'global:u0001',
            record_type: 'user_rule',
            origin: 'global',
            visibility: 'visible',
          },
          matched_terms: 1,
          match_count: 1,
          snippets: [
            {
              part: 0,
              text: `rule ${GLOBAL_SECRET}`,
              line_start: 1,
              line_end: 1,
              partial: false,
            },
          ],
        },
        {
          identity: {
            ref: `global:wiki/${GLOBAL_SLUG}`,
            record_type: 'wiki',
            origin: 'global',
            visibility: 'visible',
          },
          matched_terms: 1,
          match_count: 1,
          snippets: [
            {
              part: 0,
              text: `global wiki ${GLOBAL_SECRET}`,
              line_start: 1,
              line_end: 1,
              partial: false,
            },
          ],
        },
        {
          identity: {
            ref: 'project:proj:n0002',
            record_type: 'note',
            origin: 'project',
            visibility: 'visible',
          },
          matched_terms: 1,
          match_count: 1,
          snippets: [
            {
              part: 0,
              text: `project ${PROJECT_BODY}`,
              line_start: 1,
              line_end: 1,
              partial: false,
            },
          ],
        },
      ],
    };
    const projected = projectMessage({
      role: 'toolResult',
      toolName: 'search_context',
      toolCallId: 'q1',
      content: [{ type: 'text', text: JSON.stringify(search) }],
    });
    const text = projected?.content[0]?.type === 'text' ? projected.content[0].text : '';
    expect(text).not.toContain(GLOBAL_SECRET);
    expect(text).not.toContain(GLOBAL_SLUG);
    expect(text).toContain(PROJECT_BODY);
    const parsed = JSON.parse(text) as typeof search;
    expect(parsed.items).toHaveLength(3);
    expect(parsed.items[2]?.snippets[0]?.text).toBe(`project ${PROJECT_BODY}`);
  });

  it('redacts global outline previews and read_context parts while preserving project parts', () => {
    const outline = {
      snapshot_revision: 'rev',
      total: 2,
      next_cursor: null,
      items: [
        {
          ref: 'global:wiki/secret-outline',
          origin: 'global',
          preview: `global preview ${GLOBAL_SECRET}`,
          record_type: 'wiki',
          visibility: 'visible',
        },
        {
          ref: 'project:proj:n0001',
          origin: 'project',
          preview: `project preview ${PROJECT_BODY}`,
          record_type: 'note',
          visibility: 'visible',
        },
      ],
    };
    const outlineMessage = projectMessage({
      role: 'toolResult',
      toolName: 'context_outline',
      content: [{ type: 'text', text: JSON.stringify(outline) }],
    });
    const outlineText =
      outlineMessage?.content[0]?.type === 'text' ? outlineMessage.content[0].text : '';
    expect(outlineText).not.toContain(GLOBAL_SECRET);
    expect(outlineText).not.toContain('secret-outline');
    expect(outlineText).toContain(`project preview ${PROJECT_BODY}`);

    const read = {
      snapshot_revision: 'rev',
      next_cursor: null,
      parts: [
        {
          part: 0,
          ref: `global:wiki/${GLOBAL_SLUG}`,
          record_type: 'wiki_page',
          line_start: 1,
          line_end: 1,
          partial_line: false,
          text: `global page ${GLOBAL_SECRET}`,
        },
        {
          part: 1,
          ref: 'project:proj:n0001',
          record_type: 'note',
          line_start: 1,
          line_end: 1,
          partial_line: false,
          text: `project note ${PROJECT_BODY}`,
        },
      ],
    };
    const readMessage = projectMessage({
      role: 'toolResult',
      toolName: 'read_context',
      content: [{ type: 'text', text: JSON.stringify(read) }],
    });
    const readText = readMessage?.content[0]?.type === 'text' ? readMessage.content[0].text : '';
    expect(readText).not.toContain(GLOBAL_SECRET);
    expect(readText).not.toContain(GLOBAL_SLUG);
    expect(readText).toContain(`project note ${PROJECT_BODY}`);
  });

  it('does not alter ordinary tool results or user messages that mention global text', () => {
    const ordinary = `ordinary file content ${GLOBAL_SECRET} global:wiki/${GLOBAL_SLUG}`;
    const toolResult = projectMessage({
      role: 'toolResult',
      toolName: 'read',
      content: [{ type: 'text', text: ordinary }],
    });
    expect(toolResult?.content).toEqual([{ type: 'text', text: ordinary }]);
    const user = projectMessage({ role: 'user', content: ordinary });
    expect(user?.content).toEqual([{ type: 'text', text: ordinary }]);
  });

  it('rebuilds verified memory-change notices through redactMemoryChanges', () => {
    const changes: MemoryChange[] = [
      {
        kind: 'rule',
        ref: 'global:u0001',
        action: 'updated',
        content_hash: H1,
        text: GLOBAL_SECRET,
        applies: `global applies ${GLOBAL_SECRET}`,
      },
      {
        kind: 'rule',
        ref: 'project:proj:u0003',
        action: 'updated',
        content_hash: H2,
        text: PROJECT_RULE_BODY,
        applies: 'openai',
      },
      {
        kind: 'wiki',
        ref: 'global',
        action: 'updated',
        version: 4,
        content_hash: H1,
        text: `global wiki summary ${GLOBAL_SECRET}`,
        pages: { added: [GLOBAL_SLUG], updated: [], removed: [], more: 0 },
        error: `global error ${GLOBAL_SECRET}`,
      },
      {
        kind: 'wiki',
        ref: 'project:proj',
        action: 'updated',
        version: 2,
        content_hash: H2,
        text: PROJECT_WIKI_SUMMARY,
        pages: { added: ['flow'], updated: [], removed: [], more: 0 },
      },
    ];
    const projected = projectMessage({
      role: 'custom',
      customType: 'enso.memory-change',
      content: `[Memory Change] raw secret ${GLOBAL_SECRET}`,
      details: { version: 1, memory_change: changes },
    });
    const text = projected?.content[0]?.type === 'text' ? projected.content[0].text : '';
    expect(text).toContain(GLOBAL_REDACTED);
    expect(text).toContain(PROJECT_RULE_BODY);
    expect(text).toContain(PROJECT_WIKI_SUMMARY);
    expect(text).toContain('flow');
    expect(text).not.toContain(GLOBAL_SECRET);
    expect(text).not.toContain(GLOBAL_SLUG);
  });

  it('collapses unrecognized or unverified notice shapes to the safe placeholder', () => {
    const dirty = {
      role: 'custom',
      customType: 'enso.memory-change',
      content: `[Memory Change] Rules updated: [{"ref":"global:u0001","current":{"text":"${GLOBAL_SECRET}"}}]`,
    };
    const projectedDirty = projectMessage(dirty);
    expect(projectedDirty?.content).toEqual([{ type: 'text', text: UNRECOGNIZED_NOTICE }]);

    const extraField = projectMessage({
      role: 'custom',
      customType: 'enso.memory-change',
      content: `[Memory Change] ${GLOBAL_SECRET}`,
      details: {
        memory_change: [
          {
            kind: 'rule',
            ref: 'global:u0001',
            action: 'updated',
            content_hash: H1,
            text: GLOBAL_SECRET,
            extra: 'unknown',
          },
        ],
      },
    });
    expect(extraField?.content).toEqual([{ type: 'text', text: UNRECOGNIZED_NOTICE }]);

    const plainNotice = projectMessage({
      role: 'user',
      content: `[Memory Change] Rules updated: [{"ref":"global:u0001","current":{"text":"${GLOBAL_SECRET}"}}]`,
    });
    expect(plainNotice?.content).toEqual([{ type: 'text', text: UNRECOGNIZED_NOTICE }]);

    const prefixedNotice = projectMessage({
      role: 'user',
      content: `[m00007]\n[Memory Change] Rules updated: [{"ref":"global:u0001","current":{"text":"${GLOBAL_SECRET}"}}]`,
    });
    expect(prefixedNotice?.content).toEqual([{ type: 'text', text: UNRECOGNIZED_NOTICE }]);
  });

  it('hides frozen prefix entries and strips memory snapshot blocks from dirty history', () => {
    expect(
      projectMessage({
        role: 'custom',
        customType: 'enso.memory-prefix',
        content: `<memory_snapshot>\n[global_wiki]\n${GLOBAL_SECRET}\n</memory_snapshot>`,
      })
    ).toBeNull();
    const dirty = projectMessage({
      role: 'user',
      content: `real question\n<memory_snapshot>\n[user_rules]\n${GLOBAL_SECRET}\n</memory_snapshot>`,
    });
    const text = dirty?.content[0]?.type === 'text' ? dirty.content[0].text : '';
    expect(text).toContain('real question');
    expect(text).not.toContain(GLOBAL_SECRET);

    const ordinary = projectMessage({
      role: 'user',
      content: 'please explain [Memory Change] notices',
    });
    expect(ordinary?.content).toEqual([
      { type: 'text', text: 'please explain [Memory Change] notices' },
    ]);
  });
});
