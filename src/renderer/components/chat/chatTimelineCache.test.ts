import type { ProjectedMessage } from '@shared/types/agent';
import { describe, expect, it } from 'vitest';
import { createChatTimelineCache } from './chatTimelineCache';

const user = (text: string): ProjectedMessage => ({
  role: 'user',
  content: [{ type: 'text', text }],
});
const input = (conversationId: string) => ({
  conversationId,
  messages: [user(conversationId)],
  customEntries: [],
  cwd: '/repo',
  historyBaseIndex: 0,
  running: false,
});

describe('会话时间线的有界投影缓存', () => {
  it('来回切换复用正文和文件汇总；输入引用变化或换工作区必须失效', () => {
    const read = createChatTimelineCache();
    const a = input('a');
    const first = read(a);
    expect(read(input('b')).items).not.toBe(first.items);
    expect(read({ ...a }).items).toBe(first.items);
    expect(read(a).turnFiles).toBe(first.turnFiles);
    expect(read({ ...a, cwd: '/new' }).turnFiles).not.toBe(first.turnFiles);
    const changed = read({ ...a, historyBaseIndex: 10 });
    expect(changed.items[0].key).toMatch(/^10/);
    const replaced = read({ ...a, messages: [user('fresh')] });
    expect(replaced.items[0]).toMatchObject({ kind: 'user', text: 'fresh' });
    expect(read({ ...a, compaction: 'running' }).items.at(-1)?.kind).toBe('compaction-progress');
  });

  it('最近使用的六份保留，淘汰后重建；同一数组跨会话不串文件上下文', () => {
    const read = createChatTimelineCache();
    const sessions = Array.from('abcdefg', input);
    const [a, b] = sessions;
    const first = sessions.slice(0, 6).map(read);
    expect(read(a)).toBe(first[0]);
    read(sessions[6]);
    expect(read(b).items).not.toBe(first[1].items);
    expect(read(a)).toBe(first[0]);
    expect(read({ ...a, conversationId: 'other' }).turnFiles.conversationId).toBe('other');
  });

  it('运行中完整快照替换历史，即使工具 ID 和请求没变也更新文件差异', () => {
    const read = createChatTimelineCache();
    const snapshot = (oldText: string): ProjectedMessage[] => [
      user('edit'),
      {
        role: 'assistant',
        stopReason: 'toolUse',
        content: [
          {
            type: 'toolCall',
            id: 'e',
            name: 'write',
            arguments: { path: 'x.ts', content: 'done' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolName: 'write',
        toolCallId: 'e',
        content: [],
        editDiff: { oldText, newText: 'done' },
      },
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] },
      user('continue'),
      { role: 'assistant', content: [{ type: 'text', text: '...' }] },
    ];
    const live = { ...input('a'), running: true };
    const text = (old: string) =>
      read({ ...live, messages: snapshot(old) }).turnFiles.summaries.get(3)?.files[0].snapshot
        ?.oldText;
    expect(text('first')).toBe('first');
    expect(text('second')).toBe('second');
  });

  it('流式增量只用于当前会话；离开后替换前缀、同序号末条不得命中旧行', () => {
    const read = createChatTimelineCache();
    const live = (question: string, answer: string) => ({
      ...input('a'),
      running: true,
      messages: [
        user(question),
        { role: 'assistant', content: [{ type: 'text', text: answer }] },
      ] as ProjectedMessage[],
    });
    const start = live('old', '1');
    const first = read(start);
    const update = live('old', '12');
    update.customEntries = start.customEntries;
    update.messages[0] = start.messages[0];
    const second = read(update);
    expect(second.items[0]).toBe(first.items[0]);
    expect(second.items.at(-1)).toMatchObject({ text: '12' });
    expect(second.turnFiles).toBe(first.turnFiles);
    read(input('b'));
    const back = read(live('new', '123'));
    expect(back.items[0]).toMatchObject({ text: 'new' });
    const withProgress = read({ ...live('new', '1234'), compaction: 'queued' });
    expect(withProgress.items.at(-1)?.kind).toBe('compaction-progress');
  });
});
