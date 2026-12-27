import { previewImageMime } from '@shared/markdownPreviewImage';

/**
 * Files 面板 tab 标识辅助函数。预览 tab 用 NUL 分隔的 marker（`assertEntryName`
 * 已禁止真实文件名含 NUL），与真实 rel 永不冲突，替代此前的 `#preview` 字符串拼接。
 */
const PREVIEW_MARKER = '\u0000preview';

export function toPreviewKey(rel: string): string {
  return `${rel}${PREVIEW_MARKER}`;
}

export function isPreviewKey(key: string): boolean {
  return key.endsWith(PREVIEW_MARKER);
}

export function fromPreviewKey(key: string): string {
  return isPreviewKey(key) ? key.slice(0, -PREVIEW_MARKER.length) : key;
}

function isRelOrDescendant(candidate: string, rel: string): boolean {
  return candidate === rel || candidate.startsWith(`${rel}/`);
}

/** 删除 `deletedRel`（文件或目录）后，判断某个已打开 tab（含预览 key）是否需要关闭。 */
export function shouldCloseForDelete(tabRel: string, deletedRel: string): boolean {
  return isRelOrDescendant(fromPreviewKey(tabRel), deletedRel);
}

/** 行内重命名：空/未改取消，去空白后的新名才提交。 */
export function renameDraftDecision(next: string, initial: string): 'commit' | 'cancel' {
  const name = next.trim();
  if (!name || name === initial) return 'cancel';
  return 'commit';
}

/**
 * `fromRel` 重命名/移动为 `toRel` 后，计算某个已打开 tab（含预览 key）的新 rel。
 * 不受影响返回 null。
 */
export function remapRelForRename(tabRel: string, fromRel: string, toRel: string): string | null {
  const preview = isPreviewKey(tabRel);
  const real = fromPreviewKey(tabRel);
  let nextReal: string | null = null;
  if (real === fromRel) nextReal = toRel;
  else if (real.startsWith(`${fromRel}/`)) nextReal = toRel + real.slice(fromRel.length);
  if (nextReal == null) return null;
  return preview ? toPreviewKey(nextReal) : nextReal;
}

export type FileViewMode = 'source' | 'preview';

/** 同 tab 内 source/preview 切换：undefined 视为默认 source */
export function toggleViewMode(mode: FileViewMode | undefined): FileViewMode {
  return mode === 'preview' ? 'source' : 'preview';
}

export interface RelMutation {
  /** 递增的操作序号，重命名/删除各占一格 */
  epoch: number;
  /** 被重命名走 / 被删除的旧 rel（文件或目录） */
  rel: string;
}

/**
 * 判断 `rel`（含预览 key）在 `sinceEpoch` 之后是否被某次重命名/删除波及，用于
 * 丢弃「读盘 / 存盘异步操作完成时，路径已经失效」的过期结果，避免在已失效的
 * 旧路径上复活 tab 或写盘。
 */
export function wasPathInvalidated(
  mutations: readonly RelMutation[],
  rel: string,
  sinceEpoch: number
): boolean {
  return mutations.some((m) => m.epoch > sinceEpoch && shouldCloseForDelete(rel, m.rel));
}

function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/** 生成 WorkerPool 缓存键：同会话、同路径、同内容即可跨标签切换/关开复用高亮 AST */
export function fileHighlightCacheKey(
  conversationId: string,
  rel: string,
  version: number,
  contents: string
): string {
  return `${conversationId}:${rel}:${version}:${contents.length}:${fnv1aHex(contents)}`;
}

/** 工作区图片文件判定（与 Main `files:read-image` 白名单保持单一来源） */
export function isImageRel(rel: string): boolean {
  return previewImageMime(rel) !== null;
}

export function isSvgRel(rel: string): boolean {
  return previewImageMime(rel) === 'image/svg+xml';
}

export function isRasterImageRel(rel: string): boolean {
  const mime = previewImageMime(rel);
  return mime !== null && mime !== 'image/svg+xml';
}

/** 校验主进程返回的 data URL 与目标 MIME 一致且为合法非空 base64 */
export function isValidImageDataUrl(dataUrl: string, mime: string): boolean {
  const prefix = `data:${mime};base64,`;
  if (!dataUrl.startsWith(prefix)) return false;
  const payload = dataUrl.slice(prefix.length);
  return payload.length > 0 && /^[A-Za-z0-9+/=]+$/.test(payload);
}
