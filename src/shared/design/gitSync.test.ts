import { describe, expect, it } from 'vitest';
import {
  buildDefaultPublishMessage,
  classifyDesignSyncChanges,
  designSyncChange,
  isDesignBundleRelPath,
  isDesignSyncManifest,
  isDesignSyncText,
  isSyncableDesignRelPath,
  mergeDesignManifestThreeWay,
  normalizeTextForSync,
  parsePorcelainForDesign,
} from './gitSync';

describe('design repository paths', () => {
  it('accepts only an unambiguous project-relative path to a single bundle', () => {
    const valid = ['商店.vetd', 'designs/A.vetd', '子目录/内层目录/应用 A.vetd'];
    expect(valid.filter(isDesignBundleRelPath)).toEqual(valid);
    expect(
      [
        '',
        '.',
        '..',
        '.vetd',
        'a',
        'a.VETD',
        'a.vetd/',
        '/a.vetd',
        'x//a.vetd',
        'a.vetd/b.vetd',
        'a.VETD/b.vetd',
        'a.vetd.d/b.vetd',
        'a/../b.vetd',
        'a/./b.vetd',
        '.hidden/b.vetd',
        'nested/.history/a.vetd',
        'x/Node_Modules/b.vetd',
        'a./b.vetd',
        'a /b.vetd',
        ' .vetd',
        'NUL.vetd',
        'aux/f.vetd',
        'C:/a.vetd',
        'a\\b.vetd',
        'a\0.vetd',
        'a\n.vetd',
        'a*.vetd',
        'a\ud800.vetd',
        `${'x'.repeat(4096)}.vetd`,
      ].filter(isDesignBundleRelPath)
    ).toEqual([]);
  });

  it('restricts files to the current design source tree, including shared layouts and dependencies', () => {
    const valid = [
      '.gitignore',
      'design.json',
      'theme.css',
      'DESIGN.md',
      'direction.json',
      'package.json',
      'package-lock.json',
      'frames/_layout.tsx',
      'frames/商品 详情.tsx',
      'components/ui/Button.tsx',
      'assets/icons/购物车.svg',
      'assets/hero 1.png',
    ];
    expect(valid.filter(isSyncableDesignRelPath)).toEqual(valid);
    expect(designSyncChange('frames/_layout.tsx', 'added').kind).toBe('component');
  });

  it('includes nested handoff images and notes without admitting unrelated folders or executable files', () => {
    const image = '交付/完整设计图/01-角色入口/01．新增-我的-双角色入口.png';
    const notes = '交付/待产品确认.md';
    const files = [
      image,
      notes,
      '交付/主流程预览.PNG',
      '交付/图 1.jpg',
      '交付/图.jpeg',
      '交付/动效.gif',
      '交付/图.avif',
      '交付/示例.webp',
      '交付/说明.txt',
      '交付/评审稿.pdf',
    ];
    expect(files.filter(isSyncableDesignRelPath)).toEqual(files);
    expect(designSyncChange(image, 'added')).toMatchObject({
      kind: 'asset',
      label: '01．新增-我的-双角色入口.png',
    });
    expect(isDesignSyncText(image)).toBe(false);
    expect(isDesignSyncText(notes)).toBe(true);
    expect(
      [
        '其他/主流程预览.png',
        '交付/脚本.js',
        '交付/预览.png.exe',
        '交付/页面.html',
        '交付/密钥.pem',
        '交付/../预览.png',
        '交付/.history/图.png',
        '交付/Node_Modules/x.png',
        '交付/子目录/.notes.json',
        '交付/副本.vetd/图.png',
        '交付/CON.png',
        '交付/图.png:stream',
      ].filter(isSyncableDesignRelPath)
    ).toEqual([]);
  });

  it('rejects private files even deep in a bundle, traversal, aliases and Windows device names', () => {
    expect(
      [
        '',
        '.',
        '/',
        'other.vetd/frames/a.tsx',
        'assets/nested.vetd/design.json',
        '../frames/a.tsx',
        'assets/../a.tsx',
        'frames/./a.tsx',
        '/design.json',
        'theme.css\0',
        'C:/design.json',
        'assets/logo.png:stream',
        'assets/a\\b',
        'assets//x',
        'assets/',
        'assets/file..txt',
        'assets/cover\n.png',
        'assets/NUL.png',
        'assets/icons./img.svg',
        'assets/.git/config',
        'components/.env',
        'assets/.HISTORY/HEAD',
        '.history/HEAD',
        '.snapshots/a.png',
        '.vetd-build/index.html',
        'node_modules/pkg/index.js',
        'components/NODE_MODULES/pkg.ts',
        '.notes.json',
        '.moonvy.json',
        'assets/.notes.json',
        'assets/.moonvy.json',
        'assets/.DS_Store',
        'assets/Thumbs.db',
        '.env',
        'private.key',
        'frames/a.tsx.bak',
      ].filter(isSyncableDesignRelPath)
    ).toEqual([]);
  });

  it('parses NUL-delimited status with spaces, rename source after destination, copies and sibling bundles', () => {
    const stdout = [
      ' M a.vetd/frames/首页 插图.tsx',
      '?? a.vetd/.history/HEAD',
      '!! a.vetd/assets/ignored.png',
      'R  a.vetd/frames/new.tsx',
      'a.vetd/frames/old.tsx',
      'C  a.vetd/assets/copy.png',
      'a.vetd/assets/original.png',
      'R  b.vetd/frames/moved.tsx',
      'a.vetd/frames/out.tsx',
      '?? a.vetd/../b.vetd/design.json',
      ' D a.vetd/obsolete.key',
      ' M aa.vetd/design.json',
      ' M a.vetd2/theme.css',
      ' M b.vetd/theme.css',
      'UU a.vetd/design.json',
      '',
    ].join('\0');
    const titles = new Map([['frames/首页 插图.tsx', '首页']]);
    expect(parsePorcelainForDesign(stdout, 'a.vetd', titles)).toEqual([
      { rel: 'frames/首页 插图.tsx', label: '首页', kind: 'frame', status: 'modified' },
      { rel: 'frames/new.tsx', label: 'new', kind: 'frame', status: 'added' },
      { rel: 'frames/old.tsx', label: 'old', kind: 'frame', status: 'deleted' },
      { rel: 'assets/copy.png', label: 'copy.png', kind: 'asset', status: 'added' },
      { rel: 'frames/out.tsx', label: 'out', kind: 'frame', status: 'deleted' },
      { rel: 'design.json', label: 'design.json', kind: 'manifest', status: 'conflict' },
    ]);
    expect(parsePorcelainForDesign('?? a.vetd/theme.css\0', 'a.vetd/')).toEqual([
      designSyncChange('theme.css', 'added'),
    ]);
    expect(parsePorcelainForDesign(' D theme.css\0', '')).toEqual([
      designSyncChange('theme.css', 'deleted'),
    ]);
  });
});

const home = { id: 'home', file: 'frames/home.tsx', x: 10, title: '首页' };
const detail = { id: 'detail', file: 'frames/detail.tsx', x: 20, title: '详情' };
const other = { id: 'other', file: 'frames/other.tsx', x: 30, title: '其他' };
const base = {
  type: 'vetta-design',
  version: 1,
  canvas: { x: 0, y: 0, zoom: 1 },
  frames: [home, detail],
  interactionMode: 'phone',
};

describe('three-way design manifest merge', () => {
  it('preserves the local viewport, merges separate moves and additions and keeps unknown fields', () => {
    const local = {
      ...base,
      canvas: { x: -15, y: 40, zoom: 0.5 },
      frames: [{ ...home, x: 1 }, detail],
      statusBar: 'none',
      extension: { enabled: true },
    };
    const remote = {
      ...base,
      canvas: { x: 90, y: 0, zoom: 3 },
      frames: [home, { ...detail, x: 2 }, other],
      interactionMode: 'desktop',
    };
    expect(mergeDesignManifestThreeWay(base, local, remote)).toEqual({
      merged: {
        ...local,
        frames: [{ ...home, x: 1 }, { ...detail, x: 2 }, other],
        interactionMode: 'desktop',
      },
      conflictedFrameIds: [],
      conflictedRootFields: [],
    });
    expect(local.frames).toEqual([{ ...home, x: 1 }, detail]);
  });

  it('ignores object key order and independently handles delete vs unchanged and edit vs delete', () => {
    const reordered = { x: 10, file: home.file, id: home.id, title: home.title };
    const local = { ...base, frames: [reordered, { ...detail, x: 99 }] };
    const remote = { ...base, frames: [] };
    expect(mergeDesignManifestThreeWay(base, local, remote)).toEqual({
      merged: { ...local, frames: [{ ...detail, x: 99 }] },
      conflictedFrameIds: ['detail'],
      conflictedRootFields: [],
    });
    expect(
      mergeDesignManifestThreeWay(base, local, remote, { 'frames/detail.tsx': 'remote' }).merged
        .frames
    ).toEqual([]);
    expect(
      mergeDesignManifestThreeWay(base, remote, local, { 'design.json': 'local' }).merged.frames
    ).toEqual([]);
  });

  it('accepts distinct per-frame decisions without dropping unrelated changes when resolving top-level fields', () => {
    const local = {
      ...base,
      interactionMode: 'tablet',
      frames: [
        { ...home, x: 1 },
        { ...detail, x: 2 },
      ],
    };
    const remote = {
      ...base,
      interactionMode: 'desktop',
      defaultFrameSize: { width: 600, height: 400 },
      frames: [{ ...home, x: 3 }, { ...detail, x: 4 }, other],
    };
    expect(mergeDesignManifestThreeWay(base, local, remote)).toMatchObject({
      conflictedFrameIds: ['home', 'detail'],
      conflictedRootFields: ['interactionMode'],
    });
    expect(
      mergeDesignManifestThreeWay(base, local, remote, {
        'design.json': 'remote',
        'frames/home.tsx': 'local',
        'frames/detail.tsx': 'remote',
      })
    ).toEqual({
      merged: { ...remote, frames: [{ ...home, x: 1 }, { ...detail, x: 4 }, other] },
      conflictedFrameIds: [],
      conflictedRootFields: [],
    });
  });

  it('detects duplicate ids, invalid or redirected frame paths and malformed input before merging', () => {
    expect(isDesignSyncManifest(base)).toBe(true);
    for (const dirty of [
      null,
      {},
      { frames: {} },
      { frames: [null] },
      { frames: [home, home] },
      { frames: [{ ...home, file: '../other.tsx' }] },
      { frames: [{ ...home, id: '../home' }] },
      { frames: [{ ...home, file: detail.file }] },
      { frames: [{ ...home, title: 42 }] },
    ])
      expect(isDesignSyncManifest(dirty)).toBe(false);
  });
});

describe('design sync changes and summary', () => {
  it('normalizes CRLF only for text so identical edits from Windows and macOS do not conflict', () => {
    expect(
      ['.tsx', '.ts', '.css', '.json', '.md', '.html', '.svg', '.txt'].every((ext) =>
        isDesignSyncText(`f${ext}`)
      )
    ).toBe(true);
    expect(isDesignSyncText('assets/wallpaper.png')).toBe(false);
    expect(normalizeTextForSync('a\r\nb\r\n')).toBe('a\nb\n');
    const content = (text: string) => new Map([['frames/home.tsx', normalizeTextForSync(text)]]);
    expect(classifyDesignSyncChanges(content('old'), content('new\r\n'), content('new\n'))).toEqual(
      {
        mode: 'up_to_date',
        incoming: [],
        conflicts: [],
      }
    );
  });

  it('distinguishes a clean fast forward from edits to other files and filters private files', () => {
    const original = new Map([['theme.css', 'old']]);
    const remote = new Map([
      ['frames/detail.tsx', 'new'],
      ['.notes.json', 'private'],
    ]);
    const titles = new Map([['frames/detail.tsx', '详情']]);
    const preview = classifyDesignSyncChanges(original, original, remote, titles);
    expect(preview.mode).toBe('fast_forward');
    expect(preview.incoming).toEqual(
      expect.arrayContaining([
        { rel: 'theme.css', label: 'theme.css', kind: 'theme', status: 'deleted' },
        { rel: 'frames/detail.tsx', label: '详情', kind: 'frame', status: 'added' },
      ])
    );
    expect(preview.incoming).toHaveLength(2);
    const local = new Map(original).set('frames/home.tsx', 'local');
    expect(classifyDesignSyncChanges(original, local, remote).mode).toBe('auto_merge');
    expect(classifyDesignSyncChanges(original, local, original).mode).toBe('up_to_date');
  });

  it('reports add/add, edit/edit and edit/delete conflicts, preserving the incoming change type', () => {
    const original = new Map([
      ['theme.css', 'old'],
      ['assets/x.png', 'old'],
    ]);
    const local = new Map([
      ['theme.css', 'red'],
      ['assets/x.png', 'updated'],
      ['frames/x.tsx', 'local'],
    ]);
    const remote = new Map([
      ['theme.css', 'blue'],
      ['frames/x.tsx', 'remote'],
    ]);
    const result = classifyDesignSyncChanges(original, local, remote);
    expect(result.mode).toBe('conflict');
    expect(result.conflicts).toHaveLength(3);
    expect(result.conflicts.every((c) => c.status === 'conflict')).toBe(true);
    expect(result.incoming.map((c) => c.status).sort()).toEqual(['added', 'deleted', 'modified']);
  });

  it('summarizes distinct frames first and uses filenames for shared-only edits', () => {
    const frames = ['首页', '商品详情', '结算', '完成'].map((title, i) =>
      designSyncChange(`frames/${i}.tsx`, 'modified', new Map([[`frames/${i}.tsx`, title]]))
    );
    const theme = designSyncChange('theme.css', 'modified');
    expect(buildDefaultPublishMessage('商城', [theme, ...frames.slice(0, 2), frames[0]])).toBe(
      '更新「商城」：首页、商品详情'
    );
    expect(buildDefaultPublishMessage('商城', frames)).toBe(
      '更新「商城」：首页、商品详情、结算等 4 个画板'
    );
    expect(buildDefaultPublishMessage('商城', [theme])).toBe('更新「商城」：theme.css');
    expect(buildDefaultPublishMessage('商城', [])).toBe('更新「商城」');
  });
});
