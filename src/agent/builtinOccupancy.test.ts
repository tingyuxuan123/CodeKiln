import { expect, it } from 'vitest';
import { snapshotBuiltinOccupancyTools } from './builtinOccupancy';

it('无需启动会话即可取得沙箱工具的占用估算元数据', () => {
  expect(snapshotBuiltinOccupancyTools().isolated_sandbox).toMatchObject([
    {
      name: 'codemode',
      description: expect.stringMatching(/\S/),
      parameters: { properties: { code: { type: 'string' } } },
    },
  ]);
});

it('浏览器工具目录保留内置导航，不再提供目标切换', () => {
  const names = snapshotBuiltinOccupancyTools().browser.map(({ name }) => name);
  expect(names).toContain('browser_navigate');
  expect(names).not.toContain('browser_target');
});
