import {
  PS_HANDOFF_FORMAT,
  PS_HANDOFF_MAX_FILE_BYTES,
  PS_HANDOFF_RESOURCE_DIR,
} from '@shared/design/psHandoff';
import type { DesignFsRequest, DesignFsResponse } from '@shared/types/design';
import { afterEach, expect, it, vi } from 'vitest';
import { readPsAsset, readPsBoard, readPsCover, readPsOriginal } from './ps-original';

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const jpg = Uint8Array.of(255, 216, 255, 224);
const preview = 'boards/a/preview.png';
const spec = 'boards/a/spec.json';
const board = { id: 'a', title: '首屏', width: 1200, height: 2400, textCount: 1, assetCount: 1 };
const asset = { id: 'item', path: 'assets/item.png', width: 8, height: 8, mimeType: 'image/png' };
const manifest = {
  format: PS_HANDOFF_FORMAT,
  schemaVersion: 1,
  name: '示例',
  source: { scale: 2 },
  boards: [{ ...board, id: 'b', y: 10 }, board],
  assets: [asset],
};

function project() {
  const rect = { x: 1, y: 2, w: 3, h: 4 };
  const files = new Map<string, Uint8Array>([
    ['manifest.json', json(manifest)],
    [preview, png],
    [
      spec,
      json({
        id: 'b',
        width: 999,
        texts: [{ ...rect, text: 'A\rB' }],
        assets: [{ ...rect, assetId: 'item', path: '../other.png' }],
      }),
    ],
    [asset.path, jpg],
  ]);
  const reads: string[] = [];
  const fs = vi.fn(async (req: DesignFsRequest): Promise<DesignFsResponse> => {
    expect(req.root).toEqual({ kind: 'project', projectId: 'pin' });
    if (!('rel' in req) || !req.rel.startsWith(`${PS_HANDOFF_RESOURCE_DIR}/`))
      throw new Error('Unsupported request');
    const path = req.rel.slice(PS_HANDOFF_RESOURCE_DIR.length + 1);
    const bytes = files.get(path);
    if (req.op === 'stat')
      return {
        ok: true,
        stat: bytes ? { size: bytes.length, modifiedAt: 123.45, createdAt: 100 } : null,
      };
    reads.push(path);
    if (!bytes) return { ok: false, code: 'NOT_FOUND', error: 'not found' };
    if (req.op === 'readFile')
      return { ok: true, encoding: 'utf8', content: new TextDecoder().decode(bytes) };
    if (req.op !== 'readBinaryFile') throw new Error('Unexpected operation');
    return {
      ok: true,
      data: Buffer.from(bytes).toString('base64'),
      mimeType: 'image/png',
      size: bytes.length,
    };
  });
  vi.stubGlobal('electronAPI', { design: { fs } });
  return { files, reads, fs };
}

afterEach(() => vi.unstubAllGlobals());

it('仅按项目 ID 读取清单，保留 mtime、倍率和计数，不预加载图和标注', async () => {
  const { reads } = project();
  const original = await readPsOriginal('pin');
  expect(original).toMatchObject({
    projectId: 'pin',
    name: '示例',
    scale: 2,
    modifiedAt: 123.45,
    boards: [board, { id: 'b' }],
    assets: [asset],
  });
  expect(reads).toEqual(['manifest.json']);
});

it('无清单返回 null，项目权限失败不冒充无原稿', async () => {
  const { files, fs, reads } = project();
  files.clear();
  await expect(readPsOriginal('pin')).resolves.toBeNull();
  fs.mockResolvedValueOnce({ ok: false, code: 'PERMISSION_DENIED', error: 'blocked' });
  await expect(readPsOriginal('pin')).rejects.toThrow(/blocked/);
  expect(reads).toEqual([]);
});

it('stat 之后清单被移走也视作不存在', async () => {
  const { fs } = project();
  fs.mockResolvedValueOnce({ ok: true, stat: { size: 1, modifiedAt: 1, createdAt: 1 } });
  fs.mockResolvedValueOnce({ ok: false, code: 'NOT_FOUND', error: 'removed' });
  await expect(readPsOriginal('pin')).resolves.toBeNull();
});

it.each([
  { boards: [{ ...board, spec: '../spec.json' }] },
  { boards: [{ ...board, preview: 'boards/b/preview.png' }] },
  { boards: [board, board] },
  { boards: [{ ...board, width: 10000, height: 10000 }] },
  { assets: [{ ...asset, path: 'assets/../../file.png' }] },
  { assets: [{ ...asset, path: 'assets/script.svg' }] },
  { assets: [asset, asset] },
])('拒绝被篡改的清单引用和非法条目：%o', async (override) => {
  const { files, reads } = project();
  files.set('manifest.json', json({ ...manifest, ...override }));
  await expect(readPsOriginal('pin')).rejects.toThrow();
  expect(reads).toEqual(['manifest.json']);
});

it('单页按需读取，尺寸、身份和切图路径来自清单，图片 MIME 来自魔数', async () => {
  const { reads } = project();
  const original = (await readPsOriginal('pin'))!;
  const result = await readPsBoard(original, 'a');
  expect(result).toMatchObject({
    spec: {
      id: 'a',
      width: board.width,
      texts: [{ text: 'A\nB' }],
      assets: [{ path: asset.path }],
    },
    dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
  });
  expect(reads.sort()).toEqual([preview, spec, 'manifest.json']);
  await expect(readPsAsset(original, 'item')).resolves.toBe(
    `data:image/jpeg;base64,${Buffer.from(jpg).toString('base64')}`
  );
});

it('标注读取期间项目发生切换，原图仍绑定本次调用最初的项目', async () => {
  project();
  const original = (await readPsOriginal('pin'))!;
  const pending = readPsBoard(original, 'a');
  original.projectId = 'other';
  await expect(pending).resolves.toMatchObject({ spec: { id: 'a' } });
});

it('未声明的 ID 不发 IPC，标注引用未知切图或文件丢失时定位失败项', async () => {
  const { files, fs } = project();
  const original = (await readPsOriginal('pin'))!;
  fs.mockClear();
  await expect(readPsBoard(original, '../a')).rejects.toThrow(/board/i);
  await expect(readPsAsset(original, 'unknown')).rejects.toThrow(/asset/i);
  expect(fs).not.toHaveBeenCalled();
  files.set(spec, json({ assets: [{ assetId: 'missing' }] }));
  await expect(readPsBoard(original, 'a')).rejects.toThrow(/missing/);
  files.delete(spec);
  await expect(readPsBoard(original, 'a')).rejects.toThrow(/spec\.json/);
  files.delete(asset.path);
  await expect(readPsAsset(original, 'item')).rejects.toThrow(/item\.png/);
});

it('超限文件在读取前拒绝，stat 后被替换的内容也受限', async () => {
  const { fs, reads } = project();
  fs.mockResolvedValueOnce({
    ok: true,
    stat: { size: PS_HANDOFF_MAX_FILE_BYTES + 1, modifiedAt: 0, createdAt: 0 },
  });
  await expect(readPsOriginal('pin')).rejects.toThrow();
  expect(reads).toEqual([]);
  const original = (await readPsOriginal('pin'))!;
  fs.mockResolvedValueOnce({ ok: true, stat: { size: 4, modifiedAt: 0, createdAt: 0 } });
  fs.mockResolvedValueOnce({
    ok: true,
    size: PS_HANDOFF_MAX_FILE_BYTES + 1,
    mimeType: 'image/jpeg',
    data: '/9j/4A==',
  });
  await expect(readPsAsset(original, 'item')).rejects.toThrow();
});

it('伪造图片后缀和声明类型不足以打开原图、提取切图或生成封面', async () => {
  const { files } = project();
  const original = (await readPsOriginal('pin'))!;
  files.set(preview, json('<svg/>'));
  files.set(asset.path, json('<svg/>'));
  await expect(readPsBoard(original, 'a')).rejects.toThrow(/bitmap/i);
  await expect(readPsAsset(original, 'item')).rejects.toThrow(/bitmap/i);
  await expect(readPsCover(original)).resolves.toBeNull();
});

it('画廊只缩放坐标排序后的首张图，不读取标注、不返回完整原图，并释放位图', async () => {
  const { reads } = project();
  const original = (await readPsOriginal('pin'))!;
  const bitmap = { close: vi.fn() };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: vi.fn() }),
    toDataURL: () => 'data:image/webp;base64,dGh1bWI=',
  };
  vi.stubGlobal('createImageBitmap', async () => bitmap);
  vi.stubGlobal('document', { createElement: () => canvas });
  await expect(readPsCover(original)).resolves.toBe('data:image/webp;base64,dGh1bWI=');
  expect(canvas.height).toBeGreaterThan(0);
  expect(canvas.height).toBeLessThanOrEqual(640);
  expect(canvas.width).toBe(canvas.height / 2);
  expect(reads).toEqual(['manifest.json', preview]);
  expect(bitmap.close).toHaveBeenCalledOnce();
});
