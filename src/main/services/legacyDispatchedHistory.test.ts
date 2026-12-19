import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupLinks, linkFileSync } from '../../../test/helpers/windowsLink';
import { resolveLegacyDispatchedHistoryFile } from './legacyDispatchedHistory';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { wrapFsSync } = await import('../../../test/helpers/windowsLink');
  return wrapFsSync(actual);
});

afterEach(() => {
  cleanupLinks();
});

describe('legacy dispatched Code history boundary', () => {
  it('accepts exact registered session files but denies missing/outside/symlink replacements', () => {
    const temp = mkdtempSync(path.join(tmpdir(), 'super-history-'));
    try {
      const sessions = path.join(temp, 'sessions');
      mkdirSync(sessions);
      const file = path.join(sessions, 'session.jsonl');
      writeFileSync(file, '{}');
      const outside = path.join(temp, 'secret');
      writeFileSync(outside, 'secret');
      expect(resolveLegacyDispatchedHistoryFile(sessions, file)).toBe(realpathSync(file));
      expect(resolveLegacyDispatchedHistoryFile(sessions, outside)).toBeNull();
      expect(
        resolveLegacyDispatchedHistoryFile(sessions, path.join(sessions, 'missing'))
      ).toBeNull();
      const link = path.join(sessions, 'link.jsonl');
      linkFileSync(outside, link);
      expect(resolveLegacyDispatchedHistoryFile(sessions, link)).toBeNull();
      expect(resolveLegacyDispatchedHistoryFile(sessions, sessions)).toBeNull();
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
