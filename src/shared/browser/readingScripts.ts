import type { ReadRequest } from './reading';

/** Snapshot, reads and action targeting must describe the same control by the same name. */
export const PAGE_CONTROL_NAME_SOURCE = `const nameOf = (el) => {
  const clean = (text) => (text || '').replace(/\\s+/g, ' ').trim();
  const aria = clean(el.getAttribute('aria-label'));
  if (aria) return aria;
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const root = el.getRootNode();
    const text = clean(labelledBy.split(/\\s+/).map((id) =>
      (root.getElementById?.(id) || el.ownerDocument.getElementById(id))?.textContent || ''
    ).join(' '));
    if (text) return text;
  }
  if (el.labels && el.labels.length) {
    const text = clean(Array.from(el.labels).map((label) => label.textContent || '').join(' '));
    if (text) return text;
  }
  const tag = el.tagName.toLowerCase();
  const type = (el.type || '').toLowerCase();
  if (tag === 'input' && /^(submit|button|reset)$/.test(type)) return clean(el.value);
  if (tag === 'input' || tag === 'textarea') return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name'));
  return clean(el.getAttribute('alt') || el.getAttribute('title') || el.innerText || el.textContent);
};`;

/** Detect custom clickable controls in Vue/React/H5 apps without flooding snapshots. */
export const PAGE_INTERACTIVE_HELPER_SOURCE = `const hasFrameworkClick = (el) => {
  if (el._vei && (el._vei.onClick || el._vei.onTap || el._vei.onTouchend || el._vei.onPointerup)) return true;
  if (el.__vue__ && el.__vue__.$listeners && el.__vue__.$listeners.click) return true;
  for (const k of Object.keys(el)) {
    if (k.startsWith('__reactProps$') && typeof el[k]?.onClick === 'function') return true;
  }
  return false;
};
const isCompactControlBox = (el, r) => {
  const vw = typeof innerWidth === 'number' && innerWidth > 0 ? innerWidth : 1280;
  const vh = typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 800;
  return r.width * r.height <= vw * vh * 0.7;
};
const hiddenLabelControl = (el, visibleFn) => {
  if (el.tagName.toLowerCase() !== 'label') return null;
  const ctrl = el.control || el.querySelector('input,select,textarea');
  if (!ctrl || /^(hidden|file)$/.test((ctrl.type || '').toLowerCase())) return null;
  return visibleFn(ctrl) ? null : ctrl;
};`;

export const FIND_PAGE_REF_SOURCE = `const findRef = (ref, root = document) => {
  if (root === document) {
    const cached = typeof window !== 'undefined' ? window.__ensoRefToEl?.get(ref)?.deref?.() : null;
    if (cached && cached.isConnected && cached.getAttribute('data-enso-ref') === ref) return cached;
  }
  const own = root.querySelector('[data-enso-ref=' + JSON.stringify(ref) + ']');
  if (own) return own;
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) { const found = findRef(ref, el.shadowRoot); if (found) return found; }
    if (el.tagName === 'IFRAME') { try { if (el.contentDocument) { const found = findRef(ref, el.contentDocument); if (found) return found; } } catch {} }
  }
  return null;
};`;

export function pageReadScript(
  request: ReadRequest,
  snapshotId: string,
  options?: { compact?: boolean; preserveRefs?: readonly string[]; collectElements?: boolean }
): string {
  return `(() => {
    ${FIND_PAGE_REF_SOURCE}
    ${PAGE_CONTROL_NAME_SOURCE}
    ${PAGE_INTERACTIVE_HELPER_SOURCE}
    const request = ${JSON.stringify(request)};
    const snapshotId = ${JSON.stringify(snapshotId)};
    const compact = ${options?.compact === true};
    const collectElements = ${options?.collectElements !== false};
    const preserve = new Set(${JSON.stringify(options?.preserveRefs ?? [])});
    const used = new Set();
    const bindings = collectElements ? (window.__ensoBrowserRefs || (window.__ensoBrowserRefs = new WeakMap())) : null;
    const entries = [], words = [], diagnostics = [], pendingRefs = [];
    const styleCache = new WeakMap();
    const visCache = new WeakMap();
    let count = 0, length = 0, scanned = 0, truncated = false;
    const styleOf = (el) => {
      let s = styleCache.get(el);
      if (!s) { s = getComputedStyle(el); styleCache.set(el, s); }
      return s;
    };
    const visible = (el) => {
      const cached = visCache.get(el);
      if (cached !== undefined) return cached;
      let ok = false;
      if (!el.closest('[aria-hidden="true"],[inert],script,style,noscript,template')) {
        const style = styleOf(el);
        if (style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0') {
          if (typeof el.checkVisibility !== 'function' || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
            const r = el.getBoundingClientRect();
            ok = r.width > 0 && r.height > 0 && (request.scope === 'document' || (r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth));
          }
        }
      }
      visCache.set(el, ok);
      return ok;
    };
    const walk = (root) => {
      for (const node of Array.from(root.childNodes || [])) {
        if (++scanned > (compact ? 10000 : 30000) || length >= (compact ? 8000 : 500000) || entries.length >= (compact ? 400 : 5000)) { truncated = true; return; }
        if (node.nodeType === 3) {
          const text = (node.textContent || '').replace(/\\s+/g, ' ').trim();
          const parent = node.parentElement;
          if (text && parent && visible(parent) && !parent.closest('textarea,input,[contenteditable="true"]')) { words.push(text.slice(0, 500000 - length)); length += text.length + 1; }
          continue;
        }
        if (node.nodeType !== 1) continue;
        const el = node;
        const tag = el.tagName.toLowerCase();
        if (/^(script|style|noscript|template)$/.test(tag) || el.id === 'enso-browser-lock-overlay' || el.id === 'enso-design-mode-root') continue;
        if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) continue;
        const elStyle = styleOf(el);
        if (elStyle.display === 'none') continue;
        if (collectElements && visible(el) && !/^(hidden|file)$/.test(el.type || '')) {
          const nativeMatch = el.matches('a,button,input,select,textarea,summary,[role],[tabindex],[contenteditable="true"],[onclick]');
          const labelCtrl = !nativeMatch ? hiddenLabelControl(el, visible) : null;
          let customClickable = false;
          if (!nativeMatch && !labelCtrl) {
            const fwClick = hasFrameworkClick(el);
            const ptrClick = !fwClick && elStyle.cursor === 'pointer' && !(el.parentElement && styleOf(el.parentElement).cursor === 'pointer') && !el.querySelector('a,button,input,select,textarea');
            if (fwClick || ptrClick) {
              const rect = el.getBoundingClientRect();
              const textLen = (nameOf(el) || '').length;
              if (isCompactControlBox(el, rect) && textLen > 0 && textLen <= 120) {
                customClickable = true;
              }
            }
          }
          if (nativeMatch || labelCtrl || customClickable) {
            let role = el.getAttribute('role') || ({ a: 'link', button: 'button', select: 'combobox', textarea: 'textbox', summary: 'button' }[tag]) || (customClickable ? (el.hasAttribute('aria-checked') ? 'checkbox' : 'button') : 'generic');
            if (tag === 'input') role = /^(checkbox|radio)$/.test(el.type) ? el.type : /^(button|submit|reset)$/.test(el.type) ? 'button' : 'textbox';
            if (labelCtrl) {
              const ct = (labelCtrl.type || '').toLowerCase();
              role = /^(checkbox|radio)$/.test(ct) ? ct : 'button';
            }
            const name = nameOf(el).slice(0, 500);
            const previous = el.getAttribute('data-enso-ref');
            const ref = preserve.has(previous) && bindings.get(el) === previous && !used.has(previous) ? previous : 'e' + snapshotId + '_' + (++count);
            used.add(ref);
            pendingRefs.push([el, ref, previous]);
            const kind = tag === 'select' ? 'select' : /^(textbox|searchbox|spinbutton)$/.test(role) || el.isContentEditable ? 'fill' : 'click';
            const entry = { ref, role, name, depth: 0, kind };
            if (tag === 'input' && el.type !== 'password' && el.type !== 'file') entry.value = /^(checkbox|radio)$/.test(el.type) ? (el.checked ? 'checked' : '') : (el.value || '').slice(0, 200);
            if (labelCtrl && /^(checkbox|radio)$/.test((labelCtrl.type || '').toLowerCase())) {
              const isChecked = typeof labelCtrl.checked === 'boolean' ? labelCtrl.checked : labelCtrl.hasAttribute('checked');
              entry.value = isChecked ? 'checked' : '';
            }
            if (tag === 'textarea' || el.isContentEditable) entry.value = (el.value || el.innerText || '').slice(0, 200);
            if (tag === 'select') entry.value = Array.from(el.selectedOptions || []).map((o) => o.textContent).join(', ').slice(0, 200);
            entries.push(entry);
          }
        }
        walk(el);
        if (el.shadowRoot) walk(el.shadowRoot);
        if (tag === 'iframe') {
          try { if (el.contentDocument?.body) walk(el.contentDocument.body); else diagnostics.push('Frame content unavailable (cross-origin or not loaded)'); }
          catch { diagnostics.push('Cross-origin frame skipped'); }
        }
      }
    };
    const root = request.ref ? findRef(request.ref) : document.body;
    if (!root) return { entries: [], text: '', diagnostics: ['Element ref is stale or document is not ready'], truncated: false };
    walk(root);
    if (collectElements && pendingRefs.length) {
      const refMap = window.__ensoRefToEl || (window.__ensoRefToEl = new Map());
      if (refMap.size > 4000) refMap.clear();
      const hasWeakRef = typeof WeakRef === 'function';
      for (const [el, ref, previous] of pendingRefs) {
        bindings.set(el, ref);
        if (previous !== ref) el.setAttribute('data-enso-ref', ref);
        if (hasWeakRef) refMap.set(ref, new WeakRef(el));
      }
    }
    return { entries, text: words.join(' ').slice(0, compact ? 2000 : 500000), diagnostics: diagnostics.slice(0, 50), truncated };
  })()`;
}

export const PAGE_ACTION_SETTLE_SCRIPT = `new Promise((resolve) => {
      let quiet, deadline;
      const finish = () => { clearTimeout(quiet); clearTimeout(deadline); observer.disconnect(); resolve(); };
      const reset = () => { clearTimeout(quiet); quiet = setTimeout(() => { if (document.readyState === 'loading') reset(); else finish(); }, 100); };
      const observer = new MutationObserver(() => reset());
      observer.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['hidden', 'disabled', 'open', 'value', 'aria-expanded', 'aria-hidden', 'aria-disabled', 'aria-selected', 'aria-checked', 'aria-busy', 'role'],
      });
      deadline = setTimeout(finish, 1000);
      reset();
    })`;

/** One renderer round trip: short DOM quiet period, then a bounded viewport read. */
export function pageActionObservationScript(
  snapshotId: string,
  preserveRefs: readonly string[],
  settle: boolean
): string {
  return `(async () => {
    ${settle ? `await ${PAGE_ACTION_SETTLE_SCRIPT};` : ''}
    return ${pageReadScript({ scope: 'viewport' }, snapshotId, { compact: true, preserveRefs })};
  })()`;
}

/** Wait briefly for an initially empty SPA shell (e.g. Vite #app) to mount visible content. */
export const PAGE_WAIT_CONTENT_SCRIPT = `new Promise((resolve) => {
  /* __ensoWaitContent */
  const hasContent = () => {
    const body = document.body;
    if (!body) return false;
    if (body.innerText?.trim()) return true;
    for (const el of body.querySelectorAll('a,button,input,select,textarea,img,canvas,svg,[role]')) {
      if (el.closest('[hidden],[aria-hidden="true"],[inert]')) continue;
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) return true;
    }
    return false;
  };
  if (hasContent()) { resolve(true); return; }
  let deadline;
  const finish = (ok) => { clearTimeout(deadline); observer.disconnect(); resolve(ok); };
  const observer = new MutationObserver(() => { if (hasContent()) finish(true); });
  observer.observe(document.documentElement || document, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'inert'],
  });
  deadline = setTimeout(() => finish(hasContent()), 2000);
})`;

/**
 * Fallback target lookup for delegated-click / plain-div H5 controls (e.g. modal "同意" buttons)
 * not captured by standard interactive selectors. Only matches compact visible leaf-ish nodes.
 */
export function pageFindFallbackTargetScript(
  target: { target: string; nth?: number },
  snapshotId: string
): string {
  return `(() => {
    /* __ensoFallbackTarget */
    const wanted = ${JSON.stringify(target.target)}.replace(/\\s+/g, ' ').trim().toLowerCase();
    if (!wanted) return null;
    const nth = ${JSON.stringify(target.nth ?? null)};
    const fbId = ${JSON.stringify(snapshotId)};
    const compactHan = (text) => text.replace(/(?<=\\p{Script=Han})\\s+(?=\\p{Script=Han})/gu, '');
    const wantedCompact = compactHan(wanted);
    const vw = typeof innerWidth === 'number' && innerWidth > 0 ? innerWidth : 1280;
    const vh = typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 800;
    const exact = [], compact = [];
    const visible = (el) => {
      if (el.closest('[aria-hidden="true"],[inert],script,style,noscript,template')) return false;
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw && r.width * r.height <= vw * vh * 0.5;
    };
    const root = document.body;
    if (!root) return null;
    let scanned = 0;
    const walk = (node) => {
      for (const child of Array.from(node.childNodes || [])) {
        if (++scanned > 6000) return;
        if (child.nodeType !== 1) continue;
        const el = child;
        const tag = el.tagName.toLowerCase();
        if (/^(script|style|noscript|template|svg)$/.test(tag) || el.id === 'enso-browser-lock-overlay' || el.id === 'enso-design-mode-root') continue;
        if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) continue;
        if (getComputedStyle(el).display === 'none') continue;
        if (el.children.length <= 2) {
          const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          if (text && text.length <= 120) {
            if (text === wanted && visible(el)) exact.push(el);
            else if (compactHan(text) === wantedCompact && visible(el)) compact.push(el);
          }
        }
        walk(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(root);
    const raw = exact.length > 0 ? exact : compact;
    // Deduplicate ancestor/descendant pairs: keep the innermost matching element.
    const matches = raw.filter((el) => !raw.some((other) => other !== el && el.contains(other)));
    if (matches.length === 0) return null;
    if (!nth && matches.length > 1) return { ambiguous: matches.length };
    const picked = nth ? matches[nth - 1] : matches[0];
    if (!picked) return null;
    const ref = 'e' + fbId + '_1';
    const bindings = window.__ensoBrowserRefs || (window.__ensoBrowserRefs = new WeakMap());
    const refMap = window.__ensoRefToEl || (window.__ensoRefToEl = new Map());
    picked.setAttribute('data-enso-ref', ref);
    bindings.set(picked, ref);
    if (typeof WeakRef === 'function') refMap.set(ref, new WeakRef(picked));
    return { ref };
  })()`;
}
