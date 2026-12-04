/**
 * 正文提及的本地图片：收集（namedMedia）与每消息一次的挂载权分配（MediaClaims）。
 * 只认行内代码与链接里的图片路径；工作区边界校验在渲染组件里经 readImage IPC 完成。
 */
import { IMAGE_EXTENSIONS, mediaExtension } from '@shared/localImage';
import { classifyFileReference } from '@shared/markdownLinks';
import { createContext } from 'react';

const SCHEME = /^[a-z][a-z\d+.-]*:/i;
const DRIVE = /^[a-z]:[\\/]/i;
const FILE_URI = /^file:/i;
const PATH_START = /^(?:\/(?!\/)|~[\\/]|\.{1,2}[\\/]|[a-z]:[\\/]|file:)/i;

/** 文本是否可能是本地路径：单行、非 URL；含空格时必须是显式路径开头 */
function localPath(value: string): boolean {
  if (!value || value.includes('\n') || value.startsWith('#') || value.startsWith('//'))
    return false;
  if (SCHEME.test(value) && !DRIVE.test(value) && !FILE_URI.test(value)) return false;
  return !/\s/.test(value) || PATH_START.test(value);
}

/** 文本是图片文件路径时返回它，否则 null */
export function mediaReference(text: string): string | null {
  const value = text.trim();
  if (!localPath(value)) return null;
  return (IMAGE_EXTENSIONS as readonly string[]).includes(mediaExtension(value)) ? value : null;
}

/** 以分隔符结尾的文件夹引用 */
function folderReference(text: string): string | null {
  const value = text.trim();
  if (value.length < 2 || !/[\\/]$/.test(value) || FILE_URI.test(value)) return null;
  return localPath(value) ? value : null;
}

const bareName = (path: string): boolean => !/[\\/]/.test(path) && !FILE_URI.test(path);

export interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const BLOCKS = new Set(['p', 'li', 'ul', 'ol', 'table', 'pre', 'blockquote']);

function textOf(node: HastNode): string {
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textOf).join('');
}

/** 一个块的行内代码与链接提到的图片路径，按出现顺序、各一次；裸文件名跟随此前的文件夹引用 */
export function namedMedia(block: HastNode | undefined): string[] {
  const found: string[] = [];
  let folder: string | null = null;
  const add = (path: string | null): void => {
    if (path !== null && !found.includes(path)) found.push(path);
  };
  const code = (text: string): void => {
    const dir = folderReference(text);
    if (dir !== null) {
      folder = dir;
      return;
    }
    const path = mediaReference(text);
    add(path !== null && folder !== null && bareName(path) ? folder + path : path);
  };
  const visit = (node: HastNode, top: boolean): void => {
    if (node.type !== 'element') return;
    if (!top && BLOCKS.has(node.tagName ?? '')) return;
    if (node.tagName === 'code') {
      code(textOf(node));
      return;
    }
    if (node.tagName === 'a') {
      const href = node.properties?.href;
      if (typeof href === 'string') {
        const { classification } = classifyFileReference(href);
        if (classification.kind === 'local') add(mediaReference(classification.path));
      }
    }
    for (const child of node.children ?? []) visit(child, false);
  };
  if (block) visit(block, true);
  return found;
}

/** 同一文件的两种写法归一：反斜杠 → /，去掉开头的 ./ */
export const sameMediaFile = (path: string): string =>
  path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');

/**
 * 一条消息里各块对图片路径的挂载权：先登记的块展示，后来的块让位；
 * Markdown 图片语法（![]()）就地展示并压制同路径的块下挂载。块卸载时释放，后续块递补。
 */
export class MediaClaims {
  private readonly claims = new Map<object, string[]>();
  private readonly images = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  claim(id: object, paths: string[]): () => void {
    this.claims.set(id, paths);
    this.bump();
    return () => {
      this.claims.delete(id);
      this.bump();
    };
  }

  image(path: string): () => void {
    const file = sameMediaFile(path);
    this.images.set(file, (this.images.get(file) ?? 0) + 1);
    this.bump();
    return () => {
      const left = (this.images.get(file) ?? 1) - 1;
      if (left > 0) this.images.set(file, left);
      else this.images.delete(file);
      this.bump();
    };
  }

  shown(id: object, paths: string[]): string[] {
    return paths.filter((path) => {
      const file = sameMediaFile(path);
      if (this.images.has(file)) return false;
      for (const [other, otherPaths] of this.claims) {
        if (other === id) break;
        if (otherPaths.some((p) => sameMediaFile(p) === file)) return false;
      }
      return true;
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  private bump(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }
}

export const MediaClaimsContext = createContext<MediaClaims | null>(null);
