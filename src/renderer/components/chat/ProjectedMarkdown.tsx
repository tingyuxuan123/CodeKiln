import { parseMarkdownHttpUrl } from '@shared/markdownLinks';
import { createMarkdownComponents, MarkdownBody, type MarkdownTextProps } from './MarkdownBody';

// No relative links (including fragments), file URLs, images, or host commands. A normal
// HTTP(S) hyperlink can only leave the window via its user-initiated new-window handler.
function projectedUrl(value: string, key: string) {
  return key === 'href' ? (parseMarkdownHttpUrl(value) ?? '') : '';
}

const components = createMarkdownComponents({
  image: ({ alt }) => alt ?? null,
  anchor: ({ children, href }) =>
    href ? (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-brand underline decoration-brand/40 underline-offset-2 transition-colors hover:decoration-brand"
      >
        {children}
      </a>
    ) : (
      children
    ),
});

/** Shared chat presentation only. Never forward a caller's ambient host or leaf-slot props. */
export function ProjectedMarkdown({ text, streaming, searchQuery, activeNth }: MarkdownTextProps) {
  return (
    <MarkdownBody
      text={text}
      streaming={streaming}
      searchQuery={searchQuery}
      activeNth={activeNth}
      components={components}
      urlTransform={projectedUrl}
    />
  );
}
