import { describe, expect, it } from 'vitest';
import { parseDesignRequest } from './parsers';

const root = { kind: 'session', sessionId: 'session-1' };
describe('设计 IPC unknown 收窄', () => {
  it('独占目录只允许权威根内的规范新设计包，兼容文件树的子目录', () => {
    const input = { root, op: 'reserveDesign', rel: 'designs/我的页面.vetd' };
    expect(parseDesignRequest('fs', input)).toEqual(input);
    expect(parseDesignRequest('fs', { ...input, rel: 'root.vetd' })).not.toBeNull();
    expect(parseDesignRequest('fs', { ...input, rel: 'nested/app.vetd' })).not.toBeNull();
    for (const rel of [
      '.vetd',
      '.hidden.vetd',
      'a.vetd/other.vetd',
      'designs//a.vetd',
      'src/.git/a.vetd',
      '../b.vetd',
      'a:b.vetd',
      'a.vetdz',
      'a.vetd/',
    ]) {
      expect(parseDesignRequest('fs', { ...input, rel })).toBeNull();
    }
    expect(parseDesignRequest('fs', { ...input, recursive: true })).toBeNull();
  });
  it('画板创建和删除不可省略全文或改为其它文件', () => {
    for (const op of ['deleteFrameSource', 'createFrameSource']) {
      const value = { root, op, rel: 'a.vetd/frames/a.tsx' };
      const req = { ...value, [op === 'deleteFrameSource' ? 'before' : 'after']: 'jsx' };
      expect(parseDesignRequest('fs', req)).toEqual(req);
      expect(parseDesignRequest('fs', value)).toBeNull();
      expect(parseDesignRequest('fs', { ...req, rel: 'a.vetd/theme.css' })).toBeNull();
      expect(parseDesignRequest('fs', { ...req, rel: 'a.vetd/frames/../a.tsx' })).toBeNull();
      expect(parseDesignRequest('fs', { ...req, recursive: true })).toBeNull();
    }
  });
  it('主题条件写入只认设计包根下的 theme.css，拒绝别名和越权参数', () => {
    const edit = {
      root,
      op: 'replaceThemeCss',
      rel: 'designs/a.vetd/theme.css',
      before: '',
      after: 'x',
    };
    expect(parseDesignRequest('fs', edit)).toEqual(edit);
    for (const rel of [
      'theme.less',
      'a.vetd/frames/home.tsx',
      'a.vetd/components/theme.css',
      'a.vetd//theme.css',
      'src/theme.css',
      'a.vetd/../theme.css',
      'a.vetd/theme.css:bad',
    ]) {
      expect(parseDesignRequest('fs', { ...edit, rel })).toBeNull();
    }
    expect(parseDesignRequest('fs', { ...edit, createOnly: true })).toBeNull();
  });
  it('有条件替换只接受有界的帧源码，不接收路径别名、写入选项或其他产物', () => {
    const edit = {
      root,
      op: 'replaceFrameSource',
      rel: 'designs/demo.vetd/frames/board-01.tsx',
      before: '原文',
      after: '改后',
    };
    expect(parseDesignRequest('fs', edit)).toEqual(edit);
    for (const patch of [
      { before: undefined },
      { after: 42 },
      { after: 'x'.repeat(32 * 1024 * 1024 + 1) },
      { before: '\ud800' },
      { encoding: 'utf8' },
      { createOnly: true },
      { root: { ...root, path: '/other' } },
      ...[
        'src/frames/home.tsx',
        'demo.vetd/frames/../home.tsx',
        'demo.vetd//frames/home.tsx',
        'demo.vetd/frames/_layout.tsx',
        'demo.vetd/frames/nested/home.tsx',
        'demo.vetd/frames/home:alias.tsx',
        'demo.vetd/frames/home.ts',
        'demo.vetd/theme.css',
      ].map((rel) => ({ rel })),
    ]) {
      expect(parseDesignRequest('fs', { ...edit, ...patch })).toBeNull();
    }
  });

  it('仅在写文件时接受显式的只新建标记，不接受自定义文件打开参数', () => {
    const write = {
      root,
      op: 'writeFile',
      rel: 'a.vetd/assets/a.png',
      encoding: 'base64',
      content: 'QQ==',
    };
    const exclusive = { ...write, createOnly: true };
    expect(parseDesignRequest('fs', exclusive)).toEqual(exclusive);
    expect(parseDesignRequest('fs', write)).toEqual(write);
    for (const createOnly of [false, 'true', 1, null, {}]) {
      expect(parseDesignRequest('fs', { ...write, createOnly })).toBeNull();
    }
    expect(parseDesignRequest('fs', { ...write, flag: 'w' })).toBeNull();
    expect(
      parseDesignRequest('fs', { root, op: 'readFile', rel: write.rel, createOnly: true })
    ).toBeNull();
  });

  it.each([
    'fs',
    'engine',
    'capture',
    'script',
    'storage',
    'network',
    'shell',
    'saveAs',
    'watch',
    'resolveRoot',
    'registerRuntime',
  ])('%s 拒绝脏输入', (kind) => {
    for (const raw of [null, 3, [], 'x', { op: 'unknown' }])
      expect(parseDesignRequest(kind, raw)).toBeNull();
  });
  it('重建根与文件请求，不接收附带任意路径或错误 encoding', () => {
    expect(parseDesignRequest('fs', { op: 'readFile', root, rel: 'x.vetd/design.json' })).toEqual({
      op: 'readFile',
      root,
      rel: 'x.vetd/design.json',
    });
    expect(parseDesignRequest('fs', { op: 'readFile', root, rel: '../secret' })).toBeNull();
    expect(
      parseDesignRequest('fs', { op: 'readFile', root, rel: '', absolutePath: '/etc/passwd' })
    ).toBeNull();
    expect(
      parseDesignRequest('fs', {
        op: 'writeFile',
        root,
        rel: 'x.vetd/a',
        encoding: 'hex',
        content: 'x',
      })
    ).toBeNull();
  });
  it('数组逐项校验，视口与脚本时限有界', () => {
    expect(
      parseDesignRequest('fs', { op: 'listFilesRecursive', root, rel: '', names: ['x', 2] })
    ).toBeNull();
    expect(
      parseDesignRequest('capture', {
        op: 'offscreen',
        engineId: 'e',
        path: '/',
        width: 4097,
        height: 100,
      })
    ).toBeNull();
    expect(
      parseDesignRequest('capture', {
        op: 'offscreen',
        engineId: 'e',
        path: '//evil',
        width: 100,
        height: 100,
      })
    ).toBeNull();
    expect(
      parseDesignRequest('engine', {
        op: 'install',
        root,
        designRel: 'a.vetd',
        packages: ['--prefix=/tmp'],
      })
    ).toBeNull();
  });
  it('只提供固定脚本且历史 payload 不得覆写 dir', () => {
    expect(
      parseDesignRequest('script', {
        script: 'history',
        root,
        designRel: 'a.vetd',
        payload: { cmd: 'log' },
      })
    ).not.toBeNull();
    expect(
      parseDesignRequest('script', {
        script: 'history',
        root,
        designRel: 'a.vetd',
        payload: { dir: '/tmp', cmd: 'log' },
      })
    ).toBeNull();
    expect(parseDesignRequest('script', { script: 'exec', root, designRel: 'a.vetd' })).toBeNull();
  });
  it('历史字段逐项收窄，不把任意路径或未识别命令传给 runner', () => {
    for (const payload of [
      { cmd: 'unknown' },
      { cmd: 'log', limit: -1 },
      { cmd: 'show', sha: 'a'.repeat(40), filepath: '../secret' },
      { cmd: 'commit', title: 4 },
      { cmd: 'restore', sha: [] },
    ])
      expect(
        parseDesignRequest('script', { script: 'history', root, designRel: 'a.vetd', payload })
      ).toBeNull();
    expect(
      parseDesignRequest('script', {
        script: 'history',
        root,
        designRel: 'a.vetd',
        payload: { cmd: 'pack', out: '/tmp/evil' },
      })
    ).toEqual({ script: 'history', root, designRel: 'a.vetd', payload: { cmd: 'pack' } });
  });
  it('不支持 JSON 的网络 body 返回 null 而非抛异常', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(
      parseDesignRequest('network', {
        url: 'https://api.openverse.org/',
        body: { type: 'json', value: cyclic },
      })
    ).toBeNull();
    expect(
      parseDesignRequest('network', {
        url: 'https://api.openverse.org/',
        body: { type: 'json', value: 1n },
      })
    ).toBeNull();
  });
});

it('同步只接受标识、受控相对路径、有效选项和与预览绑定的决议', () => {
  const parse = (v: unknown) => parseDesignRequest('gitSync', v);
  const designRel = 'designs/商城.vetd';
  const resolutions = { 'frames/首页.tsx': 'local', 'design.json': 'remote' };
  const apply = { op: 'applyPull', root, designRel, previewId: 'a'.repeat(64), resolutions };
  for (const req of [
    apply,
    { op: 'previewPull', root, designRel },
    { op: 'publish', root, designRel, message: '更新' },
    { op: 'status', root, designRel, fetch: true },
    { op: 'status', root },
    { op: 'pullProject', root },
  ])
    expect(parse(req)).toEqual(req);
  for (const req of [
    { ...apply, root: { ...root, path: '/tmp' } },
    { ...apply, previewId: undefined },
    { ...apply, resolutions: [] },
    { ...apply, resolutions: { 'frames/a.tsx': 'both' } },
    ...['../a', 'design.json\0', '.history/HEAD', '/a', 'C:/a', '.notes.json', '__proto__'].map(
      (rel) => ({ ...apply, resolutions: { [rel]: 'local' } })
    ),
    ...[
      '../a.vetd',
      '/a.vetd',
      'src',
      'a//b.vetd',
      '.git/foo.vetd',
      'a.vetd/b.vetd',
      'a.vetd:stream.vetd',
    ].map((designRel) => ({ ...apply, designRel })),
    { op: 'pullProject', root, designRel },
    { op: 'status', root, fetch: 'yes' },
    { op: 'publish', root, designRel, message: 'a\0b' },
    { op: 'publish', root, designRel, message: 'a'.repeat(1001) },
    { op: 'previewPull', root, designRel, remote: 'other' },
  ])
    expect(parse(req)).toBeNull();
});

it('仅允许历史提交显式标记同步边界', () => {
  const request = {
    script: 'history',
    root,
    designRel: 'a.vetd',
    payload: { cmd: 'commit', allowEmpty: true, title: '同步前备份' },
  };
  expect(parseDesignRequest('script', request)).toEqual(request);
  for (const payload of [
    { cmd: 'log', allowEmpty: true },
    { cmd: 'commit', allowEmpty: 1 },
  ])
    expect(parseDesignRequest('script', { ...request, payload })).toBeNull();
});

it('设计仓库导入只收不含凭据的克隆地址，取消不收任务或目录参数', async () => {
  const { parseProjects } = await import('./parsers');
  const url = 'https://design.test/org/studio.git';
  expect(parseProjects({ op: 'importGit', url: ` ${url} ` })).toEqual({ op: 'importGit', url });
  expect(parseProjects({ op: 'cancelGitImport' })).toEqual({ op: 'cancelGitImport' });
  for (const bad of [
    { op: 'cancelGitImport', owner: 5 },
    { op: 'importGit', url, root },
    { op: 'importGit', url, path: '/tmp' },
    { op: 'importGit', url, branch: 'other' },
    ...[null, 5, 'file:///tmp/work', '-u', 'https://me:token@design.test/org/repo.git'].map(
      (url) => ({ op: 'importGit', url })
    ),
  ])
    expect(parseProjects(bad)).toBeNull();
});
