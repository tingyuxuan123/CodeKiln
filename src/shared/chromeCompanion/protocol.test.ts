import { describe, expect, it } from 'vitest';
import {
  CHROME_COMPANION_PORTS,
  CHROME_COMPANION_PROTOCOL,
  isAllowedCompanionOrigin,
  isLoopbackAddress,
  normalizeCompanionToken,
  parseCompanionClientMessage,
  parseCompanionHostMessage,
} from './protocol';

describe('chromeCompanion protocol helpers', () => {
  it('exposes dedicated loopback ports that avoid retired browser bridge ports', () => {
    expect(CHROME_COMPANION_PROTOCOL).toBe(2);
    expect(CHROME_COMPANION_PORTS.length).toBeGreaterThanOrEqual(3);
    for (const port of CHROME_COMPANION_PORTS) {
      expect(port).toBeGreaterThan(1024);
      expect(port).toBeLessThan(65536);
      // Avoid retired externalBrowserBridge ports (45871-45875) and RemoteHost (8799)
      expect(port < 45871 || port > 45875).toBe(true);
      expect(port).not.toBe(8799);
    }
  });

  it('normalizes valid 64-char hex pairing tokens and rejects malformed ones', () => {
    const valid = `${'A'.repeat(32)}0123456789abcdef0123456789abcdef`;
    expect(normalizeCompanionToken(`  ${valid}\n`)).toBe(valid.toLowerCase());
    expect(normalizeCompanionToken('short')).toBeNull();
    expect(normalizeCompanionToken('z'.repeat(64))).toBeNull();
    expect(normalizeCompanionToken(null)).toBeNull();
    expect(normalizeCompanionToken(123)).toBeNull();
  });

  it('allows only chrome-extension origins to prevent local webpage CSWSH', () => {
    expect(isAllowedCompanionOrigin('chrome-extension://abcdefghijklmnopabcdefghijklmnop')).toBe(
      true
    );
    expect(isAllowedCompanionOrigin('http://localhost:3000')).toBe(false);
    expect(isAllowedCompanionOrigin('https://evil.example')).toBe(false);
    expect(isAllowedCompanionOrigin('file:///tmp/index.html')).toBe(false);
    expect(isAllowedCompanionOrigin('')).toBe(false);
    expect(isAllowedCompanionOrigin(undefined)).toBe(false);
  });

  it('accepts only loopback remote addresses', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('192.168.1.5')).toBe(false);
    expect(isLoopbackAddress('0.0.0.0')).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });
});

describe('parseCompanionClientMessage', () => {
  it('parses auth, req, browser_res, tabs_changed, takeover, and ping messages', () => {
    expect(
      parseCompanionClientMessage({
        type: 'auth',
        assistantName: '小满',
      })
    ).toEqual({
      type: 'auth',
      assistantName: '小满',
    });

    expect(
      parseCompanionClientMessage({
        type: 'req',
        id: 'req-1',
        method: 'session.prompt',
        params: { sessionId: 's1', text: '看看这个项目', turnId: 't1' },
      })
    ).toEqual({
      type: 'req',
      id: 'req-1',
      method: 'session.prompt',
      params: { sessionId: 's1', text: '看看这个项目', turnId: 't1' },
    });

    expect(
      parseCompanionClientMessage({
        type: 'browser_res',
        id: 'b-1',
        ok: true,
        result: { tabId: 42 },
      })
    ).toEqual({
      type: 'browser_res',
      id: 'b-1',
      ok: true,
      result: { tabId: 42 },
    });

    expect(
      parseCompanionClientMessage({
        type: 'browser_res',
        id: 'b-2',
        ok: false,
        error: 'Tab is not in companion group',
      })
    ).toEqual({
      type: 'browser_res',
      id: 'b-2',
      ok: false,
      error: 'Tab is not in companion group',
    });

    expect(
      parseCompanionClientMessage({
        type: 'tabs_changed',
        tabs: [
          {
            tabId: 11,
            windowId: 1,
            title: 'OpenMuse',
            url: 'https://github.com/OpenMuseAgent/OpenMuse',
            active: true,
            loading: false,
          },
        ],
        activeTabId: 11,
      })
    ).toEqual({
      type: 'tabs_changed',
      tabs: [
        {
          tabId: 11,
          windowId: 1,
          title: 'OpenMuse',
          url: 'https://github.com/OpenMuseAgent/OpenMuse',
          active: true,
          loading: false,
        },
      ],
      activeTabId: 11,
    });

    expect(
      parseCompanionClientMessage({
        type: 'takeover',
        sessionId: 's1',
        tabId: 11,
        reason: 'user-esc',
      })
    ).toEqual({
      type: 'takeover',
      sessionId: 's1',
      tabId: 11,
      reason: 'user-esc',
    });

    expect(parseCompanionClientMessage({ type: 'ping' })).toEqual({ type: 'ping' });
  });

  it('rejects unknown methods, invalid shapes, and oversized fields', () => {
    expect(parseCompanionClientMessage(null)).toBeNull();
    expect(parseCompanionClientMessage({ type: 'unknown' })).toBeNull();
    expect(
      parseCompanionClientMessage({
        type: 'req',
        id: 'req-1',
        method: 'shell.exec',
        params: {},
      })
    ).toBeNull();
    expect(
      parseCompanionClientMessage({
        type: 'auth',
        token: '',
        protocol: 1,
      })
    ).toBeNull();
    expect(
      parseCompanionClientMessage({
        type: 'browser_res',
        id: '',
        ok: true,
      })
    ).toBeNull();
    expect(
      parseCompanionClientMessage({
        type: 'tabs_changed',
        tabs: [
          {
            tabId: -1,
            windowId: 1,
            title: 'bad',
            url: 'https://a.com',
            active: false,
            loading: false,
          },
        ],
      })
    ).toBeNull();
  });
});

describe('parseCompanionHostMessage', () => {
  it('parses auth_result, res, browser_req, agent_event, and pong messages', () => {
    expect(
      parseCompanionHostMessage({
        type: 'auth_result',
        ok: true,
        protocol: 2,
        hostName: 'CodeKiln',
        models: [
          {
            providerId: 'openai',
            providerName: 'OpenAI',
            modelId: 'gpt-5',
            modelName: 'GPT-5',
          },
        ],
      })
    ).toEqual({
      type: 'auth_result',
      ok: true,
      protocol: 2,
      hostName: 'CodeKiln',
      models: [
        {
          providerId: 'openai',
          providerName: 'OpenAI',
          modelId: 'gpt-5',
          modelName: 'GPT-5',
        },
      ],
    });

    expect(
      parseCompanionHostMessage({
        type: 'browser_req',
        id: 'br-1',
        method: 'cdp',
        turnId: 't1',
        params: { tabId: 12, method: 'Runtime.evaluate', params: { expression: '1' } },
      })
    ).toEqual({
      type: 'browser_req',
      id: 'br-1',
      method: 'cdp',
      turnId: 't1',
      params: { tabId: 12, method: 'Runtime.evaluate', params: { expression: '1' } },
    });

    expect(
      parseCompanionHostMessage({
        type: 'agent_event',
        sessionId: 's1',
        seq: 1,
        generation: 'g',
        event: { type: 'status', status: 'running' },
      })
    ).toEqual({
      type: 'agent_event',
      sessionId: 's1',
      seq: 1,
      generation: 'g',
      event: { type: 'status', status: 'running' },
    });

    expect(parseCompanionHostMessage({ type: 'pong' })).toEqual({ type: 'pong' });
  });

  it('rejects unknown browser_req methods or malformed frames', () => {
    expect(
      parseCompanionClientMessage({ type: 'auth', token: 'a'.repeat(64), protocol: 1 })
    ).toBeNull();
    expect(
      parseCompanionClientMessage({
        type: 'req',
        id: '1',
        method: 'session.prompt',
        params: { sessionId: 's', text: 42 },
      })
    ).toBeNull();
    for (const event of [
      { type: 'unknown' },
      { type: 'message-upsert', index: 2e9, message: {} },
      { type: 'ask-request', ask: {} },
      { type: 'approval-request', request: {} },
      { type: 'status', status: 'nonsense' },
    ]) {
      expect(
        parseCompanionHostMessage({
          type: 'agent_event',
          sessionId: 's',
          generation: 'g',
          seq: 1,
          event,
        })
      ).toBeNull();
    }
    expect(
      parseCompanionHostMessage({
        type: 'auth_result',
        ok: true,
        protocol: 1,
        hostName: 'Other',
        models: [],
      })
    ).toBeNull();
    expect(
      parseCompanionHostMessage({
        type: 'browser_req',
        id: 'br-1',
        method: 'cookies.dump',
        params: {},
      })
    ).toBeNull();
    expect(parseCompanionHostMessage({ type: 'res', id: 'r1', ok: false })).toBeNull();
  });
});
