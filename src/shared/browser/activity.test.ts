import { describe, expect, it } from 'vitest';
import { BrowserActivity } from './activity';

describe('browser action network settling', () => {
  it('waits for new finite requests, not old requests or persistent streams', () => {
    const activity = new BrowserActivity();
    activity.observe('Network.requestWillBeSent', { requestId: 'old', type: 'Fetch' }, 10);
    activity.observe('Network.requestWillBeSent', { requestId: 'fetch', type: 'Fetch' }, 20);
    activity.observe('Network.requestWillBeSent', { requestId: 'ws', type: 'WebSocket' }, 20);
    activity.observe('Network.requestWillBeSent', { requestId: 'sse', type: 'EventSource' }, 20);
    expect(activity.pendingSince(20, 30)).toBe(1);
    activity.observe('Network.loadingFinished', { requestId: 'fetch' }, 30);
    expect(activity.pendingSince(20, 30)).toBe(0);
    activity.observe('Network.loadingFailed', { requestId: 'old' }, 30);
    expect(activity.pendingSince(0, 30)).toBe(0);
  });

  it('bounds dirty traffic and expires abandoned request records', () => {
    const activity = new BrowserActivity();
    for (let i = 0; i < 5000; i++)
      activity.observe('Network.requestWillBeSent', { requestId: String(i), type: 'Fetch' }, 1);
    expect(activity.pendingSince(0, 2)).toBeLessThanOrEqual(1000);
    expect(activity.pendingSince(0, 60001)).toBe(0);
    activity.observe('Network.requestWillBeSent', null, 1);
    activity.clear();
    expect(activity.pendingSince(0, 2)).toBe(0);
  });

  it('ignores non-data subresources like images, fonts, media, stylesheets and beacons', () => {
    const activity = new BrowserActivity();
    for (const [id, type] of [
      ['img', 'Image'],
      ['font', 'Font'],
      ['css', 'Stylesheet'],
      ['media', 'Media'],
      ['ping', 'Ping'],
      ['other', 'Other'],
    ] as const) {
      activity.observe('Network.requestWillBeSent', { requestId: id, type }, 20);
    }
    expect(activity.pendingSince(20, 30)).toBe(0);
    activity.observe('Network.requestWillBeSent', { requestId: 'doc', type: 'Document' }, 20);
    activity.observe('Network.requestWillBeSent', { requestId: 'xhr', type: 'XHR' }, 20);
    activity.observe('Network.requestWillBeSent', { requestId: 'fetch', type: 'Fetch' }, 20);
    expect(activity.pendingSince(20, 30)).toBe(3);
  });

  it('clears cached requests, SSE fetch streams, and 204 responses so they do not stall settling', () => {
    const activity = new BrowserActivity();
    activity.observe('Network.requestWillBeSent', { requestId: 'cached', type: 'Fetch' }, 20);
    activity.observe('Network.requestWillBeSent', { requestId: 'stream', type: 'Fetch' }, 20);
    activity.observe('Network.requestWillBeSent', { requestId: 'beacon', type: 'XHR' }, 20);
    expect(activity.pendingSince(20, 30)).toBe(3);

    activity.observe('Network.requestServedFromCache', { requestId: 'cached' }, 25);
    activity.observe(
      'Network.responseReceived',
      { requestId: 'stream', response: { status: 200, mimeType: 'text/event-stream' } },
      25
    );
    activity.observe(
      'Network.responseReceived',
      { requestId: 'beacon', response: { status: 204, mimeType: '' } },
      25
    );
    expect(activity.pendingSince(20, 30)).toBe(0);
  });
});
