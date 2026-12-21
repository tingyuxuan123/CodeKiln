import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContextProjectionResult, ContextReportResult } from '@shared/contextMemoryIpc';
import { IPC_CHANNELS } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: { sender: { id: number } }, input?: unknown) => Promise<unknown>
  >(),
  authorized: true,
  registry: null as null | { conversation: (id: string) => unknown },
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: { sender: { id: number } }, input?: unknown) => Promise<unknown>
    ) => mocks.handlers.set(channel, handler),
  },
}));
vi.mock('../windows/MainWindow', () => ({ isMainWebContents: () => mocks.authorized }));
vi.mock('../windows/SettingsWindow', () => ({ isSettingsWebContents: () => false }));
vi.mock('./agent', () => ({ getSourceAuthorityRegistry: () => mocks.registry }));

import { registerContextEngineHandlers } from './contextEngine';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  mocks.handlers.clear();
  mocks.authorized = true;
  mocks.registry = null;
  registerContextEngineHandlers();
});

async function reportFor(rows: Record<string, unknown>[]) {
  const root = mkdtempSync(join(tmpdir(), 'enso-ctx-report-'));
  tempDirs.push(root);
  const sessionFile = join(root, 's.jsonl');
  const timestamp = new Date().toISOString();
  const entries = rows.map((row, i) => ({
    id: `e${i}`,
    parentId: i === 0 ? null : `e${i - 1}`,
    timestamp,
    ...row,
  }));
  writeFileSync(
    sessionFile,
    [{ type: 'session', id: randomUUID(), version: 3, cwd: root, timestamp }, ...entries]
      .map((line) => JSON.stringify(line))
      .join('\n')
  );
  mocks.registry = { conversation: () => ({ conversationId: 'c1', sessionFile }) };
  const result = (await mocks.handlers.get(IPC_CHANNELS.CONTEXT_REPORT)!(
    { sender: { id: 1 } },
    { conversationId: 'c1', sessionFile: '/not-authoritative' }
  )) as ContextReportResult;
  expect(result).toMatchObject({ ok: true, report: { conversationId: 'c1' } });
  expect(result).not.toHaveProperty('projection');
  if (!result.ok) throw new Error(result.error);
  return result;
}

async function projectionFor(rows: Record<string, unknown>[]) {
  const { report } = await reportFor(rows);
  const result = (await mocks.handlers.get(IPC_CHANNELS.CONTEXT_PROJECTION)!(
    { sender: { id: 1 } },
    { conversationId: 'c1' }
  )) as ContextProjectionResult;
  if (!result.ok) throw new Error(result.error);
  const { projection } = result;
  expect(projection).toMatchObject({
    rawCount: report.rawCount,
    visibleCount: report.visibleCount,
    rawTokens: report.rawTokens,
    projectedTokens: report.projectedTokens,
  });
  expect(projection.pieces.reduce((sum, p) => sum + p.projectedTokens, 0)).toBe(
    report.projectedTokens
  );
  return projection;
}

const firstBatch = ['1', '2'].map((n) => ({
  id: `b0000${n}`,
  start_ref: `m0000${n}`,
  end_ref: `m0000${n}`,
  topic: `topic ${n}`,
  summary: `summary ${n}`,
  supersedes: [] as string[],
}));
const toolCall = (id: string, name = 'compress_context') => ({
  type: 'toolCall',
  id,
  name,
  arguments: { secret: 'private-arguments'.repeat(50) },
});
const receipt = (blocks: typeof firstBatch) => ({
  committed: blocks.map(({ id, start_ref, end_ref, supersedes }) => ({
    block_id: id,
    start_ref,
    end_ref,
    replaced: supersedes,
    archived_user_refs: [],
  })),
});
const compressionHistory = [
  ...['a', 'b'].map((text) => ({
    type: 'message',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  })),
  { type: 'message', message: { role: 'user', content: 'latest' } },
  {
    type: 'message',
    message: {
      role: 'assistant',
      content: [
        toolCall('batch'),
        toolCall('waiting', 'read'),
        { type: 'thinking', thinking: 'private-reasoning' },
      ],
    },
  },
  {
    type: 'custom',
    customType: 'enso.context-block',
    data: { version: 1, callId: 'batch', thinkingCutoff: 'm00004', blocks: firstBatch },
  },
];
const batchResult = {
  role: 'toolResult',
  toolName: 'compress_context',
  toolCallId: 'batch',
  isError: false,
  content: [{ type: 'text', text: JSON.stringify(receipt(firstBatch)) }],
};

describe('contextEngine IPC', () => {
  it('links only accepted ledger transactions to matching successful receipts, including retired summaries', async () => {
    const merged = [
      {
        ...firstBatch[0],
        id: 'b00003',
        end_ref: 'm00002',
        summary: 'merged',
        supersedes: ['b00001', 'b00002'],
      },
    ];
    const projection = await projectionFor([
      ...compressionHistory,
      { type: 'message', message: batchResult },
      { type: 'message', message: { role: 'assistant', content: [toolCall('merge')] } },
      {
        type: 'custom',
        customType: 'enso.context-block',
        data: { version: 1, callId: 'merge', thinkingCutoff: 'm00006', blocks: merged },
      },
      {
        type: 'message',
        message: {
          ...batchResult,
          toolCallId: 'merge',
          content: 'ok',
          details: { ...receipt(merged), secret: 'private-details' },
        },
      },
      { type: 'message', message: { role: 'user', content: 'next' } },
      { type: 'message', message: { role: 'assistant', content: [toolCall('failed')] } },
      { type: 'message', message: { ...batchResult, toolCallId: 'failed', isError: true } },
    ]);
    expect(projection.blocks).toEqual(merged);
    expect(projection.supersededBlocks).toEqual(firstBatch);
    expect(projection.blockStats[0].commit).toEqual({
      callId: 'batch',
      callRef: 'm00004',
      resultRef: 'm00005',
      batch: ['b00001', 'b00002'],
    });
    expect(projection.blockStats[2].commit).toEqual({
      callId: 'merge',
      callRef: 'm00006',
      resultRef: 'm00007',
      batch: ['b00003'],
    });
    expect(projection.messages[3].calls).toMatchObject([
      { callId: 'batch', resultRef: 'm00005', inputOmitted: true },
      { callId: 'waiting', pending: true },
    ]);
    expect(projection.messages[4].results).toMatchObject([{ callId: 'batch', callRef: 'm00004' }]);
    expect(projection.messages[8].calls).toMatchObject([
      { callId: 'failed', resultRef: 'm00010', isError: true },
    ]);
    expect(projection.messages[8].projectedTokens).toBe(projection.messages[8].rawTokens);
    expect(projection.messages[3].projectedTokens).toBeLessThan(projection.messages[3].rawTokens);
    expect(projection.pendingCalls).toBe(1);
    expect(projection.pieces.map((piece) => piece.pendingCalls)).toEqual([0, 1, 0]);
    expect(projection.pieces.at(-1)?.protectedRef).toBe('m00008');
    expect(projection.messages.filter((row) => row.protected).map((row) => row.ref)).toEqual([
      'm00008',
    ]);
    expect(JSON.stringify(projection)).not.toContain('private-');
  });

  it.each([
    ['missing', []],
    ['failed', [{ ...batchResult, isError: true }]],
    ['proposal', [{ ...batchResult, content: '{"proposed":true}' }]],
    ['partial', [{ ...batchResult, content: JSON.stringify(receipt(firstBatch.slice(0, 1))) }]],
    ['wrong tool', [{ ...batchResult, toolName: 'read' }]],
    [
      'conflicting',
      [
        {
          ...batchResult,
          details: receipt(firstBatch),
          content: JSON.stringify(receipt(firstBatch.slice(0, 1))),
        },
      ],
    ],
    ['duplicate', [batchResult, batchResult]],
  ] as const)('does not invent commit evidence for a %s receipt', async (_, results) => {
    const projection = await projectionFor([
      ...compressionHistory,
      ...results.map((message) => ({ type: 'message', message })),
    ]);
    expect(projection.activeBlockCount).toBe(2);
    expect(projection.blockStats.map((stat) => stat.commit)).toEqual([null, null]);
  });

  it('does not resurrect a deleted original when a ledger block also covers it', async () => {
    const projection = await projectionFor([
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'private-deleted' }] },
      },
      ...compressionHistory.slice(1),
      { type: 'message', message: batchResult },
      { type: 'context_edit', targetId: 'e0', replacement: null },
    ]);
    expect(projection.messages[0]).toMatchObject({
      archived: true,
      projectedTokens: 0,
      contextChange: 'deleted',
    });
    expect(JSON.stringify(projection)).not.toContain('private-');
  });

  it('preserves raw weights but projects only Pi-retained rows, edits and native summaries', async () => {
    const projection = await projectionFor([
      { type: 'message', message: { role: 'user', content: 'old'.repeat(500) } },
      { type: 'message', message: { role: 'user', content: 'private-deleted' } },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolName: 'read',
          toolCallId: 'orphan',
          content: 'private-replaced',
        },
      },
      { type: 'compaction', firstKeptEntryId: 'e1', summary: 'native', tokensBefore: 100 },
      { type: 'context_edit', targetId: 'e1', replacement: null },
      { type: 'context_edit', targetId: 'e2', replacement: { content: 'tiny' } },
      { type: 'branch_summary', summary: 'branch', fromId: 'e2' },
    ]);
    expect(projection.messages.map((row) => row.projectedTokens)).toEqual([0, 0, 2]);
    expect(projection.messages.map((row) => row.contextChange)).toEqual([
      'compacted',
      'deleted',
      'replaced',
    ]);
    expect(projection.messages[2].preview).toBe('tiny');
    expect(projection.pieces.flatMap((piece) => piece.projectedClasses)).toEqual([
      { key: 'history', bytes: 6 },
      { key: 'results', bytes: 4 },
      { key: 'history', bytes: 6 },
    ]);
    expect(JSON.stringify(projection)).not.toContain('private-');
  });

  it('counts an autonomous summary exactly once even when its range precedes native compaction', async () => {
    const projection = await projectionFor([
      ...compressionHistory,
      { type: 'message', message: batchResult },
      { type: 'compaction', firstKeptEntryId: 'e2', summary: 'short', tokensBefore: 100 },
    ]);
    expect(
      projection.pieces.filter((piece) => piece.blockId).map((piece) => piece.projectedTokens)
    ).toEqual([3, 3]);
    expect(projection.visibleCount).toBe(3);
  });

  it('never forwards untrusted tool-name payloads from malformed JSONL', async () => {
    const name = { arguments: 'private-field' };
    const { report } = await reportFor([
      {
        type: 'message',
        message: { role: 'system', content: '', toolsAdded: [{ name, parameters: {} }] },
      },
      {
        type: 'message',
        message: { role: 'toolResult', toolName: name, toolCallId: 'bad', content: 'safe' },
      },
    ]);
    expect(JSON.stringify(report)).not.toContain('private-field');
    expect(report.items.find((item) => item.kind === 'result')).not.toHaveProperty('name');
  });

  it('replays system deltas in order and reports cache usage from the last successful response', async () => {
    const answer = (input: number, stopReason = 'stop') => ({
      type: 'message',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'ok' }],
        stopReason,
        usage: { input, output: 500, cacheRead: 25, cacheWrite: 5 },
      },
    });
    const { report } = await reportFor([
      { type: 'message', message: { role: 'user', content: 'hello' } },
      answer(5),
      {
        type: 'message',
        message: {
          role: 'system',
          content: '',
          timestamp: 2,
          toolsAdded: [{ name: 'late', description: 'x'.repeat(6000), parameters: {} }],
        },
      },
      answer(70),
      answer(400, 'error'),
    ]);
    expect(report.series[1] - report.series[0]).toBeGreaterThan(1000);
    expect(report.lastRequest).toEqual({ actualInput: 100, cachedRead: 25, cacheWrite: 5 });
  });

  it.each([IPC_CHANNELS.CONTEXT_PROJECTION, IPC_CHANNELS.CONTEXT_REPORT])(
    'rejects unauthorized senders and invalid conversationId: %s',
    async (channel) => {
      const handler = mocks.handlers.get(channel)!;
      mocks.authorized = false;
      expect(await handler({ sender: { id: 1 } }, { conversationId: 'c1' })).toEqual({
        ok: false,
        error: 'forbidden',
      });
      mocks.authorized = true;
      expect(await handler({ sender: { id: 1 } }, { conversationId: '' })).toEqual({
        ok: false,
        error: 'invalid conversationId',
      });
      expect(await handler({ sender: { id: 1 } }, 'bad')).toEqual({
        ok: false,
        error: 'invalid conversationId',
      });
    }
  );

  it('reports active tool definitions, calls and multi-part results separately, without transcript payloads', async () => {
    const tool = (name: string) => ({ name, description: 'private-schema', parameters: {} });
    const { report } = await reportFor([
      {
        type: 'message',
        message: {
          role: 'system',
          content: 'private-policy',
          toolsAdded: [tool('old'), tool('read')],
        },
      },
      {
        type: 'message',
        message: {
          role: 'system',
          content: '',
          toolsRemoved: [{ name: 'old' }],
          toolsAdded: [tool('read')],
        },
      },
      { type: 'message', message: { role: 'user', content: 'private-prompt' } },
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'private-thought' },
            { type: 'text', text: 'private-text' },
            ...['a', 'b'].map((id) => ({
              type: 'toolCall',
              name: 'read',
              id,
              arguments: { secret: 'private-value' },
            })),
          ],
        },
      },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'a',
          content: [
            { type: 'text', text: 'private-result'.repeat(180) },
            { type: 'text', text: 'extra' },
          ],
        },
      },
      {
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'b', toolName: 'read', content: 'small' },
      },
      ...[1, 2, 3, 4].map((i) => ({
        type: 'message',
        message: { role: 'user', content: 'x'.repeat(i * 8) },
      })),
    ]);
    expect(report.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'definition', name: 'read', count: 1 }),
        expect.objectContaining({ kind: 'call', name: 'read', count: 2 }),
        expect.objectContaining({ kind: 'result', name: 'read', count: 2 }),
        expect.objectContaining({ kind: 'thinking', count: 1 }),
        expect.objectContaining({ kind: 'modelText', count: 1 }),
        expect.objectContaining({ kind: 'userText', count: 5 }),
        expect.objectContaining({ kind: 'system' }),
      ])
    );
    expect(report.items.some((item) => item.name === 'old')).toBe(false);
    expect(report.largest).toHaveLength(5);
    expect(report.largest[0].ref).toBe('m00003');
    expect(report.largest[0].tokens).toBeGreaterThan(report.largest[1].tokens);
    expect(JSON.stringify(report)).not.toContain('private-');
  });

  it('uses only the active branch, latest calibration window and open before-delivery intents', async () => {
    const sample = (value: number) => ({ local: 15, actual: 23, estimatedBeforeSend: value });
    const budget = (samples: number[]) => ({
      type: 'custom',
      customType: 'enso.budget-calibration',
      data: {
        version: 1,
        modelConfigIdentity: 'cfg',
        samples: samples.map(sample),
      },
    });
    const pending = { id: 'a', body: 'Verify', before_delivery: true, status: 'open' };
    const { report, workingState } = await reportFor([
      budget([10]),
      { type: 'message', message: { role: 'user', content: 'sibling' } },
      { ...budget([10, 20]), parentId: 'e0' },
      {
        type: 'custom',
        customType: 'enso.working-state',
        data: {
          version: 1,
          revision: 3,
          goal: 'goal',
          notes: 'notes',
          todos: [
            pending,
            { ...pending, id: 'b', before_delivery: false },
            { ...pending, id: 'c', status: 'done' },
            { ...pending, id: 'd', status: 'dropped' },
          ],
        },
      },
    ]);
    expect(report.largest).toEqual([]);
    expect(report.series).toEqual([10, 20]);
    expect(report.calibration.lastActual).toBe(23);
    expect(report.beforeDeliveryIntents).toEqual([pending]);
    expect(report.intentReminders).toEqual([]);
    expect(workingState.revision).toBe(3);
  });

  it('excludes compacted and deleted messages and counts only the edited result', async () => {
    const { report } = await reportFor([
      { type: 'message', message: { role: 'user', content: 'old'.repeat(500) } },
      { type: 'message', message: { role: 'user', content: 'remove'.repeat(500) } },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolName: 'read',
          toolCallId: 'r',
          content: 'rewrite'.repeat(500),
        },
      },
      { type: 'compaction', firstKeptEntryId: 'e1', summary: 'short', tokensBefore: 100 },
      { type: 'context_edit', targetId: 'e1', replacement: null },
      { type: 'context_edit', targetId: 'e2', replacement: { content: 'tiny' } },
    ]);
    expect(report.largest.map((x) => x.ref)).toEqual(['m00003']);
    expect(report.largest[0].tokens).toBeLessThan(100);
    expect(report.items.some((item) => item.kind === 'userText')).toBe(false);
    expect(report.items.some((item) => item.kind === 'summary')).toBe(true);
    expect(report.rawTokens).toBeGreaterThan(report.projectedTokens);
  });

  it('labels local history estimates when there are no recorded predictions, skipping failed responses', async () => {
    const { report } = await reportFor([
      { type: 'message', message: { role: 'user', content: 'question' } },
      { type: 'message', message: { role: 'assistant', stopReason: 'error', content: [] } },
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'reply' }] },
      },
      { type: 'message', message: { role: 'user', content: 'next' } },
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'long'.repeat(500) }] },
      },
    ]);
    expect(report.seriesSource).toBe('reconstructed');
    expect(report.series).toHaveLength(2);
    expect(report.series[1]).toBeGreaterThan(report.series[0]);
    expect(report.series[1]).toBeLessThan(report.projectedTokens);
  });

  it('folds authoritative JSONL into projection view without accepting disk paths', async () => {
    const root = mkdtempSync(join(tmpdir(), 'enso-ctx-ipc-'));
    tempDirs.push(root);
    mkdirSync(root, { recursive: true });
    const sessionFile = join(root, 's.jsonl');
    const lines = [
      {
        type: 'session',
        id: randomUUID(),
        version: 3,
        timestamp: new Date().toISOString(),
        cwd: root,
      },
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: 'Hello context', timestamp: 10 },
      },
      {
        type: 'custom',
        id: 'w1',
        parentId: 'u1',
        timestamp: new Date().toISOString(),
        customType: 'enso.working-state',
        data: { version: 1, revision: 1, goal: 'Ship Phase 6', notes: 'Notes', todos: [] },
      },
    ];
    writeFileSync(sessionFile, lines.map((line) => JSON.stringify(line)).join('\n'));
    mocks.registry = {
      conversation: (id: string) =>
        id === 'c-1' ? { conversationId: 'c-1', sessionFile } : undefined,
    };

    const handler = mocks.handlers.get(IPC_CHANNELS.CONTEXT_PROJECTION)!;
    const res = (await handler({ sender: { id: 1 } }, { conversationId: 'c-1' })) as {
      ok: boolean;
      projection: {
        rawCount: number;
        rawTokens: number;
        projectedTokens: number;
        pieces: Array<{ startRef: string; endRef: string; messageCount: number }>;
        blockStats: unknown[];
        workingState: { goal: string };
        messages: Array<{ ref: string; preview: string; rawTokens: number }>;
      };
    };
    expect(res.ok).toBe(true);
    expect(res.projection.rawCount).toBe(1);
    expect(res.projection.rawTokens).toBeGreaterThan(0);
    expect(res.projection.projectedTokens).toBe(res.projection.rawTokens);
    expect(res.projection.pieces).toHaveLength(1);
    expect(res.projection.pieces[0]).toMatchObject({
      startRef: 'm00001',
      endRef: 'm00001',
      messageCount: 1,
    });
    expect(res.projection.blockStats).toEqual([]);
    expect(res.projection.workingState.goal).toBe('Ship Phase 6');
    expect(res.projection.messages[0]).toMatchObject({ ref: 'm00001', preview: 'Hello context' });
    expect(res.projection.messages[0].rawTokens).toBeGreaterThan(0);
  });

  it('returns an empty projection instead of an error for an unstarted conversation without a session file', async () => {
    mocks.registry = {
      conversation: (id: string) =>
        id === 'c-new' ? { conversationId: 'c-new', sessionFile: undefined } : undefined,
    };
    const handler = mocks.handlers.get(IPC_CHANNELS.CONTEXT_PROJECTION)!;
    const res = (await handler({ sender: { id: 1 } }, { conversationId: 'c-new' })) as {
      ok: boolean;
      projection: { rawCount: number; pieces: unknown[]; blocks: unknown[] };
    };
    expect(res.ok).toBe(true);
    expect(res.projection.rawCount).toBe(0);
    expect(res.projection.pieces).toEqual([]);
    expect(res.projection.blocks).toEqual([]);
  });
});
