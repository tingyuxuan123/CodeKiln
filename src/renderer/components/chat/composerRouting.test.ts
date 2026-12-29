import type { AgentTypeKey } from '@shared/builtinAgents';
import { describe, expect, it, vi } from 'vitest';
import { routeComposerPayload } from './composerRouting';
import { type ComposerPayload, createEditorPayload } from './mentionComposer';

const payloadFor = (typeKey: AgentTypeKey): ComposerPayload => {
  const recipient = {
    kind: 'agent-type' as const,
    id: typeKey,
    typeKey,
    label: typeKey,
    displayName: typeKey,
    description: 'Agent description',
    source: (typeKey === 'agent:enso' ? 'system' : 'builtin') as 'system' | 'builtin',
    locked: typeKey === 'agent:enso',
    canDisable: typeKey !== 'agent:enso',
    canEdit: false,
  };
  return {
    text: 'do the task',
    images: [],
    mentions: [
      {
        kind: 'file',
        id: 'src/main/index.ts',
        label: 'index.ts',
        relativePath: 'src/main/index.ts',
      },
      recipient,
    ],
    recipient,
  };
};

describe('Composer typed recipient routing', () => {
  it.each<AgentTypeKey>([
    'agent:enso',
    'builtin:scout',
    'custom:123e4567-e89b-42d3-a456-426614174000',
  ])('dispatches typed recipient %s and never calls coding send', (typeKey) => {
    const dispatchAgent = vi.fn();
    const sendCoding = vi.fn();
    expect(routeComposerPayload(payloadFor(typeKey), { dispatchAgent, sendCoding })).toBe('agent');
    expect(dispatchAgent).toHaveBeenCalledWith(typeKey, {
      text: 'do the task',
      images: [],
      fileMentions: [{ id: 'src/main/index.ts', relativePath: 'src/main/index.ts' }],
    });
    expect(sendCoding).not.toHaveBeenCalled();
  });

  it('keeps ordinary payload behavior on the existing coding send', () => {
    const dispatchAgent = vi.fn();
    const sendCoding = vi.fn();
    const payload: ComposerPayload = { text: 'hello', images: [], mentions: [] };
    expect(routeComposerPayload(payload, { dispatchAgent, sendCoding })).toBe('coding');
    expect(sendCoding).toHaveBeenCalledWith('hello', []);
    expect(dispatchAgent).not.toHaveBeenCalled();
  });
});

describe('蜂群工蜂直发', () => {
  const name = `a${'b'.repeat(29)}-1`;
  const handlers = (phase: 'running' | 'paused' = 'running') => ({
    dispatchAgent: vi.fn(),
    sendCoding: vi.fn(),
    swarm: {
      swarmId: 'A',
      phase,
      workers: [{ name, retired: false }],
      directMessage: vi.fn(),
      reject: vi.fn(),
    },
  });

  it('首个有效段为文件时不能把同名工蜂当成收件人；正文中的文件不影响直发', () => {
    const routes = handlers();
    routes.swarm.workers[0].name = 'build';
    const file = { type: 'file' as const, path: 'build' };
    const payload = createEditorPayload({
      segments: [{ type: 'text', text: '  ' }, file, { type: 'text', text: ' inspect' }],
      slash: null,
      images: [],
    });
    routeComposerPayload(payload, routes);
    expect(routes.sendCoding).toHaveBeenCalledWith('@build inspect', []);
    expect(routes.swarm.directMessage).not.toHaveBeenCalled();
    const direct = createEditorPayload({
      segments: [{ type: 'text', text: '@build inspect ' }, file],
      slash: null,
      images: [],
    });
    routeComposerPayload(direct, routes);
    expect(routes.swarm.directMessage).toHaveBeenCalledWith('build', 'inspect @build');
  });

  it('32 字符的合法工蜂名可以直接发送多行消息，且不发送给协调者', () => {
    const routes = handlers();
    routeComposerPayload(
      { text: ` @${name}\n  line 1\nline 2 `, images: [], mentions: [] },
      routes
    );
    expect(routes.swarm.directMessage).toHaveBeenCalledExactlyOnceWith(name, 'line 1\nline 2');
    expect(routes.sendCoding).not.toHaveBeenCalled();
  });

  it.each(['same-name', 'missing-worker', 'no-view'])(
    '原工蜂不可用时拒绝旧轮的定向消息：%s',
    (scenario) => {
      const routes = handlers();
      if (scenario === 'missing-worker') routes.swarm.workers = [];
      const payload = {
        text: `@${name} hello`,
        images: [],
        mentions: [],
        swarmRecipient: { swarmId: 'previous', name },
      };
      const result = routeComposerPayload(
        payload,
        scenario === 'no-view' ? { ...routes, swarm: undefined } : routes
      );
      expect(result).toBe('blocked');
      expect(routes.sendCoding).not.toHaveBeenCalled();
      expect(routes.swarm.directMessage).not.toHaveBeenCalled();
      if (scenario !== 'no-view') expect(routes.swarm.reject).toHaveBeenCalledWith('unavailable');
    }
  );

  it.each([
    ['running', '图片与文字', true, 'images'],
    ['running', '', true, 'images'],
    ['running', '', false, 'empty'],
    ['paused', '暂停中', false, 'paused'],
  ] as const)(
    '拒绝 %s 的不可投递直发（%s，图片 %s），不回退给协调者',
    (phase, body, image, reason) => {
      const routes = handlers(phase);
      const images = image ? [{ data: 'YQ==', mimeType: 'image/png' }] : [];
      routeComposerPayload({ text: `@${name} ${body}`, images, mentions: [] }, routes);
      expect(routes.sendCoding).not.toHaveBeenCalled();
      expect(routes.swarm.directMessage).not.toHaveBeenCalled();
      expect(routes.swarm.reject).toHaveBeenCalledExactlyOnceWith(reason);
    }
  );

  it('内联提及、文件及非成员仍走普通对话；显式代理优先', () => {
    const routes = handlers();
    for (const text of [`ask @${name} now`, `@${name}.ts hi`, `@${name}x too long`]) {
      routeComposerPayload({ text, images: [], mentions: [] }, routes);
      expect(routes.sendCoding).toHaveBeenLastCalledWith(text, []);
    }
    routeComposerPayload({ ...payloadFor('agent:enso'), text: `@${name} hello` }, routes);
    expect(routes.dispatchAgent).toHaveBeenCalledOnce();
    expect(routes.swarm.directMessage).not.toHaveBeenCalled();
    expect(routes.swarm.reject).not.toHaveBeenCalled();
  });
});
