import type { ModelProvider, SubagentModelEntry } from '@shared/types';
import { describe, expect, it } from 'vitest';
import {
  inspectSubagentModels,
  pickSubagentModelPresets,
  pickSubagentModelRefs,
} from './subagentModels';

const provider = (overrides: Partial<ModelProvider>): ModelProvider => ({
  id: 'p1',
  name: 'OpenAI',
  api: 'openai-completions',
  apiKey: 'k',
  baseUrl: 'https://api.openai.com/v1',
  enabled: true,
  models: [{ id: 'gpt-cheap' }, { id: 'gpt-off', enabled: false }],
  ...overrides,
});

const entry = (overrides: Partial<SubagentModelEntry>): SubagentModelEntry => ({
  id: 'e1',
  providerId: 'p1',
  modelId: 'gpt-cheap',
  description: '便宜快,适合简单任务',
  ...overrides,
});

it('外部派发保留逐行预设原名，子代理按思考档位区分名称', () => {
  const entries = [
    entry({ id: 'scout', description: '调研', reasoning: 'on', thinkingLevel: 'high' }),
    entry({ id: 'designer', description: '界面', reasoning: 'on', thinkingLevel: 'low' }),
    entry({ id: 'disabled', enabled: false }),
    entry({ id: 'missing', modelId: 'missing' }),
  ];
  const providers = [provider({})];
  expect(pickSubagentModelPresets(entries, providers)).toEqual([
    {
      presetId: 'scout',
      name: 'OpenAI/gpt-cheap',
      providerId: 'p1',
      modelId: 'gpt-cheap',
      description: '调研',
      reasoning: 'on',
      thinkingLevel: 'high',
    },
    {
      presetId: 'designer',
      name: 'OpenAI/gpt-cheap',
      providerId: 'p1',
      modelId: 'gpt-cheap',
      description: '界面',
      reasoning: 'on',
      thinkingLevel: 'low',
    },
  ]);
  expect(pickSubagentModelRefs(entries, providers).map((ref) => ref.name)).toEqual([
    'OpenAI/gpt-cheap (high)',
    'OpenAI/gpt-cheap (low)',
  ]);
  const same = [entries[0], { ...entries[0], id: 'second' }];
  expect(pickSubagentModelPresets(same, providers).map((ref) => ref.presetId)).toEqual([
    'scout',
    'second',
  ]);
  expect(pickSubagentModelRefs(same, providers)[0].name).toBe('OpenAI/gpt-cheap');
});

describe('inspectSubagentModels', () => {
  it('与 Main 一样先分配稳定名称再校验订阅，避免同名服务因登录状态变化而串号', () => {
    const providers = [provider({ id: 'sub', apiKey: '', oauthAccountKey: 'acct' }), provider({})];
    const entries = [
      entry({ id: 'sub', providerId: 'sub' }),
      entry({ id: 'sub2', providerId: 'sub' }),
      entry({}),
    ];
    const mainRefs = pickSubagentModelRefs(entries, providers);
    const { refs, byEntryId, summary } = inspectSubagentModels(entries, providers, {
      oauthCredentials: { status: 'ready', authenticatedAccountKeys: new Set() },
    });
    expect(refs).toEqual(mainRefs.filter((ref) => ref.providerId === 'p1'));
    expect(byEntryId.sub2).toEqual({ kind: 'unavailable', reason: 'oauth-account-missing' });
    expect(summary).toMatchObject({ active: 1, distinctModels: 1, unavailable: 2, duplicate: 0 });
  });

  it('推理关闭忽略深度，跟随父开关时保留独立深度，脏值不生成新预设', () => {
    const entries = [
      entry({ id: 'default' }),
      entry({ id: 'auto', thinkingLevel: 'high' }),
      entry({ id: 'on', reasoning: 'on' }),
      entry({ id: 'review', reasoning: 'on', thinkingLevel: 'xhigh' }),
      entry({ id: 'off', reasoning: 'off', thinkingLevel: 'high' }),
      entry({ id: 'off2', reasoning: 'off', thinkingLevel: 'low' }),
      entry({ id: 'review2', reasoning: 'on', thinkingLevel: 'xhigh', strengths: ['fast'] }),
      entry({ id: 'bad', reasoning: 'maybe' as never, thinkingLevel: 'ultra' as never }),
    ];
    const refs = pickSubagentModelRefs(entries, [provider({})]);
    expect(refs.map((ref) => ref.name)).toEqual([
      'OpenAI/gpt-cheap',
      'OpenAI/gpt-cheap (follow-high)',
      'OpenAI/gpt-cheap (on)',
      'OpenAI/gpt-cheap (xhigh)',
      'OpenAI/gpt-cheap (off)',
    ]);
    const result = inspectSubagentModels(entries, [provider({})]);
    expect(result.refs).toEqual(refs);
    expect(result.byEntryId).toMatchObject({
      off2: { kind: 'duplicate', duplicateOfEntryId: 'off' },
      review2: { kind: 'duplicate', duplicateOfEntryId: 'review' },
      bad: { kind: 'duplicate', duplicateOfEntryId: 'default' },
      review: { kind: 'active', ref: refs[3], missingGuidance: false },
    });
  });

  it('模型原名本身包含序号或档位时，生成的别名也不能占用它', () => {
    const models = [{ id: 'm' }, { id: 'm#2' }, { id: 'm (on)' }];
    const providers = ['a', 'b', 'c'].map((id) => provider({ id, name: 'X', models }));
    const refs = pickSubagentModelRefs(
      [
        entry({ id: 'one', providerId: 'a', modelId: 'm' }),
        entry({ id: 'two', providerId: 'b', modelId: 'm' }),
        entry({ id: 'on', providerId: 'c', modelId: 'm', reasoning: 'on' }),
        entry({ id: 'off', providerId: 'c', modelId: 'm', reasoning: 'off' }),
        entry({ id: 'literal', providerId: 'a', modelId: 'm#2' }),
        entry({ id: 'suffix', providerId: 'a', modelId: 'm (on)' }),
      ],
      providers
    );
    expect(new Set(refs.map((ref) => ref.name)).size).toBe(6);
    expect(refs.slice(-2).map((ref) => ref.name)).toEqual(['X/m#2', 'X/m (on)']);
  });

  it('按凭证快照区分停用、不可用、重复和缺少说明，只有生效预设占用去重键', () => {
    const providers = [
      provider({}),
      provider({ id: 'off', enabled: false }),
      provider({ id: 'key', apiKey: '' }),
      provider({ id: 'oauth', apiKey: '', oauthAccountKey: 'acct' }),
    ];
    const entries = [
      entry({ id: 'disabled', enabled: false }),
      entry({ id: 'first', description: '  ' }),
      entry({ id: 'second', description: '', reasoning: 'on', strengths: ['research'] }),
      entry({ id: 'duplicate' }),
      entry({ id: 'off', providerId: 'off' }),
      entry({ id: 'key', providerId: 'key' }),
      entry({ id: 'key2', providerId: 'key' }),
      entry({ id: 'oauth', providerId: 'oauth' }),
      entry({ id: 'gone', modelId: 'missing' }),
      entry({ id: 'model', modelId: 'gpt-off' }),
      entry({ id: 'lost', providerId: 'missing' }),
    ];
    expect(inspectSubagentModels).toBeTypeOf('function');
    const { byEntryId, summary } = inspectSubagentModels(entries, providers, {
      oauthCredentials: { status: 'ready', authenticatedAccountKeys: new Set() },
    });
    expect(summary).toEqual({
      total: 11,
      active: 2,
      distinctModels: 1,
      duplicate: 1,
      disabled: 1,
      unavailable: 7,
      missingGuidance: 1,
    });
    expect(byEntryId).toMatchObject({
      disabled: { kind: 'disabled' },
      first: { kind: 'active', missingGuidance: true },
      second: { kind: 'active', missingGuidance: false },
      duplicate: { kind: 'duplicate', duplicateOfEntryId: 'first' },
      off: { reason: 'provider-disabled' },
      key: { reason: 'api-key-missing' },
      key2: { reason: 'api-key-missing' },
      oauth: { reason: 'oauth-account-missing' },
      gone: { reason: 'model-missing' },
      model: { reason: 'model-disabled' },
      lost: { reason: 'provider-missing' },
    });
    for (const status of ['unloaded', 'loading', 'error'] as const) {
      const result = inspectSubagentModels(entries, providers, {
        oauthCredentials: { status, error: 'offline' },
      });
      expect(result.byEntryId.oauth).toEqual({
        kind: 'unavailable',
        reason: status === 'error' ? 'oauth-credentials-error' : 'oauth-credentials-loading',
      });
    }
  });
});

describe('pickSubagentModelRefs', () => {
  it('只透传白名单内去重后的任务专长，不能将脏配置拼入模型指令', () => {
    expect(
      pickSubagentModelRefs(
        [entry({ strengths: ['review', 'review', 'design', 'bogus'] as never })],
        [provider({})]
      )[0].strengths
    ).toEqual(['review', 'design']);
    expect(
      pickSubagentModelRefs([entry({ strengths: 'review' as never })], [provider({})])[0]
    ).not.toHaveProperty('strengths');
  });
  it('关闭单个条目仅移除对应候选，缺省与显式启用的邻居保持可用', () => {
    const providers = [provider({ models: [{ id: 'off' }, { id: 'legacy' }, { id: 'on' }] })];
    const entries = [
      entry({ id: 'off', modelId: 'off', enabled: false }),
      entry({ id: 'legacy', modelId: 'legacy' }),
      entry({ id: 'on', modelId: 'on', enabled: true }),
    ];
    expect(pickSubagentModelRefs(entries, providers).map((ref) => ref.modelId)).toEqual([
      'legacy',
      'on',
    ]);
    expect(providers[0].enabled).toBe(true);
    expect(providers[0].models).toEqual([{ id: 'off' }, { id: 'legacy' }, { id: 'on' }]);
  });

  it('禁用条目不占用去重键，同一模型后续启用条目的配置仍透传', () => {
    const entries = [
      entry({ enabled: false, description: '禁用配置', reasoning: 'off' }),
      entry({ id: 'e2', enabled: true, description: '启用配置', reasoning: 'on' }),
    ];
    expect(pickSubagentModelRefs(entries, [provider({})])).toEqual([
      {
        name: 'OpenAI/gpt-cheap',
        providerId: 'p1',
        modelId: 'gpt-cheap',
        description: '启用配置',
        reasoning: 'on',
      },
    ]);
  });

  it('关闭不修改持久化配置，重新启用后恢复描述和推理覆盖', () => {
    const configured = entry({ enabled: false, reasoning: 'off', thinkingLevel: 'high' });
    const original = structuredClone(configured);
    expect(pickSubagentModelRefs([configured], [provider({})])).toEqual([]);
    expect(configured).toEqual(original);
    expect(pickSubagentModelRefs([{ ...configured, enabled: true }], [provider({})])[0]).toEqual({
      name: 'OpenAI/gpt-cheap',
      providerId: 'p1',
      modelId: 'gpt-cheap',
      description: original.description,
      reasoning: 'off',
      thinkingLevel: 'high',
    });
  });

  it('条目按 provider 凭证/启用与模型行启用过滤,描述透传', () => {
    const providers = [
      provider({}),
      provider({ id: 'p-nokey', name: 'NoKey', apiKey: '' }),
      provider({ id: 'p-disabled', name: 'Off', enabled: false }),
    ];
    const entries = [
      entry({}),
      entry({ id: 'e2', providerId: 'p-nokey' }),
      entry({ id: 'e3', providerId: 'p-disabled' }),
      entry({ id: 'e4', modelId: 'gpt-off' }),
      entry({ id: 'e5', modelId: 'ghost' }),
      entry({ id: 'e6', providerId: 'ghost' }),
    ];
    expect(pickSubagentModelRefs(entries, providers)).toEqual([
      {
        name: 'OpenAI/gpt-cheap',
        providerId: 'p1',
        modelId: 'gpt-cheap',
        description: '便宜快,适合简单任务',
      },
    ]);
  });

  it('订阅 provider(oauthAccountKey)视为有凭证;空描述不透传', () => {
    const providers = [
      provider({
        id: 'p1',
        name: 'Claude',
        apiKey: '',
        oauthAccountKey: 'anthropic',
        models: [{ id: 'sonnet' }],
      }),
    ];
    expect(
      pickSubagentModelRefs([entry({ modelId: 'sonnet', description: '' })], providers)
    ).toEqual([{ name: 'Claude/sonnet', providerId: 'p1', modelId: 'sonnet' }]);
  });

  it('name 冲突时追加序号保证唯一;同一模型重复条目去重', () => {
    const providers = [
      provider({ id: 'p1', name: 'X', models: [{ id: 'm' }] }),
      provider({ id: 'p2', name: 'X', models: [{ id: 'm' }] }),
    ];
    const entries = [
      entry({ id: 'e1', providerId: 'p1', modelId: 'm' }),
      entry({ id: 'e2', providerId: 'p2', modelId: 'm' }),
      entry({ id: 'e3', providerId: 'p1', modelId: 'm' }),
    ];
    expect(pickSubagentModelRefs(entries, providers).map((ref) => ref.name)).toEqual([
      'X/m',
      'X/m#2',
    ]);
  });

  it('条目级推理覆盖透传;非法值丢弃;缺省不透传', () => {
    const providers = [provider({})];
    expect(
      pickSubagentModelRefs([entry({ reasoning: 'on', thinkingLevel: 'high' })], providers)[0]
    ).toMatchObject({ reasoning: 'on', thinkingLevel: 'high' });
    expect(pickSubagentModelRefs([entry({ reasoning: 'off' })], providers)[0]).toMatchObject({
      reasoning: 'off',
    });
    const plain = pickSubagentModelRefs([entry({})], providers)[0];
    expect(plain).not.toHaveProperty('reasoning');
    expect(plain).not.toHaveProperty('thinkingLevel');
    const bad = pickSubagentModelRefs(
      [
        entry({
          reasoning: 'maybe' as unknown as SubagentModelEntry['reasoning'],
          thinkingLevel: 'ultra' as unknown as SubagentModelEntry['thinkingLevel'],
        }),
      ],
      providers
    )[0];
    expect(bad).not.toHaveProperty('reasoning');
    expect(bad).not.toHaveProperty('thinkingLevel');
  });

  it('脏输入不崩:models 非数组/条目缺字段直接跳过', () => {
    const dirty = provider({ models: undefined as unknown as ModelProvider['models'] });
    const badEntry = { id: 'x' } as unknown as SubagentModelEntry;
    expect(pickSubagentModelRefs([entry({}), badEntry], [dirty])).toEqual([]);
  });
});
