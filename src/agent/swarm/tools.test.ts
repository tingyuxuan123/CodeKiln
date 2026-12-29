import type { JsonSchema } from '@shared/capabilities/types';
import { parseSwarmToolRequest } from '@shared/swarm';
import type { AgentTypeSpawnConfig, SubagentModelOption } from '@shared/types/agent';
import { describe, expect, it, vi } from 'vitest';
import { matchesJsonSchema } from '../../tooling/jsonSchemaMatch';
import { createSwarmTools } from './tools';

describe('swarm_spawn model selection', () => {
  const config = {
    api: 'openai-completions' as const,
    apiKey: 'private-key',
    baseUrl: 'https://private.example',
    settingsProviderId: 'internal-id',
    modelId: 'internal-model',
  };
  const subagentModels: SubagentModelOption[] = [
    { name: 'A/build', config, strengths: ['implementation', 'fast'], description: 'Small fixes' },
    { name: 'B/check (high)#2', config },
  ];
  const agentTypes: AgentTypeSpawnConfig[] = [
    {
      name: 'auditor',
      tools: 'readonly',
      description: 'Audit patches',
      systemPrompt: 'private-prompt',
      model: config,
    },
  ];
  const spawn = (models?: SubagentModelOption[], types?: AgentTypeSpawnConfig[]) => {
    const invoke = vi.fn(async () => ({ ok: true as const, text: 'ok' }));
    const tool = createSwarmTools({
      role: 'coordinator',
      isSwarmActive: () => false,
      invoke,
      subagentModels: models,
      agentTypes: types,
    }).find((t) => t.name === 'swarm_spawn')!;
    const schema: JsonSchema = tool.parameters;
    return { tool, invoke, fields: schema.properties!.workers.items!.properties! };
  };

  it('lists every exact name before the selection guide without exposing private configuration', () => {
    const { tool, fields } = spawn(subagentModels, agentTypes);
    for (const text of [tool.description, fields.model.description!]) {
      expect(text).toContain('A/build');
      expect(text).toContain('B/check (high)#2');
      expect(text).toContain('A/build: [implementation, fast] Small fixes');
      expect(text.indexOf('B/check (high)#2')).toBeLessThan(text.indexOf('[implementation, fast]'));
    }
    expect(fields.agent_type.description).toContain('auditor');
    expect(fields.agent_type.description).toContain('readonly');
    expect(fields.agent_type.description).toContain('Audit patches');
    expect(JSON.stringify(tool)).not.toMatch(
      /private-|private\.example|internal-|apiKey|systemPrompt/
    );
  });

  it('keeps defaults and priority visible without emitting empty sections', () => {
    const { tool, fields } = spawn();
    expect(tool.description).toMatch(/workers\[\]\.model.*fixed.*role default.*coordinator model/);
    expect(fields.agent_type.description).toContain(
      'general -> worker, readonly -> scout, verifier -> reviewer'
    );
    expect(fields.model.description).toContain('providerId/modelId');
    expect(JSON.stringify(tool)).not.toMatch(
      /Available models:|Selection guide:|Available agent types:|undefined/
    );
    const onlyName = spawn([subagentModels[1]]);
    expect(onlyName.tool.description).toContain('B/check (high)#2');
    expect(onlyName.fields.model.description).not.toContain('Selection guide:');
  });

  it('keeps omission, exact pool keys and free-form provider/model IDs distinct through the RPC', async () => {
    const { tool, invoke, fields } = spawn(subagentModels, agentTypes);
    expect(fields.model.type).toBe('string');
    expect(fields.model.enum).toBeUndefined();
    const workers = [
      { name: 'dev', kind: 'general', brief: 'Code' },
      {
        name: 'audit',
        kind: 'verifier',
        brief: 'Review',
        model: 'B/check (high)#2',
        agent_type: 'auditor',
      },
      { name: 'research', kind: 'readonly', brief: 'Read', model: 'custom-provider/raw-id' },
    ];
    const prepared = tool.prepareArguments?.({ workers }) ?? { workers };
    expect(matchesJsonSchema(tool.parameters, prepared)).toBe(true);
    await tool.execute('c', prepared, undefined, undefined, {} as never);
    const { agent_type, ...audit } = workers[1];
    expect(invoke).toHaveBeenCalledWith(
      {
        op: 'spawn',
        toolCallId: 'c',
        workers: [workers[0], { ...audit, agentType: agent_type }, workers[2]],
      },
      undefined
    );
  });

  it.each(['', ' \t '])(
    'rejects an explicitly blank model %j before schema validation',
    (model) => {
      const { tool } = spawn();
      const args = { workers: [{ name: 'dev', kind: 'general', brief: 'Code', model }] };
      expect(() => tool.prepareArguments?.(args)).toThrow(/model/);
    }
  );
});

describe('Swarm board RPC', () => {
  it('passes explicit per-file resolutions through the land schema and parser', async () => {
    const invoke = vi.fn(async () => ({ ok: true as const, text: 'ok' }));
    const tool = createSwarmTools({ role: 'coordinator', isSwarmActive: () => true, invoke }).find(
      (t) => t.name === 'swarm_land'
    )!;
    const params = { worker: 'coder', accept_coordinator: ['images/a.png'] };
    expect(matchesJsonSchema(tool.parameters, params)).toBe(true);
    await tool.execute('1', params, undefined, undefined, {} as never);
    const request = { op: 'land', worker: 'coder', acceptCoordinator: params.accept_coordinator };
    expect(invoke).toHaveBeenCalledWith(request, undefined);
    expect(parseSwarmToolRequest(request)).toEqual(request);
    expect(parseSwarmToolRequest({ ...request, acceptCoordinator: [4] })).toBeNull();
  });
  it('sends structured verdicts only on board_post and fixes board_read operation', async () => {
    const invoke = vi.fn(async () => ({ ok: true as const, text: 'ok' }));
    const tools = createSwarmTools({ role: 'worker', isSwarmActive: () => true, invoke });
    const post = {
      to: ['coordinator'],
      intent: 'inform',
      text: 'ok',
      verdict: { worker: 'ui', result: 'passed' },
    };
    await tools
      .find((t) => t.name === 'board_post')!
      .execute('1', post, undefined, undefined, {} as never);
    expect(invoke).toHaveBeenCalledWith({ ...post, op: 'board_post' }, undefined);
    await tools
      .find((t) => t.name === 'board_read')!
      .execute('2', { op: 'spawn' }, undefined, undefined, {} as never);
    expect(invoke).toHaveBeenLastCalledWith({ op: 'board_read' }, undefined);
  });
});
