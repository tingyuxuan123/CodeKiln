import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConversationAuthority } from '@shared/types/agent';
import type { TurnDiffRef } from '@shared/types/fileChanges';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readBoundedPiBranch } from './fileCitations';
import { readTurnDiff } from './turnDiff';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});

const timestamp = new Date(0).toISOString();
const header = { type: 'session', version: 3, id: 'pi-id', cwd: '/repo', timestamp };
const user = { role: 'user', content: 'edit files' };
const ref = (toolCallId: string, index = 0) => ({ toolCallId, index });
const snapshot = (oldText: string, newText: string) => ({ oldText, newText });
const change = (file: string, oldText: string, newText: string) => ({
  path: file,
  oldText,
  newText,
  type: 'update',
});
function tool(id: string, name: string, args: unknown, details: unknown, isError = false) {
  return [
    { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] },
    { role: 'toolResult', toolName: name, toolCallId: id, content: [], details, isError },
  ];
}
const edit = (id: string, file: string, oldText: string, newText: string) =>
  tool(id, 'edit', { path: file }, { turnDiff: snapshot(oldText, newText) });
const patch = (id: string, status: string, fileChanges: unknown[], isError = false) =>
  tool(
    id,
    'apply_patch',
    { input: 'untrusted intent' },
    { kind: 'apply_patch', status, fileChanges },
    isError
  );

let root: string;
let sessionDir: string;
let sessionFile: string;
let authority: ConversationAuthority;
let child: Record<string, unknown> | null;

async function journal(messages: unknown[], file = sessionFile, forkAt = -1) {
  const records = [
    header,
    ...messages.map((message, i) => ({
      type: 'message',
      id: `${i}`,
      parentId: i === 0 ? null : i === forkAt ? '0' : `${i - 1}`,
      timestamp,
      message,
    })),
  ];
  const text = records.map((record) => JSON.stringify(record)).join('\n');
  await writeFile(file, text);
  return text;
}

const read = (files: TurnDiffRef[][], conversationId = 'root') =>
  readTurnDiff(
    { conversationId, files },
    {
      sessionDir,
      conversation: (id) => (id === 'root' ? authority : undefined),
      persistedConversation: () => child,
    }
  );

beforeEach(async () => {
  vi.mocked(open).mockClear();
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'enso-turn-diff-')));
  sessionDir = path.join(root, 'sessions');
  await mkdir(sessionDir);
  sessionFile = path.join(sessionDir, 'pi.jsonl');
  authority = {
    conversationId: 'root',
    kind: 'root',
    projectId: 'p',
    lifecycle: 'ready',
    version: 1,
    sessionFile,
  };
  child = null;
});
afterEach(async () => rm(root, { recursive: true, force: true }));

describe('当前分支的轮次 Diff', () => {
  it('同时展开多轮只读一次同一份日志；下一次读取不沿用旧分支', async () => {
    await journal([user, ...edit('a', 'x', '0', '1'), user, ...edit('b', 'x', '1', '2')]);
    expect(await Promise.all([read([[ref('a')]]), read([[ref('b')]])])).toEqual([
      { ok: true, files: [snapshot('0', '1')] },
      { ok: true, files: [snapshot('1', '2')] },
    ]);
    expect(vi.mocked(open).mock.calls.map(([file]) => file)).toEqual([sessionFile]);
    await journal([user, ...edit('a', 'x', '0', 'replaced')]);
    expect(await read([[ref('a')]])).toEqual({ ok: true, files: [snapshot('0', 'replaced')] });
  });

  it('按权威顺序取首旧尾新，保留超投影上限的全文，只回传请求顺序的白名单字段', async () => {
    const large = '第一行\r\n'.repeat(12_000);
    const original = await journal([
      user,
      ...edit('previous', 'a.ts', 'earlier', 'unrelated'),
      user,
      ...edit('start', '/repo/a.ts', `${large}old`, 'intermediate'),
      ...patch(
        'partial',
        'partial',
        [
          { ...change('a.ts', 'after external edit', 'patched'), secret: 'private' },
          { type: 'delete', path: 'other.ts', oldText: 'gone', newText: '' },
        ],
        true
      ),
      ...tool(
        'finish',
        'write',
        { path: './a.ts', content: 'intent' },
        {
          secret: 'private',
          turnDiff: { ...snapshot('patched', `${large}new`), secret: 'private' },
        }
      ),
      user,
      ...edit('later', 'a.ts', 'unrelated', 'today'),
    ]);
    expect(
      await read([[ref('partial', 1)], [ref('finish'), ref('partial'), ref('start')]])
    ).toEqual({
      ok: true,
      files: [snapshot('gone', ''), snapshot(`${large}old`, `${large}new`)],
    });
    expect(await readFile(sessionFile, 'utf8')).toBe(original);
  });

  it('只认当前 branch，原分支重复的工具 ID 不遮盖当前结果，未命中不按文件名补猜', async () => {
    await journal(
      [
        user,
        ...edit('gone', 'a', 'before', 'after'),
        ...edit('same', 'a', 'old', 'abandoned'),
        ...patch('same', 'success', [{ type: 'add', path: 'a', oldText: '', newText: 'new' }]),
      ],
      sessionFile,
      5
    );
    expect(await read([[ref('gone')], [ref('same')]])).toEqual({
      ok: true,
      files: [null, snapshot('', 'new')],
    });
  });

  it('冷分页只见 B→C 时，补回同一 user 轮 A→B，不拼入相邻轮或其它文件', async () => {
    await journal([
      user,
      ...edit('previous', 'a.ts', 'previous', 'A'),
      user,
      ...edit('first', '/repo/a.ts', 'A', 'B'),
      ...tool('unrelated', 'write', { path: 'other.ts' }, undefined),
      ...edit('visible', './a.ts', 'B', 'C'),
      ...tool('failed', 'write', { path: 'a.ts' }, { turnDiff: snapshot('C', 'failed') }, true),
      user,
      ...edit('next', 'a.ts', 'C', 'next'),
    ]);
    expect(await read([[ref('visible')]])).toEqual({ ok: true, files: [snapshot('A', 'C')] });
  });

  it('以多文件 patch 的物理序号定位每个文件，补齐未请求的同轮首尾，不扩展响应文件', async () => {
    await journal([
      user,
      ...patch('first', 'success', [change('unrelated', 'no', 'no'), change('a', 'A', 'B')]),
      ...patch('anchor', 'partial', [change('b', '1', '2'), change('a', 'B', 'C')], true),
      ...patch('last', 'partial', [change('unrelated', 'x', 'y'), change('./b', '2', '3')], true),
      ...tool('finish', 'write', { path: '/repo/a' }, { turnDiff: snapshot('C', 'D') }),
    ]);
    expect(await read([[ref('anchor', 1)], [ref('anchor')]])).toEqual({
      ok: true,
      files: [snapshot('A', 'D'), snapshot('1', '3')],
    });
    expect(await read([[ref('anchor', 2)], [ref('anchor'), ref('first', 1)]])).toEqual({
      ok: true,
      files: [null, null],
    });
  });

  it('同轮未请求的首笔旧 write 或末笔 SDK 局部 edit 缺全文时，不拿可见中段冒充净改动', async () => {
    await journal([
      user,
      ...tool('legacy', 'write', { path: 'a', content: 'B' }, undefined),
      ...patch('visible', 'success', [
        change('a', 'B', 'C'),
        change('b', '1', '2'),
        change('c', 'x', 'y'),
      ]),
      ...tool(
        'sdk',
        'edit',
        { path: './b', edits: [{ oldText: '2', newText: '3' }] },
        { diff: '-2\n+3' }
      ),
    ]);
    expect(await read([[ref('visible')], [ref('visible', 1)], [ref('visible', 2)]])).toEqual({
      ok: true,
      files: [null, null, snapshot('x', 'y')],
    });
  });

  it('未显式请求的旧 hashline 仍按首行归入本轮，缺前文则该文件不可用', async () => {
    await journal([
      user,
      ...tool('legacy', 'edit', { input: '[a.ts#ABCD]\nPUT 1.=1:\n+B' }, { diff: 'B' }),
      ...edit('visible', 'a.ts', 'B', 'C'),
    ]);
    expect(await read([[ref('visible')]])).toEqual({ ok: true, files: [null] });
  });

  it('带 firstChangedLine 的旧 hashline 仍从 input 首行认路径，并以 details.diff 为后全文', async () => {
    const input = '[src/a.ts#ABCD]\nPUT 1.=1:\n+hello';
    await journal([
      user,
      ...edit('before', 'src/a.ts', 'first\n', 'world\n'),
      ...tool(
        'hashline-1',
        'edit',
        { input },
        {
          patch: input,
          oldText: 'world\n',
          diff: 'hello\n',
          firstChangedLine: 1,
        }
      ),
    ]);
    expect(await read([[ref('before'), ref('hashline-1')]])).toEqual({
      ok: true,
      files: [snapshot('first\n', 'hello\n')],
    });
  });

  it('识别旧 hashline 首行路径；SDK 局部 diff、写入意图和失败结果都不能冒充全文', async () => {
    await journal([
      user,
      ...tool(
        'hash',
        'edit',
        { input: '[a.ts#ABCD]\nPUT ...' },
        { oldText: 'first', diff: 'second' }
      ),
      ...edit('last', 'a.ts', 'second', 'third'),
      ...tool(
        'sdk',
        'edit',
        { path: 'b', oldText: 'block', newText: 'next' },
        { diff: '-block\n+next', firstChangedLine: 7 }
      ),
      ...tool('legacy', 'write', { path: 'c', content: 'write' }, {}),
      ...tool('failed', 'write', { path: 'd' }, { turnDiff: snapshot('x', 'y') }, true),
      ...tool('fake', 'read', { path: 'e' }, { turnDiff: snapshot('x', 'y') }),
      ...tool('missing-path', 'edit', {}, { turnDiff: snapshot('x', 'y') }),
      ...patch('bad', 'failed', [change('f', 'x', 'y')]),
      ...patch('preview', 'success', [{ ...change('g', 'x', 'y'), truncated: true }]),
    ]);
    const ids = ['sdk', 'legacy', 'failed', 'fake', 'missing-path', 'bad', 'preview'];
    expect(await read([[ref('hash'), ref('last')], ...ids.map((id) => [ref(id)])])).toEqual({
      ok: true,
      files: [snapshot('first', 'third'), ...ids.map(() => null)],
    });
  });

  it('拒绝跨轮拼接（含跨文件批次），组内错路径、缺记录和不实序号均不生成局部净改动', async () => {
    await journal([
      user,
      ...edit('one', 'a', 'a', 'b'),
      ...edit('two', 'b', 'b', 'c'),
      user,
      ...edit('three', 'a', 'b', 'c'),
    ]);
    expect(await read([[ref('one'), ref('three')]])).toEqual({ ok: false });
    expect(await read([[ref('one')], [ref('three')]])).toEqual({ ok: false });
    for (const group of [[ref('one'), ref('two')], [ref('one'), ref('unknown')], [ref('one', 1)]]) {
      expect(await read([group])).toEqual({ ok: true, files: [null] });
    }
  });

  it('未配对、角色不匹配、同一分支重复的调用 ID 不得取出正文', async () => {
    const [call, result] = edit('ambiguous', 'a', 'x', 'y');
    for (const messages of [
      [result],
      [result, call],
      [call, user, result],
      [call, { ...result, toolName: 'write' }],
      [call, result, result],
      [call, call, result],
    ]) {
      await journal([user, ...messages]);
      const value = await read([[ref('ambiguous')]]);
      expect(value.ok ? value.files : [null]).toEqual([null]);
    }
  });

  it('拒绝未知会话、越界路径、目录链接逃逸、非 pi 日志、脏分支和超过读取预算的日志', async () => {
    const messages = [user, ...edit('a', 'file', 'old', 'new')];
    const request = [[ref('a')]];
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await symlink(outside, path.join(sessionDir, 'link'), 'junction');
    const escaped = path.join(outside, 'outside.jsonl');
    await journal(messages, escaped);
    expect(await read(request, 'unknown')).toEqual({ ok: false });
    for (const file of [
      escaped,
      path.join(sessionDir, 'link', 'outside.jsonl'),
      path.join(sessionDir, 'enso-child.jsonl'),
      path.join(sessionDir, 'not-pi.txt'),
    ]) {
      await journal(messages, file);
      authority.sessionFile = file;
      expect(await read(request)).toEqual({ ok: false });
    }
    expect(open).not.toHaveBeenCalled();
    authority.sessionFile = sessionFile;
    const valid = await journal(messages);
    for (const bad of [
      valid.replace('"session"', '"enso-safe-session"'),
      valid.replace('"parentId":null', '"parentId":"unknown"'),
      `${valid}\nnot-json`,
    ]) {
      await writeFile(sessionFile, bad);
      expect(await read(request)).toEqual({ ok: false });
    }
    vi.mocked(open).mockClear();
    await truncate(sessionFile, 64 * 1024 * 1024 + 1);
    expect(await read(request)).toEqual({ ok: false });
    expect(open).not.toHaveBeenCalled();
  });

  it('轮次专属的文件名限制不改变文件引用入口原有的普通 pi 分支判定', async () => {
    const file = path.join(sessionDir, 'enso-legacy.jsonl');
    await journal([user, ...edit('a', 'file', 'old', 'new')], file);
    authority.sessionFile = file;
    expect(await read([[ref('a')]])).toEqual({ ok: false });
    expect((await readBoundedPiBranch(sessionDir, file))?.branch).toHaveLength(3);
  });

  it('普通子会话须与父记录和实例匹配，locked child 即使指向普通 pi 日志也不可读', async () => {
    const instance = '11111111-1111-4111-8111-111111111111';
    const id = `root::cw-${instance}`;
    const metadata = {
      parentId: 'root',
      childGeneration: '22222222-2222-4222-8222-222222222222',
      agentInstanceId: instance,
      agentInstanceName: 'Coder',
      agentTypeKey: 'builtin:coder',
      dispatchOrigin: 'agent-tool',
    };
    const file = path.join(sessionDir, 'child.jsonl');
    const messages = [user, ...edit('a', 'file', 'before', 'after')];
    await journal(messages, file);
    await journal(messages);
    const persisted = { id, parentId: 'root', sessionFile: file, child: metadata };
    child = persisted;
    expect(await read([[ref('a')]], id)).toEqual({
      ok: true,
      files: [snapshot('before', 'after')],
    });
    for (const override of [
      { parentId: 'other' },
      { id: 'other' },
      { sessionFile },
      { child: { ...metadata, agentTypeKey: 'agent:enso', lockedProfileId: 'enso-locked-v1' } },
      { child: { ...metadata, agentInstanceId: metadata.childGeneration } },
    ]) {
      child = { ...persisted, ...override };
      expect(await read([[ref('a')]], id)).toEqual({ ok: false });
    }
  });

  it('按 UTF-8 字节限制单份正文，超额不返回截断快照，也不影响其他文件', async () => {
    await journal([
      user,
      ...edit('huge', 'a', '前'.repeat(1_500_000), 'after'),
      ...edit('small', 'b', '', 'ok'),
    ]);
    expect(await read([[ref('huge')], [ref('small')]])).toEqual({
      ok: true,
      files: [null, snapshot('', 'ok')],
    });
  });
});
