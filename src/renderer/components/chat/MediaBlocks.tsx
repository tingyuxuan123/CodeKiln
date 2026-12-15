/**
 * 正文提及的本地图片自动内联：
 * - MediaUnder：挂在 p/li/table 下，把该块行内代码/链接提到的工作区图片展示在块下方，
 *   每条消息每个路径只挂一次（MediaClaims 分配挂载权）
 * - MarkdownImage：![]() 语法就地展示，并压制同路径的块下挂载
 * 图片经 workspaceFiles.readImage（Main 校验工作区边界）取回 data URL；
 * 越界、不存在、过大一律静默不展示，不扩大权限也不报错打断正文。
 */
import { classifyFileReference } from '@shared/markdownLinks';
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { MarkdownLinkContext } from './markdownContext';
import { MediaClaimsContext, namedMedia, workspaceMediaReference } from './markdownMedia';
import { ZoomableImage } from './ZoomableImage';

const noSubscribe = (): (() => void) => () => {};
const noVersion = (): number => 0;
const imageClass = 'max-h-72 max-w-full rounded-[8px] border border-border/80';

/** 一张工作区图片：只接收已归一的 rel，不再按原始 Markdown 路径解码或判定。 */
export function InlineMedia({ rel }: { rel: string }) {
  const linkContext = useContext(MarkdownLinkContext);
  const [src, setSrc] = useState<string | null>(null);
  const conversationId = linkContext?.conversationId;
  const projectId = linkContext?.projectId;
  useEffect(() => {
    if (!conversationId || !projectId || !rel) {
      setSrc(null);
      return;
    }
    let alive = true;
    setSrc(null);
    window.electronAPI.workspaceFiles
      .readImage({ conversationId, projectId, rel })
      .then((result) => {
        if (alive && result.ok) setSrc(result.dataUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [conversationId, projectId, rel]);
  if (src === null) return null;
  return <ZoomableImage src={src} className={imageClass} />;
}

/** 块下挂载：登记该块提到的图片路径，展示分配到本块的那些 */
export function MediaUnder({ node }: { node?: unknown }) {
  const claims = useContext(MediaClaimsContext);
  const linkContext = useContext(MarkdownLinkContext);
  const paths = useMemo(() => {
    if (!linkContext) return [];
    const references = namedMedia(node as Parameters<typeof namedMedia>[0]);
    const relative = references
      .map((path) => workspaceMediaReference(path, linkContext.cwd))
      .filter((path): path is string => path !== null);
    return [...new Set(relative)];
  }, [node, linkContext]);
  const key = paths.join('\0');
  const [id] = useState<object>(() => ({}));
  useSyncExternalStore(claims?.subscribe ?? noSubscribe, claims?.getVersion ?? noVersion);
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  useLayoutEffect(() => {
    if (!claims || key === '') return;
    return claims.claim(id, pathsRef.current);
  }, [claims, key, id]);
  if (!claims || !linkContext || key === '') return null;
  const shown = claims.shown(id, paths);
  if (shown.length === 0) return null;
  return (
    <div className="my-3 flex flex-col items-start gap-3 first:mt-0 last:mb-0">
      {shown.map((path) => (
        <InlineMedia key={path} rel={path} />
      ))}
    </div>
  );
}

/** Markdown 图片：本地按工作区标识展示；远程仅在 Electron CSP 下降级为链接。 */
export function MarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const raw = typeof src === 'string' ? src : '';
  const claims = useContext(MediaClaimsContext);
  const linkContext = useContext(MarkdownLinkContext);
  const path = useMemo(() => {
    if (!linkContext || !raw || /^(?:data|blob|https?):/i.test(raw)) return null;
    // 本地路径分类与链接一致：file://、绝对/相对路径
    const { classification } = classifyFileReference(raw);
    return classification.kind === 'local'
      ? workspaceMediaReference(classification.path, linkContext.cwd)
      : null;
  }, [linkContext, raw]);
  useLayoutEffect(() => {
    if (!claims || path === null) return;
    return claims.image(path);
  }, [claims, path]);
  if (/^(?:data|blob):/i.test(raw)) {
    return <img src={raw} alt={alt ?? ''} className={imageClass} />;
  }
  if (path !== null) return <InlineMedia rel={path} />;
  if (/^https?:/i.test(raw)) {
    if (!window.electronAPI?.env?.platform) {
      return <img src={raw} alt={alt ?? ''} className={imageClass} />;
    }
    return (
      <a href={raw} target="_blank" rel="noreferrer" className="text-brand underline">
        {alt || raw}
      </a>
    );
  }
  return <span>{alt ?? ''}</span>;
}
