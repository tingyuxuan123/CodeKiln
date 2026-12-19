import type { JsonSchema } from '@shared/capabilities/types';
import { parseAgentWorkerEvent } from '@shared/types/agent';
import { describe, expect, it, vi } from 'vitest';
import { matchesJsonSchema } from '../../tooling/jsonSchemaMatch';
import { createPublishWikiTool, isPublishWikiReceipt } from './publishWiki';

const identity = {
  sessionId: 'cba46065-148c-42ca-9d27-3c4e31fb6553',
  generation: '7858d6a9-e5cd-4e93-a9a7-308d3c111566',
};
const requestId = '65e8c8ba-da20-4402-aa51-078e1f95af2a';

describe('publish_wiki RPC contract', () => {
  it('accepts valid publish-wiki events and rejects bad shapes', () => {
    const valid = {
      type: 'publish-wiki',
      identity,
      requestId,
      consumed: ['n0001', 'n0002'],
      manifest_revision: 0,
      summary: 'Consolidated auth decisions',
    };
    expect(parseAgentWorkerEvent(valid)).toEqual(valid);
    for (const bad of [
      { path: 'extra' },
      { consumed: ['bad-id'] },
      { manifest_revision: -1 },
      { manifest_revision: 1.5 },
      { summary: '   ' },
      { summary: 123 },
    ]) {
      expect(parseAgentWorkerEvent({ ...valid, ...bad })).toBeNull();
    }
  });
});

describe('createPublishWikiTool', () => {
  it('prepareArguments output satisfies tool JSON schema and is idempotent', () => {
    const tool = createPublishWikiTool(async () => ({
      state: 'published',
      version: 1,
      content_version: 'a'.repeat(64),
    }));
    const raw = {
      consumed: [' n0001 ', '', 'n0002'],
      manifest_revision: 0,
      summary: '  Updated wiki pages  ',
    };
    const once = tool.prepareArguments!(raw);
    const twice = tool.prepareArguments!(once);
    expect(twice).toEqual(once);
    expect(matchesJsonSchema(tool.parameters as unknown as JsonSchema, once)).toBe(true);
    expect(once).toEqual({
      consumed: ['n0001', 'n0002'],
      manifest_revision: 0,
      summary: 'Updated wiki pages',
    });
  });

  it('marks published callback only for state=published and not already_committed', async () => {
    const onPublished = vi.fn();
    const publish = vi
      .fn()
      .mockResolvedValueOnce({
        state: 'already_committed',
        version: 1,
        content_version: 'a'.repeat(64),
      })
      .mockResolvedValueOnce({
        state: 'published',
        version: 2,
        content_version: 'b'.repeat(64),
      });
    const tool = createPublishWikiTool(publish, onPublished);

    const first = await tool.execute(
      'c1',
      { consumed: ['n0001'], manifest_revision: 0, summary: 'retry' } as never,
      undefined,
      undefined,
      undefined as never
    );
    expect(isPublishWikiReceipt(first.details)).toBe(true);
    expect(onPublished).not.toHaveBeenCalled();

    const second = await tool.execute(
      'c2',
      { consumed: ['n0001', 'n0002'], manifest_revision: 1, summary: 'v2' } as never,
      undefined,
      undefined,
      undefined as never
    );
    expect(second.details).toEqual({
      state: 'published',
      version: 2,
      content_version: 'b'.repeat(64),
    });
    expect(onPublished).toHaveBeenCalledTimes(1);
  });

  it('rejects secrets in summary and invalid receipts', async () => {
    const tool = createPublishWikiTool(async () => ({ invalid: true }));
    await expect(
      tool.execute(
        'c1',
        { consumed: [], manifest_revision: 0, summary: `key sk-${'a'.repeat(32)}` } as never,
        undefined,
        undefined,
        undefined as never
      )
    ).rejects.toThrow(/secret pattern detected/i);
    await expect(
      tool.execute(
        'c2',
        { consumed: ['n0001'], manifest_revision: 0, summary: 'ok' } as never,
        undefined,
        undefined,
        undefined as never
      )
    ).rejects.toThrow(/receipt/i);
  });
});
