import { expect, it } from 'vitest';

import * as refs from './refs';

it('编号稳定、正数、规范补零且不得发生浮点取整', () => {
  expect(refs.messageRef(1)).toBe('m00001');
  expect(refs.blockRef(100000)).toBe('b100000');
  expect(refs.blockRef(99999)).toBe('b99999');
  expect(refs.isBlockRef('b00000')).toBe(false);
  expect(refs.isBlockRef('b00001')).toBe(true);
  for (const n of [NaN, 0, 1.5, -1, Number.MAX_SAFE_INTEGER + 1])
    expect(() => refs.messageRef(n)).toThrow();
  expect(refs.isMessageRef(refs.messageRef(Number.MAX_SAFE_INTEGER))).toBe(true);
});

const sid = '21fc2a4f-12b3-4a87-bcb5-121212121212';
it('消息、任务、项目记忆和 wiki 分解为无路径的强类型引用', () => {
  expect(refs.parseObjectRef('m00001')).toEqual({ kind: 'message', ref: 'm00001' });
  expect(refs.parseObjectRef(`s${sid}/m123456`)).toEqual({
    kind: 'message',
    ref: 'm123456',
    sessionId: sid,
  });
  for (const [prefix, projectKey] of [
    ['project:k_1-2:', 'k_1-2'],
    ['', undefined],
  ]) {
    expect(refs.parseObjectRef(`${prefix}trun-1/delivery`)).toEqual({
      kind: 'delivery',
      runId: 'run-1',
      projectKey,
    });
    expect(refs.parseObjectRef(`${prefix}trun-1/events#2`)).toEqual({
      kind: 'event',
      runId: 'run-1',
      sequence: 2,
      projectKey,
    });
    const scope = prefix || 'global:';
    for (const id of ['u0001', 'f0001', 'n10000', 'p0009', 'q0001', 'e0001']) {
      expect(refs.parseObjectRef(scope + id)).toEqual({ kind: 'memory', id, projectKey });
    }
    expect(refs.parseObjectRef(`${scope}wiki/intro-1`)).toEqual({
      kind: 'wiki',
      slug: 'intro-1',
      projectKey,
    });
  }
});

it('拒绝歧义、未知作用域、路径穿越，不回显不可信输入', () => {
  for (const invalid of [['global:n0001'], { toString: () => 'trun/delivery' }, null]) {
    expect(() => refs.parseObjectRef(invalid)).toThrow(/^Invalid object reference$/);
  }
  for (const bad of [
    '',
    'm0',
    'm1',
    'm00000',
    'm000001',
    'm-0001',
    'm9007199254740992',
    'm00001\n',
    ' m00001',
    'b00001',
    's/m00001',
    `s${sid}/m00000`,
    's../m00001',
    't/delivery',
    'trun/events#01',
    'trun/events#0',
    'trun/events#-2',
    'trun/events#9007199254740992',
    't../delivery',
    'global:trun/delivery',
    'global:n0000',
    'global:x0001',
    'global:u01',
    'global:wiki/Foo',
    'global:wiki/..',
    `global:wiki/${'a'.repeat(65)}`,
    'project::u0001',
    'project:../x:u0001',
    'project:p:wiki/x/y',
    'project:p:global:u0001',
    'project:p:m00001',
    'global:u0001\\..',
    'oops:sk-secret',
  ]) {
    expect(() => refs.parseObjectRef(bad)).toThrow(/^Invalid object reference$/);
  }
});
