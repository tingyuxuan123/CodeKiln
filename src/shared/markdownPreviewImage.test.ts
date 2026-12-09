import { describe, expect, it } from 'vitest';
import {
  classifyPreviewImageSrc,
  isRemoteOrDataImageSrc,
  normalizeRemoteImageUrl,
  previewImageMime,
  resolvePreviewImageRel,
} from './markdownPreviewImage';

describe('isRemoteOrDataImageSrc', () => {
  it('http/https/data/协议相对 URL 视为远程', () => {
    expect(isRemoteOrDataImageSrc('https://a.example/x.png')).toBe(true);
    expect(isRemoteOrDataImageSrc('http://a.example/x.png')).toBe(true);
    expect(isRemoteOrDataImageSrc('data:image/png;base64,AAAA')).toBe(true);
    expect(isRemoteOrDataImageSrc('//a.example/x.png')).toBe(true);
  });

  it('相对路径不算远程', () => {
    expect(isRemoteOrDataImageSrc('build/icons/256x256.png')).toBe(false);
    expect(isRemoteOrDataImageSrc('./chat.jpg')).toBe(false);
    expect(isRemoteOrDataImageSrc('/build/icons/256x256.png')).toBe(false);
  });
});

describe('resolvePreviewImageRel', () => {
  it('相对 Markdown 所在目录解析出工作区相对路径', () => {
    expect(resolvePreviewImageRel('', 'build/icons/256x256.png')).toBe('build/icons/256x256.png');
    expect(resolvePreviewImageRel('docs/readme', 'chat.jpg')).toBe('docs/readme/chat.jpg');
    expect(resolvePreviewImageRel('docs/readme', './chat.jpg')).toBe('docs/readme/chat.jpg');
  });

  it('以 / 开头视为工作区根相对路径', () => {
    expect(resolvePreviewImageRel('docs/readme', '/build/icons/256x256.png')).toBe(
      'build/icons/256x256.png'
    );
  });

  it('.. 在工作区内向上跳转允许', () => {
    expect(resolvePreviewImageRel('docs/readme', '../assets/logo.png')).toBe(
      'docs/assets/logo.png'
    );
  });

  it('.. 逃出工作区根拒绝', () => {
    expect(resolvePreviewImageRel('', '../secret.png')).toBeNull();
    expect(resolvePreviewImageRel('docs', '../../secret.png')).toBeNull();
  });

  it('远程/data URL 不解析，交给调用方原样处理', () => {
    expect(resolvePreviewImageRel('', 'https://a.example/x.png')).toBeNull();
    expect(resolvePreviewImageRel('', 'data:image/png;base64,AAAA')).toBeNull();
  });

  it('反斜杠或 NUL 视为非法拒绝', () => {
    expect(resolvePreviewImageRel('', 'a\\b.png')).toBeNull();
    expect(resolvePreviewImageRel('', 'a\0b.png')).toBeNull();
  });

  it('去掉查询串/锚点再解析', () => {
    expect(resolvePreviewImageRel('', 'a.png?raw=true#frag')).toBe('a.png');
  });

  it('图片 URL 的中文和空格解码，Markdown 所在目录保持原名', () => {
    expect(
      resolvePreviewImageRel('docs/100%20', './%E9%85%8D%E5%9B%BE/a%20b.jpg?raw=true#frag')
    ).toBe('docs/100%20/配图/a b.jpg');
  });

  it('URL 只解码一次，也保留 HTML 图片路径中未编码的百分号', () => {
    expect(resolvePreviewImageRel('', 'a%2520b.jpg')).toBe('a%20b.jpg');
    expect(resolvePreviewImageRel('', '100%.jpg')).toBe('100%.jpg');
  });

  it('编码的上级目录仍不能让图片路径越出工作区', () => {
    expect(resolvePreviewImageRel('', '%2e%2e/assets/a.jpg')).toBeNull();
    expect(resolvePreviewImageRel('docs', '%2e%2e/assets/a.jpg')).toBe('assets/a.jpg');
  });

  it.each(['%2F', '%5C', '%00'])('图片 URL 不能解码出路径分隔符或 NUL：%s', (encoded) => {
    expect(resolvePreviewImageRel('', `a${encoded}b.jpg`)).toBeNull();
  });
});

describe('classifyPreviewImageSrc', () => {
  it('http(s) 与协议相对 URL 归类为 remote', () => {
    expect(classifyPreviewImageSrc('https://img.shields.io/badge.svg')).toBe('remote');
    expect(classifyPreviewImageSrc('http://img.shields.io/badge.svg')).toBe('remote');
    expect(classifyPreviewImageSrc('//img.shields.io/badge.svg')).toBe('remote');
  });

  it('data: URL 归类为 data（已是静态资源，不需要再取）', () => {
    expect(classifyPreviewImageSrc('data:image/png;base64,AAAA')).toBe('data');
  });

  it('相对路径归类为 local', () => {
    expect(classifyPreviewImageSrc('build/icons/256x256.png')).toBe('local');
    expect(classifyPreviewImageSrc('/build/icons/256x256.png')).toBe('local');
  });

  it('其他协议（mailto: 等）归类为 unsupported', () => {
    expect(classifyPreviewImageSrc('mailto:a@b.com')).toBe('unsupported');
    expect(classifyPreviewImageSrc('')).toBe('unsupported');
  });
});

describe('normalizeRemoteImageUrl', () => {
  it('协议相对 URL 补上 https:', () => {
    expect(normalizeRemoteImageUrl('//img.shields.io/badge.svg')).toBe(
      'https://img.shields.io/badge.svg'
    );
  });

  it('已带协议的 URL 不变', () => {
    expect(normalizeRemoteImageUrl('http://a.example/x.png')).toBe('http://a.example/x.png');
  });
});

describe('previewImageMime', () => {
  it('支持的位图扩展名返回 mime', () => {
    expect(previewImageMime('a.png')).toBe('image/png');
    expect(previewImageMime('a.JPG')).toBe('image/jpeg');
    expect(previewImageMime('dir/a.webp')).toBe('image/webp');
  });

  it('svg 支持（只通过 <img> 标签渲染，浏览器按图片上下文禁脚本，见 shared/imageSniff.ts）', () => {
    expect(previewImageMime('a.svg')).toBe('image/svg+xml');
  });

  it('未知扩展名不支持', () => {
    expect(previewImageMime('a.txt')).toBeNull();
    expect(previewImageMime('a')).toBeNull();
  });
});
