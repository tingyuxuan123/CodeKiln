import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { coordinateTests } from './test-coordinator.mjs';

const key = 'a'.repeat(64);

async function fixture(t, log = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'codekiln-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.method(console, 'error', log);
  return { directory: join(root, 'jobs'), full: false, key, pollMs: 5 };
}

// 在独立 Node 进程里占住名额，父进程决定正常完成还是强制终止。
async function hold(options, withChild = false) {
  const module = new URL('./test-coordinator.mjs', import.meta.url);
  const worker = `import { existsSync } from 'node:fs';
    setInterval(() => { if (existsSync('finish')) process.exit(0); }, 10);
    setTimeout(() => process.exit(1), 8000);`;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { spawn } from 'node:child_process';
       import { once } from 'node:events';
       import { coordinateTests } from ${JSON.stringify(module.href)};
       const options = ${JSON.stringify(options)};
       await coordinateTests({ ...options, run: async (trackChild) => {
         if (${withChild}) {
           const child = spawn(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(worker)}], {
             cwd: options.directory, stdio: 'ignore', detached: process.platform !== 'win32',
           });
           const cleanup = trackChild(child.pid);
           process.send(child.pid);
           await once(child, 'close');
           cleanup();
           return;
         }
         process.send('running');
         await once(process, 'message');
       } });`,
    ],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }
  );
  const closed = once(child, 'close');
  const [ready] = await Promise.race([once(child, 'message'), closed]);
  if (withChild) assert.ok(Number.isInteger(ready) && ready > 1);
  else assert.equal(ready, 'running');
  return async (crash = false) => {
    if (crash) child.kill('SIGKILL');
    else if (withChild) await writeFile(join(options.directory, 'finish'), '');
    else child.send('finish');
    const [code] = await closed;
    if (!crash) assert.equal(code, 0);
    return ready;
  };
}

test('无指纹时每次都跑，affected 最多两个并发，full 独占', { timeout: 10000 }, async (t) => {
  const options = await fixture(t);
  const occupied = Promise.withResolvers();
  let active = 0;
  let peak = 0;
  let calls = 0;
  let exclusive = false;
  const overlaps = [];
  async function start(full) {
    return coordinateTests({
      ...options,
      full,
      key: null,
      run: async () => {
        if (exclusive || (full && active)) overlaps.push(full);
        calls++;
        peak = Math.max(peak, ++active);
        exclusive = full;
        if (active === 2) occupied.resolve();
        if (calls <= 2) await occupied.promise;
        await delay(25);
        active--;
        exclusive = false;
      },
    });
  }
  const first = [start(false), start(false)];
  await occupied.promise;
  await Promise.all([...first, start(false), start(false), start(true), start(true)]);
  assert.equal(calls, 6);
  assert.equal(peak, 2);
  assert.deepEqual(overlaps, []);
});

test('跨进程等待同一指纹的成功；TTL 为零只共享重叠的调用', async (t) => {
  const queued = Promise.withResolvers();
  const messages = [];
  const options = await fixture(t, (message) => {
    messages.push(message);
    queued.resolve();
  });
  options.ttlMs = 0;
  const finish = await hold(options, true);
  let calls = 0;
  const invoke = () => coordinateTests({ ...options, run: async () => calls++ });
  const waiter = invoke();
  try {
    await Promise.race([queued.promise, waiter]);
  } finally {
    await finish();
  }
  assert.equal(await waiter, 'shared');
  assert.ok(!(await readdir(options.directory)).some((name) => name.includes('.child-')));
  assert.equal(calls, 0);
  assert.match(messages[0], /排队/);
  assert.match(messages.at(-1), /复用/);
  assert.equal(await invoke(), 'ran');
  assert.equal(calls, 1);
});

test('成功摘要按指纹隔离，过期必须重跑', async (t) => {
  const options = await fixture(t);
  let calls = 0;
  const run = async () => calls++;
  assert.equal(await coordinateTests({ ...options, run }), 'ran');
  assert.equal(await coordinateTests({ ...options, run }), 'shared');
  assert.equal(await coordinateTests({ ...options, run, key: 'b'.repeat(64) }), 'ran');
  await delay(15);
  assert.equal(await coordinateTests({ ...options, run, ttlMs: 5 }), 'ran');
  assert.equal(calls, 3);
});

test('fresh 等待同指纹但不共享或写入成功，失败时也撤回旧成功', async (t) => {
  const queued = Promise.withResolvers();
  const options = await fixture(t, () => queued.resolve('queued'));
  const finish = await hold(options);
  const run = async () => {};
  const forced = coordinateTests({ ...options, run, fresh: true });
  try {
    assert.equal(await Promise.race([forced, queued.promise]), 'queued');
  } finally {
    await finish();
  }
  assert.equal(await forced, 'ran');
  assert.equal(await coordinateTests({ ...options, run }), 'ran');
  assert.equal(await coordinateTests({ ...options, run }), 'shared');
  const fail = async () => {
    throw new Error('fresh failed');
  };
  await assert.rejects(coordinateTests({ ...options, run: fail, fresh: true }), /fresh failed/);
  assert.equal(await coordinateTests({ ...options, run }), 'ran');
});

test('强制重跑失败会作废旧成功，等待者必须自己执行；原异常向外传播', async (t) => {
  const options = await fixture(t);
  const run = async () => {};
  await coordinateTests({ ...options, run });
  const started = Promise.withResolvers();
  const failure = new Error('test failed');
  let failed = false;
  const first = coordinateTests({
    ...options,
    ttlMs: 0,
    run: async () => {
      started.resolve();
      await delay(40);
      failed = true;
      throw failure;
    },
  });
  await started.promise;
  let retried = false;
  const second = coordinateTests({
    ...options,
    run: async () => {
      assert.equal(failed, true);
      retried = true;
      throw failure;
    },
  });
  const results = await Promise.allSettled([first, second]);
  assert.equal(retried, true);
  for (const result of results) assert.equal(result.reason, failure);
  assert.equal(await coordinateTests({ ...options, full: true, run }), 'ran');
});

async function expireLeases(directory) {
  const files = await readdir(directory);
  assert.ok(files.length);
  // 模拟崩溃后已过去一小时，不让整仓测试等待真实租约超时。
  const past = new Date(Date.now() - 3600000);
  for (const file of files) {
    await utimes(join(directory, file), past, past);
  }
}

test('持有者被强制终止后，过期占位可回收且不会留下成功', { timeout: 10000 }, async (t) => {
  const options = await fixture(t);
  const stop = await hold(options);
  await stop(true);
  await expireLeases(options.directory);
  const run = async () => {};
  assert.equal(await coordinateTests({ ...options, run }), 'ran');
});

for (const [oldFull, full] of [
  [true, true],
  [true, false],
  [false, true],
  [false, false],
]) {
  const scenario = `${oldFull ? 'full' : 'affected'} → ${full ? 'full' : '同指纹 affected'}`;
  test(`协调父进程被杀且租约过期，仍需等子进程退出：${scenario}`, { timeout: 12000 }, async (t) => {
    const queued = Promise.withResolvers();
    const options = await fixture(t, () => queued.resolve('queued'));
    const stop = await hold({ ...options, full: oldFull }, true);
    const pid = await stop(true);
    const probe = () => process.kill(process.platform === 'win32' ? pid : -pid, 0);
    let next;
    try {
      await expireLeases(options.directory);
      probe();
      if (!oldFull && !full) {
        // 活跃的孤儿进程只占原名额，不应堵住另一个不同指纹的 affected。
        const other = { ...options, key: 'b'.repeat(64), run: async () => probe() };
        assert.equal(await coordinateTests(other), 'ran');
      }
      next = coordinateTests({
        ...options,
        full,
        run: async () => assert.throws(probe, { code: 'ESRCH' }),
      });
      assert.equal(await Promise.race([queued.promise, next]), 'queued');
    } finally {
      await writeFile(join(options.directory, 'finish'), '');
      await t.waitFor(() => assert.throws(probe, { code: 'ESRCH' }), { timeout: 5000 });
    }
    assert.equal(await next, 'ran');
    assert.ok(!(await readdir(options.directory)).some((name) => name.includes('.child-')));
  });
}

test('无效指纹不执行、不作为文件名或缓存身份', async (t) => {
  const options = await fixture(t);
  let called = false;
  await assert.rejects(
    coordinateTests({ ...options, key: '../x', run: async () => (called = true) })
  );
  assert.equal(called, false);
});
