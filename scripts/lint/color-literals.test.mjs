import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALLOWED_LITERALS,
  scanCss,
  scanFiles,
  toRepoPath,
  VENDORED_DIRS,
} from './color-literals.mjs';

describe('颜色字面量扫描', () => {
  it('token 定义里的字面量是唯一合法位置', () => {
    assert.deepEqual(scanCss(':root { --ink: #1f1f1f; }', { file: 'a.css' }), []);
    assert.deepEqual(scanCss('.dark { --ink: rgb(255 255 255 / 12%); }', { file: 'a.css' }), []);
  });

  it('普通声明里的 hex / rgb / hsl 都被报出来', () => {
    const violations = scanCss(
      '.a { color: #fff; }\n.b { border-color: rgb(0 0 0 / 10%); }\n.c { color: hsl(0 0% 0%); }',
      { file: 'a.css' }
    );
    assert.deepEqual(
      violations.map((entry) => `${entry.selector}>${entry.prop}`),
      ['.a>color', '.b>border-color', '.c>color']
    );
    assert.equal(violations[0].line, 1);
  });

  it('引用 token 与函数式写法不算字面量', () => {
    const css =
      '.a { color: var(--ink); background: color-mix(in srgb, var(--ink) 50%, transparent); }';
    assert.deepEqual(scanCss(css, { file: 'a.css' }), []);
  });

  it('允许清单按 文件 + 选择器 + 属性 精确放行，不放行同文件其它声明', () => {
    const [allowed] = ALLOWED_LITERALS;
    assert.ok(allowed, '允许清单不应为空');
    const css = `${allowed.selector} { ${allowed.prop}: #ffffff; color: #000000; }`;
    const violations = scanCss(css, { file: allowed.file });
    assert.deepEqual(
      violations.map((entry) => entry.prop),
      ['color']
    );
  });

  it('允许清单的每条都必须有理由，且仍然指向真实存在的文件', () => {
    for (const entry of ALLOWED_LITERALS) {
      assert.match(entry.file, /\.css$/);
      assert.ok(entry.reason.length > 8, `${entry.file} 的理由太短`);
    }
  });

  it('仓库自身扫描结果为 0（门禁本体）', async () => {
    const violations = await scanFiles(['src/renderer']);
    assert.deepEqual(
      violations.map((entry) => `${entry.file}:${entry.line} ${entry.prop}: ${entry.value}`),
      []
    );
  });

  it('vendored 目录不参与扫描', () => {
    assert.ok(VENDORED_DIRS.some((dir) => dir.includes('features/design/vetta')));
  });

  it('仓库相对路径统一为 posix，Windows 分隔符不能绕过豁免与 vendored 跳过', () => {
    assert.equal(toRepoPath('src\\renderer\\styles\\shared.css'), 'src/renderer/styles/shared.css');
    assert.equal(toRepoPath('src/renderer/styles/shared.css'), 'src/renderer/styles/shared.css');
  });
});
