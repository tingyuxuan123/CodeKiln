/**
 * Muse 风格页面运行覆层：
 * - 四周暗色圆角边框 + 柔和蓝紫内光晕（内联 !important + 始终置顶，不被 ElementUI/AntD 抽屉压盖）
 * - 顶部中央贴边「灵动岛」状态胶囊（头像 + 助手名 + 实时状态 + × 立即接管）
 * - 实时平滑滑行的 AI 蓝色光标 + 点击扩散波纹 + 输入态脉动徽章
 * - 兼容扩展热重载：自动清理上一代扩展遗留的旧 DOM 节点与监听器，避免卡死。
 */

const HOST_ID = 'codekiln-companion-overlay-host';
const CLEANUP_KEY = '__codekilnCompanionOverlayCleanup';

type PointerCueKind = 'move' | 'click' | 'fill' | 'drag';

interface OverlayPointerPayload {
  x: number;
  y: number;
  kind: PointerCueKind;
}

interface OverlayStateMessage {
  type: 'codekiln_overlay_state';
  active: boolean;
  capture?: boolean;
  assistantName?: string;
  avatarEmoji?: string;
  label?: string;
  pointer?: OverlayPointerPayload | null;
}

const HOST_INLINE_STYLE =
  'all:initial!important;position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;z-index:2147483647!important;pointer-events:none!important;overflow:hidden!important;display:block!important;';

const OVERLAY_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  pointer-events: none;
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
}

.ck-shell {
  position: fixed;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  transition: opacity 160ms ease;
}

.ck-shell.active {
  opacity: 1;
}

/* Muse-style dark outer bezel with rounded inner viewport corners + soft indigo glow */
.ck-bezel {
  position: fixed;
  inset: 0;
  box-sizing: border-box;
  border: 4px solid #090b10;
  pointer-events: none;
}

.ck-inner-glow {
  position: fixed;
  inset: 3px;
  border-radius: 14px;
  pointer-events: none;
  box-shadow:
    0 0 0 12px #090b10,
    inset 0 0 0 1.5px rgba(96, 165, 250, 0.55),
    inset 0 0 22px rgba(79, 70, 229, 0.28);
  animation: ck-aura 2.6s ease-in-out infinite;
}

@keyframes ck-aura {
  0%, 100% {
    box-shadow:
      0 0 0 12px #090b10,
      inset 0 0 0 1.5px rgba(96, 165, 250, 0.5),
      inset 0 0 18px rgba(79, 70, 229, 0.22);
  }
  50% {
    box-shadow:
      0 0 0 12px #090b10,
      inset 0 0 0 2px rgba(129, 140, 248, 0.78),
      inset 0 0 28px rgba(59, 130, 246, 0.36);
  }
}

/* Muse-style top-center Dynamic Island / Notch flush with the top bezel */
.ck-notch {
  position: fixed;
  top: 0;
  left: 50%;
  transform: translateX(-50%) translateY(-100%);
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 228px;
  max-width: min(420px, calc(100vw - 48px));
  height: 40px;
  padding: 0 12px 2px 10px;
  border-radius: 0 0 18px 18px;
  background: #090b10;
  color: #f8fafc;
  box-shadow: 0 10px 26px rgba(9, 11, 16, 0.36);
  pointer-events: none;
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
  font-size: 13px;
  line-height: 1;
}

.ck-shell.active .ck-notch {
  transform: translateX(-50%) translateY(0);
}

.ck-avatar {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: linear-gradient(135deg, #3b82f6, #6366f1 55%, #8b5cf6);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  flex-shrink: 0;
  box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.2);
}

.ck-text {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.ck-name {
  font-weight: 600;
  color: #ffffff;
  white-space: nowrap;
}

.ck-label {
  color: #cbd5e1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ck-close {
  pointer-events: none;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: #94a3b8;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 15px;
  line-height: 1;
  flex-shrink: 0;
  transition: background 140ms ease, color 140ms ease;
}

.ck-shell.active .ck-close {
  pointer-events: auto;
}

.ck-close:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

/* Gliding AI cursor pointer + click ripple + input halo */
.ck-ring {
  position: fixed;
  left: 0;
  top: 0;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  border: 2.5px solid #3b82f6;
  background: rgba(59, 130, 246, 0.22);
  pointer-events: none;
  opacity: 0;
}

.ck-pointer {
  position: fixed;
  left: 0;
  top: 0;
  pointer-events: none;
  opacity: 0;
  transform-origin: 2px 2px;
  filter: drop-shadow(0 3px 6px rgba(15, 23, 42, 0.32));
  transition: opacity 150ms ease;
}

.ck-pointer.visible {
  opacity: 1;
}

.ck-badge {
  position: absolute;
  left: 16px;
  top: 18px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 4px 10px 10px 10px;
  background: linear-gradient(135deg, #2563eb, #4f46e5);
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  box-shadow: 0 3px 10px rgba(37, 99, 235, 0.35);
}

.ck-badge.is-fill {
  background: linear-gradient(135deg, #0ea5e9, #4f46e5);
}

.ck-badge.flip-left {
  left: auto;
  right: 14px;
  border-radius: 10px 4px 10px 10px;
}

.ck-badge.flip-above {
  top: -28px;
}

.ck-typing-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: #bfdbfe;
  animation: ck-blink 0.9s ease-in-out infinite;
}

@keyframes ck-blink {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.75); }
}
`;

// Clean up any previous injection in the same page before registering fresh listeners.
const prevCleanup = (globalThis as Record<string, unknown>)[CLEANUP_KEY];
if (typeof prevCleanup === 'function') {
  try {
    (prevCleanup as () => void)();
  } catch {
    // Ignore errors from stale context.
  }
}

// On extension reload the old isolated world can be gone while its DOM is still visible.
// Clean it before even a first hide-for-screenshot request can receive an acknowledgement.
for (const stale of document.querySelectorAll(`#${HOST_ID}`)) stale.remove();

let activeOverlay = false;
let escapeDeadline = 0;
let hostEl: HTMLDivElement | null = null;
let shellEl: HTMLDivElement | null = null;
let stopButton: HTMLButtonElement | null = null;
let avatarEl: HTMLSpanElement | null = null;
let nameEl: HTMLSpanElement | null = null;
let labelEl: HTMLSpanElement | null = null;
let pointerEl: HTMLDivElement | null = null;
let pointerBadgeEl: HTMLDivElement | null = null;
let ringEl: HTMLDivElement | null = null;
let lastPointerPos: { x: number; y: number } | null = null;
let currentAssistantName = '小满';

function ensureElements(): void {
  if (hostEl?.isConnected && shellEl) {
    // Keep overlay host as the very last child of documentElement so it paints above dynamic drawers/modals.
    if (document.documentElement.lastElementChild !== hostEl) {
      document.documentElement.appendChild(hostEl);
    }
    return;
  }

  hostEl = document.createElement('div');
  hostEl.id = HOST_ID;
  hostEl.style.cssText = HOST_INLINE_STYLE;
  const shadow = hostEl.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = OVERLAY_CSS;

  shellEl = document.createElement('div');
  shellEl.className = 'ck-shell';

  const bezel = document.createElement('div');
  bezel.className = 'ck-bezel';

  const innerGlow = document.createElement('div');
  innerGlow.className = 'ck-inner-glow';

  const notch = document.createElement('div');
  notch.className = 'ck-notch';

  avatarEl = document.createElement('span');
  avatarEl.className = 'ck-avatar';
  avatarEl.textContent = '✨';

  const textWrap = document.createElement('span');
  textWrap.className = 'ck-text';

  nameEl = document.createElement('span');
  nameEl.className = 'ck-name';
  nameEl.textContent = currentAssistantName;

  labelEl = document.createElement('span');
  labelEl.className = 'ck-label';
  labelEl.textContent = '工作中...';

  textWrap.append(nameEl, labelEl);

  const closeBtn = document.createElement('button');
  stopButton = closeBtn;
  closeBtn.tabIndex = -1;
  closeBtn.type = 'button';
  closeBtn.className = 'ck-close';
  closeBtn.title = '停止并接管 (Esc)';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    event.stopPropagation();
    requestTakeover('user-stop');
  });

  notch.append(avatarEl, textWrap, closeBtn);

  ringEl = document.createElement('div');
  ringEl.className = 'ck-ring';

  pointerEl = document.createElement('div');
  pointerEl.className = 'ck-pointer';

  const svgNS = 'http://www.w3.org/2000/svg';
  const arrow = document.createElementNS(svgNS, 'svg');
  arrow.setAttribute('width', '22');
  arrow.setAttribute('height', '26');
  arrow.setAttribute('viewBox', '0 0 22 26');

  const defs = document.createElementNS(svgNS, 'defs');
  const grad = document.createElementNS(svgNS, 'linearGradient');
  grad.setAttribute('id', 'ck-cursor-grad');
  grad.setAttribute('x1', '0%');
  grad.setAttribute('y1', '0%');
  grad.setAttribute('x2', '100%');
  grad.setAttribute('y2', '100%');
  const s1 = document.createElementNS(svgNS, 'stop');
  s1.setAttribute('offset', '0%');
  s1.setAttribute('stop-color', '#3b82f6');
  const s2 = document.createElementNS(svgNS, 'stop');
  s2.setAttribute('offset', '100%');
  s2.setAttribute('stop-color', '#4f46e5');
  grad.append(s1, s2);
  defs.append(grad);

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', 'M2 2 L19.5 13.2 L11 14.8 L6.8 23.2 Z');
  path.setAttribute('fill', 'url(#ck-cursor-grad)');
  path.setAttribute('stroke', '#ffffff');
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linejoin', 'round');

  arrow.append(defs, path);

  pointerBadgeEl = document.createElement('div');
  pointerBadgeEl.className = 'ck-badge';

  pointerEl.append(arrow, pointerBadgeEl);
  shellEl.append(bezel, innerGlow, ringEl, pointerEl, notch);
  shadow.append(style, shellEl);
  document.documentElement.appendChild(hostEl);
}

function renderPointer(pointer: OverlayPointerPayload): void {
  if (!pointerEl || !pointerBadgeEl || !ringEl) return;
  const x = Math.max(0, Math.min(window.innerWidth - 2, pointer.x));
  const y = Math.max(0, Math.min(window.innerHeight - 2, pointer.y));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const destination = `translate(${x - 2}px, ${y - 2}px)`;
  const origin = lastPointerPos
    ? `translate(${lastPointerPos.x - 2}px, ${lastPointerPos.y - 2}px)`
    : destination;
  lastPointerPos = { x, y };

  for (const el of [pointerEl, ringEl]) {
    for (const anim of el.getAnimations()) anim.cancel();
  }

  pointerEl.classList.add('visible');
  pointerEl.style.transform = destination;

  const flipLeft = x + 110 > window.innerWidth;
  const flipAbove = y + 48 > window.innerHeight;
  pointerBadgeEl.className = [
    'ck-badge',
    pointer.kind === 'fill' ? 'is-fill' : '',
    flipLeft ? 'flip-left' : '',
    flipAbove ? 'flip-above' : '',
  ]
    .filter(Boolean)
    .join(' ');

  pointerBadgeEl.textContent = '';
  if (pointer.kind === 'fill') {
    const dot = document.createElement('span');
    dot.className = 'ck-typing-dot';
    const txt = document.createElement('span');
    txt.textContent = '输入中…';
    pointerBadgeEl.append(dot, txt);
  } else {
    pointerBadgeEl.textContent =
      pointer.kind === 'click'
        ? `${currentAssistantName} · 点击`
        : pointer.kind === 'drag'
          ? `${currentAssistantName} · 拖拽`
          : currentAssistantName;
  }

  const glideMs = reduced || origin === destination || pointer.kind === 'drag' ? 0 : 210;
  if (glideMs > 0) {
    pointerEl.animate([{ transform: origin }, { transform: destination }], {
      duration: glideMs,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    });
  }

  if (pointer.kind === 'click' || pointer.kind === 'fill') {
    ringEl.style.left = `${x - 17}px`;
    ringEl.style.top = `${y - 17}px`;
    ringEl.animate(
      [
        { opacity: 0.95, transform: reduced ? 'none' : 'scale(0.35)' },
        { opacity: 0, transform: reduced ? 'none' : 'scale(1.85)' },
      ],
      {
        duration: 540,
        delay: glideMs,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
      }
    );
    if (!reduced) {
      pointerEl.animate(
        [
          { transform: `${destination} scale(1)` },
          { transform: `${destination} scale(0.84)`, offset: 0.4 },
          { transform: `${destination} scale(1)` },
        ],
        {
          duration: 220,
          delay: glideMs,
          easing: 'ease-out',
        }
      );
    }
  }
}

function hidePointer(): void {
  pointerEl?.classList.remove('visible');
  lastPointerPos = null;
}

function applyOverlayState(payload: OverlayStateMessage): void {
  activeOverlay = payload.active === true;
  if (shellEl) shellEl.style.visibility = activeOverlay ? '' : 'hidden';
  if (activeOverlay) {
    ensureElements();
    if (payload.assistantName) {
      currentAssistantName = payload.assistantName;
      if (nameEl) nameEl.textContent = payload.assistantName;
    }
    if (avatarEl && payload.avatarEmoji) avatarEl.textContent = payload.avatarEmoji;
    if (labelEl && payload.label) labelEl.textContent = payload.label;
    shellEl?.classList.add('active');
    if (payload.pointer) {
      renderPointer(payload.pointer);
    } else if (payload.pointer === null) {
      hidePointer();
    }
  } else {
    escapeDeadline = 0;
    shellEl?.classList.remove('active');
    hidePointer();
  }
  if (stopButton) stopButton.disabled = !activeOverlay;
}

function requestTakeover(reason: 'user-stop' | 'user-esc'): void {
  if (!activeOverlay || !hostEl?.isConnected) return;
  applyOverlayState({ type: 'codekiln_overlay_state', active: false });
  void chrome.runtime.sendMessage({ type: 'overlay_takeover', reason }).catch(() => {});
}

const onKeyDown = (event: KeyboardEvent) => {
  if (!event.isTrusted || event.repeat || event.key !== 'Escape' || !activeOverlay) return;
  // CDP dispatch also produces trusted events. Ignore exactly one explicitly announced keydown.
  const fromAgent = performance.now() < escapeDeadline;
  escapeDeadline = 0;
  if (!fromAgent) requestTakeover('user-esc');
};

const onMessage = (
  message: unknown,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
): boolean | undefined => {
  if (!message || typeof message !== 'object' || !('type' in message)) return;
  if (message.type === 'codekiln_overlay_escape') {
    escapeDeadline = 'armed' in message && message.armed === true ? performance.now() + 1_000 : 0;
    sendResponse({ ok: true });
    return;
  }
  if (
    message.type !== 'codekiln_overlay_state' ||
    !('active' in message) ||
    typeof message.active !== 'boolean'
  )
    return;
  if ('capture' in message && message.capture === true) {
    // Keep the live shell, pointer, and Esc listener intact. Visibility is not animated:
    // flush style before acknowledging the hide instead of guessing a transition duration.
    if (shellEl) shellEl.style.visibility = message.active ? '' : 'hidden';
    const hidden = !shellEl || getComputedStyle(shellEl).visibility === 'hidden';
    sendResponse({ ok: true, hidden });
    return;
  }
  applyOverlayState(message as OverlayStateMessage);
  sendResponse({ ok: true });
};

window.addEventListener('keydown', onKeyDown, true);
chrome.runtime.onMessage.addListener(onMessage);

(globalThis as Record<string, unknown>)[CLEANUP_KEY] = () => {
  activeOverlay = false;
  window.removeEventListener('keydown', onKeyDown, true);
  try {
    chrome.runtime.onMessage.removeListener(onMessage);
  } catch {
    // Ignore when old extension context is invalidated.
  }
  hostEl?.remove();
  hostEl = null;
  shellEl = null;
  stopButton = null;
};

export {};
