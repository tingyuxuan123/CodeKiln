import { expect, it } from 'vitest';
import { snapshotBuiltinOccupancyTools } from './builtinOccupancy';

it('不再提供脚本编排/沙箱工具占用项', () => {
  const snapshot = snapshotBuiltinOccupancyTools();
  expect(snapshot).not.toHaveProperty('isolated_sandbox');
  expect(
    Object.values(snapshot)
      .flat()
      .map((tool) => tool.name)
  ).not.toContain('codemode');
});

it('浏览器工具目录保留内置导航，不再提供目标切换', () => {
  const names = snapshotBuiltinOccupancyTools().browser.map(({ name }) => name);
  expect(names).toContain('browser_navigate');
  expect(names).not.toContain('browser_target');
});
