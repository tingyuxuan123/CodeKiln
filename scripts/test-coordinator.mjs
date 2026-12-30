import { rmSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import lockfile from 'proper-lockfile';

const lease = { realpath: false, stale: 30000 };
const maxTtlMs = 60000;
const now = () => performance.timeOrigin + performance.now();

// spawn 返回后同步登记。PID 放在空文件名里，避免父进程在写入半条记录时被杀。
function trackChild(lane, pid) {
  if (!Number.isInteger(pid) || pid <= 1 || pid > 0x7fffffff) throw new TypeError('无效子进程 PID');
  const marker = `${lane}.child-${pid}`;
  writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
  return () => rmSync(marker, { force: true });
}

async function childLanes(directory) {
  const lanes = new Set();
  for (const name of await readdir(directory)) {
    const match = /^(full|affected-[01])\.child-(\d+)$/.exec(name);
    if (!match) continue;
    const pid = Number(match[2]);
    if (pid <= 1 || pid > 0x7fffffff) continue;
    try {
      // 只探活，不发终止信号。POSIX 的组长即使已退出，组内仍可能有测试进程。
      process.kill(process.platform === 'win32' ? pid : -pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') {
        await rm(join(directory, name), { force: true });
        continue;
      }
      if (error.code !== 'EPERM') throw error;
    }
    lanes.add(join(directory, match[1]));
  }
  return lanes;
}

async function acquire(path, wait) {
  for (;;) {
    try {
      return await lockfile.lock(path, lease);
    } catch (error) {
      if (error.code !== 'ELOCKED') throw error;
      if (!wait) return null;
      await wait();
    }
  }
}

async function readState(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { slots: [null, null], successes: [] };
  }
}

async function saveState(file, state) {
  await writeFile(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

// full 先关入口再等两个 affected 退出，避免持续涌入的小任务饿死全量测试。
// state 的短锁只保护名额分配、摘要读写；等待名额和执行 run 时均不持有它。
export async function coordinateTests({
  directory,
  full,
  key,
  run,
  fresh = false,
  ttlMs = maxTtlMs,
  pollMs = 300,
}) {
  if (key !== null && (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key))) {
    throw new TypeError('测试指纹必须为 SHA-256 或 null');
  }
  const started = now();
  const gate = join(directory, 'full');
  const slots = [join(directory, 'affected-0'), join(directory, 'affected-1')];
  const file = join(directory, 'state.json');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let queued = false;
  async function wait() {
    if (!queued) console.error('[test] 本机有测试正在运行，排队等待空闲名额…');
    queued = true;
    await delay(pollMs + Math.random() * pollMs);
  }

  async function withState(action) {
    const unlock = await acquire(file, wait);
    try {
      return await action(await readState(file));
    } finally {
      await unlock();
    }
  }

  let release;
  let index;
  async function admit(state) {
    const time = now();
    const hit = !fresh && key && state.successes.find((item) => item.key === key);
    // TTL=0 仍允许复用在本次请求发起之后才完成的测试。
    if (hit && hit.at <= time && (hit.at > started || time - hit.at < Math.min(hit.ttl, ttlMs))) {
      return 'shared';
    }
    if (!full && (await lockfile.check(gate, lease))) return 'wait';
    const leased = await Promise.all(slots.map((slot) => lockfile.check(slot, lease)));
    // 锁只代表协调父进程。即使已接手过期的 full 锁，也必须等原进程组退出。
    const children = await childLanes(directory);
    if (children.has(gate)) return 'wait';
    const busy = slots.map((slot, i) => leased[i] || children.has(slot));
    if (full ? busy.some(Boolean) : busy.every(Boolean)) return 'wait';
    if (key && busy.some((held, i) => held && state.slots[i] === key)) return 'wait';
    if (!full) {
      index = busy.indexOf(false);
      // 租约可能恰好续期，不能持有 state 短锁等占用者写回结果。
      release = await acquire(slots[index]);
      if (!release) return 'wait';
      state.slots[index] = key;
    }
    // 在试跑之前就撤回旧成功，异常或崩溃也不能让等待者误通过。
    state.successes = state.successes.filter(
      (item) => item.key !== key && time - item.at < maxTtlMs
    );
    await saveState(file, state);
    return 'run';
  }

  try {
    if (full) release = await acquire(gate, wait);
    for (;;) {
      const result = await withState(admit);
      if (result === 'shared') {
        console.error('[test] 复用本机相同测试指纹的成功结果。');
        return 'shared';
      }
      if (result === 'run') break;
      await wait();
    }
    let passed = false;
    try {
      await run((pid) => trackChild(full ? gate : slots[index], pid));
      passed = true;
    } finally {
      const at = now();
      if (key) {
        await withState(async (state) => {
          if (!full) state.slots[index] = null;
          if (passed && !fresh) {
            state.successes.unshift({ key, at, ttl: Math.min(ttlMs, maxTtlMs) });
            state.successes = state.successes.slice(0, 64);
          }
          await saveState(file, state);
        });
      }
    }
    return 'ran';
  } finally {
    await release?.();
  }
}
