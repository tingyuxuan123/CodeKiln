import { describe, expect, it } from 'vitest';
import { commandAllowedForScope, deviceScope, isPairScope } from './pairScope';

describe('远程 RPC 作用域', () => {
  it('缺失及脏权限失败关闭为只读', () => {
    expect(deviceScope({})).toBe('read');
    expect(deviceScope({ scope: 'admin' })).toBe('read');
    expect(deviceScope({ scope: 'operate' })).toBe('operate');
    expect(isPairScope('admin')).toBe(false);
  });
  it('只读只允许读取及订阅，未知方法默认拒绝', () => {
    for (const method of [
      'host.info',
      'catalog.get',
      'sessions.open',
      'sessions.close',
      'sessions.history',
      'files.list',
      'files.read',
      'images.get',
    ])
      expect(commandAllowedForScope('read', method)).toBe(true);
    for (const method of [
      'sessions.prompt',
      'approvals.respond',
      'asks.respond',
      'sessions.create',
      'queue.enqueue',
      'goal.set',
      'future.write',
    ])
      expect(commandAllowedForScope('read', method)).toBe(false);
  });
});
