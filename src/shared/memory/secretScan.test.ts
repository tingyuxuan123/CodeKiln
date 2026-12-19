import { describe, expect, it } from 'vitest';

import { assertNoSecrets, containsSecret } from './secretScan';
import { MemoryError } from './types';

describe('secretScan', () => {
  it.each([
    '-----BEGIN PRIVATE KEY-----',
    '-----BEGIN RSA PRIVATE KEY-----',
    '-----BEGIN EC PRIVATE KEY-----',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    '-----BEGIN DSA PRIVATE KEY-----',
    'Authorization: Bearer abcdefghijklmnop1234',
    'authorization: bearer abcdefghijklmnop1234',
    'token sk-abcdefghijklmnop1234',
    'ghp_abcdefghijklmnop1234',
    'github_pat_1234567890abcdefghij',
    'AKIAABCDEFGHIJKLMNOP',
  ])('detects %s', (sample) => {
    expect(containsSecret(sample)).toBe(true);
  });

  it('detects secrets tight against CJK text', () => {
    expect(containsSecret('更新了密钥sk-abcdefghijklmnop1234')).toBe(true);
    expect(containsSecret('令牌ghp_abcdefghijklmnop1234已保存')).toBe(true);
    expect(containsSecret('凭据AKIAABCDEFGHIJKLMNOP已保存')).toBe(true);
    expect(containsSecret('头Authorization: Bearer abcdefghijklmnop1234')).toBe(true);
  });

  it('does not fire inside ordinary English words or short tokens', () => {
    expect(containsSecret('please ask-abcdefghijklmnop1234')).toBe(false);
    expect(containsSecret('task-abcdefghijklmnop1234')).toBe(false);
    expect(containsSecret('sk-short')).toBe(false);
    expect(containsSecret('SK-abcdefghijklmnop1234')).toBe(false);
    expect(containsSecret('akiaabcdefghijklmnop')).toBe(false);
    expect(containsSecret('AKIAABCDEFGHIJKLMNOPQ')).toBe(false);
    expect(containsSecret('normal prose 1234567890')).toBe(false);
  });

  it('throws SecretDetected without echoing the matched value', () => {
    const secret = 'sk-abcdefghijklmnop1234';
    let caught: unknown;
    try {
      assertNoSecrets(`key=${secret}`);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MemoryError);
    expect((caught as MemoryError).code).toBe('SecretDetected');
    expect((caught as MemoryError).message).not.toContain(secret);
    expect(() => assertNoSecrets('safe text')).not.toThrow();
  });
});
