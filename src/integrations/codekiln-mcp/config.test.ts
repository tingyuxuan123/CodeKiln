import { describe, expect, it } from 'vitest';
import {
  catalogChoices,
  parseConnection,
  parseProjectSelection,
  resolveAuthorizedProject,
  rootCandidates,
} from './config';

const key = Buffer.alloc(32, 7).toString('base64url');
const config = {
  endpoint: { port: 8799, hostKey: key, deviceKey: key },
  target: { projectIds: ['project'] as string[] | 'all', providerId: 'provider', modelId: 'model' },
};

describe('CodeKiln MCP setup', () => {
  it('accepts paired loopback connection data with allowlist, all-projects, or legacy single project', () => {
    expect(parseConnection(config)).toEqual(config);
    expect(parseConnection({ ...config, target: { ...config.target, projectIds: 'all' } })).toEqual(
      { ...config, target: { ...config.target, projectIds: 'all' } }
    );
    expect(
      parseConnection({
        endpoint: config.endpoint,
        target: { projectId: 'project', providerId: 'provider', modelId: 'model' },
      })
    ).toEqual(config);
    expect(() =>
      parseConnection({ ...config, endpoint: { ...config.endpoint, address: 'example.org' } })
    ).toThrow();
    expect(() =>
      parseConnection({ ...config, target: { ...config.target, cwd: '/tmp' } })
    ).toThrow();
    expect(() =>
      parseConnection({ ...config, target: { ...config.target, projectIds: [] } })
    ).toThrow();
    expect(() =>
      parseConnection({ ...config, target: { ...config.target, projectIds: ['a', 'a'] } })
    ).toThrow();
    expect(() =>
      parseConnection({ ...config, endpoint: { ...config.endpoint, deviceKey: 'short' } })
    ).toThrow();
  });

  it('supports pairing with project authorization only; no fixed model is required', () => {
    const connection = { endpoint: config.endpoint, target: { projectIds: ['project'] } };
    expect(parseConnection(connection)).toEqual(connection);
    expect(() =>
      parseConnection({
        ...connection,
        target: { projectIds: ['project'], modelId: 'partial-legacy' },
      })
    ).toThrow();
  });

  it('offers active local projects and model identities, not paths or provider credentials', () => {
    expect(
      catalogChoices({
        projects: [
          { id: 'local', name: 'EnsoCode', alias: 'CodeKiln', path: '/ignored' },
          { id: 'remote', name: 'SSH', kind: 'ssh' },
          { id: 'archived', name: 'Archive', archived: true },
        ],
        providers: [
          { id: 'provider', name: 'Provider', apiKey: 'ignored', models: [{ id: 'model' }] },
        ],
      })
    ).toEqual({
      projects: [{ id: 'local', name: 'EnsoCode', alias: 'CodeKiln', label: 'CodeKiln' }],
      models: [{ providerId: 'provider', modelId: 'model', label: 'Provider / model' }],
    });
  });

  it('parses all or comma-separated project selections during pairing', () => {
    const projects = [
      { id: 'p1', name: 'xc-app', label: 'xc-app' },
      { id: 'p2', name: 'EnsoCode', label: 'EnsoCode' },
      { id: 'p3', name: 'ui', label: 'ui' },
    ];
    expect(parseProjectSelection('all', projects)).toBe('all');
    expect(parseProjectSelection('ALL', projects)).toBe('all');
    expect(parseProjectSelection('2', projects)).toEqual(['p2']);
    expect(parseProjectSelection('1, 3，1', projects)).toEqual(['p1', 'p3']);
    expect(() => parseProjectSelection('0', projects)).toThrow();
    expect(() => parseProjectSelection('4', projects)).toThrow();
    expect(() => parseProjectSelection('', projects)).toThrow();
  });

  it('extracts workspace folder names from MCP file roots and resolves projects fail-closed', () => {
    expect(
      rootCandidates([
        { uri: 'file:///Users/dev/githubproject/EnsoCode/' },
        { uri: 'https://example.com/ignored' },
        { uri: 'file:///Users/dev/githubproject/EnsoCode', name: 'EnsoCode' },
      ])
    ).toEqual(['EnsoCode']);

    const catalog = [
      { id: 'id-enso', name: 'EnsoCode', alias: 'CodeKiln', label: 'CodeKiln' },
      { id: 'id-ui-1', name: 'ui', label: 'ui' },
      { id: 'id-ui-2', name: 'ui', label: 'ui' },
      { id: 'id-other', name: 'other', label: 'other' },
    ];
    expect(resolveAuthorizedProject(catalog, 'all', 'EnsoCode', [])).toEqual(catalog[0]);
    expect(resolveAuthorizedProject(catalog, 'all', 'CodeKiln', [])).toEqual(catalog[0]);
    expect(resolveAuthorizedProject(catalog, 'all', 'id-ui-2', [])).toEqual(catalog[2]);
    expect(resolveAuthorizedProject(catalog, 'all', undefined, ['EnsoCode'])).toEqual(catalog[0]);
    expect(() => resolveAuthorizedProject(catalog, 'all', 'ui', [])).toThrow(/同名/);
    expect(() => resolveAuthorizedProject(catalog, ['id-enso'], 'other', [])).toThrow(/未找到/);
    expect(() => resolveAuthorizedProject(catalog, 'all', undefined, [])).toThrow(/未能自动识别/);
  });
});
