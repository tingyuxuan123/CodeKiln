import { describe, expect, it } from 'vitest';
import {
  assertExternalBrowserOp,
  EXTERNAL_BRIDGE_MAX_MESSAGE_BYTES,
  EXTERNAL_BRIDGE_PROTOCOL,
  EXTERNAL_BROWSER_OPS,
  isExternalBrowserOp,
  normalizePairingToken,
  parseExternalBridgeMessage,
  serializeExternalBridgeRequest,
} from './externalBridge';

const TOKEN = 'a'.repeat(64);

describe('assertExternalBrowserOp', () => {
  it('accepts every op the external backend implements', () => {
    for (const op of EXTERNAL_BROWSER_OPS) {
      expect(() => assertExternalBrowserOp(op)).not.toThrow();
      expect(isExternalBrowserOp(op)).toBe(true);
    }
  });

  it('refuses cdp: it would bypass every semantic check on the user browser', () => {
    expect(() => assertExternalBrowserOp('cdp')).toThrow(/external browser/i);
    expect(isExternalBrowserOp('cdp')).toBe(false);
  });

  it('refuses the built-in-only ops instead of degrading silently', () => {
    for (const op of ['device', 'history', 'downloads', 'lock']) {
      expect(() => assertExternalBrowserOp(op)).toThrow(/external browser/i);
    }
  });

  it('refuses host internal plugin ops', () => {
    for (const op of ['plugin_copy_selection', 'plugin_insert_text', 'plugin_read_wps_range']) {
      expect(() => assertExternalBrowserOp(op)).toThrow();
    }
  });

  it('refuses unknown ops', () => {
    expect(() => assertExternalBrowserOp('rm-rf')).toThrow(/Unknown browser op/);
    expect(() => assertExternalBrowserOp('')).toThrow(/Unknown browser op/);
  });
});

describe('normalizePairingToken', () => {
  it('accepts a pasted token, with the spacing a paste picks up', () => {
    expect(normalizePairingToken(TOKEN)).toBe(TOKEN);
    expect(normalizePairingToken(`  ${TOKEN}  `)).toBe(TOKEN);
    expect(normalizePairingToken(TOKEN.toUpperCase())).toBe(TOKEN);
    expect(normalizePairingToken(TOKEN.replace(/(.{8})/g, '$1-'))).toBe(TOKEN);
  });

  it('refuses anything that is not the full 32 bytes hex', () => {
    for (const bad of [null, undefined, '', 'a'.repeat(63), 'a'.repeat(65), 'z'.repeat(64), 12]) {
      expect(normalizePairingToken(bad)).toBeNull();
    }
  });
});

describe('parseExternalBridgeMessage', () => {
  it('reads the hello the extension sends on connect', () => {
    expect(
      parseExternalBridgeMessage({
        type: 'hello',
        protocol: EXTERNAL_BRIDGE_PROTOCOL,
        capabilities: ['cdp.session', 'call'],
        browser: 'Google Chrome',
        engine: 'Chromium 140.0.7339.81',
        version: '0.2.1',
        fileAccess: false,
      })
    ).toEqual({
      kind: 'hello',
      protocol: EXTERNAL_BRIDGE_PROTOCOL,
      capabilities: ['cdp.session', 'call'],
      browser: 'Google Chrome',
      engine: 'Chromium 140.0.7339.81',
      version: '0.2.1',
      fileAccess: false,
      path: null,
    });
  });

  it('keeps an unknown protocol so the caller can refuse it by number', () => {
    const hello = parseExternalBridgeMessage({ type: 'hello', protocol: 2, capabilities: [] });
    expect(hello?.kind).toBe('hello');
    expect(hello?.kind === 'hello' && hello.protocol).toBe(2);
  });

  it('reads a result and an error by request id', () => {
    expect(parseExternalBridgeMessage({ id: 'r1', result: { tabs: [] } })).toEqual({
      kind: 'result',
      id: 'r1',
      result: { tabs: [] },
    });
    expect(parseExternalBridgeMessage({ id: 'r2', error: 'Unknown method x' })).toEqual({
      kind: 'error',
      id: 'r2',
      error: 'Unknown method x',
    });
  });

  it('reads an event with its fields kept apart from the envelope', () => {
    expect(
      parseExternalBridgeMessage({ type: 'event', event: 'tabs.updated', tabId: 7, active: true })
    ).toEqual({ kind: 'event', event: 'tabs.updated', payload: { tabId: 7, active: true } });
  });

  it('returns null for anything it cannot trust', () => {
    for (const bad of [
      null,
      undefined,
      'hello',
      42,
      [],
      {},
      { type: 'bridge', connected: true },
      { id: '', result: 1 },
      { id: 'has spaces', result: 1 },
      { id: 'r1' },
      { id: 'r1', result: 1, error: 'both' },
      { type: 'event' },
      { type: 'event', event: '' },
      { type: 'hello', protocol: 'one' },
    ]) {
      expect(parseExternalBridgeMessage(bad)).toBeNull();
    }
  });

  it('refuses a message past the size the bridge accepts', () => {
    const huge = { id: 'r1', result: { text: 'x'.repeat(EXTERNAL_BRIDGE_MAX_MESSAGE_BYTES) } };
    expect(parseExternalBridgeMessage(huge)).toBeNull();
  });
});

describe('serializeExternalBridgeRequest', () => {
  it('writes the request the extension already reads', () => {
    expect(JSON.parse(serializeExternalBridgeRequest('r1', 'tabs.list', {}))).toEqual({
      id: 'r1',
      method: 'tabs.list',
      params: {},
    });
  });

  it('refuses a malformed id or method rather than sending it', () => {
    expect(() => serializeExternalBridgeRequest('', 'tabs.list', {})).toThrow(/id/i);
    expect(() => serializeExternalBridgeRequest('r1', 'tabs list', {})).toThrow(/method/i);
    expect(() => serializeExternalBridgeRequest('r1', 'Runtime.evaluate()', {})).toThrow(/method/i);
  });
});
