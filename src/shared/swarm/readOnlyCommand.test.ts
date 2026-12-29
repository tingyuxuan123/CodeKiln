import { describe, expect, it } from 'vitest';
import { classifyReadOnlyCommand, isCommandInsideCopy } from './readOnlyCommand';

describe('classifyReadOnlyCommand', () => {
  it('allows safe read-only inspection commands and pipelines', () => {
    expect(classifyReadOnlyCommand('git status')).toEqual({ allowed: true });
    expect(classifyReadOnlyCommand('git diff --stat HEAD')).toEqual({ allowed: true });
    expect(classifyReadOnlyCommand('git log -n 10 --oneline | head -n 5')).toEqual({
      allowed: true,
    });
    expect(classifyReadOnlyCommand('rg -n "SwarmService" src/ 2>/dev/null')).toEqual({
      allowed: true,
    });
    expect(classifyReadOnlyCommand('ls -la src && cat package.json | jq .name')).toEqual({
      allowed: true,
    });
    expect(classifyReadOnlyCommand('sed -n "1,20p" src/index.ts')).toEqual({ allowed: true });
    expect(classifyReadOnlyCommand('node --version')).toEqual({ allowed: true });
  });

  it('rejects mutating commands, redirections, command substitutions, and dangerous flags', () => {
    expect(classifyReadOnlyCommand('')).toMatchObject({ allowed: false });
    expect(classifyReadOnlyCommand('echo hi > out.txt')).toMatchObject({ allowed: false });
    expect(classifyReadOnlyCommand('cat $(whoami)')).toMatchObject({ allowed: false });
    expect(classifyReadOnlyCommand('echo `rm -rf /`')).toMatchObject({ allowed: false });
    expect(classifyReadOnlyCommand('git checkout -b hack')).toMatchObject({ allowed: false });
    expect(classifyReadOnlyCommand('git -c core.fsmonitor=evil status')).toMatchObject({
      allowed: false,
    });
    expect(classifyReadOnlyCommand('find . -name "*.ts" -exec rm {} +')).toMatchObject({
      allowed: false,
    });
    expect(classifyReadOnlyCommand('sed -i "s/a/b/" file.txt')).toMatchObject({ allowed: false });
    expect(classifyReadOnlyCommand('rm -rf dist')).toMatchObject({ allowed: false });
    expect(classifyReadOnlyCommand('pnpm test')).toMatchObject({ allowed: false });
    expect(classifyReadOnlyCommand('cat <<EOF\nhi\nEOF')).toMatchObject({ allowed: false });
  });
});

describe('isCommandInsideCopy', () => {
  it('detects commands explicitly scoped inside a known worker copy path', () => {
    const copies = ['/Users/me/copies/wc-1/repo'];
    expect(isCommandInsideCopy('cd /Users/me/copies/wc-1/repo && pnpm test', copies)).toBe(true);
    expect(isCommandInsideCopy('cd "/Users/me/copies/wc-1/repo" && vitest run', copies)).toBe(true);
    expect(isCommandInsideCopy("cd '/Users/me/copies/wc-1/repo' && npm test", copies)).toBe(true);
    expect(isCommandInsideCopy('cd /Users/me/copies/wc-1/repo/subdir && pnpm test', copies)).toBe(
      true
    );

    // Rejects escaping outside copy, sibling prefix tricks, or unrelated paths.
    expect(isCommandInsideCopy('cd /Users/me/copies/wc-1/repo-other && pnpm test', copies)).toBe(
      false
    );
    expect(isCommandInsideCopy('cd /Users/me/copies/wc-1/repo/.. && pnpm test', copies)).toBe(
      false
    );
    expect(isCommandInsideCopy('pnpm test', copies)).toBe(false);
  });
});
