import { expect, it } from 'vitest';
import { snapshotBuiltinOccupancyTools } from './builtinOccupancy';

it('浏览器工具目录保留内置导航，不再提供目标切换', () => {
  const names = snapshotBuiltinOccupancyTools().browser.map(({ name }) => name);
  expect(names).toContain('browser_navigate');
  expect(names).not.toContain('browser_target');
});
