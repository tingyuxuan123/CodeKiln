import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { commands, fingerprint, parseArgs, reusePolicy } from './run-tests.mjs';
import { planTests } from './test-plan.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const root = new URL('../', import.meta.url);
const file = 'src/main/ipc/design.ts';
const scope = { root: process.cwd(), key: 'snapshot', files: [file], paths: new Set([file]) };

test('开发与提交入口独立；全量仍执行所有脚本、插件和 Vitest，发布不可降级', () => {
  const scripts = pkg.scripts;
  assert.match(scripts.test, /run-tests\.mjs full$/);
  assert.match(scripts['test:affected'], /run-tests\.mjs affected$/);
  assert.match(scripts['check:affected'], /run-tests\.mjs check$/);
  assert.match(scripts['release:check'], /pnpm typecheck && pnpm lint && pnpm test\b/);
  const parts = commands({ full: true }, 'full', ['--maxWorkers=2']);
  const args = parts.flat();
  for (const file of globSync([
    'scripts/**/*.test.mjs',
    'test/plugins/**/*.test.mjs',
    'examples/plugins/**/*.test.mjs',
  ])) {
    assert.ok(
      args.some((arg) => arg.replaceAll('\\', '/') === file.replaceAll('\\', '/')),
      file
    );
  }
  assert.equal(args.filter((arg) => arg === '--maxWorkers=2').length, 1);
  assert.ok(parts.at(-1).includes('run'));
});

test('提交前保留完整类型检查，Biome 只看变更文件，关联零用例不能当作通过', () => {
  const result = commands(planTests(scope, true), 'check', [], scope);
  assert.ok(result.some((args) => args.includes('typecheck')));
  assert.ok(
    result.some(
      (args) => args.includes('check') && args.includes(`./${file}`) && !args.includes('.')
    )
  );
  const vitest = result.at(-1);
  assert.ok(
    vitest.includes('related') &&
      vitest.includes('--run') &&
      vitest.includes('--passWithNoTests=false')
  );
  assert.ok(vitest.includes(file));
  assert.ok(!result.flat().includes('--test'));
});

test('参数误拼不能当成文件或全量运行；文件、暂存、只读预览和强制重测明确分开', () => {
  assert.throws(() => parseArgs('check', ['--stage']));
  assert.throws(() => parseArgs('affected', ['--staged', file]));
  assert.throws(() => parseArgs('check', ['--']));
  const parsed = parseArgs('check', ['--fresh', '--list', '--', file]);
  assert.deepEqual(parsed.files, [file]);
  assert.ok(parsed.fresh && parsed.list);
  assert.ok(parseArgs('check', ['--staged']).staged);
});

test('复用按执行模式、代码、选测范围和环境隔离，不能把开发绿灯当成提交绿灯', () => {
  const plan = planTests(scope, true);
  const initial = fingerprint(scope, 'check', plan, {});
  assert.match(initial, /^[0-9a-f]{64}$/);
  assert.notEqual(initial, fingerprint(scope, 'affected', plan, {}));
  assert.notEqual(initial, fingerprint({ ...scope, key: 'changed' }, 'check', plan, {}));
  assert.notEqual(initial, fingerprint(scope, 'check', { full: true }, {}));
  assert.notEqual(initial, fingerprint(scope, 'check', plan, { NODE_OPTIONS: '--no-warnings' }));
});

test('两个 Agent 即使会话、模型不同也能合并，真实测试开关不同不能共享', () => {
  const id = (env) => fingerprint(scope, 'affected', {}, env);
  assert.equal(
    id({ PI_SESSION_FILE: 'A', PI_MODEL: 'a', PI_SESSION_ID: '1' }),
    id({ PI_SESSION_FILE: 'B', PI_MODEL: 'b', PI_SESSION_ID: '2' })
  );
  assert.notEqual(id({ SSH_E2E_HOST: 'a' }), id({ SSH_E2E_HOST: 'b' }));
});

test('手动全量只合并重叠请求，CI、带参数的全量和发布强制重测不复用', () => {
  const policy = (mode, args, env = {}) => reusePolicy(mode, parseArgs(mode, args), env);
  assert.equal(policy('full', []), 0);
  assert.equal(policy('full', ['--fresh']), null);
  assert.equal(policy('full', ['--maxWorkers=2']), null);
  assert.equal(policy('full', [], { CI: 'true' }), null);
  assert.equal(policy('check', [], { CI: '1' }), null);
  assert.equal(policy('affected', ['--fresh']), null);
  assert.equal(policy('check', []), 60000);
});

test('推送和 PR 自动跑只读全量，取消过时任务，不把发版 tag 当成分支', () => {
  const path = new URL('.github/workflows/desktop-checks.yml', root);
  assert.ok(existsSync(path));
  const workflow = parse(readFileSync(path, 'utf8'));
  assert.ok(Object.hasOwn(workflow.on, 'pull_request'));
  assert.ok(workflow.on.push.branches.includes('**'));
  assert.ok(workflow.on.push.branches.includes('!personal-updates'));
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(workflow.concurrency['cancel-in-progress'], true);
  assert.match(workflow.concurrency.group, /github\.ref/);
  const steps = workflow.jobs.checks.steps;
  assert.equal(steps[0].with['persist-credentials'], false);
  assert.deepEqual(
    steps.filter((step) => step.run).map((step) => step.run),
    ['pnpm install --frozen-lockfile', 'pnpm typecheck', 'pnpm lint', 'pnpm test']
  );
});

test('真实 CLI：强制重测失败后撤回旧成功；零关联不能放行', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'ck-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = path.join(home, 'repo');
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CI: '',
    GITHUB_ACTIONS: '',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  delete env.NODE_TEST_CONTEXT;
  const git = (...args) => execFileSync('git', args, { cwd, env });
  const cli = (...args) =>
    spawnSync(process.execPath, ['scripts/run-tests.mjs', ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 30000,
    });
  mkdirSync(path.join(cwd, 'scripts'), { recursive: true });
  mkdirSync(path.join(cwd, 'src'));
  for (const name of ['run-tests', 'test-plan', 'test-coordinator', 'test-snapshot']) {
    const file = `scripts/${name}.mjs`;
    copyFileSync(new URL(file, root), path.join(cwd, file));
  }
  symlinkSync(
    fileURLToPath(new URL('node_modules', root)),
    path.join(cwd, 'node_modules'),
    'junction'
  );
  writeFileSync(path.join(cwd, '.gitignore'), 'node_modules\n');
  writeFileSync(path.join(cwd, 'src/unrelated.ts'), 'export const x = 42;');
  writeFileSync(
    path.join(cwd, 'vitest.config.mjs'),
    `export default {test:{include:['src/*.test.ts']}}`
  );
  writeFileSync(
    path.join(cwd, 'src/ok.test.ts'),
    `import { it } from 'vitest'; it('ok', () => {});`
  );
  const probe = 'scripts/run-tests.test.mjs';
  writeFileSync(
    path.join(cwd, probe),
    `import { existsSync } from 'node:fs';
    if (existsSync(${JSON.stringify(path.join(home, 'fail'))})) throw new Error('expected failure');`
  );
  git('init', '-qb', 'main');
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=a@example.invalid', 'commit', '-qm', 'base');
  const fail = path.join(home, 'fail');
  const records = () =>
    JSON.parse(readFileSync(path.join(home, '.cache/codekiln/tests-v1/state.json'), 'utf8'))
      .successes;
  for (const args of [['affected', probe], ['full']]) {
    const ok = cli(...args);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.equal(records().length, 1);
    writeFileSync(fail, '1');
    assert.equal(cli(...args, '--fresh').status, 1);
    // 全量只复用重叠请求：强制重测失败也不能让排队者读到更早的成功。
    assert.equal(records().length, 0);
    if (args[0] === 'affected') assert.equal(cli(...args).status, 1);
    rmSync(fail);
  }
  const empty = cli('affected', 'src/unrelated.ts');
  assert.equal(empty.status, 1, empty.stdout + empty.stderr);
  assert.match(empty.stdout + empty.stderr, /No test files found/i);
});
