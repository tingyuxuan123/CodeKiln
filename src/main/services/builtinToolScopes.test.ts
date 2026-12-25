import { describe, expect, it } from 'vitest';
import { BuiltinToolScopes, sessionDisabledTools } from './builtinToolScopes';

const identity = (sessionId: string, generation = 'g1') => ({ sessionId, generation });

describe('builtin tool scopes', () => {
  it('uses project override, fixed restrictions, platform and default-off tools', () => {
    const state = {
      disabledBuiltinTools: ['web'],
      projects: [{ id: 'p', disabledBuiltinTools: ['todo', 'todo'] }],
    };
    expect(sessionDisabledTools(state, 'p', ['plan', 'plan'], true)).toEqual(['plan', 'todo']);
    expect(sessionDisabledTools(state, undefined, [], false)).toEqual(['computer', 'web']);
    expect(sessionDisabledTools(undefined, undefined, [], true)).toEqual([
      'code_search',
      'computer',
    ]);
  });

  it('旧全局与项目禁用列表里的 isolated_sandbox 在读取时归一移除', () => {
    expect(
      sessionDisabledTools({ disabledBuiltinTools: ['isolated_sandbox'] }, undefined, [], true)
    ).toEqual([]);
    expect(
      sessionDisabledTools(
        {
          disabledBuiltinTools: [],
          projects: [{ id: 'p', disabledBuiltinTools: ['isolated_sandbox', 'web'] }],
        },
        'p',
        [],
        true
      )
    ).toEqual(['web']);
  });

  it('dedupes semantic sets per session, pins spawn-only settings, and forgets/reset scopes', () => {
    const scopes = new BuiltinToolScopes();
    scopes.remember(identity('a'), 'p', [], ['todo', 'workspace_write']);
    scopes.remember(identity('b'), undefined, ['plan'], ['plan', 'todo']);
    const next = {
      disabledBuiltinTools: [],
      projects: [{ id: 'p', disabledBuiltinTools: ['todo'] }],
    };
    expect(scopes.changes(next, true)).toEqual([
      { identity: identity('b'), disabledTools: ['plan'] },
    ]);
    expect(scopes.changes(next, true)).toEqual([]);
    scopes.forget('b');
    expect(scopes.changes({ disabledBuiltinTools: ['web', 'web'] }, true)).toEqual([
      { identity: identity('a'), disabledTools: ['web', 'workspace_write'] },
    ]);
    expect(scopes.changes({ disabledBuiltinTools: ['web', 'workspace_write'] }, true)).toEqual([]);
    scopes.clear();
    expect(scopes.changes({ disabledBuiltinTools: [] }, true)).toEqual([]);
  });

  it('replaces old generations and snapshots inputs', () => {
    const scopes = new BuiltinToolScopes();
    const parent = identity('a');
    const fixed = ['plan'];
    scopes.remember(parent, undefined, fixed, ['plan', 'todo']);
    scopes.remember(identity('a', 'g2'), undefined, fixed, ['plan', 'todo']);
    parent.generation = 'dirty';
    fixed.length = 0;
    expect(scopes.changes({ disabledBuiltinTools: [] }, true)).toEqual([
      { identity: identity('a', 'g2'), disabledTools: ['plan'] },
    ]);
  });

  it('warm same-generation spawn cannot replace spawn-fixed restrictions', () => {
    const scopes = new BuiltinToolScopes();
    scopes.remember(identity('a'), undefined, ['plan'], ['workspace_write', 'todo', 'plan']);
    scopes.remember(identity('a'), undefined, [], []);
    expect(scopes.changes({ disabledBuiltinTools: [] }, true)).toEqual([
      { identity: identity('a'), disabledTools: ['plan', 'workspace_write'] },
    ]);
  });
});
