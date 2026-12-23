import { Check, Copy, Image as ImageIcon, TriangleAlert } from 'lucide-react';
import * as React from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Only allow absolute http(s)/mailto links, or relative links resolved against a trusted http(s) page. */
export function safeMarkdownHref(raw: string, baseUrl?: string): string | null {
  const value = raw.trim();
  if (!value || value.includes('\\')) return null;

  let base: string | undefined;
  if (baseUrl) {
    try {
      const parsedBase = new URL(baseUrl);
      if (parsedBase.protocol === 'http:' || parsedBase.protocol === 'https:') {
        base = parsedBase.href;
      }
    } catch {
      // Ignore malformed page context URLs.
    }
  }

  try {
    const parsed = base ? new URL(value, base) : new URL(value);
    if (!SAFE_PROTOCOLS.has(parsed.protocol)) return null;
    if (parsed.protocol !== 'mailto:' && (parsed.username || parsed.password)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the selection-based copy path.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function CopyButton({
  text,
  idleTitle = '复制代码',
  idleLabel = '复制',
  tone = 'dark',
}: {
  text: string;
  idleTitle?: string;
  idleLabel?: string;
  tone?: 'dark' | 'light';
}) {
  const [status, setStatus] = React.useState<'idle' | 'copied' | 'failed'>('idle');
  const timerRef = React.useRef<number | undefined>(undefined);

  React.useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const handleCopy = async () => {
    const ok = await writeClipboard(text);
    setStatus(ok ? 'copied' : 'failed');
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setStatus('idle'), 1800);
  };

  const title =
    status === 'copied' ? '已复制' : status === 'failed' ? '复制失败，请手动选择复制' : idleTitle;
  const label = status === 'copied' ? '已复制' : idleLabel;

  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={(event) => {
        event.stopPropagation();
        void handleCopy();
      }}
      className={`ck-copy-btn ${tone === 'dark' ? 'ck-copy-btn-dark' : 'ck-copy-btn-light'} ${
        status === 'copied' ? 'is-copied' : ''
      }`}
    >
      {status === 'copied' ? (
        <Check className="h-3 w-3" />
      ) : status === 'failed' ? (
        <TriangleAlert className="h-3 w-3" />
      ) : (
        <Copy className="h-3 w-3" />
      )}
      <span>{status === 'failed' ? '复制失败' : label}</span>
    </button>
  );
}

function nodeText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return nodeText((node as { props?: { children?: unknown } }).props?.children);
  }
  return '';
}

function createComponents(baseUrl?: string): Components {
  return {
    a({ href, title, children }) {
      const safe = typeof href === 'string' ? safeMarkdownHref(href, baseUrl) : null;
      if (!safe) return <>{children}</>;
      return (
        <a
          href={safe}
          title={title}
          target={safe.startsWith('mailto:') ? undefined : '_blank'}
          rel="noopener noreferrer"
        >
          {children}
        </a>
      );
    },
    img({ src, alt }) {
      const safe = typeof src === 'string' ? safeMarkdownHref(src, baseUrl) : null;
      if (!safe?.startsWith('http')) return <span>{alt || '图片链接不可用'}</span>;
      return (
        <a
          href={safe}
          target="_blank"
          rel="noopener noreferrer"
          className="ck-md-image-link"
          title={safe}
        >
          <ImageIcon className="h-3.5 w-3.5 shrink-0" />
          <span>{alt || '查看图片'}</span>
        </a>
      );
    },
    pre({ children }) {
      const child = React.Children.toArray(children).find((item) => React.isValidElement(item)) as
        | React.ReactElement<{ className?: string; children?: React.ReactNode }>
        | undefined;
      const raw = child?.props?.children ?? children;
      const code = nodeText(raw).replace(/\n$/, '');
      const language = /language-([\w+#-]+)/.exec(child?.props?.className ?? '')?.[1] ?? '';
      return (
        <div className="ck-codeblock">
          <div className="ck-codeblock-bar">
            <span className="ck-codeblock-lang">{language || 'code'}</span>
            <CopyButton text={code} />
          </div>
          <pre className="ck-codeblock-pre">
            <code>{code}</code>
          </pre>
        </div>
      );
    },
    code({ children }) {
      return <code className="ck-inline-code">{children}</code>;
    },
    table({ children }) {
      return (
        <div className="ck-table-wrap">
          <table>{children}</table>
        </div>
      );
    },
  };
}

export function MarkdownReply({ text, baseUrl }: { text: string; baseUrl?: string }) {
  const components = React.useMemo(() => createComponents(baseUrl), [baseUrl]);
  const urlTransform = React.useCallback(
    (value: string) => safeMarkdownHref(value, baseUrl) ?? '',
    [baseUrl]
  );
  return (
    <div className="ck-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={components}
        urlTransform={urlTransform}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
