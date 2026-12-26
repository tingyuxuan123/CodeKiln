import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PS_HANDOFF_FORMAT, PS_HANDOFF_RESOURCE_DIR } from '@shared/design/psHandoff';
import { IPC_CHANNELS } from '@shared/types/ipc';
import { zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesignProjectsService } from './projects';
import { DesignPsReceiverService } from './psReceiver';
import { DesignStorage } from './storage';

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const enc = (value: unknown) =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

function makePsvet(name = '易化宝小程序'): Uint8Array {
  return zipSync(
    {
      'manifest.json': enc({
        schemaVersion: 1,
        format: PS_HANDOFF_FORMAT,
        name,
        exportedAt: '2026-12-25T12:00:00.000Z',
        source: { app: 'photoshop', version: '25.1.0', pluginVersion: '0.1.0', scale: 2 },
        tokens: {
          colors: [{ hex: '#007bff', count: 5 }],
          fontSizes: [28, 36],
          radii: [24],
          fonts: [],
        },
        boards: [
          {
            id: 'board-01',
            title: '货源大厅',
            width: 750,
            height: 1547,
            x: 0,
            y: 0,
            preview: 'boards/board-01/preview.png',
            spec: 'boards/board-01/spec.json',
          },
          {
            id: 'board-02',
            title: '下单',
            width: 750,
            height: 1697,
            x: 800,
            y: 0,
            preview: 'boards/board-02/preview.png',
            spec: 'boards/board-02/spec.json',
          },
        ],
        assets: [{ id: 'a1', path: 'assets/a1.png', width: 48, height: 48 }],
      }),
      'boards/board-01/preview.png': PNG,
      'boards/board-01/spec.json': enc({
        id: 'board-01',
        title: '货源大厅',
        width: 750,
        height: 1547,
        texts: [
          { id: 't1', name: '标题', text: '货源大厅', x: 100, y: 100, w: 120, h: 36, fontSize: 36 },
        ],
        boxes: [],
        assets: [
          {
            id: 'p1',
            name: 'icon',
            assetId: 'a1',
            path: 'assets/a1.png',
            x: 20,
            y: 20,
            w: 48,
            h: 48,
          },
        ],
      }),
      'boards/board-02/preview.png': PNG,
      'boards/board-02/spec.json': enc({
        id: 'board-02',
        title: '下单',
        width: 750,
        height: 1697,
        texts: [],
        boxes: [],
        assets: [],
      }),
      'assets/a1.png': PNG,
    },
    { level: 0 }
  );
}

const temps: string[] = [];
const services: DesignPsReceiverService[] = [];

afterEach(async () => {
  while (services.length) await services.pop()?.dispose();
  while (temps.length) await rm(temps.pop()!, { recursive: true, force: true });
});

async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ps-receiver-'));
  temps.push(dir);
  const workspace = path.join(dir, 'Designs');
  const storage = new DesignStorage(path.join(dir, 'storage'));
  let seq = 0;
  const projects = new DesignProjectsService(
    workspace,
    {
      rendererProjection: () => ({ projects: [] }),
      createProject: ({ path: canonicalPath }: { path: string }) => ({
        accepted: true as const,
        value: { projectId: `proj-${++seq}`, canonicalPath },
      }),
    } as never,
    storage
  );
  const send = vi.fn();
  const service = new DesignPsReceiverService(send, projects);
  services.push(service);
  return { dir, workspace, service, send };
}

describe('DesignPsReceiverService', () => {
  it('启动回环接收服务，拒绝无效令牌和浏览器 Origin，接收合法 .psvet 并推送到主窗口后可落盘', async () => {
    const { service, send } = await setup();
    const started = await service.request(7, { op: 'start', allowLan: false });
    expect(started.ok).toBe(true);
    if (!started.ok || !('status' in started)) throw new Error('expected status');
    const { port, token, urls } = started.status;
    expect(port).toBeGreaterThan(0);
    expect(token).toMatch(/^[a-z0-9-]+$/i);
    expect(urls).toEqual([`http://127.0.0.1:${port}`]);

    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, app: 'codekiln-ps-receiver' });

    const badToken = await fetch(`http://127.0.0.1:${port}/api/ps-handoff`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
      body: Buffer.from(makePsvet()),
    });
    expect(badToken.status).toBe(401);

    const browserOrigin = await fetch(`http://127.0.0.1:${port}/api/ps-handoff`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://evil.example',
      },
      body: Buffer.from(makePsvet()),
    });
    expect(browserOrigin.status).toBe(403);

    const badZip = await fetch(`http://127.0.0.1:${port}/api/ps-handoff`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: Buffer.from('not a zip'),
    });
    expect(badZip.status).toBe(400);

    const okRes = await fetch(`http://127.0.0.1:${port}/api/ps-handoff`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: Buffer.from(makePsvet()),
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { ok: boolean; packageId: string; boardCount: number };
    expect(okJson).toMatchObject({ ok: true, boardCount: 2 });
    expect(send).toHaveBeenCalledWith(
      7,
      IPC_CHANNELS.DESIGN_PS_INCOMING,
      expect.objectContaining({
        package: expect.objectContaining({
          packageId: okJson.packageId,
          name: '易化宝小程序',
          source: 'push',
          scale: 2,
        }),
      })
    );

    const preview = await service.request(7, {
      op: 'preview',
      packageId: okJson.packageId,
      boardId: 'board-01',
    });
    expect(preview).toMatchObject({
      ok: true,
      dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    });

    await expect(
      service.request(8, {
        op: 'preview',
        packageId: okJson.packageId,
        boardId: 'board-01',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const committed = await service.request(7, {
      op: 'commit',
      packageId: okJson.packageId,
      projectName: '易化宝重构',
      boardIds: ['board-01'],
      scale: 2,
      locale: 'zh-CN',
    });
    expect(committed.ok).toBe(true);
    if (!committed.ok || !('cwd' in committed)) throw new Error('expected commit result');
    expect(committed.resourcesDir).toBe(PS_HANDOFF_RESOURCE_DIR);
    expect(committed.boardCount).toBe(1);
    expect(committed.assetCount).toBe(1);
    expect(committed.draft).toContain('@skill:vetta-ui-design');
    expect(committed.draft).toContain('货源大厅');

    const indexMd = await readFile(
      path.join(committed.cwd, PS_HANDOFF_RESOURCE_DIR, 'INDEX.md'),
      'utf8'
    );
    expect(indexMd).toContain('boards/board-01/preview.png');
    expect(indexMd).not.toContain('board-02');
    const assetBytes = await readFile(
      path.join(committed.cwd, PS_HANDOFF_RESOURCE_DIR, 'assets/a1.png')
    );
    expect(Uint8Array.from(assetBytes)).toEqual(PNG);
  });

  it('支持直接载入 base64 .psvet 缓冲并可丢弃，窗口销毁自动关闭服务', async () => {
    const { service } = await setup();
    const loaded = await service.request(7, {
      op: 'loadBuffer',
      fileName: 'demo.psvet',
      data: Buffer.from(makePsvet('拖入测试')).toString('base64'),
    });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok || !('package' in loaded)) throw new Error('expected package');
    expect(loaded.package.source).toBe('file');
    expect(loaded.package.name).toBe('拖入测试');

    expect(
      await service.request(7, { op: 'discard', packageId: loaded.package.packageId })
    ).toEqual({
      ok: true,
      discarded: true,
    });
    await expect(
      service.request(7, {
        op: 'preview',
        packageId: loaded.package.packageId,
        boardId: 'board-01',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const started = await service.request(7, { op: 'start' });
    expect(started.ok).toBe(true);
    service.releaseOwner(7);
    const after = await service.request(7, { op: 'status' });
    expect(after).toMatchObject({ ok: true, status: { running: false, port: null } });
  });

  it('并发 start → stop 与 start → stop → start（StrictMode 挂载竞态）严格串行，不残留未关闭端口', async () => {
    const { service } = await setup();

    // Concurrent start followed immediately by stop must leave receiver stopped with port closed.
    const [startedThenStopped, stopped] = await Promise.all([
      service.request(7, { op: 'start', allowLan: false }),
      service.request(7, { op: 'stop' }),
    ]);
    expect(startedThenStopped.ok).toBe(true);
    expect(stopped).toMatchObject({ ok: true, status: { running: false, port: null } });
    const afterStop = await service.request(7, { op: 'status' });
    expect(afterStop).toMatchObject({ ok: true, status: { running: false, port: null } });
    if (startedThenStopped.ok && 'status' in startedThenStopped && startedThenStopped.status.port) {
      await expect(
        fetch(`http://127.0.0.1:${startedThenStopped.status.port}/health`)
      ).rejects.toThrow();
    }

    // StrictMode mount -> cleanup -> remount (start -> stop -> start) must leave one healthy server.
    const p1 = service.request(7, { op: 'start', allowLan: false });
    const p2 = service.request(7, { op: 'stop' });
    const p3 = service.request(7, { op: 'start', allowLan: false });
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    expect(r1.ok).toBe(true);
    expect(r2).toMatchObject({ ok: true, status: { running: false, port: null } });
    expect(r3.ok).toBe(true);
    if (!r1.ok || !('status' in r1) || !r3.ok || !('status' in r3)) {
      throw new Error('expected status responses');
    }

    const statusRes = await service.request(7, { op: 'status' });
    expect(statusRes.ok).toBe(true);
    if (!statusRes.ok || !('status' in statusRes)) throw new Error('expected status');
    expect(statusRes.status.running).toBe(true);
    expect(statusRes.status.port).toBe(r3.status.port);

    const health = await fetch(`http://127.0.0.1:${statusRes.status.port}/health`);
    expect(health.status).toBe(200);

    if (r1.status.port && r1.status.port !== statusRes.status.port) {
      await expect(fetch(`http://127.0.0.1:${r1.status.port}/health`)).rejects.toThrow();
    }
  });

  it('支持直接导入到已有代码项目、增量合并更新已有 PS 原稿，并优先复用上次监听端口', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ps-existing-'));
    temps.push(dir);
    const existingRepo = path.join(dir, 'my-miniapp');
    const workspace = path.join(dir, 'Designs');
    await rm(existingRepo, { recursive: true, force: true });
    await import('node:fs/promises').then((fs) => fs.mkdir(existingRepo, { recursive: true }));
    const storage = new DesignStorage(path.join(dir, 'storage'));
    const projects = new DesignProjectsService(
      workspace,
      {
        rendererProjection: () => ({
          projects: [
            { projectId: 'repo-1', canonicalPath: existingRepo, state: 'active', kind: 'local' },
          ],
        }),
        createProject: () => {
          throw new Error('should not create a new project when targetProjectId is set');
        },
      } as never,
      storage
    );
    const service = new DesignPsReceiverService(vi.fn(), projects);
    services.push(service);

    // 优先复用上次端口
    const s1 = await service.request(7, { op: 'start', allowLan: false });
    if (!s1.ok || !('status' in s1) || !s1.status.port) throw new Error('expected port');
    const firstPort = s1.status.port;
    await service.request(7, { op: 'stop' });
    const s2 = await service.request(7, { op: 'start', allowLan: false });
    if (!s2.ok || !('status' in s2)) throw new Error('expected port');
    expect(s2.status.port).toBe(firstPort);
    expect(s2.status.token).toBe(s1.status.token);

    // 1. 首次导入到已有业务仓库：不新建项目，只写入 design-resources/ps-handoff/
    const loaded1 = await service.request(7, {
      op: 'loadBuffer',
      fileName: 'v1.psvet',
      data: Buffer.from(makePsvet('易化宝')).toString('base64'),
    });
    if (!loaded1.ok || !('package' in loaded1)) throw new Error('expected package');
    const firstCommit = await service.request(7, {
      op: 'commit',
      packageId: loaded1.package.packageId,
      projectName: '易化宝',
      targetProjectId: 'repo-1',
      boardIds: ['board-01', 'board-02'],
      scale: 2,
    });
    expect(firstCommit).toMatchObject({
      ok: true,
      projectId: 'repo-1',
      boardCount: 2,
      updated: false,
    });

    // 2. 再次更新其中 1 张画板到同一项目：保留未选中的 board-02
    const loaded2 = await service.request(7, {
      op: 'loadBuffer',
      fileName: 'v2.psvet',
      data: Buffer.from(makePsvet('易化宝')).toString('base64'),
    });
    if (!loaded2.ok || !('package' in loaded2)) throw new Error('expected package');
    const secondCommit = await service.request(7, {
      op: 'commit',
      packageId: loaded2.package.packageId,
      projectName: '易化宝',
      targetProjectId: 'repo-1',
      boardIds: ['board-01'],
      scale: 2,
    });
    expect(secondCommit).toMatchObject({
      ok: true,
      projectId: 'repo-1',
      boardCount: 2,
      updated: true,
      replacedBoardCount: 1,
      addedBoardCount: 0,
    });

    const manifestJson = JSON.parse(
      await readFile(path.join(existingRepo, PS_HANDOFF_RESOURCE_DIR, 'manifest.json'), 'utf8')
    );
    expect(manifestJson.boards.map((b: { id: string }) => b.id)).toEqual(['board-01', 'board-02']);

    // 3. 未知 projectId 拒绝
    const loaded3 = await service.request(7, {
      op: 'loadBuffer',
      fileName: 'v3.psvet',
      data: Buffer.from(makePsvet('易化宝')).toString('base64'),
    });
    if (!loaded3.ok || !('package' in loaded3)) throw new Error('expected package');
    await expect(
      service.request(7, {
        op: 'commit',
        packageId: loaded3.package.packageId,
        projectName: '易化宝',
        targetProjectId: 'unknown-id',
        boardIds: ['board-01'],
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
