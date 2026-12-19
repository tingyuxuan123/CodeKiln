import { MemoryError } from './types';

const encoder = new TextEncoder();
const ZERO = new Uint8Array([0]);

export function validWikiSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function computeWikiContentVersion(
  pages: Record<string, string | Uint8Array>
): Promise<string> {
  if (typeof pages !== 'object' || pages === null || Array.isArray(pages)) {
    throw new MemoryError('InvalidArguments', 'pages must be an object');
  }
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const slug of Object.keys(pages).sort()) {
    const raw = pages[slug];
    let body: Uint8Array;
    if (typeof raw === 'string') {
      body = encoder.encode(raw);
    } else if (raw instanceof Uint8Array) {
      body = raw;
    } else {
      throw new MemoryError('InvalidArguments', 'wiki page content must be a string or Uint8Array');
    }
    const slugBytes = encoder.encode(slug);
    parts.push(slugBytes, ZERO, body, ZERO);
    total += slugBytes.length + 1 + body.length + 1;
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return sha256Hex(joined);
}

export type StaleCurrent = string | 'invalidated' | 'unreadable' | 'error' | undefined;

export function computeStaleSources(
  expected: Record<string, string>,
  current: Record<string, StaleCurrent>
): { ref: string; reason: string }[] {
  const stale: { ref: string; reason: string }[] = [];
  for (const [ref, expectedHash] of Object.entries(expected)) {
    const value = current[ref];
    let reason: string | undefined;
    if (value === undefined) reason = 'deleted';
    else if (value === 'invalidated') reason = 'invalidated';
    else if (value === 'unreadable') reason = 'unreadable';
    else if (value === 'error') reason = 'error';
    else if (value !== expectedHash) reason = 'modified';
    if (reason !== undefined) stale.push({ ref, reason });
  }
  return stale;
}
