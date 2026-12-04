import { describe, expect, it } from 'vitest';
import {
  type HastNode,
  MediaClaims,
  mediaReference,
  namedMedia,
  sameMediaFile,
} from './markdownMedia';

function el(
  tagName: string,
  children: HastNode[] = [],
  properties: Record<string, unknown> = {}
): HastNode {
  return { type: 'element', tagName, properties, children };
}
function text(value: string): HastNode {
  return { type: 'text', value };
}
function code(value: string) {
  return el('code', [text(value)]);
}

describe('mediaReference', () => {
  it('相对路径图片被识别', () => {
    expect(mediaReference('assets/a.png')).toBe('assets/a.png');
  });

  it('绝对路径与 Windows 盘符路径被识别', () => {
    expect(mediaReference('/tmp/a.png')).toBe('/tmp/a.png');
    expect(mediaReference('C:\\shots\\a.JPG')).toBe('C:\\shots\\a.JPG');
  });

  it('file URI 只解码一次成为本地路径，普通路径保留字面字符', () => {
    expect(mediaReference('file:///workspace/my%20shot.png')).toBe('/workspace/my shot.png');
    expect(mediaReference('file:///workspace/a%2520b.png')).toBe('/workspace/a%20b.png');
    expect(mediaReference('assets/a%20b.png')).toBe('assets/a%20b.png');
    expect(mediaReference('assets/a#1.png')).toBe('assets/a#1.png');
  });

  it('坏的 file URI 不当成图片路径', () => {
    expect(mediaReference('file:///workspace/%ZZ.png')).toBeNull();
  });

  it('远程 URL 不是本地图片引用', () => {
    expect(mediaReference('https://example.com/a.png')).toBeNull();
  });

  it('视频与非图片扩展名不识别', () => {
    expect(mediaReference('a.mp4')).toBeNull();
    expect(mediaReference('notes.txt')).toBeNull();
  });

  it('含空格且非显式路径开头的文本不识别（命令保持文本）', () => {
    expect(mediaReference('ffmpeg -i a.png')).toBeNull();
    expect(mediaReference('./my shot.png')).toBe('./my shot.png');
  });

  it('多行文本不识别', () => {
    expect(mediaReference('a\nb.png')).toBeNull();
  });
});

describe('namedMedia', () => {
  it('收集行内代码里的图片路径，按出现顺序去重', () => {
    const p = el('p', [code('assets/a.png'), text(' 与 '), code('assets/a.png'), code('b.webp')]);
    expect(namedMedia(p)).toEqual(['assets/a.png', 'b.webp']);
  });

  it('裸文件名跟随此前的文件夹引用', () => {
    const p = el('p', [
      text('保存在 '),
      code('assets/shots/'),
      text('：'),
      code('a.png'),
      code('b.png'),
    ]);
    expect(namedMedia(p)).toEqual(['assets/shots/a.png', 'assets/shots/b.png']);
  });

  it('本地链接里的图片路径也被收集', () => {
    const p = el('p', [el('a', [text('图')], { href: 'assets/a.png' })]);
    expect(namedMedia(p)).toEqual(['assets/a.png']);
  });

  it('明确的链接目标允许解码空格，不套用行内代码的命令文本启发式', () => {
    const p = el('p', [el('a', [text('图')], { href: 'assets/my%20shot.png' })]);
    expect(namedMedia(p)).toEqual(['assets/my shot.png']);
  });

  it('远程链接不收集', () => {
    const p = el('p', [el('a', [text('图')], { href: 'https://example.com/a.png' })]);
    expect(namedMedia(p)).toEqual([]);
  });

  it('嵌套块交给自己的 MediaUnder，不在外层重复收集', () => {
    const li = el('li', [el('p', [code('assets/a.png')])]);
    expect(namedMedia(li)).toEqual([]);
  });

  it('代码块（pre）里的路径不收集', () => {
    const p = el('p', [el('pre', [code('assets/a.png')])]);
    expect(namedMedia(p)).toEqual([]);
  });
});

describe('sameMediaFile', () => {
  it('反斜杠与 ./ 前缀归一', () => {
    expect(sameMediaFile('.\\assets\\a.png')).toBe('assets/a.png');
    expect(sameMediaFile('./assets/a.png')).toBe('assets/a.png');
  });
});

describe('MediaClaims', () => {
  it('先登记的块展示，后来的块让位', () => {
    const claims = new MediaClaims();
    const first = {};
    const second = {};
    claims.claim(first, ['a.png']);
    claims.claim(second, ['a.png', 'b.png']);
    expect(claims.shown(first, ['a.png'])).toEqual(['a.png']);
    expect(claims.shown(second, ['a.png', 'b.png'])).toEqual(['b.png']);
  });

  it('先登记的块卸载后，后来的块递补', () => {
    const claims = new MediaClaims();
    const first = {};
    const second = {};
    const release = claims.claim(first, ['a.png']);
    claims.claim(second, ['a.png']);
    expect(claims.shown(second, ['a.png'])).toEqual([]);
    release();
    expect(claims.shown(second, ['a.png'])).toEqual(['a.png']);
  });

  it('Markdown 图片语法压制同路径的块下挂载，卸载后恢复', () => {
    const claims = new MediaClaims();
    const block = {};
    claims.claim(block, ['a.png']);
    const release = claims.image('./a.png');
    expect(claims.shown(block, ['a.png'])).toEqual([]);
    release();
    expect(claims.shown(block, ['a.png'])).toEqual(['a.png']);
  });

  it('登记变化通知订阅者', () => {
    const claims = new MediaClaims();
    let notified = 0;
    const unsubscribe = claims.subscribe(() => {
      notified += 1;
    });
    const release = claims.claim({}, ['a.png']);
    expect(notified).toBe(1);
    release();
    expect(notified).toBe(2);
    unsubscribe();
    claims.claim({}, ['b.png']);
    expect(notified).toBe(2);
  });
});
