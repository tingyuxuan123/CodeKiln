import { describe, expect, it } from 'vitest';
import {
  getPairCatalog,
  getRemoteWhitelist,
  onRemoteCatalogChanged,
  remoteCatalogSnapshot,
  updateRemoteCatalog,
} from './catalog';

function payload() {
  return {
    catalog: [{ id: 's', projectId: 'p', projectName: 'P', title: 'T', status: 'idle' }],
    projects: [{ id: 'p', name: 'P', path: '/private', alias: 'Alias' }],
    providers: [
      {
        id: 'v',
        name: 'V',
        models: [{ id: 'm', label: 'Model' }],
        apiKey: 'secret',
        baseUrl: 'private',
      },
    ],
    projectPaths: [{ id: 'p', path: '/authoritative' }],
    pinnedOrder: ['s'],
    projectGroups: [{ id: 'g', name: 'Group', order: 0 }],
    theme: 'dark',
  };
}
describe('remote catalog business projection', () => {
  it('retains only public provider fields and keeps project paths exclusively in Main', () => {
    updateRemoteCatalog(payload());
    expect(remoteCatalogSnapshot()).toMatchObject({
      projects: [{ id: 'p', name: 'P' }],
      providers: [{ id: 'v', name: 'V', models: [{ id: 'm' }] }],
    });
    const encoded = JSON.stringify(remoteCatalogSnapshot());
    expect(encoded).not.toContain('secret');
    expect(encoded).not.toContain('/private');
    expect(encoded).not.toContain('/authoritative');
    expect(getRemoteWhitelist().projects).toEqual([{ id: 'p', path: '/authoritative' }]);
  });
  it('preserves display ordering, archived/pinned flags, groups and theme', () => {
    updateRemoteCatalog({
      ...payload(),
      catalog: [
        {
          id: 's',
          projectId: 'p',
          projectName: 'P',
          title: 'T',
          status: 'idle',
          pinned: true,
          archived: true,
        },
      ],
      projects: [{ id: 'p', name: 'P', path: '/private', alias: 'Alias', archived: true }],
    });
    expect(remoteCatalogSnapshot()).toMatchObject({
      catalog: [{ id: 's', pinned: true, archived: true }],
      projects: [{ id: 'p', archived: true }],
      pinnedOrder: ['s'],
      projectGroups: [{ id: 'g', name: 'Group', order: 0 }],
      theme: 'dark',
    });
  });
  it('rejects malformed updates atomically and snapshots cannot mutate authority', () => {
    updateRemoteCatalog(payload());
    expect(() => updateRemoteCatalog({ ...payload(), catalog: [{ id: 'bad' }] })).toThrow();
    expect(getPairCatalog()[0]?.id).toBe('s');
    const snapshot = remoteCatalogSnapshot();
    snapshot.catalog.length = 0;
    expect(getPairCatalog()).toHaveLength(1);
  });
  it('keeps settled providers during transient OAuth scans and notifies after publication', () => {
    updateRemoteCatalog(payload());
    let count = 0;
    const stop = onRemoteCatalogChanged(() => {
      count++;
      expect(getPairCatalog()[0]?.title).toBe('T');
    });
    updateRemoteCatalog({ ...payload(), providers: [], providersSettled: false });
    expect(remoteCatalogSnapshot().providers).toHaveLength(1);
    expect(count).toBe(1);
    stop();
  });
});
