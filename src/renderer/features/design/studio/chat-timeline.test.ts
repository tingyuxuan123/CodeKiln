import type { DesignWindowChat } from '@shared/types/design';
import { expect, it } from 'vitest';
import { studioTimeline } from './chat-timeline';

const messages: DesignWindowChat['messages'] = [
  { key: '41:0', role: 'user', text: '第一轮', timestamp: 500 },
  { key: '42:0', role: 'assistant', text: '说明', model: 'model-a', timestamp: 600 },
  { key: '42:1', role: 'tool', text: 'vetd_status', state: 'done' },
  { key: '44:0', role: 'assistant', text: '完成' },
  { key: '45:0', role: 'user', text: '第二轮' },
  { key: '46:0', role: 'tool', text: 'apply_patch', state: 'error' },
  { key: '48:0', role: 'assistant', text: '正在重试', model: 'model-b' },
];

it('借用主时间线的轮次头、工具状态和收口操作，不把上轮正文当作流式尾部', () => {
  const rows = studioTimeline(messages, true);
  expect(rows[0]).toMatchObject({
    kind: 'user',
    text: '第一轮',
    timestamp: 500,
    replyModel: 'model-a',
    replyAt: 600,
  });
  expect(rows[1]).toMatchObject({ kind: 'text', streaming: false, turnEnd: false });
  expect(rows[2]).toMatchObject({ kind: 'tool', state: 'ok', name: 'vetd_status', output: null });
  expect(rows[3]).toMatchObject({ kind: 'text', streaming: false, turnEnd: true });
  expect(rows[4]).toMatchObject({ kind: 'user', replyModel: 'model-b' });
  expect(rows[5]).toMatchObject({
    kind: 'tool',
    state: 'error',
    name: 'apply_patch',
    output: null,
  });
  expect(rows[6]).toMatchObject({ kind: 'text', streaming: true, turnEnd: false });
  expect(studioTimeline(messages, false).at(-1)).toMatchObject({ streaming: false, turnEnd: true });
});

it('窗口截掉早期条目时保留其余行身份，未完成工具不会被标成回复正文', () => {
  const full = studioTimeline(messages, true);
  const tail = studioTimeline(
    [...messages.slice(2), { key: '48:1', role: 'tool', text: 'read', state: 'running' }],
    true
  );
  expect(tail.slice(0, -1).map((row) => row.key)).toEqual(full.slice(2).map((row) => row.key));
  expect(tail.at(-1)).toMatchObject({ kind: 'tool', state: 'running' });
  expect(tail.at(-2)).toMatchObject({ kind: 'text', streaming: false, turnEnd: false });
  expect(studioTimeline([], false)).toEqual([]);
});
