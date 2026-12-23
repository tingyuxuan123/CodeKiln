import type { ProjectedMessage } from '@shared/types/agent';
import { describe, expect, it } from 'vitest';
import {
  buildMuseTimeline,
  friendlyToolLabel,
  parseDisplayMessage,
  shortHost,
} from './messageView';

const user: ProjectedMessage = { role: 'user', content: [{ type: 'text', text: '查看页面' }] };
const call: ProjectedMessage = {
  role: 'assistant',
  content: [{ type: 'toolCall', name: 'browser_click', id: 'same' }],
  stopReason: 'toolUse',
};
const result: ProjectedMessage = {
  role: 'toolResult',
  toolName: 'browser_click',
  toolCallId: 'same',
  isError: false,
  content: [],
};
const reply: ProjectedMessage = {
  role: 'assistant',
  content: [{ type: 'text', text: '已找到订单。' }],
  stopReason: 'stop',
};

describe('sidepanel turn boundaries', () => {
  it('keeps the actual reply during cleanup and across empty or thinking-only terminal records', () => {
    const messages = [user, call, result, reply, { role: 'assistant', content: [] }];
    for (const running of [true, false]) {
      expect(buildMuseTimeline(messages, running).at(-1)).toMatchObject({
        kind: 'assistant',
        text: '已找到订单。',
      });
    }
    expect(
      buildMuseTimeline(
        [user, reply, { role: 'assistant', content: [{ type: 'thinking', text: 'private' }] }],
        false
      ).at(-1)
    ).toMatchObject({ text: '已找到订单。' });
  });

  it('keeps final text after a tool in the same message, not the preamble', () => {
    const mixed: ProjectedMessage = {
      ...reply,
      content: [{ type: 'text', text: '先看看。' }, ...call.content, ...reply.content],
    };
    expect(buildMuseTimeline([user, mixed, result], false).at(-1)).toMatchObject({
      kind: 'assistant',
      text: '已找到订单。',
    });
  });

  it('ignores sparse upsert gaps and never matches results from another turn, tool or future call', () => {
    const sparse: ProjectedMessage[] = [];
    sparse[3] = user;
    sparse[5] = call;
    expect(buildMuseTimeline(sparse, false)).toMatchObject([
      { kind: 'user' },
      { kind: 'workCard', steps: [{ status: 'incomplete' }] },
    ]);
    const cards = buildMuseTimeline(
      [user, result, call, user, call, result, user, call, { ...result, toolName: 'bash' }],
      true
    ).filter((item) => item.kind === 'workCard');
    expect(cards).toMatchObject([
      { active: false, steps: [{ status: 'incomplete' }] },
      { active: false, steps: [{ status: 'done' }] },
      { active: true, steps: [{ status: 'running' }] },
    ]);
  });

  it('does not reactivate a previous card while the next prompt has no projection yet', () => {
    const first = { ...user, companionTabId: 1, companionTurnId: 'old' };
    expect(buildMuseTimeline([first, call, result, reply], true, 'new')).toMatchObject([
      { kind: 'user' },
      { kind: 'workCard', active: false, tabId: 1, turnId: 'old' },
      { kind: 'assistant', text: '已找到订单。' },
    ]);
  });

  it('distinguishes a stopped or failed turn from a missing tool result and preserves text', () => {
    const aborted = { ...user, companionAborted: true };
    const failed = { ...user, companionError: '连接超时' };
    const items = buildMuseTimeline([aborted, call, failed, call, reply], false);
    expect(items.filter((item) => item.kind === 'workCard')).toMatchObject([
      { active: false, steps: [{ status: 'aborted' }] },
      { active: false, hasError: true, steps: [{ status: 'error' }] },
    ]);
    expect(items.at(-1)).toMatchObject({ text: '已找到订单。', errorMessage: '连接超时' });
    expect(
      buildMuseTimeline([user, { role: 'assistant', stopReason: 'aborted', content: [] }], false)
    ).toContainEqual(expect.objectContaining({ kind: 'assistant', aborted: true }));
    expect(
      buildMuseTimeline(
        [user, reply, { role: 'assistant', stopReason: 'error', content: [] }],
        false
      )
    ).toContainEqual(
      expect.objectContaining({ text: '已找到订单。', errorMessage: expect.any(String) })
    );
  });

  it('does not use arbitrary tool arguments as previews or attach browser controls to other tools', () => {
    const args = {
      text: 'private',
      url: 'https://site/?token=private',
      query: 'private',
      ref: 'private',
    };
    const items = buildMuseTimeline(
      [
        user,
        {
          role: 'assistant',
          content: [
            { type: 'toolCall', name: 'browser_fill', id: 'a', arguments: args },
            { type: 'toolCall', name: 'web_search', id: 'b', arguments: args },
          ],
        },
      ],
      false
    );
    expect(JSON.stringify(items)).not.toContain('private');
    expect(items.slice(1)).toMatchObject([
      { kind: 'workCard', browser: true, steps: [{ toolName: 'browser_fill' }] },
      { kind: 'workCard', browser: false, steps: [{ toolName: 'web_search' }] },
    ]);
  });
});

describe('sidepanel messageView helpers', () => {
  it('strips injected Chrome page context header while preserving host badge', () => {
    const parsed = parseDisplayMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: '[当前 Chrome 标签页上下文]\ntabId: 12\ntitle: OpenMuse\nurl: https://github.com/OpenMuseAgent/OpenMuse\n\n看看这个项目',
        },
      ],
    });
    expect(parsed).toEqual({
      role: 'user',
      text: '看看这个项目',
      pageContextUrl: 'https://github.com/OpenMuseAgent/OpenMuse',
      segments: [{ type: 'text', text: '看看这个项目' }],
    });
  });

  it('collapses noisy multi-step tool narration into ONE clean Muse browser card plus final reply', () => {
    const items = buildMuseTimeline(
      [
        {
          role: 'user',
          content: [{ type: 'text', text: '帮我新建一张销售订单' }],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '我用占位符核对当前文本框引用与值，再修正文本字段。' },
            {
              type: 'toolCall',
              id: 'tc-1',
              name: 'browser_cdp',
              arguments: { description: '核对文本框引用与值' },
            },
          ],
        },
        {
          role: 'toolResult',
          toolCallId: 'tc-1',
          toolName: 'browser_cdp',
          isError: false,
          content: [{ type: 'text', text: 'ok' }],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '现在修正包装标准，并填写交货地点、预期毛利和备注。' },
            {
              type: 'toolCall',
              id: 'tc-2',
              name: 'browser_act',
              arguments: { description: '填写包装标准等文本字段' },
            },
          ],
        },
        {
          role: 'toolResult',
          toolCallId: 'tc-2',
          toolName: 'browser_act',
          isError: false,
          content: [{ type: 'text', text: 'ok' }],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '表单引用仍不稳定，我改用按字段标签定位。' },
            {
              type: 'toolCall',
              id: 'tc-3',
              name: 'browser_cdp',
              arguments: { description: '按标签读取表单字段值' },
            },
          ],
        },
        {
          role: 'toolResult',
          toolCallId: 'tc-3',
          toolName: 'browser_cdp',
          isError: false,
          content: [{ type: 'text', text: 'ok' }],
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: '已为你建好新的销售订单，单号：XSD2612220011。' }],
        },
      ],
      false
    );

    // Strictly 3 clean items: user bubble -> 1 collapsed browser work card -> final reply bubble
    expect(items.map((item) => item.kind)).toEqual(['user', 'workCard', 'assistant']);

    const card = items[1];
    expect(card?.kind).toBe('workCard');
    if (card?.kind === 'workCard') {
      expect(card.steps).toHaveLength(3);
      expect(card.latestLabel).toBe('按标签读取表单字段值');
      expect(card.active).toBe(false);
    }

    const finalReply = items[2];
    expect(finalReply?.kind).toBe('assistant');
    if (finalReply?.kind === 'assistant') {
      expect(finalReply.text).toBe('已为你建好新的销售订单，单号：XSD2612220011。');
    }
  });

  it('marks the latest workCard active while turn is running and hides intermediate chatter', () => {
    const items = buildMuseTimeline(
      [
        { role: 'user', content: [{ type: 'text', text: '看看这个项目' }] },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '先检查 DOM 结构。' },
            {
              type: 'toolCall',
              id: 'tc-1',
              name: 'browser_snapshot',
              arguments: { description: '打开销售订单页面' },
            },
          ],
        },
      ],
      true
    );

    expect(items.map((item) => item.kind)).toEqual(['user', 'workCard']);
    if (items[1]?.kind === 'workCard') {
      expect(items[1].active).toBe(true);
      expect(items[1].latestLabel).toBe('打开销售订单页面');
    }
  });

  it('suppresses trailing streaming chatter after tool calls while running so mid-loop text never flickers', () => {
    const items = buildMuseTimeline(
      [
        { role: 'user', content: [{ type: 'text', text: '新建销售订单' }] },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: '先看页面结构。' },
            {
              type: 'toolCall',
              id: 'tc-1',
              name: 'browser_snapshot',
              arguments: { description: '查看销售订单页面' },
            },
          ],
        },
        {
          role: 'toolResult',
          toolCallId: 'tc-1',
          toolName: 'browser_snapshot',
          isError: false,
          content: [{ type: 'text', text: 'ok' }],
        },
        {
          // Mid-loop assistant message currently streaming text before its next toolCall arrives
          role: 'assistant',
          content: [{ type: 'text', text: '表单引用仍不稳定，我改用按字段标签定位…' }],
        },
      ],
      true
    );

    expect(items.map((item) => item.kind)).toEqual(['user', 'workCard']);
    if (items[1]?.kind === 'workCard') {
      expect(items[1].active).toBe(true);
    }
  });

  it('keeps pure conversational replies without tool calls clean with no workCard', () => {
    const items = buildMuseTimeline(
      [
        { role: 'user', content: [{ type: 'text', text: '你好' }] },
        { role: 'assistant', content: [{ type: 'text', text: '你好！有什么可以帮你？' }] },
      ],
      false
    );
    expect(items.map((item) => item.kind)).toEqual(['user', 'assistant']);
  });

  it('formats shortHost and friendly Chinese tool labels including browser_cdp', () => {
    expect(shortHost('https://github.com/OpenMuseAgent/OpenMuse')).toBe('github.com');
    expect(friendlyToolLabel('browser_navigate')).toBe('打开网页');
    expect(friendlyToolLabel('browser_act')).toBe('批量操作页面');
    expect(friendlyToolLabel('browser_cdp')).toBe('读取页面 DOM');
  });
});
