import { afterEach, expect, it, vi } from 'vitest';

const { projects, addProject } = vi.hoisted(() => ({
  projects: [
    { id: 'a', name: 'Alpha', path: '/a' },
    { id: 'broken', name: 'Broken', path: '/broken' },
  ],
  addProject: vi.fn(),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: { getState: () => ({ projects, addProject }) },
}));

import { createGalleryProject, listGalleryProjects, setGalleryProjectArchived } from './projects';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it('one missing project root cannot block the remaining gallery sources', async () => {
  vi.stubGlobal('electronAPI', {
    design: {
      projects: async () => ({
        ok: true,
        workspacePath: '/Designs',
        projects: [
          { projectId: 'a', path: '/a' },
          { projectId: 'broken', path: '/broken' },
        ],
        archivedProjects: [{ projectId: 'hidden', path: '/hidden' }],
      }),
      resolveRoot: async (ref: { projectId: string }) =>
        ref.projectId === 'broken'
          ? { ok: false, error: 'missing' }
          : { ok: true, root: { ref, path: `/${ref.projectId}` } },
    },
  });
  expect(await listGalleryProjects()).toEqual({
    workspacePath: '/Designs',
    projects: [{ projectId: 'a', name: 'Alpha', path: '/a' }],
    archivedProjects: [{ projectId: 'hidden', name: 'hidden', path: '/hidden' }],
  });
});
it('项目很多时限制同时解析的根，结果顺序仍与登记列表一致', async () => {
  const entries = Array.from({ length: 10 }, (_, index) => ({
    projectId: String(index),
    path: `/${index}`,
  }));
  let active = 0;
  let peak = 0;
  vi.stubGlobal('electronAPI', {
    design: {
      projects: async () => ({ ok: true, projects: entries, archivedProjects: [] }),
      resolveRoot: async (ref: { projectId: string }) => {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        return { ok: true, root: { ref, path: `/${ref.projectId}` } };
      },
    },
  });
  const result = await listGalleryProjects();
  expect(peak).toBeLessThanOrEqual(4);
  expect(result.projects.map((project) => project.projectId)).toEqual(
    entries.map((p) => p.projectId)
  );
});
it('archive and restore send only the project id derived from the authority list', async () => {
  const requests = vi.fn(async (request: { op: string }) =>
    request.op === 'list'
      ? {
          ok: true,
          workspacePath: '/Designs',
          projects: [{ projectId: 'a', path: '/a' }],
          archivedProjects: [],
        }
      : { ok: true }
  );
  vi.stubGlobal('electronAPI', { design: { projects: requests } });
  await setGalleryProjectArchived('/a', true);
  expect(requests).toHaveBeenLastCalledWith({ op: 'setArchived', projectId: 'a', archived: true });
  await expect(setGalleryProjectArchived('/outside', false)).rejects.toThrow();
  expect(requests.mock.calls.some(([request]) => 'path' in request)).toBe(false);
});
it('creating a gallery project registers the returned Main path with the existing settings authority adapter', async () => {
  addProject.mockResolvedValue({ id: 'new', path: '/Designs/Weekend' });
  const requests = vi.fn(async () => ({
    ok: true,
    project: { projectId: 'new', path: '/Designs/Weekend' },
  }));
  vi.stubGlobal('electronAPI', {
    design: {
      projects: requests,
      resolveRoot: async (ref: unknown) => ({ ok: true, root: { ref, path: '/Designs/Weekend' } }),
    },
  });
  expect(await createGalleryProject('Weekend')).toEqual({
    path: '/Designs/Weekend',
    name: 'Weekend',
  });
  expect(requests).toHaveBeenCalledWith({ op: 'create', name: 'Weekend' });
  expect(addProject).toHaveBeenCalledWith('/Designs/Weekend');
});
