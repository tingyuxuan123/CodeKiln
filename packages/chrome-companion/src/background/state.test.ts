import { describe, expect, it } from 'vitest';
import {
  applyCompanionEvent,
  createInitialCompanionState,
  isAdoptableTabUrl,
  parseBackgroundMessage,
  parsePanelMessage,
  reduceFrame,
  restoreSnapshot,
  sanitizeAssistantName,
} from './state';

describe('chrome-companion pure state reducer & guards', () => {
  it('only allows http and https URLs to be adopted into the managed group', () => {
    expect(isAdoptableTabUrl('https://github.com/OpenMuseAgent/OpenMuse')).toBe(true);
    expect(isAdoptableTabUrl('http://localhost:3000')).toBe(true);
    expect(isAdoptableTabUrl('chrome://extensions')).toBe(false);
    expect(
      isAdoptableTabUrl('chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidepanel.html')
    ).toBe(false);
    expect(isAdoptableTabUrl('about:blank')).toBe(false);
    expect(isAdoptableTabUrl('')).toBe(false);
  });

  it('sanitizes assistant name with fallback', () => {
    expect(sanitizeAssistantName('  小满  ')).toBe('小满');
    expect(sanitizeAssistantName('')).toBe('小满');
    expect(sanitizeAssistantName('a'.repeat(50)).length).toBeLessThanOrEqual(24);
  });

  it('applies message-upsert, approvals, asks, and browser-activity events in order', () => {
    let state = createInitialCompanionState();
    state = { ...state, sessionId: 's1' };

    state = applyCompanionEvent(state, 's1', {
      type: 'status',
      status: 'running',
    });
    expect(state.running).toBe(true);

    state = applyCompanionEvent(state, 's1', {
      type: 'message-upsert',
      index: 0,
      message: {
        role: 'user',
        content: [{ type: 'text', text: '看看这个项目' }],
      },
    });
    state = applyCompanionEvent(state, 's1', {
      type: 'message-upsert',
      index: 1,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '我去看一下这个 OpenMuse 项目。' }],
      },
    });
    expect(state.messages).toHaveLength(2);
    expect(state.messages[1].role).toBe('assistant');

    state = applyCompanionEvent(state, 's1', {
      type: 'browser-activity',
      active: true,
      label: '正在阅读页面…',
      tabId: 11,
      title: 'OpenMuse',
      url: 'https://github.com/OpenMuseAgent/OpenMuse',
    });
    expect(state.browserActivity?.active).toBe(true);
    expect(state.browserActivity?.label).toBe('正在阅读页面…');

    state = applyCompanionEvent(state, 's1', {
      type: 'approval-request',
      request: {
        requestId: 'ap-1',
        tool: 'browser_navigate',
        kind: 'mcp',
        summary: 'Open github.com in the browser',
      },
    });
    expect(state.pendingApprovals).toHaveLength(1);

    state = applyCompanionEvent(state, 's1', {
      type: 'approval-resolved',
      requestId: 'ap-1',
    });
    expect(state.pendingApprovals).toHaveLength(0);

    state = applyCompanionEvent(state, 's1', {
      type: 'turn-completed',
      turnId: 't1',
    });
    expect(state.running).toBe(false);
    expect(state.browserActivity?.active).toBe(false);
  });

  it('ignores events for non-active sessions', () => {
    const state = { ...createInitialCompanionState(), sessionId: 's1' };
    const next = applyCompanionEvent(state, 'other-session', {
      type: 'status',
      status: 'running',
    });
    expect(next).toBe(state);
  });

  it('does not manufacture holes, and clears pending work on abort', () => {
    const state = {
      ...createInitialCompanionState(),
      sessionId: 's',
      running: true,
      pendingAsks: [{ requestId: 'q', question: 'continue?' }],
    };
    const gap = applyCompanionEvent(state, 's', {
      type: 'message-upsert',
      index: 2,
      message: { role: 'assistant', content: [] },
    });
    expect(gap.messages).toEqual([]);
    const aborted = applyCompanionEvent(state, 's', { type: 'turn-completed', aborted: true });
    expect(aborted.pendingAsks).toEqual([]);
    expect(aborted.running).toBe(false);
  });
  it('rejects invalid port data and restores absolute upserts without replaying stale seq', () => {
    expect(typeof parsePanelMessage).toBe('function');
    expect(parsePanelMessage({ type: 'send_prompt', requestId: 't', text: 2 })).toBeNull();
    expect(parsePanelMessage({ type: 'save_settings', patch: { token: 42 } })).toBeNull();
    expect(parseBackgroundMessage({ type: 'state', state: {} })).toBeNull();
    const initial = createInitialCompanionState();
    expect(parseBackgroundMessage({ type: 'state', state: initial })).toBeTruthy();
    const restored = restoreSnapshot(initial, {
      sessionId: 's',
      generation: 'g',
      assistantName: '小满',
      providerId: 'p',
      modelId: 'm',
      seq: 9,
      status: 'idle',
      createdAt: 0,
      baseIndex: 20,
      messages: [],
      pendingApprovals: [],
      pendingAsks: [],
    });
    const frame = {
      type: 'agent_event',
      sessionId: 's',
      generation: 'g',
      seq: 10,
      event: { type: 'message-upsert', index: 20, message: { role: 'user', content: [] } },
    } as const;
    const next = reduceFrame(restored, {
      ...frame,
      event: { ...frame.event, message: { role: 'user', content: [] } },
    });
    expect(next.messages).toHaveLength(1);
    expect(
      reduceFrame(next, { ...frame, seq: 8, event: { type: 'messages-truncated', length: 20 } })
    ).toBe(next);
    expect(
      reduceFrame(next, {
        ...frame,
        generation: 'stale',
        seq: 11,
        event: { type: 'session-ended', reason: 'old' },
      })
    ).toBe(next);
  });

  it('send_prompt validates optional contextTab and strips it when includeCurrentPage is false', () => {
    expect(
      parsePanelMessage({
        type: 'send_prompt',
        requestId: 'r1',
        text: '看看',
        includeCurrentPage: true,
        contextTab: { tabId: 7, url: 'https://a.test/path?x=1' },
      })
    ).toEqual({
      type: 'send_prompt',
      requestId: 'r1',
      text: '看看',
      includeCurrentPage: true,
      contextTab: { tabId: 7, url: 'https://a.test/path?x=1' },
    });

    for (const contextTab of [
      { tabId: -1, url: 'https://a.test/' },
      { tabId: 1.5, url: 'https://a.test/' },
      { tabId: '7', url: 'https://a.test/' },
      { tabId: 7, url: 'chrome://settings' },
      { tabId: 7, url: 'file:///tmp/a' },
      { tabId: 7, url: 'https://u:p@a.test/' },
      { tabId: 7, url: `https://a.test/${'x'.repeat(8200)}` },
      'not-an-object',
    ]) {
      expect(
        parsePanelMessage({
          type: 'send_prompt',
          requestId: 'r2',
          text: '看看',
          includeCurrentPage: true,
          contextTab,
        })
      ).toBeNull();
    }

    expect(
      parsePanelMessage({
        type: 'send_prompt',
        requestId: 'r3',
        text: '不带当前页',
        includeCurrentPage: false,
        contextTab: { tabId: 7, url: 'https://a.test/' },
      })
    ).toEqual({
      type: 'send_prompt',
      requestId: 'r3',
      text: '不带当前页',
      includeCurrentPage: false,
    });
  });
});
