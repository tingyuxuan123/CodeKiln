// @vitest-environment happy-dom
import type { ProjectedMessage } from '@shared/types/agent';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SubagentDirectoryEntry } from '@/lib/subagentTargets';
import { SubagentInput, SubagentPreview } from './SubagentObservation';

const state = vi.hoisted(() => ({
  conversations: {} as Record<string, { messages: ProjectedMessage[] }>,
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: Object.assign((select: (s: typeof state) => unknown) => select(state), {
    getState: () => state,
  }),
}));
vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values?.[name] ?? '')),
  }),
}));

const entry: SubagentDirectoryEntry = {
  agentId: 'agent',
  childConversationId: 'child',
  mode: 'coworker',
  title: '核对协议',
  origin: 'agent-tool',
  closed: false,
  canOpenConversation: true,
  status: 'running',
  createdAt: 1,
  ended: false,
  elapsedMs: 12000,
};
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('子代理观察', () => {
  it('未提供文字理由时展示实际匹配专长，不杜撰解释或显示任意文本', () => {
    const preview = (strength: string) => {
      state.conversations.parent = {
        messages: [
          {
            role: 'toolResult',
            toolName: 'subagent',
            toolCallId: 't',
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  agentId: 'agent',
                  runId: 'r',
                  selection: { model: 'P/test', strength },
                }),
              },
            ],
          },
        ],
      };
      return renderToStaticMarkup(<SubagentPreview parentId="parent" label="检查" entry={entry} />);
    };
    expect(preview('review')).toContain('Review');
    expect(preview('untrusted')).not.toContain('untrusted');
  });
  it('派发原因按父会话真实回执关联，不把其他代理的选型或私有提示当作理由', () => {
    state.conversations.child = { messages: [] };
    state.conversations.parent = {
      messages: [
        {
          role: 'toolResult',
          toolName: 'subagent',
          toolCallId: 't',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                agentId: 'agent',
                runId: 'r',
                selection: { model: 'P/audit', reason: '适合独立审查' },
              }),
            },
          ],
        },
        {
          role: 'toolResult',
          toolName: 'subagent',
          toolCallId: 'other',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                agentId: 'other',
                runId: 'r2',
                selection: { model: 'Q/other', reason: '其他任务' },
              }),
            },
          ],
        },
      ],
    };
    const html = renderToStaticMarkup(
      <SubagentPreview parentId="parent" label="核对协议" entry={{ ...entry, modelId: 'audit' }} />
    );
    expect(html).toContain('P/audit');
    expect(html).toContain('适合独立审查');
    expect(html).not.toContain('其他任务');
  });
  it('运行预览只展示本轮活动和真实统计，不回显旧报告或角色指令', () => {
    state.conversations.child = {
      messages: [
        { role: 'assistant', content: [{ type: 'text', text: '上轮报告' }] },
        { role: 'user', content: [{ type: 'text', text: '角色指令' }] },
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 't', name: 'read', arguments: {} }],
        },
      ],
    };
    const html = renderToStaticMarkup(
      <SubagentPreview
        label="核对协议"
        entry={{ ...entry, activity: { phase: 'tool', tool: 'read', detail: 'main.ts' } }}
      />
    );
    expect(html).toContain('read: main.ts');
    expect(html).toContain('12s');
    expect(html).toContain('1 tool calls');
    expect(html).not.toContain('上轮报告');
    expect(html).not.toContain('角色指令');
  });

  it('完成后显示最新回复，失败则优先展示错误', () => {
    state.conversations.child = {
      messages: [{ role: 'assistant', content: [{ type: 'text', text: '本轮结果' }] }],
    };
    const preview = (overrides: Partial<SubagentDirectoryEntry>) =>
      renderToStaticMarkup(
        <SubagentPreview label="核对协议" entry={{ ...entry, ended: true, ...overrides }} />
      );
    expect(preview({ status: 'succeeded' })).toContain('本轮结果');
    const failed = preview({ status: 'failed', error: '读取失败' });
    expect(failed).toContain('读取失败');
    expect(failed).not.toContain('本轮结果');
  });

  it('协作者默认隐藏输入框，允许展开和收起；只读任务没有输入入口，停止精确指向子代理', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const abort = vi.fn();
    vi.stubGlobal('electronAPI', { agent: { abort } });
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (item: SubagentDirectoryEntry) =>
      act(async () =>
        root.render(
          <SubagentInput entry={item}>
            <textarea />
          </SubagentInput>
        )
      );
    const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-expanded]');
    try {
      await render(entry);
      expect(container.querySelector('textarea')).toBeNull();
      await act(async () => toggle()!.click());
      expect(container.querySelector('textarea')).not.toBeNull();
      await act(async () => toggle()!.click());
      expect(container.querySelector('textarea')).toBeNull();
      await render({ ...entry, mode: 'task', canOpenConversation: false });
      expect(toggle()).toBeNull();
      expect(container.querySelector('textarea')).toBeNull();
      expect(abort).not.toHaveBeenCalled();
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[aria-label="Stop subagent"]')!.click()
      );
      expect(abort).toHaveBeenCalledWith('child');
    } finally {
      await act(async () => root.unmount());
    }
  });
});
