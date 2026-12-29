import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SWARM_SETTINGS,
  normalizeSwarmSettings,
  resolveSwarmRoleDefaultModel,
} from './protocol';

describe('Swarm role model settings', () => {
  const follow = { general: null, readonly: null, verifier: null };

  it('默认跟随协调者，非法配置回退，数量边界不变', () => {
    expect(DEFAULT_SWARM_SETTINGS.roleDefaultModels).toEqual(follow);
    expect(DEFAULT_SWARM_SETTINGS.roleDefaultThinking).toEqual(follow);
    for (const raw of [null, [], true, 'model']) {
      expect(normalizeSwarmSettings(raw)).toEqual(DEFAULT_SWARM_SETTINGS);
    }
    expect(
      normalizeSwarmSettings({ enabled: false, maxActiveWorkers: 99, maxWorkersPerSwarm: 0 })
    ).toEqual({
      enabled: false,
      maxActiveWorkers: 8,
      maxWorkersPerSwarm: 1,
      workerDefaultModel: null,
      roleDefaultModels: follow,
      roleDefaultThinking: follow,
    });
  });

  it('角色档位独立于模型，逐槽校验；缺省跟随，off 与跟随不能混淆', () => {
    for (const raw of [null, [], 'high', { general: 'on', readonly: 1, verifier: 'HIGH' }]) {
      expect(normalizeSwarmSettings({ roleDefaultThinking: raw }).roleDefaultThinking).toEqual(
        follow
      );
    }
    const settings = normalizeSwarmSettings({
      workerDefaultModel: 'p/legacy',
      roleDefaultThinking: { general: 'off', readonly: 'minimal', verifier: 'bad', extra: 'low' },
    });
    expect(settings.roleDefaultModels.general).toBe('p/legacy');
    expect(settings.roleDefaultThinking).toEqual({
      general: 'off',
      readonly: 'minimal',
      verifier: null,
    });
    expect(normalizeSwarmSettings(settings)).toEqual(settings);
  });

  it('只在没有新字段时迁移旧模型到三种角色，归一化后旧值不再回填', () => {
    const old = normalizeSwarmSettings({ workerDefaultModel: '  old/org/model ' });
    expect(old.workerDefaultModel).toBeNull();
    expect(old.roleDefaultModels).toEqual({
      general: 'old/org/model',
      readonly: 'old/org/model',
      verifier: 'old/org/model',
    });
    expect(normalizeSwarmSettings(old)).toEqual(old);
    const edited = normalizeSwarmSettings({
      ...old,
      workerDefaultModel: 'old/org/model',
      roleDefaultModels: { readonly: null, verifier: ' new/check ' },
    });
    expect(edited.roleDefaultModels).toEqual({ ...follow, verifier: 'new/check' });
    expect(edited.workerDefaultModel).toBeNull();
    expect(resolveSwarmRoleDefaultModel(edited, 'readonly')).toBeNull();
  });

  it('新字段非法、空白、残缺也不允许旧模型重新覆盖已选跟随', () => {
    for (const roleDefaultModels of [
      null,
      'stale',
      [],
      {},
      { general: [], readonly: '   ', verifier: 3 },
    ]) {
      expect(
        normalizeSwarmSettings({ workerDefaultModel: 'old/model', roleDefaultModels })
          .roleDefaultModels
      ).toEqual(follow);
    }
    for (const workerDefaultModel of [false, {}, ' ', null]) {
      expect(normalizeSwarmSettings({ workerDefaultModel }).roleDefaultModels).toEqual(follow);
    }
  });

  it('按角色分别解析，去首尾空白而保留模型标识中的斜杠', () => {
    const settings = normalizeSwarmSettings({
      roleDefaultModels: {
        general: ' p1/org/one  ',
        readonly: 'p2/two',
        verifier: 'p3/three',
        extra: 'skip',
      },
    });
    expect(resolveSwarmRoleDefaultModel(settings, 'general')).toBe('p1/org/one');
    expect(resolveSwarmRoleDefaultModel(settings, 'readonly')).toBe('p2/two');
    expect(resolveSwarmRoleDefaultModel(settings, 'verifier')).toBe('p3/three');
    expect(settings.roleDefaultModels).not.toHaveProperty('extra');
  });
});
