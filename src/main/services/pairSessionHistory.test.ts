import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type { MemoryChange } from '@shared/memory/prefixFold';
import { afterEach, describe, expect, it } from 'vitest';
import { readPairSessionMessages } from './pairSessionHistory';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const H1 = '1'.repeat(64);
const GLOBAL_SECRET = 'GLOBAL_SECRET_PAIR_86420';
const PROJECT_BODY = 'PROJECT_PAIR_VISIBLE_97531';

describe('readPairSessionMessages memory redaction', () => {
  it('redacts global memory from a persisted session while keeping project content', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pair-history-memory-'));
    dirs.push(dir);
    const manager = SessionManager.create(dir, dir);
    manager.appendMessage({ role: 'user', timestamp: 1, content: 'hello' });
    manager.appendMessage({
      role: 'assistant',
      timestamp: 2,
      provider: 'p',
      api: 'openai-completions',
      model: 'test',
      stopReason: 'toolUse',
      content: [
        {
          type: 'toolCall',
          id: 'call-1',
          name: 'memory_write',
          arguments: {
            scope: 'global',
            op: 'create',
            entry: { kind: 'note', title: GLOBAL_SECRET, body: GLOBAL_SECRET },
          },
        },
      ],
      usage: {
        input: 1,
        output: 1,
        totalTokens: 2,
        cacheRead: 0,
        cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    manager.appendCustomEntry('enso.memory-prefix', {
      version: 1,
      prefix: {
        state: 'frozen',
        text: `<memory_snapshot>${GLOBAL_SECRET}</memory_snapshot>`,
        basis: { rules: [], wikis: {}, sections: [] },
        since: 0,
      },
    });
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
        content_hash: H1,
        text: PROJECT_BODY,
      },
    ];
    manager.appendCustomEntry('enso.memory-change', {
      version: 1,
      messageSeq: manager.getBranch().length,
      memory_change: changes,
    });
    manager.appendCustomMessageEntry(
      'enso.memory-change',
      `[Memory Change] raw ${GLOBAL_SECRET}`,
      true,
      { version: 1, memory_change: changes }
    );
    manager.appendMessage({
      role: 'toolResult',
      timestamp: 3,
      toolCallId: 'call-1',
      toolName: 'read_context',
      isError: false,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            snapshot_revision: 'rev',
            next_cursor: null,
            parts: [
              {
                part: 0,
                ref: 'global:wiki/secret-pair-slug',
                record_type: 'wiki_page',
                line_start: 1,
                line_end: 1,
                partial_line: false,
                text: GLOBAL_SECRET,
              },
              {
                part: 1,
                ref: 'project:proj:n0001',
                record_type: 'note',
                line_start: 1,
                line_end: 1,
                partial_line: false,
                text: PROJECT_BODY,
              },
            ],
          }),
        },
      ],
    });
    const messages = await readPairSessionMessages(dir, manager.getSessionFile()!);
    const json = JSON.stringify(messages);
    expect(json).not.toContain(GLOBAL_SECRET);
    expect(json).not.toContain('secret-pair-slug');
    expect(json).toContain(PROJECT_BODY);
  });
});
