// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CompanionUiState,
  createInitialCompanionState,
  type PanelToBackgroundMessage,
} from '../background/state';
import { App } from './App';

function listener<T extends (...args: never[]) => void>() {
  const handlers = new Set<T>();
  return {
    addListener: (fn: T) => handlers.add(fn),
    removeListener: (fn: T) => handlers.delete(fn),
    fire: (...args: Parameters<T>) => {
      for (const fn of handlers) fn(...args);
    },
  };
}

function makePort() {
  return {
    name: 'codekiln-sidepanel',
    onMessage: listener<(raw: unknown) => void>(),
    onDisconnect: listener<() => void>(),
    postMessage: vi.fn<(message: PanelToBackgroundMessage) => void>(),
    disconnect: vi.fn(),
  };
}

const tab = (tabId: number) => ({
  tabId,
  windowId: 1,
  title: '页面',
  url: 'https://example.com',
  active: tabId === 2,
  loading: false,
});
const initial = createInitialCompanionState();
const connected: CompanionUiState = {
  ...initial,
  settings: { ...initial.settings, token: 'paired' },
  sessionId: 'session',
  connection: 'connected',
  submitting: false,
};
const working: CompanionUiState = {
  ...connected,
  running: true,
  managedTabs: [tab(1), tab(2)],
  browserActivity: { active: true, turnId: 'turn2', tabId: 2 },
  messages: [1, 2].flatMap((id) => [
    {
      role: 'user',
      content: [{ type: 'text' as const, text: `任务${id}` }],
      companionTurnId: `turn${id}`,
      companionTabId: id,
    },
    {
      role: 'assistant',
      content: [{ type: 'toolCall' as const, name: 'browser_click', id: `tool${id}` }],
    },
  ]),
};

let root: Root;
let port: ReturnType<typeof makePort>;
const emit = (raw: unknown) => act(() => port.onMessage.fire(raw));
const state = (next: CompanionUiState) => emit({ type: 'state', state: next });
const buttons = () => Array.from(document.querySelectorAll('button'));
const findButton = (name: string) =>
  buttons().find((b) => b.title === name || b.textContent === name);
const click = (name: string) => act(() => findButton(name)!.click());
const composer = () => document.querySelector('textarea')!;
function type(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function enter() {
  composer().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}
const sent = () => port.postMessage.mock.calls.map(([msg]) => msg);
const prompts = () => sent().filter((msg) => msg.type === 'send_prompt');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  port = makePort();
  vi.stubGlobal('chrome', { runtime: { connect: () => port } });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
  act(() => root.render(createElement(App)));
  state(connected);
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Side Panel port and composer', () => {
  it('gates Enter, buttons and suggestions together and clears only the acknowledged draft', () => {
    type(composer(), '草稿');
    act(() => {
      enter();
      findButton('发送')!.click();
      findButton('看看这个页面讲了什么')!.click();
    });
    expect(prompts()).toHaveLength(1);
    const first = prompts()[0]!;
    expect(first.requestId).toBeTruthy();
    expect(composer().value).toBe('草稿');
    expect(findButton('发送')!.disabled).toBe(true);
    expect(findButton('看看这个页面讲了什么')!.disabled).toBe(true);
    emit({ type: 'prompt_result', requestId: 'stale', ok: true });
    expect(composer().value).toBe('草稿');
    emit({ type: 'prompt_result', requestId: first.requestId, ok: false });
    expect(composer().value).toBe('草稿');
    click('发送');
    type(composer(), '另一个草稿');
    emit({ type: 'prompt_result', requestId: prompts()[1]!.requestId, ok: true });
    expect(composer().value).toBe('另一个草稿');
    click('看看这个页面讲了什么');
    emit({ type: 'prompt_result', requestId: prompts()[2]!.requestId, ok: true });
    expect(composer().value).toBe('另一个草稿');
    click('发送');
    emit({ type: 'prompt_result', requestId: prompts()[3]!.requestId, ok: true });
    expect(composer().value).toBe('');
  });

  it('blocks every prompt path during submission or execution, and ignores malformed snapshots', () => {
    type(composer(), '下一条');
    for (const busy of [{ running: true }, { submitting: true }]) {
      state({ ...connected, ...busy });
      act(enter);
      findButton('看看这个页面讲了什么')?.click();
      expect(prompts()).toHaveLength(0);
      expect(composer().value).toBe('下一条');
    }
    emit({ type: 'state', state: { ...connected, running: 'no' } });
    expect(findButton('发送')?.disabled).toBe(true);
  });

  it('invalidates the old port and unlocks an unsent draft on reconnect, then clears it on new chat', () => {
    vi.useFakeTimers();
    type(composer(), '待确认');
    click('发送');
    const old = port;
    const result = { type: 'prompt_result', requestId: prompts()[0]!.requestId, ok: true };
    act(() => old.onDisconnect.fire());
    expect(composer().disabled).toBe(true);
    port = makePort();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    state(connected);
    act(() => old.onMessage.fire(result));
    emit(result);
    expect(composer().value).toBe('待确认');
    expect(findButton('发送')!.disabled).toBe(false);
    click('新建对话');
    expect(composer().value).toBe('');
  });

  it('never hydrates or saves the paired token placeholder', () => {
    click('连接与助手设置');
    const token = document.querySelector<HTMLInputElement>('input[type=password]')!;
    expect(token.value).toBe('');
    click('保存并连接');
    expect(sent().at(-1)).toEqual({
      type: 'save_settings',
      patch: {
        assistantName: initial.settings.assistantName,
        avatarEmoji: initial.settings.avatarEmoji,
      },
    });
  });

  it('prevents oversize prompts and answers that the background cannot accept', () => {
    expect(composer().maxLength).toBe(200_000);
    type(composer(), 'a'.repeat(200_001));
    act(enter);
    expect(prompts()).toHaveLength(0);
    state({ ...working, pendingAsks: [{ requestId: 'q', question: '问题' }] });
    expect(document.querySelector<HTMLInputElement>('main input[type=text]')!.maxLength).toBe(
      50_000
    );
  });

  it('invalidates local work immediately on new chat, even before a batched snapshot arrives', () => {
    type(composer(), '旧草稿');
    click('发送');
    const oldRequestId = prompts()[0]!.requestId;
    state({ ...working, pendingAsks: [{ requestId: 'q', question: '旧问题' }] });
    click('新建对话');
    expect(document.querySelector('main input[type=text]')).toBeNull();
    expect(findButton('打开标签页')).toBeUndefined();
    type(composer(), '新草稿');
    emit({ type: 'prompt_result', requestId: oldRequestId, ok: true });
    expect(composer().value).toBe('新草稿');
  });
});

describe('Side Panel turn and request ownership', () => {
  it('opens the historical tab only and shows a closed notice when it is no longer managed', () => {
    state(working);
    click('打开标签页');
    expect(sent().at(-1)).toEqual({ type: 'focus_tab', tabId: 1 });
    state({ ...working, managedTabs: [tab(2)] });
    expect(document.body.textContent).toContain('已关闭');
    expect(buttons().filter((b) => b.textContent === '打开标签页')).toHaveLength(1);
  });

  it('merges preview frames only into their matching live turn and tab', () => {
    state(working);
    const frame = {
      type: 'preview',
      turnId: 'turn2',
      tabId: 2,
      url: 'data:image/jpeg;base64,YQ==',
    };
    const preview = () => document.querySelector('img[alt="浏览器预览"]');
    emit({ ...frame, tabId: 1 });
    emit({ ...frame, turnId: 'turn1' });
    expect(preview()).toBeNull();
    emit(frame);
    state(working);
    expect(preview()?.getAttribute('src')).toBe(frame.url);
    expect(preview()?.closest('section')).toBe(document.querySelectorAll('section')[1]);
    state({ ...working, running: false });
    emit(frame);
    expect(preview()).toBeNull();
    state(working);
    expect(preview()).toBeNull();
    emit(frame);
    state({ ...working, browserActivity: { active: true, turnId: 'turn3', tabId: 2 } });
    expect(preview()).toBeNull();
  });

  it('shows errors on collapsed tool cards and never offers a browser action on a generic tool', () => {
    state({
      ...connected,
      managedTabs: [tab(2)],
      messages: [
        { role: 'assistant', content: [{ type: 'toolCall', name: 'web_search', id: 'x' }] },
        {
          role: 'toolResult',
          toolCallId: 'x',
          isError: true,
          content: [{ type: 'text', text: '查询超时' }],
        },
      ],
    });
    expect(document.body.textContent).toContain('失败');
    expect(document.body.textContent).toContain('查询超时');
    expect(findButton('打开标签页')).toBeUndefined();
  });

  it('does not answer reviewing, expired or replaced requests or carry an old answer to a new question', () => {
    const req = { requestId: 'a', tool: 'bash', kind: 'command' as const, summary: 'command' };
    const ask = { requestId: 'q', question: '原问题' };
    state({ ...working, pendingApprovals: [{ ...req, phase: 'reviewing' }], pendingAsks: [ask] });
    expect(findButton('允许一次')).toBeUndefined();
    const answer = () => document.querySelector<HTMLInputElement>('main input[type=text]')!;
    type(answer(), '不要转发');
    state({ ...working, pendingApprovals: [req], pendingAsks: [{ ...ask, question: '新问题' }] });
    expect(answer().value).toBe('');
    const button = findButton('允许一次')!;
    act(() => {
      port.onMessage.fire({
        type: 'state',
        state: { ...working, pendingApprovals: [{ ...req, summary: 'changed' }] },
      });
      button.click();
    });
    expect(sent().some((msg) => msg.type === 'respond_approval')).toBe(false);
    state({ ...working, pendingApprovals: [{ ...req, expiresAt: 1 }] });
    findButton('允许一次')?.click();
    expect(sent().some((msg) => msg.type === 'respond_approval')).toBe(false);
  });

  it('isolates identical pending requests and previews across session generations', () => {
    const snapshot = {
      ...working,
      generation: 'first',
      pendingAsks: [{ requestId: 'q', question: '继续？' }],
      pendingApprovals: [
        { requestId: 'a', tool: 'bash', kind: 'command' as const, summary: 'command' },
      ],
    };
    state(snapshot);
    emit({ type: 'preview', turnId: 'turn2', tabId: 2, url: 'data:image/jpeg;base64,YQ==' });
    const answer = () => document.querySelector<HTMLInputElement>('main input[type=text]')!;
    type(answer(), '旧回答');
    const button = findButton('允许一次')!;
    act(() => {
      port.onMessage.fire({ type: 'state', state: { ...snapshot, generation: 'second' } });
      button.click();
    });
    expect(sent().some((msg) => msg.type === 'respond_approval')).toBe(false);
    expect(answer().value).toBe('');
    expect(document.querySelector('img[alt="浏览器预览"]')).toBeNull();
    type(answer(), '新回答');
    click('发送');
    expect(sent().at(-1)).toEqual({ type: 'respond_ask', requestId: 'q', answer: '新回答' });
    click('允许一次');
    expect(sent().at(-1)).toEqual({ type: 'respond_approval', requestId: 'a', decision: 'allow' });
  });

  it('renders assistant replies as rich markdown instead of raw markers', () => {
    state({
      ...connected,
      currentBrowserTab: tab(9),
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: '总结一下当前页面' }],
          companionTurnId: 'md-turn',
        },
        {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: '## 基本信息\n\n- **作者**：0xWilliam\n- [原帖链接](https://linux.do/t/123)',
            },
          ],
        },
      ],
    });

    expect(document.querySelector('main h2')?.textContent).toBe('基本信息');
    expect(document.querySelector('main strong')?.textContent).toBe('作者');
    const link = Array.from(document.querySelectorAll('main a')).find(
      (a) => a.textContent === '原帖链接'
    );
    expect(link?.getAttribute('href')).toBe('https://linux.do/t/123');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(document.querySelector('main')?.textContent).not.toContain('##');
    expect(document.querySelector('main')?.textContent).not.toContain('**作者**');
  });

  it('shows the current-page bar above composer, mounts a removable chip, and sends context only when attached', () => {
    const page = {
      ...tab(55),
      title: '香仓物联引擎 - 首页NEW',
      url: 'http://192.168.0.100/#/index-new',
      active: true,
    };
    state({
      ...connected,
      settings: { ...connected.settings, autoAdoptCurrentTab: false },
      currentBrowserTab: page,
    });

    // 图 1：未挂载时显示横条与「让 CodeKiln 控制此标签页」按钮，不显示输入框内卡片
    expect(findButton('让 CodeKiln 控制此标签页')).toBeDefined();
    expect(findButton('移除标签页')).toBeUndefined();

    // 未挂载直接发送：不带页面上下文
    type(composer(), '普通问题');
    click('发送');
    expect(prompts().at(-1)).toMatchObject({ text: '普通问题', includeCurrentPage: false });
    expect(prompts().at(-1)).not.toHaveProperty('contextTab');
    emit({ type: 'prompt_result', requestId: prompts().at(-1)!.requestId, ok: true });

    // 点击按钮 → 图 2：横条收起，输入框内出现「标签页 · 域名 + 标题 + ×」卡片
    click('让 CodeKiln 控制此标签页');
    expect(findButton('让 CodeKiln 控制此标签页')).toBeUndefined();
    expect(findButton('移除标签页')).toBeDefined();
    expect(document.body.textContent).toContain('标签页 · 192.168.0.100');
    expect(document.body.textContent).toContain('香仓物联引擎 - 首页NEW');

    // 挂载后用户切到别的浏览器标签，已挂好的卡片不被悄悄换掉
    state({
      ...connected,
      settings: { ...connected.settings, autoAdoptCurrentTab: false },
      currentBrowserTab: { ...tab(66), title: '别的页面', url: 'https://other.test/' },
    });
    expect(document.body.textContent).toContain('标签页 · 192.168.0.100');

    type(composer(), '帮我看看这个页面');
    click('发送');
    expect(prompts().at(-1)).toMatchObject({
      text: '帮我看看这个页面',
      includeCurrentPage: true,
      contextTab: { tabId: 55, url: 'http://192.168.0.100/#/index-new' },
    });
    emit({ type: 'prompt_result', requestId: prompts().at(-1)!.requestId, ok: true });

    // 点 × 移除：卡片消失、横条回来，后续发消息不再带当前页，后台刷新也不自动重挂
    click('移除标签页');
    expect(findButton('移除标签页')).toBeUndefined();
    expect(findButton('让 CodeKiln 控制此标签页')).toBeDefined();
    state({
      ...connected,
      settings: { ...connected.settings, autoAdoptCurrentTab: false },
      currentBrowserTab: page,
    });
    expect(findButton('移除标签页')).toBeUndefined();

    type(composer(), '这次不带页面');
    click('发送');
    expect(prompts().at(-1)).toMatchObject({ text: '这次不带页面', includeCurrentPage: false });
    expect(prompts().at(-1)).not.toHaveProperty('contextTab');
  });

  it('auto-adopts the current page into a visible chip when enabled and never shows bar or chip for chrome:// pages', () => {
    const page = { ...tab(77), title: '我的文档', url: 'https://docs.example.com/a', active: true };
    state({
      ...connected,
      settings: { ...connected.settings, autoAdoptCurrentTab: true },
      currentBrowserTab: page,
    });
    expect(findButton('移除标签页')).toBeDefined();
    expect(document.body.textContent).toContain('标签页 · docs.example.com');

    click('移除标签页');
    expect(findButton('移除标签页')).toBeUndefined();
    expect(findButton('让 CodeKiln 控制此标签页')).toBeDefined();
    // 后台连续推送同一标签状态，不能把用户刚点 × 移除的卡片再塞回来
    state({
      ...connected,
      settings: { ...connected.settings, autoAdoptCurrentTab: true },
      currentBrowserTab: page,
    });
    expect(findButton('移除标签页')).toBeUndefined();

    // 用户重新关闭再开启「自动共享当前标签页」开关后，恢复自动挂载当前页
    state({
      ...connected,
      settings: { ...connected.settings, autoAdoptCurrentTab: false },
      currentBrowserTab: page,
    });
    state({
      ...connected,
      settings: { ...connected.settings, autoAdoptCurrentTab: true },
      currentBrowserTab: page,
    });
    expect(findButton('移除标签页')).toBeDefined();
    click('移除标签页');
    expect(findButton('移除标签页')).toBeUndefined();

    state({
      ...connected,
      settings: { ...connected.settings, autoAdoptCurrentTab: true },
      currentBrowserTab: {
        ...tab(88),
        title: '扩展程序',
        url: 'chrome://extensions/',
        active: true,
      },
    });
    expect(findButton('移除标签页')).toBeUndefined();
    expect(findButton('让 CodeKiln 控制此标签页')).toBeUndefined();
    expect(document.body.textContent).not.toContain('标签页 · chrome');
  });
});
