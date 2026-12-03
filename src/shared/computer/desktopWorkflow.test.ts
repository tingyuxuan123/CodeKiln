import { describe, expect, it } from 'vitest';
import { normalizeDesktopWorkflow } from './desktopWorkflow';

describe('桌面编排参数边界', () => {
  it('支持命名控件、图片坐标、等待与批量动作，不给原生命令或网页入口', () => {
    const calls: Array<[string, unknown[]]> = [
      ['read', ['w-1', { picture: true, refs: true }]],
      ['fill', ['w-1', 'Draft', '中文\n第二行']],
      ['fill', ['w-1', { x: 12, y: 13 }, '中文']],
      ['drop', ['w-1', ['C:\\temp\\test.txt'], 'Import']],
      ['waitText', ['w-1', 'Saved', 1000, { picture: false }]],
      ['sequence', ['w-1', [{ click: 'Draft' }, { type: ['Draft', '中文'] }, { press: 'ctrl+s' }]]],
      ['apps', ['Notepad']],
    ];
    for (const [method, args] of calls)
      expect(normalizeDesktopWorkflow(method, args)).toEqual({ method, args });
    for (const method of ['cmd', 'eval', 'web.open', '__proto__', 'constructor']) {
      expect(normalizeDesktopWorkflow(method, ['anything'])).toBeNull();
    }
  });

  it('坏配置和脏参数在发给驱动前拒绝', () => {
    for (const [method, args] of [
      ['read', null],
      ['read', ['']],
      ['read', ['w-1', { output: 'C:\\secret' }]],
      ['fill', ['w-1', 'Draft', { toString: 'text' }]],
      ['fill', ['w-1', { x: NaN, y: 2 }, 'text']],
      ['launch', ['C:\\Windows\\cmd.exe']],
      ['launch', ['Notepad', { args: ['--anything'] }]],
      ['drop', ['w-1', ['relative.txt'], 'Import']],
      ['waitText', ['w-1', 'x', 999999999]],
      ['scroll', ['w-1', 0]],
      ['sequence', ['w-1', [{ command: 'launch', args: ['cmd.exe'] }]]],
      ['click', ['w-1', '@sforeign:e1']],
      ['fill', ['w-1', '@sforeign:e1', 'text']],
      ['drop', ['w-1', ['C:\\temp\\test.txt'], '@sforeign:e1']],
      ['scroll', ['w-1', 3, { over: '@sforeign:e1' }]],
    ])
      expect(normalizeDesktopWorkflow(method, args)).toBeNull();
  });

  it('循环对象不让协议解析器崩溃', () => {
    const cycle: unknown[] = [];
    cycle.push(cycle);
    expect(() => normalizeDesktopWorkflow('read', cycle)).not.toThrow();
    expect(normalizeDesktopWorkflow('read', cycle)).toBeNull();
  });
});
