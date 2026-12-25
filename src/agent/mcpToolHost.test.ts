import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { McpServerSpawnConfig } from '@shared/types/agent';
import { describe, expect, it, vi } from 'vitest';
import { McpToolHost, renderMcpServersSection, TOOL_SEARCH_TOOL_NAME } from './mcpToolHost';

type Handler = (event: Record<string, unknown>) => unknown;

function fakePi(activeTools: string[] = ['read']) {
  const handlers = new Map<string, Handler[]>();
  const registered: ToolDefinition[] = [];
  const pi = {
    on: (event: string, handler: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    registerTool: (tool: ToolDefinition) => registered.push(tool),
    appendEntry: () => {},
    getAllTools: () => [],
    getPendingNamespaces: () => [],
    getActiveTools: () => activeTools,
    getSettings: () => ({}),
  } as unknown as ExtensionAPI;
  const emit = async (event: string, payload: Record<string, unknown>) => {
    let result: unknown;
    for (const handler of handlers.get(event) ?? []) result = (await handler(payload)) ?? result;
    return result as { block?: boolean; reason?: string } | undefined;
  };
  return { pi, registered, emit, handlers, activeTools };
}

const server = (name: string, toolNames?: string[]): McpServerSpawnConfig => ({
  name,
  transport: 'stdio',
  command: 'x',
  loadMode: 'deferred',
  ...(toolNames ? { toolNames } : {}),
});

const tool = (name: string): ToolDefinition =>
  ({
    name,
    label: name,
    description: name,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [], details: undefined }),
  }) as unknown as ToolDefinition;

function install(host: McpToolHost, activeTools?: string[]) {
  const fake = fakePi(activeTools);
  const factory = host.extension as { factory: (pi: ExtensionAPI) => void };
  factory.factory(fake.pi);
  return fake;
}

describe('renderMcpServersSection', () => {
  it('列出按需 server 与缓存工具名，无 server 时不出段', () => {
    expect(renderMcpServersSection([])).toBeUndefined();
    const section = renderMcpServersSection([server('my docs', ['search', 'get'])]);
    expect(section).toContain('- mcp__my_docs: search, get');
    expect(section).toContain(TOOL_SEARCH_TOOL_NAME);
    expect(section).not.toContain('codemode');
    expect(section).not.toContain('searchTools');
  });

  it('配置了 description 的 server 带一行摘要，超长截断', () => {
    const withDescription = {
      ...server('docs', ['search']),
      description: 'Internal docs\nsecond line',
    };
    expect(renderMcpServersSection([withDescription])).toContain(
      '- mcp__docs: Internal docs. Tools: search'
    );
    const long = { ...server('long'), description: 'x'.repeat(400) };
    const line = renderMcpServersSection([long])?.split('\n').at(-1) ?? '';
    expect(line.length).toBeLessThanOrEqual(270);
    expect(line.endsWith('…')).toBe(true);
  });
});

describe('McpToolHost', () => {
  it('无按需 server 时不注册 tool_search，也不注入 mcp_servers 段', async () => {
    const host = new McpToolHost({ deferredServers: [] });
    expect(host.activeToolNames()).toEqual([]);
    const { registered, emit } = install(host);
    expect(registered).toEqual([]);
    const sections: Record<string, string> = {};
    await emit('before_agent_start', { systemPromptOptions: { sections } });
    expect(sections).not.toHaveProperty('mcp_servers');
    expect(sections).not.toHaveProperty('codemode_forbidden_tools');
  });

  it('有按需 server 时注册并激活 tool_search，只注入 tool_search 提示', async () => {
    const host = new McpToolHost({ deferredServers: [server('a', ['x'])] });
    expect(host.activeToolNames()).toEqual([TOOL_SEARCH_TOOL_NAME]);
    const { registered, emit } = install(host, ['codemode', 'read', 'subagent', 'ask_user']);
    expect(registered.map((item) => item.name)).toEqual([TOOL_SEARCH_TOOL_NAME]);
    expect(registered[0]).toMatchObject({ name: TOOL_SEARCH_TOOL_NAME, defaultActive: true });
    const sections: Record<string, string> = {};
    await emit('before_agent_start', { messageType: 'user', systemPromptOptions: { sections } });
    expect(sections.mcp_servers).toContain('- mcp__a: x');
    expect(sections.mcp_servers).toContain(TOOL_SEARCH_TOOL_NAME);
    expect(sections.mcp_servers).not.toContain('codemode');
    expect(sections).not.toHaveProperty('codemode_forbidden_tools');
  });

  it('首次 tool_search 调用时连接按需 server 并注册为 deferred，失败重试，成功不重复', async () => {
    const host = new McpToolHost({
      deferredServers: [server('a'), server('b')],
    });
    let bReady = false;
    const load = vi.fn(async (s: McpServerSpawnConfig) =>
      s.name === 'a' ? [tool('mcp__a__x')] : bReady ? [tool('mcp__b__y')] : null
    );
    host.bindDeferredTools(load);
    const { emit, registered } = install(host);
    expect(load).not.toHaveBeenCalled();
    await emit('tool_call', { toolName: 'codemode', toolCallId: 'c', input: {} });
    expect(load).not.toHaveBeenCalled();
    const call = () =>
      emit('tool_call', {
        toolName: TOOL_SEARCH_TOOL_NAME,
        toolCallId: 'c',
        input: { query: 'x' },
      });
    await call();
    expect(registered.filter((item) => item.name.startsWith('mcp__'))).toEqual([
      expect.objectContaining({ name: 'mcp__a__x', exposure: 'deferred' }),
    ]);
    bReady = true;
    await call();
    await call();
    expect(
      registered.filter((item) => item.name.startsWith('mcp__')).map((item) => item.name)
    ).toEqual(['mcp__a__x', 'mcp__b__y']);
    expect(load.mock.calls.filter(([s]) => s.name === 'a')).toHaveLength(1);
  });

  it('并发 tool_search 共用同一次按需连接', async () => {
    const host = new McpToolHost({ deferredServers: [server('a')] });
    const pending = Promise.withResolvers<ToolDefinition[]>();
    const load = vi.fn(() => pending.promise);
    host.bindDeferredTools(load);
    const { emit, registered } = install(host);
    const first = emit('tool_call', {
      toolName: TOOL_SEARCH_TOOL_NAME,
      toolCallId: 'c1',
      input: { query: 'x' },
    });
    const second = emit('tool_call', {
      toolName: TOOL_SEARCH_TOOL_NAME,
      toolCallId: 'c2',
      input: { query: 'x' },
    });
    expect(load).toHaveBeenCalledTimes(1);
    pending.resolve([tool('mcp__a__x')]);
    await Promise.all([first, second]);
    expect(registered.filter((item) => item.name === 'mcp__a__x')).toHaveLength(1);
  });

  it('只为 tool_search 加载按需工具，无关/嵌套调用不触发连接', async () => {
    const host = new McpToolHost({ deferredServers: [server('a')] });
    const load = vi.fn(async () => [tool('mcp__a__x')]);
    host.bindDeferredTools(load);
    const { emit, registered } = install(host);
    expect(
      await emit('tool_call', {
        toolName: 'read',
        toolCallId: 'c',
        input: {},
      })
    ).toBeUndefined();
    expect(
      await emit('tool_call', {
        toolName: 'subagent',
        toolCallId: 'p/1',
        parentToolCallId: 'p',
        input: {},
      })
    ).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
    expect(registered.map((item) => item.name)).toEqual([TOOL_SEARCH_TOOL_NAME]);
  });

  it('授权后补入常驻 MCP 工具：跳过已有同名工具，同名不重复注册', () => {
    const host = new McpToolHost({ deferredServers: [] });
    const { pi, registered } = install(host);
    (pi as unknown as { getAllTools: () => Array<{ name: string }> }).getAllTools = () => [
      { name: 'mcp__notion__search' },
    ];
    const search = tool('mcp__notion__search');
    const read = tool('mcp__notion__read');
    expect(host.adoptDirectTools([search, read])).toEqual(['mcp__notion__read']);
    expect(registered).toEqual([expect.objectContaining({ name: read.name, defaultActive: true })]);
    expect(host.adoptDirectTools([read])).toEqual([]);
  });
});
