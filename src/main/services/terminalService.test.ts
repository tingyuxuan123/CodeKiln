import { EventEmitter } from 'node:events';
import { IPC_CHANNELS } from '@shared/types';
import type { WebContents } from 'electron';
import { type IPty, spawn } from 'node-pty';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPtyQuitDrain,
  createTerminal,
  disposeAllTerminals,
  disposeTerminal,
  hasPendingPtys,
  pickSessionCwd,
  resolvePtySize,
  runPtyQuitIdle,
  withUtf8Locale,
  writeTerminal,
} from './terminalService';

const exists = (dir: string) => dir === '/wt' || dir === '/proj';

describe('pickSessionCwd', () => {
  it('隔离会话用 worktree,不用项目根', () => {
    expect(
      pickSessionCwd({
        worktreePath: '/wt',
        projectPath: '/proj',
        home: '/home',
        exists,
      })
    ).toBe('/wt');
  });

  it('无 worktree 时用本地项目根,不落到 home', () => {
    expect(
      pickSessionCwd({ worktreePath: undefined, projectPath: '/proj', home: '/home', exists })
    ).toBe('/proj');
  });

  it('ssh 项目根是远端路径,不采用,无 worktree 时回落 home', () => {
    expect(
      pickSessionCwd({
        worktreePath: undefined,
        projectPath: '/opt/bot2api',
        ssh: true,
        home: '/home',
        exists: () => true,
      })
    ).toBe('/home');
  });

  it('worktree 目录已不存在时回落项目根', () => {
    expect(
      pickSessionCwd({
        worktreePath: '/gone',
        projectPath: '/proj',
        home: '/home',
        exists,
      })
    ).toBe('/proj');
  });
});

describe('resolvePtySize', () => {
  it('缺省落到 80x24', () => {
    expect(resolvePtySize()).toEqual({ cols: 80, rows: 24 });
  });

  it('0 或负数不当成有效尺寸', () => {
    expect(resolvePtySize(0, 0)).toEqual({ cols: 80, rows: 24 });
    expect(resolvePtySize(-1, 12)).toEqual({ cols: 80, rows: 12 });
  });
});

describe('withUtf8Locale', () => {
  it('Finder 启动常见的空 locale 补成 UTF-8，不掉 TERM', () => {
    const next = withUtf8Locale({ TERM: 'xterm-256color', TERM_PROGRAM: 'EnsoCode' });
    expect(next.TERM).toBe('xterm-256color');
    expect(next.LANG).toMatch(/utf-?8/i);
    expect(next.LC_CTYPE).toMatch(/utf-?8/i);
    expect(next.LC_ALL).toBeUndefined();
  });

  it('已是 UTF-8 的 LANG 不改', () => {
    expect(withUtf8Locale({ LANG: 'zh_CN.UTF-8' }).LANG).toBe('zh_CN.UTF-8');
  });

  it('LANG=C / POSIX 换成 UTF-8', () => {
    expect(withUtf8Locale({ LANG: 'C' }).LANG).toMatch(/utf-?8/i);
    expect(withUtf8Locale({ LANG: 'POSIX' }).LANG).toMatch(/utf-?8/i);
  });

  it('GBK 等非 UTF-8 编码改成 同语言.UTF-8，xterm 只走 UTF-8', () => {
    expect(withUtf8Locale({ LANG: 'zh_CN.GBK' }).LANG).toBe('zh_CN.UTF-8');
  });

  it('LC_ALL=C 会压过 LANG，必须一并改成 UTF-8', () => {
    const next = withUtf8Locale({ LANG: 'zh_CN.UTF-8', LC_ALL: 'C' });
    expect(next.LC_ALL).toMatch(/utf-?8/i);
    expect(next.LANG).toMatch(/utf-?8/i);
  });
});

describe('createPtyQuitDrain', () => {
  it('无 pending pty 时不拦截退出', () => {
    const disposeAll = vi.fn();
    const drain = createPtyQuitDrain({
      disposeAll,
      hasPending: () => false,
      waitIdle: vi.fn(async () => {}),
    });
    const preventDefault = vi.fn();
    const quit = vi.fn();
    drain.onWillQuit({ preventDefault }, quit);
    expect(disposeAll).toHaveBeenCalledOnce();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
  });

  it('有 pending 时先 preventDefault，idle 后再 quit；第二次放行', async () => {
    let pending = true;
    const drain = createPtyQuitDrain({
      disposeAll: vi.fn(),
      hasPending: () => pending,
      waitIdle: async () => {
        pending = false;
      },
    });
    const preventDefault = vi.fn();
    const quit = vi.fn();
    drain.onWillQuit({ preventDefault }, quit);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(quit).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());

    const prevent2 = vi.fn();
    const quit2 = vi.fn();
    drain.onWillQuit({ preventDefault: prevent2 }, quit2);
    expect(prevent2).not.toHaveBeenCalled();
    expect(quit2).not.toHaveBeenCalled();
  });
});

describe('runPtyQuitIdle', () => {
  it('soft 期内已 idle 则不 forceKill', async () => {
    const forceKill = vi.fn();
    const waitUntilIdle = vi.fn(async () => {});
    await runPtyQuitIdle({
      hasPending: () => false,
      forceKill,
      waitUntilIdle,
      softMs: 40,
      hardMs: 80,
    });
    expect(waitUntilIdle).toHaveBeenCalledOnce();
    expect(waitUntilIdle).toHaveBeenCalledWith(40);
    expect(forceKill).not.toHaveBeenCalled();
  });

  it('soft 后仍 pending 则 SIGKILL 再等 hard', async () => {
    let pending = true;
    const forceKill = vi.fn(() => {
      pending = false;
    });
    const waited: number[] = [];
    await runPtyQuitIdle({
      hasPending: () => pending,
      forceKill,
      waitUntilIdle: async (ms) => {
        waited.push(ms);
      },
      softMs: 40,
      hardMs: 80,
    });
    expect(waited).toEqual([40, 80]);
    expect(forceKill).toHaveBeenCalledOnce();
  });
});

vi.mock('node-pty', () => ({ spawn: vi.fn() }));

describe('PTY 数据合批', () => {
  const live = new Set<EventEmitter>();
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    disposeAllTerminals();
    for (const pty of live) pty.emit('exit', { exitCode: 0 });
    live.clear();
    vi.useRealTimers();
  });

  function open(termId: string) {
    const pty = new EventEmitter();
    live.add(pty);
    const write = vi.fn();
    vi.mocked(spawn).mockReturnValueOnce({
      onData: pty.on.bind(pty, 'data'),
      onExit: pty.on.bind(pty, 'exit'),
      kill: vi.fn(),
      write,
    } as unknown as IPty);
    const sender = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      isDestroyed: vi.fn(() => false),
    });
    expect(
      createTerminal({ termId }, sender as unknown as WebContents, {
        file: 'sh',
        args: [],
        cwd: '/',
      })
    ).toEqual({ ok: true });
    return {
      data: (chunk: string) => pty.emit('data', chunk),
      exit: () => {
        live.delete(pty);
        pty.emit('exit', { exitCode: 7 });
      },
      sender,
      write,
      sent: sender.send.mock.calls,
    };
  }

  it('10ms 内 1000 个 20B 小块有序合并，各终端独立计时', () => {
    const a = open('a');
    const b = open('b');
    const chunks = Array.from({ length: 1000 }, (_, i) => String(i).padStart(20, '0'));
    for (const [index, chunk] of chunks.entries()) {
      a.data(chunk);
      if (index % 100 === 99) vi.advanceTimersByTime(1);
    }
    b.data('另一个终端');
    expect(a.sent).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(a.sent).toEqual([[IPC_CHANNELS.TERMINAL_DATA, { termId: 'a', data: chunks.join('') }]]);
    expect(b.sent).toHaveLength(0);
    vi.advanceTimersByTime(10);
    expect(b.sent).toEqual([[IPC_CHANNELS.TERMINAL_DATA, { termId: 'b', data: '另一个终端' }]]);
  });

  it('UTF-8 字节达到 64 KiB 立即发送，清掉旧定时器', () => {
    const a = open('a');
    const data = '你'.repeat(21845);
    a.data(data);
    expect(a.sent).toHaveLength(0);
    a.data('!');
    expect(a.sent).toEqual([[IPC_CHANNELS.TERMINAL_DATA, { termId: 'a', data: `${data}!` }]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('退出前排空最后字节，先 DATA 后 EXIT', () => {
    const a = open('a');
    a.data('tail');
    a.data('!');
    a.exit();
    expect(a.sent).toEqual([
      [IPC_CHANNELS.TERMINAL_DATA, { termId: 'a', data: 'tail!' }],
      [IPC_CHANNELS.TERMINAL_EXIT, { termId: 'a', exitCode: 7 }],
    ]);
    expect(vi.getTimerCount()).toBe(0);
    expect(hasPendingPtys()).toBe(false);
  });

  it('dispose 同步排空，旧 PTY 的回调不影响同名新终端，quit 仍等 native 退出', () => {
    const a = open('a');
    a.data('before');
    disposeTerminal('a');
    expect(a.sent).toEqual([[IPC_CHANNELS.TERMINAL_DATA, { termId: 'a', data: 'before' }]]);
    expect(vi.getTimerCount()).toBe(0);
    const next = open('a');
    a.data('late');
    a.exit();
    a.sender.emit('destroyed');
    next.data('next');
    next.data('!');
    disposeAllTerminals();
    expect(hasPendingPtys()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(50);
    expect(a.sent).toHaveLength(1);
    expect(next.sent).toEqual([[IPC_CHANNELS.TERMINAL_DATA, { termId: 'a', data: 'next!' }]]);
    next.exit();
    expect(hasPendingPtys()).toBe(false);
  });

  it('换绑 sender 时先给旧窗口排空，旧窗口销毁不影响新窗口', () => {
    const a = open('a');
    a.data('old');
    const sender = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false });
    expect(
      createTerminal({ termId: 'a' }, sender as unknown as WebContents, {
        file: 'sh',
        args: [],
        cwd: '/',
      })
    ).toEqual({ ok: true });
    expect(a.sent).toEqual([[IPC_CHANNELS.TERMINAL_DATA, { termId: 'a', data: 'old' }]]);
    a.sender.emit('destroyed');
    writeTerminal('a', 'input');
    expect(a.write).toHaveBeenCalledWith('input');
    a.data('new');
    a.exit();
    expect(sender.send.mock.calls).toEqual([
      [IPC_CHANNELS.TERMINAL_DATA, { termId: 'a', data: 'new' }],
      [IPC_CHANNELS.TERMINAL_EXIT, { termId: 'a', exitCode: 7 }],
    ]);
  });

  it('sender 销毁时丢弃缓冲，不发迟到数据', () => {
    const a = open('a');
    a.data('unread');
    a.sender.isDestroyed.mockReturnValue(true);
    a.sender.emit('destroyed');
    expect(vi.getTimerCount()).toBe(0);
    a.exit();
    expect(a.sent).toHaveLength(0);
  });
});
