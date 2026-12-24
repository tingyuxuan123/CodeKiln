import type { ProjectedMessage } from '@shared/types/agent';
import { describe, expect, it } from 'vitest';
import { buildTimeline, type TimelineItem } from '@/stores/sessions/timeline';
import { turnFileChanges } from './turnFileChanges';

type Tool = Extract<TimelineItem, { kind: 'tool' }>;

const tool = (key: string, extra: Partial<Tool>): TimelineItem =>
  ({
    kind: 'tool',
    key,
    name: 'edit',
    summary: 'src/a.ts',
    output: 'ok',
    state: 'ok',
    edits: null,
    writeContent: null,
    todos: null,
    agentMeta: null,
    durationMs: 1,
    ...extra,
  }) as Tool;
const user = (key: string): TimelineItem =>
  ({ kind: 'user', key, text: 'u', images: [] }) as TimelineItem;
const reply = (key: string, turnEnd = true): TimelineItem =>
  ({
    kind: 'text',
    key,
    text: 'done',
    streaming: false,
    ...(turnEnd ? { turnEnd } : {}),
  }) as TimelineItem;

describe('turnFileChanges', () => {
  it('归并实际落盘快照而不是 edits 块或中间版本；覆盖写入、部分成功、删除都保留真实行号', () => {
    const items = [
      user('0'),
      tool('1-0', {
        name: 'write',
        summary: './src/a.ts',
        writeContent: 'temp\n',
        editDiff: { oldText: 'keep\nold\n', newText: 'temp\n' },
      }),
      tool('2-0', {
        summary: 'src/./tmp/../a.ts',
        edits: [{ oldText: 'temp', newText: 'middle' }],
        editDiff: { oldText: 'temp\n', newText: 'middle\n' },
      }),
      tool('3-0', {
        name: 'apply_patch',
        state: 'error',
        fileChanges: [
          { path: '/repo/src/a.ts', type: 'update', oldText: 'middle\n', newText: 'keep\nfinal\n' },
          { path: 'gone.ts', type: 'delete', oldText: 'gone\n', newText: '' },
        ],
      }),
      reply('4-0'),
    ];
    expect(turnFileChanges(items, '/repo').get(4)).toMatchObject({
      added: 1,
      removed: 2,
      files: [
        {
          path: 'src/a.ts',
          added: 1,
          removed: 1,
          firstChangedLine: 2,
          snapshot: { oldText: 'keep\nold\n', newText: 'keep\nfinal\n' },
        },
        {
          path: 'gone.ts',
          added: 0,
          removed: 1,
          firstChangedLine: 1,
          snapshot: { oldText: 'gone\n', newText: '' },
        },
      ],
    });
  });

  it('经过 timeline 保留 hashline、write 和 patch 的工具标识、真实行数，不把相同截断预览当作净快照', () => {
    const preview = {
      oldText: 'same\n…',
      newText: 'same\n…',
      truncated: true as const,
      stats: { added: 2, removed: 1, firstChangedLine: 26001 },
    };
    const messages: ProjectedMessage[] = [
      { role: 'user', content: [] },
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', name: 'edit', id: 'a', arguments: { input: '[a.ts#ABCD]\nPUT' } },
          { type: 'toolCall', name: 'write', id: 'b', arguments: { path: 'b.ts', content: '' } },
          { type: 'toolCall', name: 'apply_patch', id: 'c', arguments: {} },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'a',
        toolName: 'edit',
        content: [{ type: 'text', text: 'ok' }],
        editDiff: preview,
      },
      {
        role: 'toolResult',
        toolCallId: 'b',
        toolName: 'write',
        content: [{ type: 'text', text: 'ok' }],
        editDiff: { oldText: 'old', newText: '' },
      },
      {
        role: 'toolResult',
        toolCallId: 'c',
        toolName: 'apply_patch',
        content: [],
        fileChanges: [
          { path: 'other', type: 'add', oldText: '', newText: 'x' },
          { path: 'c.ts', type: 'update', ...preview },
        ],
      },
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done' }] },
    ];
    const result = turnFileChanges(buildTimeline(messages, false)).get(5);
    expect(result).toMatchObject({ added: 5, removed: 3 });
    expect(result?.files[0]).toMatchObject({
      path: 'a.ts',
      ...preview.stats,
      refs: [{ toolCallId: 'a', index: 0 }],
    });
    expect(result?.files[1]).toMatchObject({
      path: 'c.ts',
      ...preview.stats,
      refs: [{ toolCallId: 'c', index: 1 }],
    });
    expect(result?.files[0]).not.toHaveProperty('snapshot');
    expect(result?.files[2]).toMatchObject({ path: 'b.ts', removed: 1 });
  });

  it('本轮改回原文时不累计临时增删', () => {
    const items = [
      user('0'),
      ...['a', 'b'].map((oldText, index) =>
        tool(`${index + 1}-0`, {
          name: 'apply_patch',
          fileChanges: [{ path: 'x.ts', oldText, newText: index ? 'a' : 'b', type: 'update' }],
        })
      ),
      reply('3-0'),
    ];
    expect(turnFileChanges(items).get(3)).toMatchObject({
      added: 0,
      removed: 0,
      files: [{ snapshot: { oldText: 'a', newText: 'a' } }],
    });
  });

  it('分页截到半轮时，即使只见一次小文件操作也要按工具标识补全净改动', () => {
    const file = turnFileChanges(
      [
        tool('21-0', {
          fileToolCallId: 'last',
          editDiff: { oldText: 'intermediate', newText: 'final' },
        }),
        reply('23-0'),
      ],
      '/repo',
      21
    ).get(23)?.files[0];
    expect(file).toMatchObject({ refs: [{ toolCallId: 'last', index: 0 }], partialTurn: true });
    expect(file?.snapshot).toBeUndefined();
  });

  it('多步执行期间不闪现卡片，整轮结束后才在最终回复汇总所有改动', () => {
    const messages: ProjectedMessage[] = [
      { role: 'user', content: [{ type: 'text', text: '修改并校验' }] },
      {
        role: 'assistant',
        stopReason: 'toolUse',
        content: [
          {
            type: 'toolCall',
            id: 'write',
            name: 'write',
            arguments: { path: 'src/a.ts', content: 'hello\n' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'write',
        toolName: 'write',
        content: [{ type: 'text', text: 'ok' }],
      },
      {
        role: 'assistant',
        stopReason: 'toolUse',
        content: [
          { type: 'text', text: '已修改，继续校验' },
          { type: 'toolCall', id: 'check', name: 'bash', arguments: { command: 'pnpm test' } },
        ],
      },
    ];
    expect(turnFileChanges(buildTimeline(messages, true)).size).toBe(0);
    messages.push({
      role: 'toolResult',
      toolCallId: 'check',
      toolName: 'bash',
      content: [{ type: 'text', text: 'passed' }],
    });
    expect(turnFileChanges(buildTimeline(messages, true)).size).toBe(0);
    messages.push({
      role: 'assistant',
      stopReason: 'stop',
      content: [{ type: 'text', text: '修改完成，校验通过' }],
    });
    expect(turnFileChanges(buildTimeline(messages, true)).size).toBe(0);
    expect([...turnFileChanges(buildTimeline(messages, false))]).toEqual([
      [5, { added: 1, removed: 0, files: [{ path: 'src/a.ts', added: 1, removed: 0 }] }],
    ]);
  });

  it('按本轮结尾的消息下标聚合：同一文件多次改动合并，按改动量降序', () => {
    const items = [
      user('0'),
      tool('1-0', { summary: 'src/a.ts', edits: [{ oldText: 'a', newText: 'b\nc' }] }),
      tool('1-1', { name: 'write', summary: 'docs/new.md', writeContent: 'x\ny\nz\n' }),
      tool('3-0', { summary: 'src/a.ts', edits: [{ oldText: '', newText: 'd' }] }),
      reply('5-0'),
    ];
    const summary = turnFileChanges(items).get(5);
    expect(summary).toEqual({
      added: 6,
      removed: 1,
      files: [
        { path: 'src/a.ts', added: 3, removed: 1 },
        { path: 'docs/new.md', added: 3, removed: 0 },
      ],
    });
  });

  it('apply_patch 按每个落盘文件分别计入；改动量相同时按路径排', () => {
    const items = [
      user('0'),
      tool('1-0', {
        name: 'apply_patch',
        summary: '2 files',
        fileChanges: [
          { path: '/repo/src/x.ts', oldText: 'a', newText: 'b', type: 'update' },
          { path: '/repo/src/y.ts', oldText: '', newText: 'n\nm', type: 'add' },
        ],
      }),
      reply('2-0'),
    ];
    expect(turnFileChanges(items, '/repo').get(2)?.files).toMatchObject([
      { path: 'src/x.ts', added: 1, removed: 1 },
      { path: 'src/y.ts', added: 2, removed: 0 },
    ]);
  });

  it('失败或未完成的工具、非改动工具、没改文件的轮次都不产生卡片', () => {
    const items = [
      user('0'),
      tool('1-0', { state: 'error', edits: [{ oldText: 'a', newText: 'b' }] }),
      tool('1-1', { state: 'running', edits: [{ oldText: 'a', newText: 'b' }] }),
      tool('1-2', { name: 'bash', summary: 'pnpm test' }),
      reply('2-0'),
      user('3'),
      reply('4-0'),
    ];
    const result = turnFileChanges(items);
    expect(result.get(2)).toBeUndefined();
    expect(result.get(4)).toBeUndefined();
  });

  it('每轮独立：上一轮的改动不算进下一轮；未结束的轮没有卡片', () => {
    const items = [
      user('0'),
      tool('1-0', { summary: 'a.ts', edits: [{ oldText: '', newText: 'x' }] }),
      reply('2-0'),
      user('3'),
      tool('4-0', { summary: 'b.ts', edits: [{ oldText: '', newText: 'y' }] }),
      reply('5-0', false),
    ];
    const result = turnFileChanges(items);
    expect(result.get(2)?.files.map((file) => file.path)).toEqual(['a.ts']);
    expect(result.get(5)).toBeUndefined();
  });

  it('折叠后组内的工具也算：读 tool-group 的 children', () => {
    const nested = tool('1-0', { summary: 'a.ts', edits: [{ oldText: '', newText: 'x' }] });
    const items = [
      user('0'),
      {
        kind: 'tool-group',
        key: 'g',
        expanded: false,
        count: 1,
        children: [nested],
      } as unknown as TimelineItem,
      reply('2-0'),
    ];
    expect(turnFileChanges(items).get(2)?.added).toBe(1);
  });
});
