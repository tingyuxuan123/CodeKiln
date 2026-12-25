import type { DesignFsRequest, MoonvyConversion } from '@shared/types/design';
import { afterEach, expect, it, vi } from 'vitest';
import { saveMoonvyDesign } from './moonvy-import';

const create = vi.hoisted(() =>
  vi.fn(async () => ({ path: '/workspace', ref: { kind: 'project', projectId: 'new' } }))
);
vi.mock('./projects', () => ({ createGalleryRoot: create }));
const first = {
  id: 'a',
  title: '相同',
  width: 750,
  height: 1547,
  x: -50,
  y: 480,
  source: 'first',
  textCount: 1,
  sliceCount: 0,
  layerCount: 1,
};
const conversion: MoonvyConversion = {
  name: 'Demo',
  frames: [first, { ...first, id: 'b', source: 'second', x: 930, y: 540 }],
  assets: [{ name: 'moonvy-1.png', data: 'AQID' }],
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('新项目使用绑定的项目 ID 独占建包，最后写清单；重名标题对应独立画框，保留相对坐标', async () => {
  const writes: Extract<DesignFsRequest, { op: 'writeFile' }>[] = [];
  vi.stubGlobal('electronAPI', {
    design: {
      fs: async (req: DesignFsRequest) => {
        if (req.op === 'writeFile') writes.push(req);
        return { ok: true };
      },
    },
  });
  const result = await saveMoonvyDesign(conversion);
  expect(result).toEqual({ cwd: '/workspace', vetdPath: '/workspace/designs/Demo.vetd' });
  expect(
    writes.every((w) => w.createOnly && w.root.kind === 'project' && w.root.projectId === 'new')
  ).toBe(true);
  expect(writes.find((w) => w.rel.endsWith('assets/moonvy-1.png'))).toMatchObject({
    content: 'AQID',
    encoding: 'base64',
  });
  const last = writes.at(-1);
  expect(last?.rel).toBe('designs/Demo.vetd/design.json');
  const manifest = JSON.parse(last?.content ?? '');
  expect(manifest.frames).toHaveLength(2);
  expect(manifest.frames[1].x - manifest.frames[0].x).toBe(980);
  expect(manifest.frames[1].y - manifest.frames[0].y).toBe(60);
  const { canvas } = manifest;
  expect(canvas.zoom).toBeLessThan(1);
  expect(canvas.y).toBeGreaterThanOrEqual(70);
  expect(canvas.y + canvas.zoom * first.height).toBeLessThanOrEqual(720);
  expect(manifest.frames[0].width).toBe(first.width);
  expect(
    manifest.frames.map(
      (f: { file: string }) => writes.find((w) => w.rel.endsWith(f.file))?.content
    )
  ).toEqual(['first', 'second']);
  expect(manifest.statusBar).toBe('none');
});

it('失败时不发布清单，且不会在旧项目内重试或删除内容', async () => {
  const fs = vi.fn(async (req: DesignFsRequest) => ({ ok: false, error: `blocked: ${req.op}` }));
  vi.stubGlobal('electronAPI', { design: { fs } });
  await expect(saveMoonvyDesign(conversion)).rejects.toThrow();
  expect(fs).toHaveBeenCalledOnce();
  expect(fs.mock.calls[0][0]).toMatchObject({ op: 'writeFile', createOnly: true });
});
