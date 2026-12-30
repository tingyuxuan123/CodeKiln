import { execFile } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as vm from 'node:vm';
import type { MemoryEntry, MemoryResident, StoredEntry, StoredPage } from '@shared/memory/types';
import { MemoryError, type Scope } from '@shared/memory/types';
import type { ConversationAuthority, ProjectAuthority } from '@shared/types/agent';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryQueryBridge } from './queryBridge';

vi.mock('node:fs/promises', async (original) => ({ ...(await original<typeof fsPromises>()) }));
vi.mock('node:vm', async (original) => ({ ...(await original<typeof vm>()) }));

const KEY = 'a'.repeat(64);
const OTHER_KEY = 'b'.repeat(64);
const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT = '22222222-2222-4222-8222-222222222222';
const CURRENT = '33333333-3333-4333-8333-333333333333';
const SIBLING = '44444444-4444-4444-8444-444444444444';
const FOREIGN = '55555555-5555-4555-8555-555555555555';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function tmp() {
  const dir = mkdtempSync(path.join(tmpdir(), 'memory-query-bridge-'));
  dirs.push(dir);
  return dir;
}

const header = (id: string) =>
  JSON.stringify({
    type: 'session',
    version: 3,
    id,
    timestamp: '2026-01-01T00:00:00.000Z',
    cwd: '/repo',
  });
const line = (value: unknown) => JSON.stringify(value);

function sessionFile(
  dir: string,
  name: string,
  messages: Array<{ id: string; parentId: string | null; message: Record<string, unknown> }>
) {
  const file = path.join(dir, `${name}.jsonl`);
  const lines = [
    header(`pi-${name}`),
    ...messages.map(({ id, parentId, message }) =>
      line({ type: 'message', id, parentId, timestamp: '2026-01-01T00:00:00.000Z', message })
    ),
  ];
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
}

function conversation(
  conversationId: string,
  projectId: string,
  sessionFile?: string
): ConversationAuthority {
  return {
    conversationId,
    projectId,
    kind: 'root',
    lifecycle: 'ready',
    version: 1,
    ...(sessionFile ? { sessionFile } : {}),
  };
}

function registry(
  conversations: ConversationAuthority[],
  projects: ProjectAuthority[] = [
    { projectId: PROJECT, canonicalPath: '/repo', state: 'active', version: 1 },
    { projectId: OTHER_PROJECT, canonicalPath: '/other', state: 'active', version: 1 },
  ]
) {
  return {
    project: (id: string) => projects.find((project) => project.projectId === id),
    conversation: (id: string) => conversations.find((item) => item.conversationId === id),
    projection: () => ({ projects, conversations }),
  };
}

function memoryEntry(
  ref: string,
  scope: Scope,
  kind: MemoryEntry['kind'],
  body: string
): StoredEntry {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    ref,
    content_hash: `hash-${ref}`,
    raw: `+++\ntitle = "alpha"\n+++\n${body}`,
    entry: {
      id: ref.split(':').at(-1) ?? 'n0001',
      scope,
      kind,
      title: 'alpha',
      body,
      status: 'active',
      sources: [],
      created_session: 's1',
      created_at: now,
      updated_at: now,
    },
  };
}

function memoryStore() {
  const global = memoryEntry('global:n0001', 'global', 'note', 'global alpha note');
  const project = memoryEntry(`project:${KEY}:u0001`, 'project', 'user_rule', 'project alpha rule');
  const wiki: StoredPage = {
    ref: `project:${KEY}:wiki/alpha`,
    slug: 'alpha',
    header: { title: 'Alpha wiki', summary: 'alpha summary', listed: true, sources: [] },
    body: 'wiki alpha body',
    raw: '+++\ntitle = "Alpha wiki"\n+++\nwiki alpha body',
    content_hash: 'hash-wiki',
    staleSources: [],
  };
  const resident: MemoryResident = {
    rules: [project],
    wikis: [
      {
        scope: 'project',
        projectKey: KEY,
        meta: {
          version: 1,
          content_version: 'cv-1',
          origin: 'test',
          run_id: 'run-1',
          manifest_revision: 1,
          summary: 'summary',
          published_at: '2026-01-01T00:00:00.000Z',
        },
        pages: [wiki],
        consumed: {},
      },
    ],
    warnings: [],
    failedRuleRefs: [],
  };
  const list = vi.fn(async (scope: Scope, projectKey?: string) => {
    if (scope === 'global') return [global];
    if (projectKey === KEY) return [project];
    return [];
  });
  const preciseRead = vi.fn(async (ref: string): Promise<StoredEntry | StoredPage> => {
    if (ref === global.ref) return global;
    if (ref === project.ref) return project;
    if (ref === wiki.ref) return wiki;
    throw new MemoryError('UnknownRef', 'UnknownRef: memory');
  });
  const scanResident = vi.fn(async () => resident);
  return { list, preciseRead, scanResident, global, project, wiki };
}

function setup() {
  const root = tmp();
  const sessionRoot = path.join(root, 'agent', 'sessions');
  mkdirSync(sessionRoot, { recursive: true });
  const currentFile = sessionFile(sessionRoot, 'current', [
    {
      id: 'e1',
      parentId: null,
      message: { role: 'user', content: 'please remember alpha exactly', timestamp: 1 },
    },
    {
      id: 'e2',
      parentId: 'e1',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'alpha answer' }],
        api: 'openai',
        provider: 'p',
        model: 'm',
        timestamp: 2,
      },
    },
    {
      id: 'e3',
      parentId: 'e2',
      message: {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'subagent',
        content: [{ type: 'text', text: 'fallback delivery' }],
        details: {
          runId: 'task-1',
          summary: 'saved summary',
          final_message: 'final delivery',
          delivery: 'delivery log body',
          apiKey: 'sk-secret-value',
        },
        isError: false,
        timestamp: 3,
      },
    },
    {
      id: 'e4',
      parentId: 'e3',
      message: {
        role: 'toolResult',
        toolCallId: 'call-2',
        toolName: 'bash',
        content: [{ type: 'text', text: 'started background task' }],
        details: { backgroundTaskId: 'task-log-1' },
        isError: false,
        timestamp: 4,
      },
    },
  ]);
  const siblingFile = sessionFile(sessionRoot, 'sibling', [
    {
      id: 's1',
      parentId: null,
      message: { role: 'user', content: 'sibling alpha note', timestamp: 4 },
    },
  ]);
  const foreignFile = sessionFile(sessionRoot, 'foreign', [
    {
      id: 'f1',
      parentId: null,
      message: { role: 'user', content: 'foreign secret', timestamp: 5 },
    },
    {
      id: 'f2',
      parentId: 'f1',
      message: {
        role: 'toolResult',
        toolCallId: 'foreign-call',
        toolName: 'bash',
        content: [{ type: 'text', text: 'foreign task started' }],
        details: { backgroundTaskId: 'foreign-log-1' },
        isError: false,
        timestamp: 6,
      },
    },
  ]);
  const conversations = [
    conversation(CURRENT, PROJECT, currentFile),
    conversation(SIBLING, PROJECT, siblingFile),
    conversation(FOREIGN, OTHER_PROJECT, foreignFile),
  ];
  const memory = memoryStore();
  const bridge = new MemoryQueryBridge({
    registry: registry(conversations),
    memory,
    sessionRoot,
    projectKey: KEY,
    conversationId: CURRENT,
    projectId: PROJECT,
  });
  return {
    bridge,
    memory,
    sessionRoot,
    root,
    currentFile,
    siblingFile,
    foreignFile,
    conversations,
  };
}

describe('MemoryQueryBridge', () => {
  it('validates authoritative project and conversation binding', () => {
    const { sessionRoot, conversations, memory } = setup();
    expect(
      () =>
        new MemoryQueryBridge({
          registry: registry(conversations),
          memory,
          sessionRoot,
          projectKey: 'not-a-key',
          conversationId: CURRENT,
          projectId: PROJECT,
        })
    ).toThrow(expect.objectContaining({ code: 'InvalidArguments' }));
    expect(
      () =>
        new MemoryQueryBridge({
          registry: registry(conversations),
          memory,
          sessionRoot,
          projectKey: KEY,
          conversationId: FOREIGN,
          projectId: PROJECT,
        })
    ).toThrow(expect.objectContaining({ code: 'ScopeDenied' }));
  });

  it('searches, outlines and reads only same-scope memory with precise read', async () => {
    const { bridge, memory } = setup();
    const search = (await bridge.query('search_context', {
      scope: 'memory',
      terms: ['alpha'],
    })) as { items: Array<{ identity: { ref: string } }> };
    expect(search.items.map((item) => item.identity.ref)).toEqual(
      expect.arrayContaining(['global:n0001', `project:${KEY}:u0001`])
    );
    const outline = (await bridge.query('context_outline', {
      scope: 'memory',
    })) as { items: Array<{ ref: string }> };
    expect(outline.items.map((item) => item.ref)).toEqual(
      expect.arrayContaining(['global:n0001', `project:${KEY}:u0001`])
    );
    const read = (await bridge.query('read_context', {
      scope: 'memory',
      target: { kind: 'object', ref: `project:${KEY}:u0001` },
    })) as { parts: Array<{ text: string }> };
    expect(read.parts[0].text).toContain('project alpha rule');
    expect(memory.preciseRead).toHaveBeenCalledWith(`project:${KEY}:u0001`);

    await expect(
      bridge.query('read_context', {
        scope: 'memory',
        target: { kind: 'object', ref: `project:${OTHER_KEY}:u0001` },
      })
    ).rejects.toMatchObject({ code: 'ScopeDenied' });
    expect(memory.preciseRead).not.toHaveBeenCalledWith(`project:${OTHER_KEY}:u0001`);
    await expect(
      bridge.query('search_context', {
        scope: 'memory',
        project_id: OTHER_PROJECT,
        terms: ['alpha'],
      })
    ).rejects.toMatchObject({ code: 'ScopeDenied' });
    await expect(bridge.resolveSource('global:n0001')).resolves.toMatchObject({
      isRealUserInput: false,
    });
  });

  it('paginates beyond the first local page of a long registered history', async () => {
    const { bridge, sessionRoot } = setup();
    sessionFile(
      sessionRoot,
      'sibling',
      Array.from({ length: 215 }, (_, i) => ({
        id: `row${i}`,
        parentId: i ? `row${i - 1}` : null,
        message: { role: 'user', content: `chapter ${i}`, timestamp: i + 1 },
      }))
    );
    const search = { scope: 'project_sessions', terms: ['chapter'], limit: 15 };
    const first = await bridge.query('search_context', search);
    expect(first).toMatchObject({ total: 215, next_cursor: expect.any(String) });
    const outline = await bridge.query('context_outline', { scope: 'project_sessions', limit: 10 });
    expect(outline).toMatchObject({ total: 219, next_cursor: expect.any(String) });
  });

  it('并发查询大项目时只保留当前页，两次扫描都能在小堆中完成', async () => {
    // 安装版曾在两次并发查询时各自常驻整个项目。隔离 V8 堆，避免回归拖垮测试进程。
    const { root, sessionRoot, conversations } = setup();
    const file = sessionFile(sessionRoot, 'large', [
      {
        id: 'large',
        parentId: null,
        message: { role: 'user', content: `needle${'字'.repeat(512 * 1024)}` },
      },
    ]);
    // 每次从同一份临时文件独立解析，避免在磁盘上也创建上百 MiB 的夹具。
    for (let i = 0; i < 80; i++) conversations.push(conversation(`bulk-${i}`, PROJECT, file));
    const logDir = path.join(root, 'agent', 'task-logs');
    mkdirSync(logDir);
    const taskIds = Array.from({ length: 80 }, (_, i) => `log-${i}`);
    for (const id of taskIds) linkSync(file, path.join(logDir, `${id}.log`));
    sessionFile(sessionRoot, 'sibling', [
      {
        id: 'start',
        parentId: null,
        message: {
          role: 'toolResult',
          toolName: 'bash',
          toolCallId: 'start',
          content: [],
          details: { taskIds },
        },
      },
    ]);
    const fixture = path.join(root, 'registry.json');
    writeFileSync(
      fixture,
      JSON.stringify({
        conversations,
        sessionRoot,
        projectId: PROJECT,
        projectKey: KEY,
        conversationId: CURRENT,
      })
    );
    // 用子进程参数覆盖 CI 的 NODE_OPTIONS 堆上限。Vite 仅负责加载 TS，不监听端口。
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--max-old-space-size=128',
        '--input-type=module',
        '--eval',
        `
        import { readFileSync } from 'node:fs';
        import path from 'node:path';
        import { createServer } from 'vite';
        const { conversations, ...options } = JSON.parse(readFileSync(process.argv[1], 'utf8'));
        const server = await createServer({
          configFile: false, envFile: false, cacheDir: path.dirname(process.argv[1]), logLevel: 'silent',
          server: { middlewareMode: true, watch: null, hmr: false },
          resolve: { alias: { '@shared': path.resolve('src/shared') } },
          optimizeDeps: { noDiscovery: true },
        });
        try {
          const { MemoryQueryBridge } = await server.ssrLoadModule('/src/main/services/memory/queryBridge.ts');
          const registry = {
            project: () => ({ state: 'active' }),
            conversation: id => conversations.find(c => c.conversationId === id),
            projection: () => ({ conversations }),
          };
          const bridge = () => new MemoryQueryBridge({ ...options, registry });
          const scope = 'project_sessions';
          const pages = await Promise.all([
            bridge().query('search_context', { scope, terms: ['needle'], limit: 2 }),
            bridge().query('context_outline', { scope, limit: 3 }),
            bridge().query('search_context', { scope: 'tasks', terms: ['needle'], limit: 2 }),
            bridge().query('context_outline', { scope: 'tasks', limit: 3 }),
          ]);
          console.log(JSON.stringify(pages));
        } finally {
          await server.close();
        }
      `,
        fixture,
      ],
      { timeout: 25_000, windowsHide: true }
    );
    const pages = JSON.parse(stdout);
    expect(pages).toMatchObject([
      { total: 80, items: { length: 2 }, next_cursor: expect.any(String) },
      { total: 85, items: { length: 3 }, next_cursor: expect.any(String) },
      { total: 80, items: { length: 2 }, next_cursor: expect.any(String) },
      { total: 81, items: { length: 3 }, next_cursor: expect.any(String) },
    ]);
  }, 30_000);

  it('同项目不同请求只共用正在读的文件，下一次查询可见改写后的历史', async () => {
    const { conversations, memory, sessionRoot, currentFile, siblingFile } = setup();
    const authority = registry(conversations);
    const request = (terms: string[]) =>
      new MemoryQueryBridge({
        registry: authority,
        memory,
        sessionRoot,
        projectKey: KEY,
        projectId: PROJECT,
        conversationId: 'dream-test',
        readOnlyProjectSession: true,
      }).query('search_context', { scope: 'project_sessions', terms });
    const open = vi.spyOn(fsPromises, 'open');
    try {
      const results = await Promise.all([request(['alpha']), request(['sibling'])]);
      expect(results).toMatchObject([{ total: 3 }, { total: 1 }]);
      expect(open.mock.calls.map(([file]) => path.basename(String(file)))).toEqual([
        path.basename(currentFile),
        path.basename(siblingFile),
      ]);
      sessionFile(sessionRoot, 'sibling', [
        { id: 'updated', parentId: null, message: { role: 'user', content: 'updated' } },
      ]);
      await expect(request(['updated'])).resolves.toMatchObject({ total: 1 });
    } finally {
      open.mockRestore();
    }
  });

  it('一次正则搜索跨会话复用运行环境，并发搜索的正则和大小写选项相互隔离', async () => {
    const { bridge } = setup();
    const contexts = vi.spyOn(vm, 'createContext');
    try {
      const scope = 'project_sessions';
      const [all, exact] = await Promise.all([
        bridge.query('search_context', { scope, regex: 'ALP[A-Z]A' }),
        bridge.query('search_context', { scope, regex: 'sibling|ANSWER', case_sensitive: true }),
      ]);
      expect(all).toMatchObject({ total: 3 });
      expect(exact).toMatchObject({
        total: 1,
        items: [{ identity: { ref: `s${SIBLING}/m00001` } }],
      });
      expect(contexts).toHaveBeenCalledTimes(2);
      await expect(
        bridge.query('search_context', { scope: 'tasks', terms: ['delivery'] })
      ).resolves.toMatchObject({ total: 1 });
      expect(contexts).toHaveBeenCalledTimes(2);
    } finally {
      contexts.mockRestore();
    }
  });

  it('跨会话翻页保留总数和原顺序，跳过坏文件，后方会话变化使旧游标过期', async () => {
    const { bridge, sessionRoot, conversations } = setup();
    const invalid = path.join(sessionRoot, 'broken.jsonl');
    writeFileSync(invalid, '{');
    conversations.push(conversation('39', PROJECT, invalid));
    const args = { scope: 'project_sessions', terms: ['alpha'], sort: 'oldest', limit: 2 };
    const first = (await bridge.query('search_context', args)) as { next_cursor: string };
    expect(first).toMatchObject({
      total: 3,
      items: [
        { identity: { ref: `s${CURRENT}/m00001` } },
        { identity: { ref: `s${CURRENT}/m00002` } },
      ],
      next_cursor: expect.any(String),
    });
    const next = { ...args, cursor: first.next_cursor };
    await expect(bridge.query('search_context', next)).resolves.toMatchObject({
      total: 3,
      next_cursor: null,
      items: [{ identity: { ref: `s${SIBLING}/m00001` } }],
    });
    await expect(
      bridge.query('search_context', { ...next, terms: ['note'] })
    ).rejects.toMatchObject({ code: 'InvalidArguments' });
    sessionFile(sessionRoot, 'sibling', [
      { id: 'changed', parentId: null, message: { role: 'user', content: 'alpha' } },
    ]);
    await expect(bridge.query('search_context', next)).rejects.toMatchObject({
      code: 'InvalidArguments',
    });
  });

  it('rejects unsupported memory search filters with an explicit minimal example', async () => {
    const { bridge } = setup();
    for (const filters of [
      { range: { start_ref: 'm00001', end_ref: 'm00002' } },
      { block_ids: ['b00001'] },
      { tool_names: ['read'] },
      { call_ids: ['call-1'] },
      { time_from: 0 },
      { time_to: 0 },
    ]) {
      await expect(
        bridge.query('search_context', { scope: 'memory', terms: ['alpha'], filters })
      ).rejects.toMatchObject({
        code: 'InvalidArguments',
        message: expect.stringContaining('{"scope":"memory","terms":["example"]}'),
      });
    }
    await expect(
      bridge.query('search_context', {
        scope: 'memory',
        terms: ['alpha'],
        filters: { origins: ['global'], record_types: ['note'], visibility: ['visible'] },
      })
    ).resolves.toMatchObject({ total: 1, items: [{ identity: { ref: 'global:n0001' } }] });
    await expect(
      bridge.query('search_context', {
        scope: 'memory',
        project_id: OTHER_PROJECT,
        terms: ['alpha'],
        filters: { time_from: 0 },
      })
    ).rejects.toMatchObject({ code: 'ScopeDenied' });
  });

  it('reads registered same-project sessions read-only and isolates other projects', async () => {
    const { bridge, currentFile, siblingFile, sessionRoot } = setup();
    const beforeCurrent = readFileSync(currentFile, 'utf8');
    const beforeSibling = readFileSync(siblingFile, 'utf8');

    const search = (await bridge.query('search_context', {
      scope: 'project_sessions',
      terms: ['alpha'],
    })) as { items: Array<{ identity: { ref: string } }> };
    expect(search.items.map((item) => item.identity.ref)).toEqual(
      expect.arrayContaining([`s${CURRENT}/m00001`, `s${SIBLING}/m00001`])
    );

    const read = (await bridge.query('read_context', {
      scope: 'project_sessions',
      target: { kind: 'object', ref: `s${CURRENT}/m00001` },
    })) as { parts: Array<{ ref: string; text: string }> };
    expect(read.parts[0].text).toContain('please remember alpha exactly');
    expect(JSON.stringify(read)).not.toContain('sk-secret-value');

    await expect(
      bridge.query('read_context', {
        scope: 'project_sessions',
        target: { kind: 'object', ref: `s${FOREIGN}/m00001` },
      })
    ).rejects.toMatchObject({ code: 'ScopeDenied' });
    await expect(
      bridge.query('read_context', {
        scope: 'project_sessions',
        target: { kind: 'object', ref: 's../outside/m00001' },
      })
    ).rejects.toMatchObject({ code: 'InvalidArguments' });

    await expect(bridge.resolveSource(`s${CURRENT}/m00001`)).resolves.toEqual({
      isRealUserInput: true,
      text: 'please remember alpha exactly',
    });
    await expect(bridge.resolveSource(`s${CURRENT}/m00002`)).resolves.toMatchObject({
      isRealUserInput: false,
    });
    await expect(bridge.resolveSource(`s${FOREIGN}/m00001`)).resolves.toBeUndefined();

    expect(readFileSync(currentFile, 'utf8')).toBe(beforeCurrent);
    expect(readFileSync(siblingFile, 'utf8')).toBe(beforeSibling);
    expect(() => readFileSync(path.join(sessionRoot, '..', 'outside'), 'utf8')).toThrow();
  });

  it('任务搜索一轮读完会话和授权，交付优先于同名日志，尾页日志改写会使游标失效', async () => {
    const { bridge, root } = setup();
    const logDir = path.join(root, 'agent', 'task-logs');
    mkdirSync(logDir);
    writeFileSync(path.join(logDir, 'task-log-1.log'), 'delivery from log');
    writeFileSync(path.join(logDir, 'task-1.log'), 'shadow delivery');
    const args = { scope: 'tasks', terms: ['delivery'], limit: 1 };
    const open = vi.spyOn(fsPromises, 'open');
    let first: { next_cursor: string };
    try {
      first = (await bridge.query('search_context', args)) as typeof first;
      expect(first).toMatchObject({ total: 2, items: [{ identity: { ref: 'ttask-1/delivery' } }] });
      expect(JSON.stringify(first)).not.toContain('shadow');
      expect(open.mock.calls.map(([file]) => path.basename(String(file)))).toEqual([
        'current.jsonl',
        'sibling.jsonl',
        'task-log-1.log',
      ]);
    } finally {
      open.mockRestore();
    }
    const next = { ...args, cursor: first.next_cursor };
    await expect(bridge.query('search_context', next)).resolves.toMatchObject({
      items: [{ identity: { ref: 'ttask-log-1/delivery' } }],
      next_cursor: null,
    });
    writeFileSync(path.join(logDir, 'task-log-1.log'), 'delivery changed');
    await expect(bridge.query('search_context', next)).rejects.toMatchObject({
      code: 'InvalidArguments',
    });
  });

  it('坏日志不遮住其他任务，直接读取仍然拒绝无效 UTF-8', async () => {
    const { bridge, root } = setup();
    const logs = path.join(root, 'agent', 'task-logs');
    mkdirSync(logs);
    writeFileSync(path.join(logs, 'task-log-1.log'), Buffer.from([0xff, 0xfe]));
    for (const tool of ['context_outline', 'search_context']) {
      const args = tool === 'search_context' ? { terms: ['delivery'] } : {};
      await expect(bridge.query(tool, { scope: 'tasks', ...args })).resolves.toMatchObject({
        total: 1,
      });
    }
    await expect(bridge.query('read_delivery', { task_id: 'task-log-1' })).rejects.toMatchObject({
      code: 'InvalidFile',
    });
  });

  it('reads task delivery from registered sessions and task logs', async () => {
    const { bridge, root, currentFile, siblingFile } = setup();
    const before = readFileSync(currentFile, 'utf8');
    const delivery = (await bridge.query('read_delivery', {
      scope: 'tasks',
      task_id: 'task-1',
    })) as { text: string; field: string; ref: string };
    expect(delivery).toMatchObject({
      field: 'summary',
      text: 'saved summary',
      ref: 'ttask-1/delivery',
    });
    const final = (await bridge.query('read_delivery', {
      task_id: 'task-1',
      field: 'final_message',
    })) as { text: string };
    expect(final.text).toBe('final delivery');
    expect(JSON.stringify(delivery)).not.toContain('sk-secret-value');
    await expect(
      bridge.query('read_delivery', { task_id: 'task-1', project_id: OTHER_PROJECT })
    ).rejects.toMatchObject({ code: 'ScopeDenied' });
    await expect(bridge.resolveSource('ttask-1/delivery')).resolves.toMatchObject({
      isRealUserInput: false,
    });

    const logDir = path.join(root, 'agent', 'pi-agent', 'task-logs');
    mkdirSync(logDir, { recursive: true });
    writeFileSync(path.join(logDir, 'task-log-1.log'), 'background log output alpha', 'utf8');
    writeFileSync(path.join(logDir, 'task-start-log.log'), 'task start proof content', 'utf8');
    writeFileSync(path.join(logDir, 'foreign-log-1.log'), 'foreign marker content', 'utf8');
    writeFileSync(path.join(logDir, 'orphan.log'), 'orphan marker content', 'utf8');
    const sibling = readFileSync(siblingFile, 'utf8').trimEnd();
    writeFileSync(
      siblingFile,
      `${sibling}\n${line({
        type: 'custom',
        id: 's2',
        parentId: 's1',
        timestamp: '2026-01-01T00:00:00.000Z',
        customType: 'task-start',
        data: { taskId: 'task-start-log' },
      })}\n`,
      'utf8'
    );
    await expect(bridge.query('read_delivery', { task_id: 'task-log-1' })).resolves.toMatchObject({
      text: 'background log output alpha',
    });
    await expect(
      bridge.query('read_delivery', { task_id: 'task-start-log' })
    ).resolves.toMatchObject({
      text: 'task start proof content',
    });
    const taskSearch = (await bridge.query('search_context', {
      scope: 'tasks',
      terms: ['background'],
    })) as { items: Array<{ identity: { ref: string } }> };
    expect(taskSearch.items.map((item) => item.identity.ref)).toContain('ttask-log-1/delivery');
    await expect(bridge.resolveSource('ttask-log-1/delivery')).resolves.toMatchObject({
      isRealUserInput: false,
    });
    const taskEvent = (await bridge.query('read_context', {
      scope: 'tasks',
      target: { kind: 'object', ref: 'ttask-log-1/events#1' },
    })) as { parts: Array<{ text: string }> };
    expect(taskEvent.parts[0].text).toBe('background log output alpha');

    for (const foreignId of ['foreign-log-1', 'orphan']) {
      await expect(bridge.query('read_delivery', { task_id: foreignId })).rejects.toMatchObject({
        code: 'UnknownRef',
      });
      await expect(bridge.resolveSource(`t${foreignId}/delivery`)).resolves.toBeUndefined();
    }
    const foreignSearch = (await bridge.query('search_context', {
      scope: 'tasks',
      terms: ['foreign'],
    })) as { items: unknown[] };
    expect(foreignSearch.items).toEqual([]);
    const orphanSearch = (await bridge.query('search_context', {
      scope: 'tasks',
      terms: ['orphan'],
    })) as { items: unknown[] };
    expect(orphanSearch.items).toEqual([]);

    await expect(bridge.query('read_delivery', { task_id: '../task-log-1' })).rejects.toMatchObject(
      { code: 'InvalidArguments' }
    );
    expect(readFileSync(currentFile, 'utf8')).toBe(before);
  });

  it.each(['project_sessions', 'tasks'])('取消 %s 扫描后不再打开下一份文件', async (scope) => {
    const { conversations, memory, sessionRoot } = setup();
    const controller = new AbortController();
    const bridge = new MemoryQueryBridge({
      registry: registry(conversations),
      memory,
      sessionRoot,
      projectKey: KEY,
      projectId: PROJECT,
      conversationId: CURRENT,
      signal: controller.signal,
    });
    const original = fsPromises.open;
    const open = vi.spyOn(fsPromises, 'open').mockImplementationOnce((...args) => {
      controller.abort();
      return original(...args);
    });
    try {
      await expect(bridge.query('context_outline', { scope })).rejects.toMatchObject({
        code: 'Unavailable',
      });
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      open.mockRestore();
    }
  });

  it('取消共享读取的一方，另一方仍能读完会话和任务日志', async () => {
    const { conversations, memory, sessionRoot, root } = setup();
    const logs = path.join(root, 'agent', 'task-logs');
    mkdirSync(logs);
    writeFileSync(path.join(logs, 'task-log-1.log'), 'test');
    const controller = new AbortController();
    const options = {
      registry: registry(conversations),
      memory,
      sessionRoot,
      projectKey: KEY,
      projectId: PROJECT,
      conversationId: CURRENT,
    };
    const first = new MemoryQueryBridge({ ...options, signal: controller.signal });
    const second = new MemoryQueryBridge(options);
    const original = fsPromises.open;
    const open = vi.spyOn(fsPromises, 'open').mockImplementationOnce((...args) => {
      controller.abort();
      return original(...args);
    });
    try {
      const args = { scope: 'tasks' };
      const answers = await Promise.allSettled([
        first.query('context_outline', args),
        second.query('context_outline', args),
      ]);
      expect(answers).toMatchObject([
        { status: 'rejected', reason: { code: 'Unavailable' } },
        { status: 'fulfilled', value: { total: 2 } },
      ]);
      expect(open).toHaveBeenCalledTimes(3);
    } finally {
      open.mockRestore();
    }
  });

  it('does not leak unknown exception messages or paths', async () => {
    const { bridge, memory } = setup();
    memory.list.mockRejectedValueOnce(new Error('/secret/path/leak'));
    let error: unknown;
    try {
      await bridge.query('search_context', { scope: 'memory', terms: ['alpha'] });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: 'Unavailable' });
    expect(String((error as Error).message)).not.toContain('/secret');
    expect(String((error as Error).message)).not.toContain('leak');
  });
});
