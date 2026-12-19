import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, it } from 'vitest';
import { createCodeKilnMcp } from './mcp';

it('chooses a published preset and returns the test summary on the original MCP call', async () => {
  const [external, internal] = InMemoryTransport.createLinkedPair();
  const target = {
    projectIds: 'all' as const,
    providerId: 'model-provider',
    modelId: 'model',
  };
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let snapshots = 0;
  const models = [
    { presetId: 'testing', name: 'V/model', description: '用于测试', thinkingLevel: 'high' },
  ];
  const server = createCodeKilnMcp(target, async (method, params) => {
    calls.push({ method, params });
    if (method === 'catalog.get') {
      return {
        projects: [
          { id: 'one-project', name: 'EnsoCode' },
          { id: 'other-project', name: 'OtherApp' },
        ],
        providers: [],
      };
    }
    if (String(method) === 'subagents.models') return { models };
    if (method === 'sessions.create')
      return {
        projectId: params.projectId,
        providerId: target.providerId,
        modelId: target.modelId,
        modelPresetId: params.modelPresetId,
        sessionId: 'mcp-session',
        accepted: true,
      };
    if (method === 'sessions.open') {
      const running = ++snapshots === 1;
      return {
        ok: true,
        source: 'live',
        snapshot: {
          identity: { sessionId: 'mcp-session' },
          status: running ? 'running' : 'idle',
          messages: running
            ? []
            : [
                {
                  role: 'assistant',
                  stopReason: 'stop',
                  content: [{ type: 'text', text: '测试完成。' }],
                },
              ],
        },
      };
    }
    return { accepted: true };
  });
  const client = new Client(
    { name: 'mcp-integration-test', version: '0.0.0' },
    { capabilities: { roots: {} } }
  );
  client.setRequestHandler(ListRootsRequestSchema, () => ({
    roots: [{ uri: pathToFileURL(resolve('githubproject', 'EnsoCode')).href }],
  }));
  try {
    await server.connect(internal);
    await client.connect(external);
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      'codekiln_list_projects',
      'codekiln_list_models',
      'codekiln_run_tests',
      'codekiln_task_status',
      'codekiln_cancel_task',
    ]);
    expect(tools.every(({ inputSchema }) => inputSchema.additionalProperties === false)).toBe(true);
    await expect(
      client.callTool({ name: 'codekiln_run_tests', arguments: { cwd: '/tmp' } })
    ).resolves.toMatchObject({ isError: true });
    expect(calls).toHaveLength(0);
    await expect(client.callTool({ name: 'codekiln_list_models' })).resolves.toMatchObject({
      structuredContent: { models },
    });
    const progress: string[] = [];
    await expect(
      client.callTool(
        { name: 'codekiln_run_tests', arguments: { modelPresetId: ' testing ' } },
        undefined,
        {
          onprogress: (update) => {
            progress.push(update.message ?? '');
          },
        }
      )
    ).resolves.toMatchObject({
      structuredContent: { taskId: 'mcp-session', status: 'finished', summary: '测试完成。' },
    });
    expect(progress.some((update) => update.includes('mcp-session'))).toBe(true);
    expect(calls.filter(({ method }) => method === 'sessions.prompt')).toHaveLength(1);
    expect(calls.find(({ method }) => method === 'sessions.create')?.params).toEqual({
      projectId: 'one-project',
      modelPresetId: 'testing',
    });
  } finally {
    await client.close();
    await server.close();
  }
});
