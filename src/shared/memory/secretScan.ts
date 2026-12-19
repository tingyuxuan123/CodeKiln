import { MemoryError } from './types';

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  /authorization:\s*bearer\s+[A-Za-z0-9._~+/-]{16,}/i,
  /(?<![A-Za-z0-9_])sk-[A-Za-z0-9_-]{16,}/,
  /(?<![A-Za-z0-9_])gh[a-z_]*_[A-Za-z0-9]{16,}/,
  /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{16,}/,
  /(?<![A-Za-z0-9_])AKIA[A-Z0-9]{16}(?![A-Za-z0-9_])/,
];

export function containsSecret(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false;
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

export function assertNoSecrets(text: string): void {
  if (containsSecret(text)) {
    throw new MemoryError('SecretDetected', 'secret pattern detected; value not echoed');
  }
}
