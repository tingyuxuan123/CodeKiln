import { describe, expect, it } from 'vitest';
import { toPreviewKey } from './filesViewRel';
import {
  extractHtmlTitle,
  fileBreadcrumbs,
  isHtmlRel,
  isWorkspaceFileBrowserUrl,
  parseWorkspaceBrowserTabId,
  workspaceBrowserTabId,
} from './htmlFileMeta';

describe('htmlFileMeta', () => {
  it('detects html and htm paths including preview keys', () => {
    expect(isHtmlRel('index.html')).toBe(true);
    expect(isHtmlRel('out/PAGE.HTM')).toBe(true);
    expect(isHtmlRel(toPreviewKey('site/index.html'))).toBe(true);
    expect(isHtmlRel('README.md')).toBe(false);
    expect(isHtmlRel('html.txt')).toBe(false);
  });

  it('extracts and decodes html title within head/first 64KB and ignores empty titles', () => {
    expect(
      extractHtmlTitle(
        '<!doctype html><html><head><title>  A &amp; B &lt;1&gt;  </title></head></html>'
      )
    ).toBe('A & B <1>');
    expect(
      extractHtmlTitle(
        '<TITLE data-x="1">Line1\n  Line2 &nbsp; &#39;ok&#x27; &quot;hi&quot;</TITLE>'
      )
    ).toBe('Line1 Line2 \'ok\' "hi"');
    expect(extractHtmlTitle('<html><head><title>   </title></head></html>')).toBeNull();
    expect(extractHtmlTitle('<div>no title</div>')).toBeNull();
    const beyondLimit = `${'a'.repeat(70_000)}<title>Late</title>`;
    expect(extractHtmlTitle(beyondLimit)).toBeNull();
  });

  it('splits workspace relative path into breadcrumbs', () => {
    expect(fileBreadcrumbs('site/index.html')).toEqual(['site', 'index.html']);
    expect(fileBreadcrumbs(toPreviewKey('/a//b/c.html'))).toEqual(['a', 'b', 'c.html']);
  });

  it('round-trips workspace browser tab ids per conversation', () => {
    const id = workspaceBrowserTabId('conv-1', 'out/配图索引.html');
    expect(id).toBe('browser:file:conv-1:out/配图索引.html');
    expect(parseWorkspaceBrowserTabId(id, 'conv-1')).toBe('out/配图索引.html');
    expect(parseWorkspaceBrowserTabId(id, 'conv-2')).toBeNull();
    expect(parseWorkspaceBrowserTabId('browser:file:conv-1:', 'conv-1')).toBeNull();
    expect(parseWorkspaceBrowserTabId('browser:other', 'conv-1')).toBeNull();
  });

  it('identifies workspace file browser urls vs remote http urls', () => {
    expect(isWorkspaceFileBrowserUrl('')).toBe(true);
    expect(isWorkspaceFileBrowserUrl('file:///Users/demo/site/index.html')).toBe(true);
    expect(isWorkspaceFileBrowserUrl('https://example.com')).toBe(false);
    expect(isWorkspaceFileBrowserUrl('http://localhost:3000')).toBe(false);
  });
});
