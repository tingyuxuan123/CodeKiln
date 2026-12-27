import { describe, expect, it } from 'vitest';
import {
  fileHighlightCacheKey,
  fromPreviewKey,
  isImageRel,
  isPreviewKey,
  isRasterImageRel,
  isSvgRel,
  isValidImageDataUrl,
  remapRelForRename,
  renameDraftDecision,
  shouldCloseForDelete,
  toggleViewMode,
  toPreviewKey,
  wasPathInvalidated,
} from './filesViewRel';

describe('preview key identity', () => {
  it('round-trips a rel through toPreviewKey/fromPreviewKey', () => {
    const key = toPreviewKey('docs/readme.md');
    expect(isPreviewKey(key)).toBe(true);
    expect(fromPreviewKey(key)).toBe('docs/readme.md');
  });

  it('never collides with a real rel that happens to contain "#preview"', () => {
    const literal = 'docs/readme.md#preview';
    expect(isPreviewKey(literal)).toBe(false);
    expect(toPreviewKey('docs/readme.md')).not.toBe(literal);
  });

  it('fromPreviewKey is a no-op for non-preview keys', () => {
    expect(fromPreviewKey('docs/readme.md')).toBe('docs/readme.md');
  });
});

describe('shouldCloseForDelete', () => {
  it('matches the exact deleted rel', () => {
    expect(shouldCloseForDelete('src/a.ts', 'src/a.ts')).toBe(true);
  });

  it('matches descendants of a deleted directory', () => {
    expect(shouldCloseForDelete('src/dir/a.ts', 'src/dir')).toBe(true);
    expect(shouldCloseForDelete('src/dir/nested/b.ts', 'src/dir')).toBe(true);
  });

  it('does not match siblings with a shared prefix', () => {
    expect(shouldCloseForDelete('src/dir2/a.ts', 'src/dir')).toBe(false);
  });

  it('matches preview tabs of deleted files', () => {
    expect(shouldCloseForDelete(toPreviewKey('src/dir/a.md'), 'src/dir')).toBe(true);
    expect(shouldCloseForDelete(toPreviewKey('src/a.md'), 'src/a.md')).toBe(true);
  });
});

describe('toggleViewMode', () => {
  it('undefined (默认 source) 切到 preview', () => {
    expect(toggleViewMode(undefined)).toBe('preview');
  });

  it('source 切到 preview', () => {
    expect(toggleViewMode('source')).toBe('preview');
  });

  it('preview 切回 source', () => {
    expect(toggleViewMode('preview')).toBe('source');
  });
});

describe('wasPathInvalidated', () => {
  it('is false when no mutation happened after the epoch was captured', () => {
    const mutations = [{ epoch: 1, rel: 'src/a.ts' }];
    expect(wasPathInvalidated(mutations, 'src/a.ts', 1)).toBe(false);
  });

  it('is true when a later mutation deleted/renamed-away the exact rel', () => {
    const mutations = [{ epoch: 2, rel: 'src/a.ts' }];
    expect(wasPathInvalidated(mutations, 'src/a.ts', 1)).toBe(true);
  });

  it('is true when a later mutation affected an ancestor directory', () => {
    const mutations = [{ epoch: 2, rel: 'src/dir' }];
    expect(wasPathInvalidated(mutations, 'src/dir/a.ts', 1)).toBe(true);
  });

  it('is false for unrelated rels even after later mutations', () => {
    const mutations = [{ epoch: 2, rel: 'src/other.ts' }];
    expect(wasPathInvalidated(mutations, 'src/a.ts', 1)).toBe(false);
  });

  it('checks preview keys against their real rel', () => {
    const mutations = [{ epoch: 2, rel: 'src/a.md' }];
    expect(wasPathInvalidated(mutations, toPreviewKey('src/a.md'), 1)).toBe(true);
  });
});

describe('remapRelForRename', () => {
  it('remaps the exact renamed rel', () => {
    expect(remapRelForRename('src/a.ts', 'src/a.ts', 'src/b.ts')).toBe('src/b.ts');
  });

  it('remaps descendants of a renamed directory', () => {
    expect(remapRelForRename('src/dir/a.ts', 'src/dir', 'src/renamed')).toBe('src/renamed/a.ts');
    expect(remapRelForRename('src/dir/nested/a.ts', 'src/dir', 'src/renamed')).toBe(
      'src/renamed/nested/a.ts'
    );
  });

  it('returns null for unrelated rels', () => {
    expect(remapRelForRename('src/other.ts', 'src/dir', 'src/renamed')).toBeNull();
    expect(remapRelForRename('src/dir2/a.ts', 'src/dir', 'src/renamed')).toBeNull();
  });

  it('preserves the preview marker when remapping a preview tab', () => {
    const key = toPreviewKey('src/dir/a.md');
    const remapped = remapRelForRename(key, 'src/dir', 'src/renamed');
    expect(remapped).toBe(toPreviewKey('src/renamed/a.md'));
  });
});

describe('renameDraftDecision', () => {
  it('空名 / 只有空白 / 与原名相同 都取消', () => {
    expect(renameDraftDecision('', 'a.ts')).toBe('cancel');
    expect(renameDraftDecision('   ', 'a.ts')).toBe('cancel');
    expect(renameDraftDecision('a.ts', 'a.ts')).toBe('cancel');
    expect(renameDraftDecision('  a.ts  ', 'a.ts')).toBe('cancel');
  });

  it('去空后的新名才提交', () => {
    expect(renameDraftDecision('b.ts', 'a.ts')).toBe('commit');
    expect(renameDraftDecision('  b.ts  ', 'a.ts')).toBe('commit');
  });
});

describe('fileHighlightCacheKey', () => {
  it('同会话同路径同内容生成稳定缓存键，不同内容、版本或路径则变化', () => {
    const k1 = fileHighlightCacheKey('conv-1', 'src/main/ipc/agent.ts', 0, 'const a = 1;');
    const k2 = fileHighlightCacheKey('conv-1', 'src/main/ipc/agent.ts', 0, 'const a = 1;');
    expect(k1).toBe(k2);
    expect(fileHighlightCacheKey('conv-1', 'src/main/ipc/agent.ts', 0, 'const a = 2;')).not.toBe(
      k1
    );
    expect(fileHighlightCacheKey('conv-1', 'src/main/ipc/agent.ts', 1, 'const a = 1;')).not.toBe(
      k1
    );
    expect(fileHighlightCacheKey('conv-2', 'src/main/ipc/agent.ts', 0, 'const a = 1;')).not.toBe(
      k1
    );
    expect(fileHighlightCacheKey('conv-1', 'src/main/ipc/other.ts', 0, 'const a = 1;')).not.toBe(
      k1
    );
  });
});

describe('image rel helpers & data URL validation', () => {
  it('区分位图图片、SVG 和非图片路径（大小写不敏感）', () => {
    for (const rel of [
      'design-resources/ps-handoff/assets/asset-10.png',
      'photo.JPG',
      'banner.jpeg',
      'anim.gif',
      'preview.webp',
      'sprite.bmp',
      'favicon.ico',
    ]) {
      expect(isImageRel(rel)).toBe(true);
      expect(isRasterImageRel(rel)).toBe(true);
      expect(isSvgRel(rel)).toBe(false);
    }

    expect(isImageRel('icons/logo.svg')).toBe(true);
    expect(isRasterImageRel('icons/logo.svg')).toBe(false);
    expect(isSvgRel('icons/logo.svg')).toBe(true);
    expect(isSvgRel('icons/LOGO.SVG')).toBe(true);

    for (const rel of ['README.md', 'src/index.ts', 'report.html', 'doc.pdf', 'Makefile']) {
      expect(isImageRel(rel)).toBe(false);
      expect(isRasterImageRel(rel)).toBe(false);
      expect(isSvgRel(rel)).toBe(false);
    }
  });

  it('校验 data URL 前缀与 base64 正文，拒绝伪造或非匹配 MIME', () => {
    expect(isValidImageDataUrl('data:image/png;base64,iVBORw0KGgo=', 'image/png')).toBe(true);
    expect(isValidImageDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'image/svg+xml')).toBe(
      true
    );
    expect(isValidImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=', 'image/png')).toBe(false);
    expect(isValidImageDataUrl('data:image/svg+xml,<svg/>', 'image/svg+xml')).toBe(false);
    expect(isValidImageDataUrl('data:image/png;base64,', 'image/png')).toBe(false);
    expect(isValidImageDataUrl('data:image/png;base64,abc def', 'image/png')).toBe(false);
    expect(isValidImageDataUrl('file:///tmp/a.png', 'image/png')).toBe(false);
    expect(isValidImageDataUrl('https://example.com/a.png', 'image/png')).toBe(false);
  });
});
