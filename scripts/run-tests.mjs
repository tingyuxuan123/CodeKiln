import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { coordinateTests } from './test-coordinator.mjs';
import { planTests } from './test-plan.mjs';
import { capture, withSnapshot } from './test-snapshot.mjs';

const root = path.resolve(import.meta.dirname, '..');
const directory = path.join(homedir(), '.cache', 'codekiln', 'tests-v1');

/** null 不读写成功记录；0 只能共享重叠请求；正数为本地增量成功的有效毫秒数。 */
export function reusePolicy(mode, options, env = process.env) {
  if (options.fresh || options.flags.length || env.CI || env.GITHUB_ACTIONS) return null;
  return mode === 'full' ? 0 : 60000;
}

export function parseArgs(mode, args) {
  if (!['check', 'affected', 'full'].includes(mode)) throw new Error('未知测试模式');
  const options = { files: [], flags: [], fresh: false };
  for (const arg of args) {
    if (arg === '--fresh') options.fresh = true;
    else if (mode === 'full') options.flags.push(arg);
    else if (arg === '--list') options.list = true;
    else if (arg === '--staged') options.staged = true;
    else if (arg === '--') continue;
    else if (arg.startsWith('-')) throw new Error(`未知选项：${arg}`);
    else options.files.push(arg);
  }
  if (
    mode !== 'full' &&
    ((args.includes('--') && !options.files.length) || (options.staged && options.files.length))
  ) {
    throw new Error('用法：[--list] [--fresh] [--staged | 文件...]');
  }
  return options;
}

/** 只有同一份输入和环境可以合并。摘要不写入环境明文、路径或测试输出。 */
export function fingerprint(scope, mode, plan, env = process.env) {
  const hash = createHash('sha256');
  hash.update(
    JSON.stringify([
      scope.root,
      scope.key,
      mode,
      plan,
      process.execPath,
      process.version,
      process.platform,
      process.arch,
    ])
  );
  for (const name of Object.keys(env).sort()) {
    if (
      !/^(?:_|SHLVL|OLDPWD|PI_(?:SESSION_ID|SESSION_FILE|TURN_ID|MODEL|PROVIDER|REASONING_LEVEL))$/.test(
        name
      )
    )
      hash.update(JSON.stringify([name, env[name]]));
  }
  for (const file of ['.modules.yaml', '.pnpm/lock.yaml']) {
    const stat = statSync(path.join(scope.root, 'node_modules', file), { throwIfNoEntry: false });
    hash.update(JSON.stringify([stat?.size, stat?.mtimeMs, stat?.ino]));
  }
  // 指定文件验收时，调度脚本本身可能不在选中的文件里。
  for (const file of ['run-tests', 'test-plan', 'test-coordinator', 'test-snapshot']) {
    hash.update(readFileSync(new URL(`./${file}.mjs`, import.meta.url)));
  }
  return hash.digest('hex');
}

/** 用 argv 而不是 shell 拼接 Git 文件名；全量保持原有 Node + Vitest 两套门禁。 */
export function commands(plan, mode, flags = [], scope, cwd = root) {
  const jobs = [];
  const limit = plan.full ? 3 : 2;
  if (mode === 'check' && !plan.light) {
    jobs.push(['pnpm', 'typecheck']);
    if (plan.full) jobs.push(['pnpm', 'lint']);
    else {
      const files = scope.files.filter((file) => scope.paths.has(file)).map((file) => `./${file}`);
      if (files.length)
        jobs.push([
          'node_modules/@biomejs/biome/bin/biome',
          'check',
          '--files-ignore-unknown=true',
          '--no-errors-on-unmatched',
          ...files,
        ]);
      if (files.some((file) => /\.(css|html)$/.test(file) || file.startsWith('./scripts/lint/'))) {
        jobs.push(['scripts/lint/color-literals.mjs']);
      }
    }
  }
  // 全量独立发现脚本和插件套件，不能依赖待验证的增量映射。
  const node = plan.full
    ? globSync(
        ['scripts/**/*.test.mjs', 'test/plugins/**/*.test.mjs', 'examples/plugins/**/*.test.mjs'],
        { cwd }
      )
        .map((file) => file.replaceAll('\\', '/'))
        .sort()
    : plan.node;
  if (plan.full && !node.includes('scripts/run-tests.test.mjs'))
    throw new Error('全量测试缺少入口自检');
  if (node.length) jobs.push(['--test', `--test-concurrency=${limit}`, ...node]);
  if (plan.full || plan.vitest.length) {
    const args = plan.full ? flags : plan.vitest;
    const workers = args.some((arg) => /^--max(?:W|-w)orkers(?:=|$)/.test(arg))
      ? []
      : [`--maxWorkers=${limit}`];
    const command =
      !plan.full && plan.related ? ['related', '--run', '--passWithNoTests=false'] : ['run'];
    jobs.push(['node_modules/vitest/vitest.mjs', ...command, ...workers, ...args]);
  }
  return jobs;
}

async function execute(cwd, args, trackChild) {
  const pnpm = args[0] === 'pnpm';
  const cli = process.env.npm_execpath ?? 'pnpm';
  const argv = pnpm
    ? [/\.[cm]?js$/.test(cli) ? process.execPath : null, cli, ...args.slice(1)].filter(Boolean)
    : [process.execPath, ...args];
  console.log(`[test] ${pnpm ? '' : 'node '}${args.join(' ')}`);
  const child = spawn(argv[0], argv.slice(1), {
    cwd,
    stdio: 'inherit',
    detached: process.platform !== 'win32',
  });
  const closed = once(child, 'close');
  const stop = (signal) => {
    try {
      if (process.platform === 'win32') child.kill(signal);
      else if (child.pid) process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  let untrack;
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    try {
      if (child.pid) untrack = trackChild?.(child.pid);
    } catch (error) {
      stop('SIGTERM');
      await closed;
      throw error;
    }
    const [code, signal] = await closed;
    if (signal || code !== 0) {
      throw new Error(
        `检查未通过（${signal ?? code}）${args.includes('related') ? '，若无关联用例请补测试或显式跑全量' : ''}`
      );
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    untrack?.();
  }
}

async function main(mode, args) {
  const options = parseArgs(mode, args);
  const full = mode === 'full';
  const ttl = reusePolicy(mode, options);
  // --fresh 也要保留相同快照指纹，才能撤回排队者可能读到的旧成功。
  // CI 的 checkout 已经隔离；转发 Vitest 参数时保留原工作目录，兼容 coverage 等输出路径。
  const ci = Boolean(process.env.CI || process.env.GITHUB_ACTIONS);
  const live = full && (ci || options.flags.length > 0 || !existsSync(path.join(root, '.git')));
  const scope = live ? null : capture(root, options);
  const plan = full ? { full: true } : planTests(scope, mode === 'check');
  if (!full) {
    console.log(
      `[test] ${scope.files.length} 个文件；${plan.full ? `全量（${plan.full}）` : plan.light ? '无桌面代码改动' : plan.related ? '关联依赖' : '专项'}`
    );
    for (const cmd of plan.external) console.warn(`[test] 另行验收：${cmd}`);
    if (options.list) {
      console.log(JSON.stringify({ files: scope.files, ...plan }, null, 2));
      return;
    }
    if (!scope.files.length) return;
    if (plan.light) {
      if (mode === 'check' && scope.files.some((file) => file.endsWith('.md'))) {
        await withSnapshot(scope, (cwd) => execute(cwd, ['scripts/knowledge.ts', 'check']));
      }
      return;
    }
  }
  const run = async (cwd, trackChild) => {
    for (const job of commands(plan, mode, options.flags, scope, cwd))
      await execute(cwd, job, trackChild);
  };
  if (full && process.env.GITHUB_ACTIONS === 'true') return run(root);
  const current = () => fingerprint(capture(root, options), mode, plan);
  const digest = scope ? fingerprint(scope, mode, plan) : null;
  const verify = () => {
    if (digest && current() !== digest)
      throw new Error('验证期间输入已变化，请重新选择本次文件验收。');
  };
  const result = await coordinateTests({
    directory,
    full: Boolean(plan.full),
    // 强制重测仍要按原指纹排队并撤销先前的成功，不能只传 null 绕过缓存。
    key: ci ? null : digest,
    fresh: ttl === null,
    ttlMs: plan.full ? 0 : (ttl ?? 0),
    run: async (trackChild) => {
      if (!scope) return run(root, trackChild);
      verify();
      await withSnapshot(scope, (cwd) => run(cwd, trackChild));
      verify();
    },
  });
  if (result === 'shared') verify();
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  main(process.argv[2], process.argv.slice(3)).catch((error) => {
    console.error(`[test] ${error.message}`);
    process.exitCode = 1;
  });
}
