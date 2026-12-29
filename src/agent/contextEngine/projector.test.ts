import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  type BlockRef,
  type BudgetConfig,
  type CompressionBlock,
  emptyWorkingState,
  estimateLocalTokens,
  type MessageRef,
} from '@shared/contextEngine';
import { describe, expect, it } from 'vitest';
import type { LedgerMessage, SessionContextSnapshot } from './ledger';
import { projectContextMessages } from './projector';
import { RESTRICTED_REQUEST_NOTICE } from './restrictedGate';

const m = (n: number): MessageRef => `m${String(n).padStart(5, '0')}` as MessageRef;
const b = (n: number): BlockRef => `b${String(n).padStart(5, '0')}` as BlockRef;

const config: BudgetConfig = {
  provider: 'anthropic',
  api: 'anthropic-messages',
  model: 'claude-test',
  contextWindow: 200_000,
  maxInputTokens: 190_000,
  maxOutputTokens: 10_000,
};
const nowMs = new Date(2024, 0, 1, 9, 5).getTime();

const user = (text: string, timestamp: number): AgentMessage => ({
  role: 'user',
  content: text,
  timestamp,
});

const assistant = (
  content: unknown[],
  timestamp: number,
  provider = 'anthropic',
  api = 'anthropic-messages'
): AgentMessage =>
  ({
    role: 'assistant',
    content,
    api,
    provider,
    model: 'claude-test',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp,
  }) as unknown as AgentMessage;

const toolResult = (
  callId: string,
  text: string,
  timestamp: number,
  isError = false
): AgentMessage =>
  ({
    role: 'toolResult',
    toolCallId: callId,
    toolName: 'read',
    content: [{ type: 'text', text }],
    isError,
    timestamp,
  }) as unknown as AgentMessage;

function ledger(
  message: AgentMessage,
  ref: MessageRef,
  extra: Partial<LedgerMessage> = {}
): LedgerMessage {
  const raw = message as unknown as { timestamp?: unknown };
  return {
    ref,
    role: message.role,
    realUser: message.role === 'user',
    message,
    entryId: `entry-${ref}`,
    timestamp: typeof raw.timestamp === 'number' ? raw.timestamp : 0,
    origin: message.role,
    archived: false,
    ...extra,
  };
}

function snapshot(
  messages: LedgerMessage[],
  extra: Partial<SessionContextSnapshot> = {}
): SessionContextSnapshot {
  return {
    messages,
    blocks: [],
    allBlocks: [],
    working: emptyWorkingState(),
    budget: { modelConfigIdentity: '', samples: [] },
    committedCalls: new Set<string>(),
    revision: 'rev-1',
    ...extra,
  };
}

function block(
  n: number,
  start: number,
  end: number,
  summary = '### Current State\n- done',
  topic = 'Early work'
): CompressionBlock {
  return {
    id: b(n),
    start_ref: m(start),
    end_ref: m(end),
    topic,
    summary,
    supersedes: [],
  };
}

function textOf(message: AgentMessage | undefined): string {
  if (!message) return '';
  const content = (message as unknown as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      const record = part as { type?: unknown; text?: unknown };
      return record?.type === 'text' && typeof record.text === 'string' ? record.text : '';
    })
    .join('');
}

function conversation(result: ReturnType<typeof projectContextMessages>): AgentMessage[] {
  return result.messages.slice(0, -1);
}

describe('projectContextMessages', () => {
  const responses = {
    provider: 'proxy',
    api: 'openai-responses',
    model: 'new',
    contextWindow: 32_000,
  };
  const project = (messages: AgentMessage[], target: BudgetConfig = responses) =>
    projectContextMessages(messages, snapshot(messages.map((msg, i) => ledger(msg, m(i + 1)))), {
      cwd: '/workspace',
      config: target,
      now: nowMs,
    });

  it.each([{ model: 'new' }, { provider: 'other' }, { api: 'openai-completions' }])(
    'counts only replayable history after a switch: %j',
    (change) => {
      const noise = 'x'.repeat(120_000);
      const target = { ...responses, model: 'claude-test', ...change };
      const text = { type: 'text', text: 'reply' };
      const call = { type: 'toolCall', id: 'c', name: 'read', arguments: { details: 'visible' } };
      const result = toolResult('c', 'answer', 30);
      const clean = project([assistant([text, call], 20, 'proxy', responses.api), result], target);
      const reply = assistant(
        [
          { type: 'thinking', thinking: noise, thinkingSignature: noise },
          { ...text, textSignature: noise },
          { ...call, thoughtSignature: noise },
        ],
        20,
        'proxy',
        responses.api
      );
      if (reply.role !== 'assistant') throw new Error('expected assistant');
      const noisy = {
        ...reply,
        diagnostics: [{ type: 'prefix_mismatch', timestamp: 20, details: { message: noise } }],
        rawStopReason: noise,
      };
      const history = [noisy, { ...result, details: { fileChanges: noise } }];
      const measured = project(history, target);
      expect(measured.report.allowed).toBe(true);
      expect(measured.report).toEqual(clean.report);
      expect(measured.partitions).toEqual(clean.partitions);
      expect(measured.top).toEqual(clean.top);
      expect(conversation(measured)).toEqual(history);
      expect(conversation(measured)[0]).toMatchObject({ rawStopReason: noise });
      expect(conversation(measured)[1]).toMatchObject({ details: { fileChanges: noise } });
    }
  );

  it('charges same-model Responses reasoning once, not the encoded size of replay signatures', () => {
    const target = { ...responses, model: 'claude-test' };
    const signature = JSON.stringify({ type: 'reasoning', encrypted_content: 'x'.repeat(120_000) });
    const thinking = { type: 'thinking', thinking: '', thinkingSignature: signature };
    const message = assistant(
      [thinking, thinking, { type: 'text', text: 'ok' }],
      20,
      'proxy',
      target.api
    );
    if (message.role !== 'assistant') throw new Error('expected assistant');
    const measured = (reasoning: number) =>
      project([{ ...message, usage: { ...message.usage, output: 4000, reasoning } }], target);
    const small = measured(10);
    const large = measured(3010);
    expect(large.report.allowed).toBe(true);
    expect(large.report.localEstimate - small.report.localEstimate).toBe(3000);
    expect(large.top[0].tokens - small.top[0].tokens).toBe(3000);
    expect(conversation(large)[0]).toMatchObject({ content: message.content });
  });

  it('uses total output as a floor when Responses defaults missing reasoning usage to zero', () => {
    const target = { ...responses, model: 'claude-test' };
    const message = assistant(
      [{ type: 'thinking', thinking: '', thinkingSignature: '{"type":"reasoning"}' }],
      20,
      'proxy',
      target.api
    );
    if (message.role !== 'assistant') throw new Error('expected assistant');
    const measured = project(
      [{ ...message, usage: { ...message.usage, output: 31_000, reasoning: 0 } }],
      target
    );
    expect(measured.top[0].tokens).toBe(31_000);
    expect(measured.report.allowed).toBe(false);
  });

  it.each(['thinking', 'text', 'toolCall'])(
    'counts Gemini reasoning, not the opaque signature on a %s part',
    (type) => {
      const target = { ...responses, api: 'google-generative-ai', model: 'claude-test' };
      const signature = 'A'.repeat(120_000);
      const block =
        type === 'thinking'
          ? { type, thinking: 'summary', thinkingSignature: signature }
          : type === 'text'
            ? { type, text: 'answer', textSignature: signature }
            : {
                type,
                id: 'c',
                name: 'read',
                arguments: { path: 'a' },
                thoughtSignature: signature,
              };
      const message = assistant([block], 20, 'proxy', target.api);
      if (message.role !== 'assistant') throw new Error('expected assistant');
      const measured = project(
        [{ ...message, usage: { ...message.usage, output: 3100, reasoning: 3000 } }],
        target
      );
      expect(measured.report.allowed).toBe(true);
      expect(measured.top[0].tokens).toBeGreaterThanOrEqual(3000);
      expect(measured.top[0].tokens).toBeLessThan(3100);
      expect(conversation(measured)[0]).toMatchObject({ content: [block] });
    }
  );

  it('omits failed responses and local metadata but still blocks on large visible arguments and results', () => {
    const huge = '字'.repeat(40_000);
    const answer = assistant([{ type: 'text', text: huge }], 20, 'proxy', responses.api);
    if (answer.role !== 'assistant') throw new Error('expected assistant');
    const failed = project([
      { ...answer, stopReason: 'error' },
      { ...answer, stopReason: 'aborted' },
    ]);
    expect(failed.report).toEqual(project([]).report);
    expect(failed.top).toEqual([]);
    const call = { type: 'toolCall', id: 'c', name: 'read', arguments: { details: huge } };
    expect(project([assistant([call], 20)]).report.allowed).toBe(false);
    expect(project([toolResult('c', huge, 30)]).report.allowed).toBe(false);
    expect(project([answer]).report.allowed).toBe(false);
  });

  it('budgets read images per image, not per base64 character, without changing the tool result', () => {
    const data = 'A'.repeat(2_800_856);
    const image = { type: 'image' as const, mimeType: 'image/png', data };
    const makeResult = (
      copies: number,
      text = 'Read image file [image/png]'
    ): Extract<AgentMessage, { role: 'toolResult' }> => ({
      role: 'toolResult',
      toolName: 'read',
      toolCallId: 'icon',
      isError: false,
      timestamp: 30,
      content: [{ type: 'text', text }, ...Array.from({ length: copies }, () => image)],
    });
    const result = makeResult(1);
    const one = project([result]);
    const two = project([makeResult(2)]);
    expect(one.report.allowed).toBe(true);
    expect(one.top[0].tokens).toBeGreaterThanOrEqual(1000);
    expect(two.top[0].tokens).toBeGreaterThan(one.top[0].tokens + 999);
    expect(one.partitions.map((p) => p.name)).toContain('results');
    expect(one.partitions.reduce((sum, p) => sum + p.tokens, 0)).toBe(one.report.localEstimate);
    expect(conversation(one)[0]).toBe(result);
    expect(result.content).toContainEqual({ ...image, data });
    // Data URLs pasted into text really are text, even next to an image block.
    expect(project([makeResult(1, `data:image/png;base64,${data}`)]).report.allowed).toBe(false);
  });

  it('hides covered originals and inserts one user summary at the block start', () => {
    const first = ledger(user('first', 10), m(1));
    const reply = ledger(assistant([{ type: 'text', text: 'reply' }], 20), m(2));
    const latest = ledger(user('latest', 30), m(3));
    const active = block(1, 1, 2);
    const branch = [first.message, reply.message, latest.message];

    const result = projectContextMessages(
      branch,
      snapshot([first, reply, latest], { blocks: [active], allBlocks: [active] }),
      { cwd: '/workspace/project', config, now: nowMs }
    );
    const visible = conversation(result);
    expect(visible).toHaveLength(2);
    expect(visible[0].role).toBe('user');
    expect(textOf(visible[0])).toBe(
      '<history block_id=b00001 start_ref=m00001 end_ref=m00002>\nEarly work\n### Current State\n- done\n</history>'
    );
    expect(JSON.stringify(visible)).not.toContain('first');
    expect(JSON.stringify(visible)).not.toContain('reply');
    expect(textOf(visible[0])).not.toContain('〔');
    expect(textOf(visible[0])).not.toContain('\n[m');
    expect(textOf(visible[1])).toContain('[m00003]\nlatest');
    expect((branch[0] as unknown as { content: string }).content).toBe('first');
  });

  it('matches a microcompacted tool result without reintroducing hidden snapshot text', () => {
    const ancient = ledger(user('ancient', 10), m(1));
    const call = ledger(
      assistant([{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'x' } }], 20),
      m(2)
    );
    const raw = toolResult('call-1', 'raw original', 30);
    const result = ledger(raw, m(3));
    const next = ledger(user('next', 40), m(4));
    const active = block(1, 1, 2);
    const edited = {
      ...(raw as unknown as Record<string, unknown>),
      content: [{ type: 'text', text: '[Old read result cleared to save context.]' }],
    } as unknown as AgentMessage;

    const projected = projectContextMessages(
      [edited, next.message],
      snapshot([ancient, call, result, next], { blocks: [active], allBlocks: [active] }),
      { cwd: '/workspace/project', config, now: nowMs }
    );
    const visible = conversation(projected);
    expect(visible).toHaveLength(2);
    expect(visible[0].role).toBe('toolResult');
    expect(JSON.stringify(visible[0])).toContain('Old read result cleared');
    expect(JSON.stringify(visible)).not.toContain('ancient');
    expect(JSON.stringify(visible)).not.toContain('raw original');
    expect(JSON.stringify(visible)).not.toContain('<history');
    expect(textOf(visible[1])).toContain('[m00004]\nnext');
  });

  it('uses content and call ids to avoid crossing duplicate timestamps', () => {
    const alpha = ledger(user('alpha', 1000), m(1));
    const beta = ledger(user('beta', 1000), m(2));
    const resultOne = ledger(toolResult('c1', 'r1', 2000), m(3));
    const resultTwo = ledger(toolResult('c2', 'r2', 2000), m(4));
    const snap = snapshot([alpha, beta, resultOne, resultTwo]);

    const onlyBeta = projectContextMessages([user('beta', 1000), resultTwo.message], snap, {
      cwd: '/workspace/project',
      config,
      now: nowMs,
    });
    const onlyBetaVisible = conversation(onlyBeta);
    expect(textOf(onlyBetaVisible[0])).toContain('[m00002]\nbeta');
    expect(textOf(onlyBetaVisible[0])).not.toContain('[m00001]');
    expect(textOf(onlyBetaVisible[1])).toContain('r2');
    expect(textOf(onlyBetaVisible[1])).not.toContain('r1');

    const bothUsers = projectContextMessages([user('alpha', 1000), user('beta', 1000)], snap, {
      cwd: '/workspace/project',
      config,
      now: nowMs,
    });
    const bothVisible = conversation(bothUsers);
    expect(textOf(bothVisible[0])).toContain('[m00001]\nalpha');
    expect(textOf(bothVisible[1])).toContain('[m00002]\nbeta');
  });

  it('projects committed compress_context inputs as omitted and keeps failed calls intact', () => {
    const first = ledger(user('go', 10), m(1));
    const okArgs = { ranges: [{ start_ref: 'm00001', end_ref: 'm00002' }] };
    const badArgs = { ranges: [{ start_ref: 'm00001', end_ref: 'm00009' }] };
    const call = ledger(
      assistant(
        [
          { type: 'toolCall', id: 'ok', name: 'compress_context', arguments: okArgs },
          { type: 'toolCall', id: 'bad', name: 'compress_context', arguments: badArgs },
          { type: 'text', text: 'note' },
        ],
        20
      ),
      m(2)
    );
    const okResult = ledger(toolResult('ok', 'committed', 30), m(3));
    const badResult = ledger(toolResult('bad', 'failed', 40, true), m(4));
    const branch = [first.message, call.message, okResult.message, badResult.message];

    const projected = projectContextMessages(
      branch,
      snapshot([first, call, okResult, badResult], {
        committedCalls: new Set(['ok']),
      }),
      { cwd: '/workspace/project', config, now: nowMs }
    );
    const visible = conversation(projected);
    const callText = visible.find((message) => message.role === 'assistant');
    const parts = (callText as unknown as { content: Array<Record<string, unknown>> }).content;
    const ok = parts.find((part) => part.id === 'ok');
    const bad = parts.find((part) => part.id === 'bad');
    expect(ok?.arguments).toEqual({ input_omitted: true });
    expect(bad?.arguments).toEqual(badArgs);
    expect(parts.some((part) => part.type === 'text' && part.text === 'note')).toBe(true);
    const original = (branch[1] as unknown as { content: Array<Record<string, unknown>> })
      .content[0];
    expect(original.arguments).toEqual(okArgs);
  });

  it('prepends the local time marker and ref header only to real user messages', () => {
    const ts = new Date(2024, 0, 1, 9, 5).getTime();
    const real = ledger(user('hello', ts), m(1));
    const imageMessage = {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'AA==' } },
        { type: 'text', text: 'look' },
      ],
      timestamp: ts,
    } as unknown as AgentMessage;
    const withImage = ledger(imageMessage, m(2));
    const synthetic = ledger(user('not real', ts), m(3), {
      realUser: false,
      origin: 'summary',
    });

    const projected = projectContextMessages(
      [real.message, withImage.message, synthetic.message],
      snapshot([real, withImage, synthetic]),
      { cwd: '/workspace/project', config, now: nowMs }
    );
    const visible = conversation(projected);
    expect(textOf(visible[0])).toBe('〔2024-01-01 Mon 09:05〕\n[m00001]\nhello');
    const blocks = (visible[1] as unknown as { content: Array<Record<string, unknown>> }).content;
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toEqual({
      type: 'text',
      text: '〔2024-01-01 Mon 09:05〕\n[m00002]\n',
    });
    expect(blocks[1].type).toBe('image');
    expect(blocks[2]).toEqual({ type: 'text', text: 'look' });
    expect(textOf(visible[2])).toBe('not real');
    expect(branchMessage(real).content as string).toBe('hello');
  });

  it('strips Anthropic thinking through the compression waterline unless enabled mode exempts it', () => {
    const msgs = thinkingFixture();
    const snap = snapshot(msgs, { thinkingCutoff: m(2) });
    const branch = msgs.map((entry) => entry.message);

    const normal = projectContextMessages(branch, snap, {
      cwd: '/workspace/project',
      config,
      now: nowMs,
    });
    const normalVisible = conversation(normal) as unknown as Array<{
      content: Array<Record<string, unknown>>;
    }>;
    expect(normalVisible[1].content).toEqual([{ type: 'text', text: 'a1' }]);
    expect(normalVisible[3].content).toEqual([
      { type: 'thinking', thinking: 't2', thinkingSignature: 'sig-t2' },
      { type: 'text', text: 'a2' },
    ]);

    const enabled = projectContextMessages(branch, snap, {
      cwd: '/workspace/project',
      config: { ...config, thinking: { mode: 'enabled', level: 'medium' } },
      now: nowMs,
    });
    const adaptive = projectContextMessages(branch, snap, {
      cwd: '/workspace/project',
      config: { ...config, thinking: { mode: 'adaptive', level: 'medium' } },
      now: nowMs,
    });
    expect(JSON.stringify(conversation(adaptive)[1])).not.toContain('sig-t1');
    const enabledVisible = conversation(enabled) as unknown as Array<{
      content: Array<Record<string, unknown>>;
    }>;
    expect(enabledVisible[1].content).toEqual([
      { type: 'thinking', thinking: 't1', thinkingSignature: 'sig-t1' },
      { type: 'text', text: 'a1' },
      { type: 'redacted_thinking', data: 'r1' },
    ]);

    const otherProtocol = projectContextMessages(branch, snap, {
      cwd: '/workspace/project',
      config: { ...config, provider: 'openai', api: 'openai-responses' },
      now: nowMs,
    });
    const otherVisible = conversation(otherProtocol) as unknown as Array<{
      content: Array<Record<string, unknown>>;
    }>;
    expect(otherVisible[1].content).toHaveLength(3);

    const restricted = projectContextMessages(branch, snap, {
      cwd: '/workspace/project',
      config,
      now: nowMs,
      restricted: true,
    });
    const restrictedVisible = conversation(restricted) as unknown as Array<{
      content: Array<Record<string, unknown>>;
    }>;
    expect(restrictedVisible[1].content).toEqual([{ type: 'text', text: 'a1' }]);
    expect(restrictedVisible[3].content).toEqual([
      { type: 'thinking', thinking: 't2', thinkingSignature: 'sig-t2' },
      { type: 'text', text: 'a2' },
    ]);
    const unrestrictedCutoff = projectContextMessages(branch, snapshot(msgs), {
      cwd: '/workspace/project',
      config,
      now: nowMs,
      restricted: true,
    });
    const restrictedNoCutoff = conversation(unrestrictedCutoff) as unknown as Array<{
      content: Array<Record<string, unknown>>;
    }>;
    expect(restrictedNoCutoff[1].content).toEqual([
      { type: 'thinking', thinking: 't1', thinkingSignature: 'sig-t1' },
      { type: 'text', text: 'a1' },
      { type: 'redacted_thinking', data: 'r1' },
    ]);
    expect(restrictedNoCutoff[3].content).toEqual([
      { type: 'thinking', thinking: 't2', thinkingSignature: 'sig-t2' },
      { type: 'text', text: 'a2' },
    ]);
    expect(branch[1] as unknown).not.toEqual(normalVisible[1]);
    expect(
      (branch[1] as unknown as { content: Array<Record<string, unknown>> }).content
    ).toHaveLength(3);
  });

  it('keeps the latest same-provider adaptive tool_use thinking past the cutoff', () => {
    const msgs = [
      ledger(user('q1', 1), m(1)),
      ledger(
        assistant(
          [
            { type: 'thinking', thinking: 'old-thought', thinkingSignature: 'sig-old' },
            { type: 'toolCall', id: 'old-call', name: 'read', arguments: { path: 'a' } },
          ],
          2
        ),
        m(2)
      ),
      ledger(toolResult('old-call', 'old result', 3), m(3)),
      ledger(user('q2', 4), m(4)),
      ledger(
        assistant(
          [
            { type: 'thinking', thinking: 'recent-thought', thinkingSignature: 'sig-recent' },
            { type: 'toolCall', id: 'recent-call', name: 'read', arguments: { path: 'b' } },
          ],
          5
        ),
        m(5)
      ),
      ledger(toolResult('recent-call', 'recent result', 6), m(6)),
    ];
    const branch = msgs.map((entry) => entry.message);
    const snap = snapshot(msgs, { thinkingCutoff: m(6) });
    const adaptive = conversation(
      projectContextMessages(branch, snap, {
        cwd: '/workspace/project',
        config: { ...config, thinking: { mode: 'adaptive', level: 'medium' } },
        now: nowMs,
      })
    ) as unknown as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    const adaptiveAssistants = adaptive.filter((message) => message.role === 'assistant');
    expect(adaptiveAssistants[0].content.some((block) => block.signature === 'sig-old')).toBe(
      false
    );
    expect(
      adaptiveAssistants[1].content.some(
        (block) => block.type === 'thinking' && block.thinkingSignature === 'sig-recent'
      )
    ).toBe(true);
    expect(adaptiveAssistants[1].content.some((block) => block.type === 'toolCall')).toBe(true);

    const ordinary = conversation(
      projectContextMessages(branch, snap, {
        cwd: '/workspace/project',
        config,
        now: nowMs,
      })
    ) as unknown as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    const ordinaryAssistants = ordinary.filter((message) => message.role === 'assistant');
    expect(
      ordinaryAssistants[1].content.some((block) => block.thinkingSignature === 'sig-recent')
    ).toBe(false);
  });

  it('inserts fully truncated active summaries after a Pi compactionSummary once', () => {
    const messages = [
      ledger(user('old-one', 10), m(1)),
      ledger(assistant([{ type: 'text', text: 'old-two' }], 20), m(2)),
      ledger(user('old-three', 30), m(3)),
      ledger(assistant([{ type: 'text', text: 'old-four' }], 40), m(4)),
      ledger(user('kept-user', 50), m(5)),
      ledger(assistant([{ type: 'text', text: 'kept-assistant' }], 60), m(6)),
      ledger(user('cleanup-secret', 70), m(7)),
    ];
    const second = block(2, 3, 4, 'SECOND-SUMMARY', 'Second');
    const first = block(1, 1, 2, 'FIRST-SUMMARY', 'First');
    const cleanup = block(3, 7, 7, 'CLEANUP-SUMMARY-MUST-NOT-APPEAR', 'Cleanup');
    const compactionSummary = {
      role: 'compactionSummary',
      summary: 'prior pi compaction summary',
      tokensBefore: 1000,
      timestamp: 45,
    } as unknown as AgentMessage;
    const projected = projectContextMessages(
      [compactionSummary, messages[4].message, messages[5].message],
      snapshot(messages, {
        blocks: [second, first, cleanup],
        allBlocks: [second, first, cleanup],
      }),
      { cwd: '/workspace/project', config, now: nowMs }
    );
    const visible = conversation(projected);
    expect(visible.map((message) => message.role)).toEqual([
      'compactionSummary',
      'user',
      'user',
      'user',
      'assistant',
    ]);
    expect((visible[0] as unknown as { summary: string }).summary).toBe(
      'prior pi compaction summary'
    );
    expect(textOf(visible[1])).toContain('<history block_id=b00001');
    expect(textOf(visible[1])).toContain('FIRST-SUMMARY');
    expect(textOf(visible[2])).toContain('<history block_id=b00002');
    expect(textOf(visible[2])).toContain('SECOND-SUMMARY');
    expect(textOf(visible[3])).toContain('[m00005]\nkept-user');
    expect(textOf(visible[4])).toBe('kept-assistant');
    const serialized = JSON.stringify(visible);
    expect(serialized).not.toContain('old-one');
    expect(serialized).not.toContain('old-two');
    expect(serialized).not.toContain('old-three');
    expect(serialized).not.toContain('old-four');
    expect(serialized).not.toContain('cleanup-secret');
    expect(serialized).not.toContain('CLEANUP-SUMMARY-MUST-NOT-APPEAR');
    expect(serialized.match(/block_id=b00001/g)).toHaveLength(1);
    expect(serialized.match(/block_id=b00002/g)).toHaveLength(1);
  });

  it('strips pre-switch thinking across a foreign provider even in enabled mode', () => {
    const msgs = [
      ledger(user('q1', 1), m(1)),
      ledger(
        assistant(
          [
            { type: 'thinking', thinking: 't1', thinkingSignature: 'sig-t1' },
            { type: 'text', text: 'a1' },
          ],
          2
        ),
        m(2)
      ),
      ledger(user('q2', 3), m(3)),
      ledger(
        assistant(
          [
            { type: 'thinking', thinking: 't2', thinkingSignature: 'sig-t2' },
            { type: 'text', text: 'a2' },
          ],
          4
        ),
        m(4)
      ),
      ledger(user('q3', 5), m(5)),
      ledger(
        assistant(
          [
            { type: 'thinking', thinking: 't3', thinkingSignature: 'sig-t3' },
            { type: 'text', text: 'a3' },
          ],
          6,
          'openai',
          'openai-responses'
        ),
        m(6)
      ),
      ledger(user('q4', 7), m(7)),
      ledger(
        assistant(
          [
            { type: 'thinking', thinking: 't4', thinkingSignature: 'sig-t4' },
            { type: 'text', text: 'a4' },
            { type: 'redacted_thinking', data: 'r4' },
          ],
          8
        ),
        m(8)
      ),
    ];
    const branch = msgs.map((entry) => entry.message);
    const projected = projectContextMessages(branch, snapshot(msgs, { thinkingCutoff: m(2) }), {
      cwd: '/workspace/project',
      config,
      now: nowMs,
      thinkingEnabled: true,
      restricted: true,
    });
    const visible = conversation(projected) as unknown as Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }>;
    const assistants = visible.filter((message) => message.role === 'assistant');
    expect(assistants[0].content).toEqual([{ type: 'text', text: 'a1' }]);
    expect(assistants[1].content).toEqual([{ type: 'text', text: 'a2' }]);
    expect(assistants[2].content).toEqual([{ type: 'text', text: 'a3' }]);
    expect(assistants[3].content).toEqual([
      { type: 'thinking', thinking: 't4', thinkingSignature: 'sig-t4' },
      { type: 'text', text: 'a4' },
      { type: 'redacted_thinking', data: 'r4' },
    ]);
  });

  it('only asks for an internal delivery check on actionable requests with open delivery todos', () => {
    const first = ledger(user('hello', nowMs), m(1));
    const todo = {
      id: 'check',
      body: 'verify the result',
      status: 'open' as const,
      before_delivery: true,
    };
    const project = (todos: SessionContextSnapshot['working']['todos'], restricted = false) => {
      const result = projectContextMessages(
        [first.message],
        snapshot([first], {
          working: { ...emptyWorkingState(), todos },
        }),
        { cwd: '/workspace', config, now: nowMs, restricted }
      );
      expect(result.messages).toHaveLength(2);
      expect(result.report.localEstimate).toBeGreaterThanOrEqual(
        estimateLocalTokens(result.messages)
      );
      return textOf(result.messages.at(-1));
    };
    const tail = project([todo]);
    expect(tail).toContain('[Delivery check]');
    expect(tail).toContain('working_state_update');
    expect(tail).toContain('yield');
    expect(tail.match(/verify the result/g)).toHaveLength(1);
    expect(project([todo], true)).not.toContain('[Delivery check]');
    expect(
      project([
        { ...todo, before_delivery: false },
        { ...todo, id: 'done', status: 'done' },
        { ...todo, id: 'dropped', status: 'dropped' },
      ])
    ).not.toContain('[Delivery check]');
  });

  it('assembles runtime with clock, workspace, working state, todos, memory errors and notices', () => {
    const first = ledger(user('hello', nowMs), m(1));
    const working = {
      revision: 2,
      goal: 'ship it',
      notes: 'keep cache',
      todos: [
        { id: 't1', body: 'open task', status: 'open' as const, before_delivery: true },
        { id: 't2', body: 'done task', status: 'done' as const, before_delivery: false },
        { id: 't3', body: 'dropped task', status: 'dropped' as const, before_delivery: false },
        { id: 't4', body: 'normal open', status: 'open' as const, before_delivery: false },
      ],
    };
    const projected = projectContextMessages([first.message], snapshot([first], { working }), {
      cwd: '/workspace/project',
      config,
      now: nowMs,
      memoryErrors: ['/abs/secret/bad.md: parse error\nline2', 'other.md: failed'],
      restricted: true,
    });
    const runtime = projected.messages.at(-1);
    expect(runtime?.role).toBe('user');
    const tail = textOf(runtime);
    expect(tail.startsWith('<runtime>\n')).toBe(true);
    expect(tail.endsWith('\n</runtime>')).toBe(true);
    expect(tail).toContain('Current time: 2024-01-01 Mon 09:05 ');
    expect(tail).toMatch(/Current time: 2024-01-01 Mon 09:05 [+-]\d{2}:\d{2}/);
    expect(tail).toContain('Workspace: /workspace/project');
    expect(tail).toContain('[Working State]\n{"goal":"ship it","notes":"keep cache"}');
    expect(tail).toContain(
      '[Session Todos]\n[{"id":"t1","body":"open task","before_delivery":true},{"id":"t4","body":"normal open"}]'
    );
    expect(tail).toContain('[Memory File Errors] bad.md: parse error line2; other.md: failed');
    expect(tail).not.toContain('/abs/secret');
    expect(tail).toContain(RESTRICTED_REQUEST_NOTICE);
    expect(tail).not.toContain('Context occupancy is about');
    expect(projected.report.zone).toBe('normal');
    expect(projected.report.allowed).toBe(true);
    expect(projected.report.localEstimate).toBeGreaterThanOrEqual(
      estimateLocalTokens(projected.messages)
    );

    const unrestricted = projectContextMessages([first.message], snapshot([first]), {
      cwd: '/workspace/project',
      config,
      now: nowMs,
    });
    expect(textOf(unrestricted.messages.at(-1))).not.toContain(RESTRICTED_REQUEST_NOTICE);
  });

  it.each(['x', 'xx', 'xxx'])(
    'keeps partition sums exact for thousands of short, individually rounded messages: %s',
    (text) => {
      const rows = Array.from({ length: 2000 }, (_, i) => ledger(user(text, nowMs + i), m(i + 1)));
      const projected = projectContextMessages(
        rows.map((row) => row.message),
        snapshot(rows),
        {
          cwd: '/workspace',
          config,
          now: nowMs,
          overhead: 300,
          toolTokens: 100,
          memory: { text: 'rule', notices: new Map(), warnings: [] },
        }
      );
      expect(projected.partitions.find((p) => p.name === 'runtime')?.tokens).toBeGreaterThan(0);
      expect(projected.partitions.reduce((sum, p) => sum + p.tokens, 0)).toBe(
        projected.report.localEstimate
      );
    }
  );

  it('includes overhead in report.localEstimate and renders budget warnings above thresholds', () => {
    const first = ledger(user('hello', nowMs), m(1));
    const snap = snapshot([first]);
    const base = projectContextMessages([first.message], snap, {
      cwd: '/workspace/project',
      config,
      now: nowMs,
      overhead: 0,
    });
    const withOverhead = projectContextMessages([first.message], snap, {
      cwd: '/workspace/project',
      config,
      now: nowMs,
      overhead: 5000,
    });
    expect(withOverhead.report.localEstimate - base.report.localEstimate).toBe(5000);

    const smallConfig: BudgetConfig = {
      provider: 'anthropic',
      api: 'anthropic-messages',
      model: 'small',
      contextWindow: 30_000,
      maxInputTokens: 29_000,
      maxOutputTokens: 1_000,
    };
    const warning = projectContextMessages([first.message], snap, {
      cwd: '/workspace/project',
      config: smallConfig,
      now: nowMs,
      overhead: 20_000,
    });
    expect(warning.report.zone).toBe('warning');
    expect(textOf(warning.messages.at(-1))).toContain('Context occupancy is about');
    expect(textOf(warning.messages.at(-1))).not.toContain('Occupancy is above 90%');
    expect(warning.report.localEstimate).toBeGreaterThanOrEqual(
      estimateLocalTokens(warning.messages) + 20_000
    );

    const high = projectContextMessages([first.message], snap, {
      cwd: '/workspace/project',
      config: smallConfig,
      now: nowMs,
      overhead: 25_000,
    });
    expect(high.report.zone).toBe('high');
    expect(high.report.allowed).toBe(false);
    expect(textOf(high.messages.at(-1))).toContain('Occupancy is above 90%');
  });

  it('appends runtime after pending tool results without breaking tool pairing', () => {
    const first = ledger(user('go', 10), m(1));
    const call = ledger(
      assistant(
        [
          { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a' } },
          { type: 'toolCall', id: 'c2', name: 'read', arguments: { path: 'b' } },
        ],
        20
      ),
      m(2)
    );
    const resultOne = ledger(toolResult('c1', 'one', 30), m(3));
    const resultTwo = ledger(toolResult('c2', 'two', 40), m(4));
    const branch = [first.message, call.message, resultOne.message, resultTwo.message];
    const projected = projectContextMessages(
      branch,
      snapshot([first, call, resultOne, resultTwo]),
      { cwd: '/workspace/project', config, now: nowMs }
    );
    expect(projected.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'toolResult',
      'user',
    ]);
    expect(textOf(projected.messages[2])).toBe('one');
    expect(textOf(projected.messages[3])).toBe('two');
    expect(textOf(projected.messages[4])).toContain('<runtime>');
    const bounded = projectContextMessages(branch, snapshot([first, call, resultOne, resultTwo]), {
      cwd: '/workspace/project',
      config: {
        ...config,
        contextWindow: 30_000,
        maxInputTokens: 29_000,
        maxOutputTokens: 1_000,
      },
      now: nowMs,
      overhead: 20_000,
    });
    expect(bounded.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'toolResult',
      'user',
    ]);
    expect(bounded.report.zone).toBe('warning');
    expect(textOf(bounded.messages.at(-1))).toContain('Context occupancy is about');
  });

  it('returns the five largest projected blocks with stable refs', () => {
    const first = ledger(user('a', 10), m(1));
    const reply = ledger(assistant([{ type: 'text', text: 'b' }], 20), m(2));
    const third = ledger(user(`visible-${'x'.repeat(300)}`, 30), m(3));
    const fourth = ledger(assistant([{ type: 'text', text: 'd'.repeat(100) }], 40), m(4));
    const fifth = ledger(user('e', 50), m(5));
    const sixth = ledger(assistant([{ type: 'text', text: 'f'.repeat(100) }], 60), m(6));
    const seventh = ledger(user('g', 70), m(7));
    const active = block(1, 1, 2, 'S'.repeat(4000), 'Huge summary');
    const messages = [first, reply, third, fourth, fifth, sixth, seventh];
    const projected = projectContextMessages(
      messages.map((entry) => entry.message),
      snapshot(messages, { blocks: [active], allBlocks: [active] }),
      { cwd: '/workspace/project', config, now: nowMs }
    );
    expect(projected.top).toHaveLength(5);
    expect(projected.top[0].ref).toBe('b00001');
    expect(projected.top.every((entry) => entry.tokens > 0)).toBe(true);
    expect(new Set(projected.top.map((entry) => entry.ref)).size).toBe(5);
    for (let index = 1; index < projected.top.length; index += 1) {
      expect(projected.top[index - 1].tokens).toBeGreaterThanOrEqual(projected.top[index].tokens);
    }
    expect(projected.top.map((entry) => entry.ref)).not.toContain('m00001');
    expect(projected.top.map((entry) => entry.ref)).not.toContain('m00002');
  });
});

function branchMessage(entry: LedgerMessage): { content: unknown } {
  return entry.message as unknown as { content: unknown };
}

function thinkingFixture(): LedgerMessage[] {
  return [
    ledger(user('q1', 10), m(1)),
    ledger(
      assistant(
        [
          { type: 'thinking', thinking: 't1', thinkingSignature: 'sig-t1' },
          { type: 'text', text: 'a1' },
          { type: 'redacted_thinking', data: 'r1' },
        ],
        20
      ),
      m(2)
    ),
    ledger(user('q2', 30), m(3)),
    ledger(
      assistant(
        [
          { type: 'thinking', thinking: 't2', thinkingSignature: 'sig-t2' },
          { type: 'text', text: 'a2' },
        ],
        40
      ),
      m(4)
    ),
    ledger(user('q3', 50), m(5)),
  ];
}
