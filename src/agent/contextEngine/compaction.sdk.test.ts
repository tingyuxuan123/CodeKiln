import type { AssistantMessage, Message } from '@earendil-works/pi-ai';
import { getCurrentTools } from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { validateAndPlanRanges } from '@shared/contextEngine';
import { expect, it } from 'vitest';
import { MICROCOMPACT_PLACEHOLDER } from '../microcompact';
import { sdk } from './sessionFixture';

function trackCompactions(session: AgentSession) {
  const starts: string[] = [];
  session.subscribe((event) => {
    if (event.type === 'compaction_start') starts.push(event.reason);
  });
  return starts;
}

// 两个自主摘要覆盖长原文，另有六次读取。首轮有可用的 usage；微压缩在 turn_end
// 提交 context_edit 后 Pi 不再采信它，重新估算时能看见原文、看不见自主摘要。
async function longSession(
  steps: Parameters<typeof sdk>[0],
  extraToolBytes = 0,
  unarchived = 'read files'
) {
  const anchor: AssistantMessage = {
    role: 'assistant',
    provider: 'openai',
    api: 'openai-completions',
    model: 'gpt-4o-mini',
    content: [{ type: 'text', text: 'done' }],
    timestamp: 20,
    stopReason: 'stop',
    usage: {
      input: 4500,
      output: 15,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 4515,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  const reads = Array.from({ length: 6 }, (_, i) => ({
    type: 'toolCall' as const,
    name: 'read',
    id: `read-${i}`,
    arguments: { path: `f${i}` },
  }));
  const initial: Message[] = [
    { role: 'user', content: 'ARCHIVED-A'.repeat(28_000), timestamp: 1 },
    { role: 'user', content: 'ARCHIVED-B'.repeat(28_000), timestamp: 2 },
    { role: 'user', content: unarchived, timestamp: 3 },
    { ...anchor, timestamp: 4, stopReason: 'toolUse', content: reads },
    ...reads.map(
      ({ id }, i): Message => ({
        role: 'toolResult',
        toolCallId: id,
        toolName: 'read',
        isError: false,
        timestamp: 5 + i,
        content: [{ type: 'text', text: 'x'.repeat(i === 0 ? 500_001 : 128) }],
      })
    ),
    anchor,
  ];
  const fixture = await sdk(steps, 128_000, initial, undefined, extraToolBytes, {
    autoCompaction: true,
  });
  const { engine, session } = fixture;
  const { plans, errors } = validateAndPlanRanges(
    engine.ledger.snapshot(),
    ['m00001', 'm00002'].map((ref) => ({
      start_ref: ref,
      end_ref: ref,
      topic: 'older work',
      state: ['settled'],
    }))
  );
  expect(errors).toEqual([]);
  engine.ledger.commit('old-compression', plans);
  const clearOldRead = () => {
    const result = fixture.manager
      .getBranch()
      .find((e) => e.type === 'message' && e.message.role === 'toolResult')!;
    fixture.manager.appendContextEdit(result.id, {
      content: [{ type: 'text', text: MICROCOMPACT_PLACEHOLDER }],
    });
    session.refreshContext();
  };
  return { ...fixture, starts: trackCompactions(session), clearOldRead };
}

it.each([true, false])('微压缩编辑后不重复摘要已折叠的历史（工具续跑：%s）', async (toolTurn) => {
  const { session, manager, engine, requests, starts } = await longSession([
    toolTurn ? { name: 'working_state_update', args: { goal: 'verify' } } : 'first',
    'next',
  ]);
  expect(session.getContextUsage()!.tokens).toBeLessThan(10_000);
  await session.prompt('continue');
  expect(manager.getBranch().some((e) => e.type === 'context_edit')).toBe(true);
  expect(starts).toEqual([]);
  if (!toolTurn) {
    expect(session.getContextUsage()!.tokens).toBeGreaterThan(128_000);
    await session.prompt('next');
  }
  expect(starts).toEqual([]);
  expect(requests).toHaveLength(2);
  const sent = JSON.stringify(requests[1].messages);
  expect(sent).toContain('b00001');
  expect(sent).toContain('b00002');
  expect(sent).toContain(MICROCOMPACT_PLACEHOLDER);
  expect(sent).not.toContain('ARCHIVED-A');
  expect(engine.status().report.zone).toBe('normal');
  expect(manager.getBranch().some((e) => e.type === 'compaction')).toBe(false);
});

it('冷启动时普通请求放不下但受限请求能发出，先让模型自主压缩', async () => {
  const { session, clearOldRead, requests, starts } = await longSession(['not a tool'], 450_000);
  clearOldRead();
  expect(session.getContextUsage()!.tokens).toBeGreaterThan(128_000);
  await session.prompt('continue');
  expect(starts).toEqual([]);
  expect(
    getCurrentTools(requests[0].messages)
      .map((t) => t.name)
      .sort()
  ).toEqual(['compress_context', 'context_outline']);
});

it.each([true, false])(
  '阈值复核与下一次读取清理共用实时开关，不提前写回（开启：%s）',
  async (enabled) => {
    const { session, manager, engine, microcompact, starts, requests } = await longSession([
      'continued',
    ]);
    microcompact.enabled = enabled;
    const second = manager
      .getBranch()
      .find(
        (e) =>
          e.type === 'message' &&
          e.message.role === 'toolResult' &&
          e.message.toolCallId === 'read-1'
      )!;
    manager.appendContextEdit(second.id, { content: [{ type: 'text', text: 'z'.repeat(128) }] });
    session.refreshContext();
    const leaf = manager.getLeafId();
    expect(engine.needsFallbackCompaction(session)).toBe(!enabled);
    expect(manager.getLeafId()).toBe(leaf);
    await session.prompt('continue');
    expect(starts).toEqual(enabled ? [] : ['threshold']);
    if (enabled) {
      expect(requests).toHaveLength(1);
      expect(JSON.stringify(requests[0].messages)).toContain(MICROCOMPACT_PLACEHOLDER);
      expect(manager.getBranch().filter((e) => e.type === 'context_edit')).toHaveLength(2);
    }
  }
);

it('阈值复核不向历史工具图片重复收费，也不修改原始消息', async () => {
  const { session, manager, requests, starts } = await longSession(['continued']);
  const result = manager
    .getBranch()
    .find((e) => e.type === 'message' && e.message.role === 'toolResult')!;
  manager.appendContextEdit(result.id, {
    content: Array.from({ length: 100 }, () => ({
      type: 'image' as const,
      data: 'YWJj',
      mimeType: 'image/png',
    })),
  });
  manager.appendMessage({ role: 'user', content: 'different task', timestamp: 21 });
  session.refreshContext();
  await session.prompt('continue');
  expect(starts).toEqual([]);
  expect(JSON.stringify(requests[0].messages)).toContain('image omitted from context');
  const original = manager.buildSessionProjection().messages.find((m) => m.role === 'toolResult');
  expect(original?.role === 'toolResult' && original.content).toHaveLength(100);
});

it('服务端超限仍由 Pi 压缩并重试一次', async () => {
  const { session, manager } = await sdk(
    [{ overflow: true }, 'recovered'],
    128_000,
    'old '.repeat(2000),
    undefined,
    0,
    { autoCompaction: true }
  );
  const starts = trackCompactions(session);
  await session.prompt('keep recent input '.repeat(40));
  expect(starts).toEqual(['overflow']);
  expect(session.messages.at(-1)).toMatchObject({
    role: 'assistant',
    content: [{ text: 'recovered' }],
  });
  expect(manager.getBranch().filter((e) => e.type === 'compaction')).toHaveLength(1);
});

it('首发预检计入尚未落盘的长输入，先压缩历史再完整发送一次', async () => {
  const { session, clearOldRead, starts, requests } = await longSession(
    ['continued'],
    0,
    'y'.repeat(200_000)
  );
  clearOldRead();
  const prompt = `unique-prompt:${'a'.repeat(170_000)}`;
  await session.prompt(prompt);
  expect(starts).toEqual(['threshold']);
  expect(
    requests.filter((request) => JSON.stringify(request.messages).includes(prompt))
  ).toHaveLength(1);
  expect(session.messages.at(-1)).toMatchObject({
    role: 'assistant',
    content: [{ text: 'continued' }],
  });
});

it('用户手动压缩不受自主预算限制', async () => {
  const { session, manager } = await sdk(['answer'], 128_000, 'old '.repeat(2000), undefined, 0, {
    autoCompaction: true,
  });
  const starts = trackCompactions(session);
  await session.prompt('keep recent input '.repeat(40));
  await session.compact();
  expect(starts).toEqual(['manual']);
  expect(manager.getBranch().filter((e) => e.type === 'compaction')).toHaveLength(1);
});

it('自主投影连受限请求都放不下时仍保留 Pi 的阈值兜底', async () => {
  const { session, manager, starts, clearOldRead } = await longSession(
    ['continued'],
    0,
    'y'.repeat(600_000)
  );
  clearOldRead();
  await session.prompt('continue');
  expect(starts).toEqual(['threshold']);
  expect(manager.getBranch().some((e) => e.type === 'compaction')).toBe(true);
  expect(session.messages.at(-1)).toMatchObject({
    role: 'assistant',
    content: [{ text: 'continued' }],
  });
});
