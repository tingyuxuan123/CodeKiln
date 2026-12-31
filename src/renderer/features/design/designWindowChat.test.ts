import type { ProjectedMessage } from '@shared/types/agent';
import { expect, it } from 'vitest';
import { projectDesignChat } from './designWindowChat';

const text = (role: string, text: string): ProjectedMessage => ({
  role,
  content: [{ type: 'text', text }],
});

it('only projects visible user and assistant text and tool names in order, no payloads or hidden prefixes', () => {
  const chat = projectDesignChat({
    title: '画板',
    lastModelId: 'test-model',
    messages: [
      text('system', 'secret system'),
      text(
        'user',
        '<workspace-migrated>secret path</workspace-migrated>\n\n<role>secret</role>\n\n调整间距'
      ),
      text(
        'user',
        '<plan-mode>\nPlan mode is ON secret\n</plan-mode>\n\n<skill name="demo" location="/secret">\nsecret instructions\n</skill>\n\n改颜色'
      ),
      text('user', '<goal-continuation>secret</goal-continuation>'),
      text('user', '<agent-notification>secret</agent-notification>'),
      text('user', '<background-task-update>secret</background-task-update>'),
      text(
        'user',
        '[Referenced past chat "旧稿" — transcript file: /secret (pi session jsonl; read it if relevant)]'
      ),
      {
        role: 'assistant',
        content: [
          { type: 'thinking', text: 'secret reasoning' },
          { type: 'text', text: '准备<thinking>secret' },
          { type: 'text', text: ' thought</thinking>调整' },
          { type: 'toolCall', name: 'vetd_create', id: 'secret-id', arguments: { raw: 'secret' } },
          { type: 'text', text: '完成<memory_snapshot>secret</memory_snapshot>' },
          { type: 'image', mimeType: 'image/png', data: 'secret' },
        ],
      },
      text('toolResult', 'secret result'),
      text('assistant', '<thinking>secret incomplete'),
      text('user', '<skill name="truncated" location="/secret">\nsecret partial skill…'),
      text('compactionSummary', 'secret compact'),
    ],
  });
  expect(chat).toEqual({
    title: '画板',
    model: 'test-model',
    needsAttention: false,
    messages: [
      { role: 'user', text: '调整间距' },
      { role: 'user', text: '/skill:demo 改颜色' },
      { role: 'user', text: '@旧稿' },
      { role: 'assistant', text: '准备调整' },
      { role: 'tool', text: 'vetd_create' },
      { role: 'assistant', text: '完成' },
    ],
  });
  expect(JSON.stringify(chat)).not.toContain('secret');
});

it('keeps interleaved tool calls from splitting a hidden thought into visible text', () => {
  const snapshot = projectDesignChat({
    title: '',
    messages: [
      {
        role: 'assistant',
        content: [
          { type: 'text', text: '开始<thinking>secret' },
          { type: 'toolCall', name: 'vetd_status', id: 'one' },
          { type: 'text', text: 'secret</thinking>完成' },
        ],
      },
    ],
  });
  expect(snapshot.messages).toEqual([
    { role: 'assistant', text: '开始' },
    { role: 'tool', text: 'vetd_status' },
    { role: 'assistant', text: '完成' },
  ]);
});

it('caps chat from the newest end of the transcript, including total and per-field UTF-16 budgets', () => {
  const messages = Array.from({ length: 150 }, (_, i) => text('user', `message ${i}`));
  const chat = projectDesignChat({
    title: 'a'.repeat(800),
    lastModelId: 'b'.repeat(266),
    messages,
  });
  expect(chat.title).toHaveLength(256);
  expect(chat.model).toHaveLength(256);
  expect(chat.messages).toHaveLength(40);
  expect(chat.messages[0].text).toBe('message 110');
  expect(chat.messages.at(-1)?.text).toBe('message 149');
  const big = projectDesignChat({
    title: '',
    messages: [
      ...messages,
      ...Array.from({ length: 10 }, (_, i) => text('assistant', `${i}${'😀'.repeat(9000)}`)),
    ],
  });
  expect(big.messages.at(-1)?.text[0]).toBe('9');
  expect(
    big.messages.every((m) => m.text.length <= 8192 && !/[\uD800-\uDBFF]$/u.test(m.text))
  ).toBe(true);
  expect(big.messages.reduce((n, m) => n + m.text.length, 0)).toBeLessThanOrEqual(32768);
});

it('reports human approvals or questions without copying action details; auto-review is silent', () => {
  const pending = {
    requestId: 'id',
    tool: 'write',
    kind: 'file-write' as const,
    summary: 'secret preview',
  };
  const source = {
    title: 'demo',
    messages: [],
    pendingApprovals: [{ ...pending, phase: 'reviewing' as const }],
  };
  expect(projectDesignChat(source).needsAttention).toBe(false);
  expect(projectDesignChat({ ...source, pendingApprovals: [pending] })).toEqual({
    title: 'demo',
    messages: [],
    needsAttention: true,
  });
  expect(
    projectDesignChat({ ...source, pendingAsks: [{ requestId: 'id', question: 'secret' }] })
  ).toEqual({ title: 'demo', messages: [], needsAttention: true });
});
