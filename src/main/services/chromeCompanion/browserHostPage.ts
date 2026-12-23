import { randomBytes } from 'node:crypto';
import { actionChanges, type BrowserAction, findActionTarget } from '@shared/browser/actions';
import { pageWaitScript, parseBrowserWait } from '@shared/browser/interactionScripts';
import {
  type PageReadSnapshot,
  parsePageReadSnapshot,
  parseReadRequest,
  readPageSlice,
} from '@shared/browser/reading';
import {
  FIND_PAGE_REF_SOURCE,
  pageActionObservationScript,
  pageReadScript,
} from '@shared/browser/readingScripts';
import {
  type BrowserSnapshot,
  isKnownRef,
  renderSnapshot,
  type SnapshotEntry,
} from '@shared/browser/snapshot';
import type { CompanionTabSummary } from '@shared/chromeCompanion/protocol';
import { parseCompanionViewport } from '@shared/chromeCompanion/viewport';
import { type BrowserRequest, isRecord } from './browserHostRequest';

const META = '({url:location.href, title:document.title, documentId:performance.timeOrigin})';
const MODAL_STEADY_MS = 600;

function waitScript(wait: ReturnType<typeof parseBrowserWait>): string {
  const probe = pageWaitScript(wait);
  if (wait.kind !== 'text') return probe;
  // A positive text match needs one frame. Absence requires all readable frames.
  return `(() => {
    const absent=${wait.state === 'absent' || wait.state === 'hidden'};
    const check = (document) => ${probe};
    const documents = [document];
    let modal=false;
    for (const doc of documents) {
      const value = check(doc);
      if (value === !absent) return value;
      if (value === 'blocked-by-modal') modal=true;
      for (const frame of doc.querySelectorAll('iframe')) {
        if (frame.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true}) === false) continue;
        if (frame.contentDocument?.body) documents.push(frame.contentDocument);
      }
    }
    return modal ? 'blocked-by-modal' : absent;
  })()`;
}

/** Only one session can own the DOM bindings in a Chrome tab at a time. */
export class BrowserTabState {
  generation = 0;
  snapshot?: BrowserSnapshot;
  entries?: SnapshotEntry[];
  read?: { key: string; snapshot: PageReadSnapshot };
  documentId?: number;
  url: string;
  loading: boolean;

  constructor(
    readonly sessionId: string,
    tab: CompanionTabSummary
  ) {
    this.url = tab.url;
    this.loading = tab.loading;
  }

  sync(tab: CompanionTabSummary): void {
    if (tab.url !== this.url || (tab.loading && !this.loading)) this.invalidate();
    this.url = tab.url;
    this.loading = tab.loading;
  }

  invalidate(): void {
    this.generation++;
    this.snapshot = this.entries = this.read = this.documentId = undefined;
  }
}

export class BrowserPage {
  constructor(
    readonly request: BrowserRequest,
    readonly state: BrowserTabState
  ) {}

  async viewport() {
    // Page scripts can override innerWidth/innerHeight. Never use them to authorize a pointer.
    const metrics = await this.request.cdp('Page.getLayoutMetrics', {});
    const layout = isRecord(metrics) && metrics.cssLayoutViewport;
    const size =
      isRecord(layout) &&
      parseCompanionViewport({
        width: layout.clientWidth,
        height: layout.clientHeight,
      });
    if (!size) throw new Error('Chrome CSS viewport is unavailable.');
    return size;
  }

  ref(value: unknown): string {
    const ref = typeof value === 'string' ? value.trim() : '';
    if (!isKnownRef(this.state.snapshot, ref))
      throw new Error('Unknown or stale ref. Run browser_snapshot first.');
    return ref;
  }

  /** Guard in the same JS task as the action: a DOM clone can copy an attribute, not its WeakMap binding. */
  private boundScript(ref: string, body: string, allowAbsent = false): string {
    this.ref(ref);
    return `(() => {
      ${FIND_PAGE_REF_SOURCE}
      if (performance.timeOrigin !== ${this.state.documentId} || location.href !== ${JSON.stringify(this.state.url)}) return 'stale';
      const ref = ${JSON.stringify(ref)};
      const el = findRef(ref);
      if (!el && !${allowAbsent}) return 'stale';
      if (el && (!el.isConnected || window.__ensoBrowserRefs?.get(el) !== ref)) return 'stale';
      for (let doc = el?.ownerDocument; doc && doc !== document;) {
        const frame = doc.defaultView?.frameElement;
        if (!frame?.isConnected || frame.contentDocument !== doc) return 'stale';
        doc = frame.ownerDocument;
      }
      ${body}
    })()`;
  }

  async bound(ref: string, body: string, dispatch = false, allowAbsent = false): Promise<unknown> {
    const outcome = await this.request.evaluate(this.boundScript(ref, body, allowAbsent), dispatch);
    this.ref(ref);
    if (outcome === 'stale')
      throw new Error('Stale element ref or document. Run browser_snapshot again.');
    return outcome;
  }

  async run(script: string, ref?: string): Promise<void> {
    const outcome = ref
      ? await this.bound(ref, `return ${script};`, true)
      : await this.request.evaluate(script, true);
    if (outcome !== 'ok')
      throw new Error(
        `Chrome action failed: ${typeof outcome === 'string' ? outcome : 'invalid result'}`
      );
  }

  private async scan(
    script: string,
    id: string,
    ref?: string
  ): Promise<{ url: string; title: string; read: PageReadSnapshot }> {
    const generation = this.state.generation;
    const expression = `(async () => {
      const result = await ${script};
      return {...result, ...${META}};
    })()`;
    const raw = ref
      ? await this.bound(ref, `return ${expression};`)
      : await this.request.evaluate(expression);
    if (generation !== this.state.generation)
      throw new Error('Chrome document changed while reading; run browser_snapshot again.');
    if (
      !isRecord(raw) ||
      typeof raw.url !== 'string' ||
      typeof raw.title !== 'string' ||
      typeof raw.documentId !== 'number'
    )
      throw new Error('Invalid Chrome document metadata');
    const read = parsePageReadSnapshot(raw, id);
    if (this.state.documentId !== raw.documentId || this.state.url !== raw.url)
      this.state.invalidate();
    this.state.url = raw.url;
    this.state.documentId = raw.documentId;
    return { url: raw.url, title: raw.title, read };
  }

  async read(kind: 'text' | 'elements', params: Record<string, unknown>) {
    const req = parseReadRequest(params);
    if (!req.cursor && req.ref !== undefined) req.ref = this.ref(req.ref);
    const key = JSON.stringify([kind, req.scope ?? 'viewport', req.ref, req.role, req.text]);
    const { state } = this;
    if (req.cursor) {
      const meta = await this.request.evaluate(META);
      if (!isRecord(meta) || meta.documentId !== state.documentId || meta.url !== state.url)
        state.invalidate();
      if (!state.read || state.read.key !== key) throw new Error('Stale or invalid read cursor');
    } else {
      const id = randomBytes(8).toString('hex');
      const { read, url, title } = await this.scan(
        pageReadScript(req, id, { collectElements: kind === 'elements' }),
        id,
        req.ref
      );
      if (kind === 'elements') {
        state.entries = read.entries;
        state.snapshot = { url, title, refs: [], text: '' };
      }
      state.read = { key, snapshot: read };
    }
    const slice = readPageSlice(state.read.snapshot, req, kind);
    if ('entries' in slice && state.snapshot) {
      const known = new Set(state.snapshot.refs);
      for (const entry of slice.entries) if (entry.ref) known.add(entry.ref);
      state.snapshot.refs = [...known];
    }
    return { tabId: String(this.request.tabId), ...slice };
  }

  private async observe(settle: boolean): Promise<BrowserSnapshot> {
    const { state } = this;
    const id = randomBytes(8).toString('hex');
    const script = pageActionObservationScript(id, state.snapshot?.refs ?? [], settle);
    const { read, url, title } = await this.scan(script, id);
    state.read = undefined;
    state.entries = read.text
      ? [{ role: 'text', name: read.text, depth: 0 }, ...read.entries]
      : read.entries;
    state.snapshot = renderSnapshot({ url, title }, state.entries);
    return state.snapshot;
  }

  async snapshot(settle = false) {
    const snap = await this.observe(settle);
    return {
      tabId: String(this.request.tabId),
      url: snap.url,
      title: snap.title,
      snapshot: snap.text,
    };
  }

  async changes(before: readonly SnapshotEntry[] | undefined) {
    const known = new Set(this.state.snapshot?.refs);
    const snap = await this.observe(true);
    const diff = actionChanges(before, this.state.entries ?? []);
    // Never authorize unseen refs from an omitted part of a delta.
    snap.refs = snap.refs.filter((ref) => known.has(ref) || diff.refs.includes(ref));
    return {
      tabId: String(this.request.tabId),
      url: snap.url,
      title: snap.title,
      changes: diff.text,
      observation: diff.text,
    };
  }

  async target(step: BrowserAction): Promise<string> {
    if (!step.target) return this.ref(step.ref);
    const known = new Set(this.state.snapshot?.refs);
    const snap = await this.observe(false);
    snap.refs = snap.refs.filter((ref) => known.has(ref));
    const ref = findActionTarget(this.state.entries ?? [], step);
    if (!ref) throw new Error('Target not found. Run browser_snapshot again.');
    if (!known.has(ref)) snap.refs.push(ref);
    return ref;
  }

  async wait(params: unknown): Promise<void> {
    const wait = parseBrowserWait(params);
    const ref = wait.kind === 'element' ? this.ref(wait.ref) : undefined;
    const script = waitScript(ref ? { ...wait, ref } : wait);
    const deadline = Date.now() + wait.timeoutMs;
    const timeout = `Browser wait timed out after ${wait.timeoutMs}ms`;
    const timer = setTimeout(() => this.request.abort(timeout), wait.timeoutMs);
    let blockedSince: number | undefined;
    try {
      do {
        const result = ref
          ? await this.bound(ref, `return ${script};`, false, true)
          : await this.request.evaluate(script);
        if (Date.now() >= deadline) throw new Error(timeout);
        if (result === true) return;
        if (result === 'blocked-by-modal') {
          blockedSince ??= Date.now();
          if (Date.now() - blockedSince >= MODAL_STEADY_MS)
            throw new Error(
              'Browser wait interrupted by a blocking dialog/modal. Run browser_snapshot.'
            );
        } else blockedSince = undefined;
        await this.request.delay(Math.min(100, Math.max(1, deadline - Date.now())));
      } while (Date.now() < deadline);
      throw new Error(timeout);
    } finally {
      clearTimeout(timer);
    }
  }
}
