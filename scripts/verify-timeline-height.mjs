// 先启动隔离 pnpm dev（CDP 9222），再运行 node scripts/verify-timeline-height.mjs。
// 真实布局回归：长首条与持续测高都不能卡住初始显示；不读写会话或设置。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const expression = `(async () => {
  if (document.visibilityState !== 'visible') throw new Error('Bring the dev Electron window to the foreground before running this layout test.');
  const resources = performance.getEntriesByType('resource').map(entry => entry.name);
  const { default: React } = await import(resources.find(url => url.includes('/react.js?')));
  const { default: ReactDOM } = await import(resources.find(url => url.includes('/react-dom_client.js?')));
  const { MessageTimeline } = await import('/components/chat/MessageTimeline.tsx');
  const { buildTimeline } = await import('/stores/sessions/timeline.ts');
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;width:900px;height:720px;display:flex;flex-direction:column;background:var(--background)';
  document.body.append(host);
  const root = ReactDOM.createRoot(host);
  const results = [];
  let resizeTimer = null;
  try {
    for (const [key, longIndex, count] of [
      ['a', 0, 120], ['b', 119, 120], ['a', 0, 120], ['short', -1, 2],
      ['resizing-a', 119, 120], ['resizing-b', 0, 120], ['resizing-a', 119, 120],
    ]) {
      const messages = Array.from({ length: count }, (_, i) => ({
        role: i % 2 ? 'assistant' : 'user',
        content: [{ type: 'text', text: key + ' message ' + i + ': ' + 'Conversation text. '.repeat(i === longIndex ? 2000 : 1) }],
      }));
      const resizing = key.startsWith('resizing');
      const start = performance.now();
      let firstVisibleMs = null;
      let maxHeight = 0;
      root.render(React.createElement(MessageTimeline, {
        key, items: buildTimeline(messages, resizing), busy: true, running: resizing, emptyTitle: 'Height regression',
      }));
      let growth = 0;
      // 模拟流式/异步内容连续测高，必须在它停止之前显示，不能靠布局终于稳定才通过。
      resizeTimer = resizing ? setInterval(() => {
        const rows = host.querySelectorAll('[data-nav-key]');
        const last = rows[rows.length - 1];
        if (last) last.style.paddingBottom = (++growth * 10) + 'px';
      }, 30) : null;
      await new Promise(resolve => {
        let frame = 0;
        const timer = setTimeout(() => { cancelAnimationFrame(frame); resolve(); }, 1800);
        function sample() {
          const scroller = host.querySelector('[data-virtuoso-scroller]');
          const list = host.querySelector('[data-testid="virtuoso-item-list"]');
          const elapsed = performance.now() - start;
          maxHeight = Math.max(maxHeight, scroller?.scrollHeight ?? 0);
          if (firstVisibleMs === null && list && getComputedStyle(list).visibility !== 'hidden' && list.innerText.includes(key + ' message')) {
            firstVisibleMs = Math.round(elapsed);
          }
          if (elapsed < 1600) frame = requestAnimationFrame(sample);
          else { clearTimeout(timer); resolve(); }
        }
        frame = requestAnimationFrame(sample);
      });
      if (resizeTimer !== null) clearInterval(resizeTimer);
      resizeTimer = null;
      const scroller = host.querySelector('[data-virtuoso-scroller]');
      const viewport = scroller?.getBoundingClientRect();
      const rows = scroller?.querySelectorAll('[data-nav-key]');
      const lastRow = rows?.[rows.length - 1];
      let lastMessageInViewport = false;
      if (lastRow && viewport) {
        // 流式 Markdown 按词包 span，短语可能跨三个文本节点。只量最后一句正文，不能把
        // 整行（含撑高用的 padding）、操作按钮、或视口外的文本算成正文可见。
        const phrase = 'Conversation text.';
        const start = lastRow.textContent.lastIndexOf(phrase);
        if (start >= 0) {
          const walker = document.createTreeWalker(lastRow, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          let offset = 0;
          while (walker.nextNode()) {
            const node = walker.currentNode;
            const end = offset + node.length;
            if (offset <= start && start < end) range.setStart(node, start - offset);
            if (end >= start + phrase.length) {
              range.setEnd(node, start + phrase.length - offset);
              lastMessageInViewport = [...range.getClientRects()].some(rect =>
                rect.width > 0 && rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom &&
                rect.right > viewport.left && rect.left < viewport.right);
              break;
            }
            offset = end;
          }
        }
      }
      results.push({
        key, longIndex, count, maxHeight, firstVisibleMs,
        height: scroller?.scrollHeight,
        bottomGap: scroller ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop : null,
        lastMessageVisible: scroller?.innerText.includes(key + ' message ' + (count - 1)),
        lastMessageInViewport,
      });
    }
    return results;
  } finally {
    if (resizeTimer !== null) clearInterval(resizeTimer);
    root.unmount();
    host.remove();
  }
})()`;

const output = execFileSync(
  process.execPath,
  ['.agents/skills/enso-cdp/scripts/cdp.mjs', 'eval', expression],
  { encoding: 'utf8', timeout: 30_000 }
);
const results = JSON.parse(output);
console.table(results);
for (const result of results) {
  assert.ok(result.maxHeight < 36_000, `${result.key}: first-row height inflated the entire list`);
  assert.ok(
    result.firstVisibleMs !== null && result.firstVisibleMs < 1500,
    `${result.key}: timeline stayed hidden while layout kept changing`
  );
  assert.ok(result.lastMessageVisible, `${result.key}: last message is missing`);
  assert.ok(
    result.lastMessageInViewport,
    `${result.key}: last message text is outside the viewport`
  );
  assert.ok(
    result.bottomGap !== null && result.bottomGap <= 40,
    `${result.key}: not pinned to bottom`
  );
}
