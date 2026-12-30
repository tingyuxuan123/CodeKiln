import assert from 'node:assert/strict';
import test from 'node:test';
import { planTests } from './test-plan.mjs';

const chat = 'src/renderer/components/chat/smoothScrollFollow';
const release = 'scripts/release.test.mjs';
const engine = 'src/main/services/design/engine.test.ts';
const tooling = 'src/tooling/installerPackaging.test.ts';
const preload = 'src/preload/index.test.ts';
const plugin = 'test/plugins/kdocs-tasks/core.test.mjs';
const fixtures = [
  release,
  engine,
  tooling,
  preload,
  plugin,
  `${chat}.test.ts`,
  `${chat}.focus.test.tsx`,
];
const plan = (files, check = false, removed = []) =>
  planTests(
    {
      files,
      paths: new Set([...fixtures, ...files].filter((file) => !removed.includes(file))),
    },
    check
  );

test('无改动和纯文档不启动 Node、Vitest 或类型检查；运行时 Markdown 不是普通文档', () => {
  for (const files of [[], ['AGENTS.md', 'README.zh-CN.md', 'docs/工程规范.md']]) {
    const result = plan(files, true);
    assert.ok(result.light);
    assert.deepEqual(result.node, []);
    assert.deepEqual(result.vitest, []);
    assert.ok(!result.full);
  }
  assert.ok(!plan(['resources/design/skills/something/SKILL.md']).light);
});

test('开发只跑同名及分场景变体，提交扩展到真实源码的反向依赖', () => {
  const files = [`${chat}.ts`, `${chat}.test.ts`];
  const quick = plan(files);
  assert.deepEqual(quick.vitest.sort(), [`${chat}.focus.test.tsx`, `${chat}.test.ts`]);
  assert.ok(!quick.related && !quick.full);
  const check = plan(files, true);
  assert.ok(check.related && !check.full);
  assert.ok(check.vitest.includes(`${chat}.ts`));
  assert.deepEqual(plan([`${chat}.test.ts`], true).vitest, [`${chat}.test.ts`]);
});

test('没有同名测试就查依赖；IPC 显式覆盖 preload，新增用例不可漏掉', () => {
  const files = ['src/main/ipc/design.ts', 'src/main/ipc/new-case.test.ts'];
  const result = plan(files);
  assert.ok(result.related);
  for (const file of [...files, preload]) assert.ok(result.vitest.includes(file), file);
});

test('Windows 归档和插件等非静态依赖定向选测，不能误用 vitest 或丢掉 Node 测试', () => {
  const result = plan(['scripts/verify-windows.mjs', 'examples/plugins/kdocs-tasks/ui.js'], true);
  assert.deepEqual(result.node.sort(), [release, plugin]);
  assert.ok(result.vitest.includes(engine) && result.vitest.includes(tooling));
  assert.ok(!result.full);
  const changedTest = 'scripts/test-plan.test.mjs';
  assert.deepEqual(plan([changedTest]).node, [changedTest]);
});

test('删除、根配置、跨层协议及未知输入保守升级，不允许静默跑空集', () => {
  for (const file of [
    'pnpm-lock.yaml',
    'vitest.config.ts',
    'package.json',
    'src/shared/types/ipc.ts',
    'unknown.conf',
  ]) {
    assert.ok(plan([file, 'docs/guide.md'], true).full, file);
  }
  assert.ok(plan([`${chat}.ts`], true, [`${chat}.ts`]).full);
  assert.ok(plan(['scripts/new-check.mjs']).full);
});

test('Android 和 Go 只提示自己的门禁，混合改动仍验桌面端', () => {
  const files = ['android/app/Main.kt', 'packages/relay-go/main.go'];
  assert.ok(plan(files, true).light);
  assert.equal(plan(files).external.length, 2);
  const mixed = plan([...files, `${chat}.test.ts`]);
  assert.ok(!mixed.light && !mixed.full);
  assert.deepEqual(mixed.vitest, [`${chat}.test.ts`]);
});

test('修改测试基础设施升级全量，不能只验自身或靠丢失的清单验证自己', () => {
  for (const name of ['run-tests', 'test-snapshot', 'test-coordinator', 'test-plan']) {
    const files = [`scripts/${name}.mjs`, `scripts/${name}.test.mjs`];
    assert.equal(plan(files, true).full, files[0]);
  }
});

test('专项映射指向的测试若不存在不能退成纯文档跳过', () => {
  for (const file of [
    'examples/plugins/memory/lib/event.mjs',
    'src/renderer/index.html',
    'scripts/release.mjs',
  ]) {
    assert.ok(planTests({ files: [file], paths: new Set([file]) }, true).full, file);
  }
});

test('设计引擎源码关联渲染用例而不是只测打包；依赖锁仍全量', () => {
  const src = 'resources/design/engine/src/element-styles.ts';
  const test = 'src/renderer/features/design/vetta/test/element-styles.test.ts';
  const paths = new Set([...fixtures, src, test]);
  const quick = planTests({ files: [src], paths });
  assert.deepEqual(quick.vitest, [test]);
  assert.ok(!quick.related && !quick.full);
  const check = planTests({ files: [src], paths }, true);
  assert.ok(check.related && check.vitest.includes(src));
  assert.ok(plan(['resources/design/engine/package-lock.json']).full);
  assert.ok(plan(['--import=x.test.mjs']).full);
});
