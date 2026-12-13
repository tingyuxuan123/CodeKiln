import { describe, expect, it } from 'vitest';
import { checkReport, shellObservation } from './shellOutcome';

const failed = { kind: 'exit_nonzero', exitCode: 1 } as const;
const report = 'Test Files  2 failed | 3 passed (5)\nTests  8 failed | 201 passed (209)';
const run = "pnpm exec vitest run git.test.ts -t 'stage|push'";
const pipe = `2>&1 | tail -155; exit \${PIPESTATUS[0]}`;

describe('test runner receipts', () => {
  it.each([
    `${run} 2>&1`,
    `${run} ${pipe}`,
    `${run} 2>&1 | awk '/ FAIL |Tests  / || /workspace-lock-result/ || /"ok": (false|true)/'; exit \${PIPESTATUS[0]}`,
    'set -o pipefail; npm test 2>&1 | tail -n 40',
    'log=$(mktemp -t codekiln-git-tests); echo "$log"; pnpm test > "$log" 2>&1; code=$?; tail -32 "$log"; exit $code',
  ])('attributes a reported assertion failure to the test run: %s', (command) => {
    expect(shellObservation(command, report, failed)).toBe('tests');
    expect(checkReport(command, 'Tests  209 passed (209)')).toEqual({
      kind: 'tests',
      failed: false,
    });
  });

  it.each([
    `node other.js ${pipe}`,
    `${run} && broken ${pipe}`,
    `${run} 2>&1 | tail -30; exit 1`,
    `${run} 2>&1 | tail -30; exit \${PIPESTATUS[1]}`,
    `${run} 2>&1 | tail -30; exit "\${PIPESTATUS[0]}`,
    `${run} 2>&1 | tail -30; exit \${PIPESTATUS[0]}"`,
    `${run} 2>&1 | awk '{print "Tests  1 failed"}'; exit \${PIPESTATUS[0]}`,
    `${run} ${pipe}; false`,
    'log=$(mktemp); pnpm test > "$log" 2>&1; code=$?; tail -32 "$other"; exit $code',
  ])('does not infer a test outcome from an unrelated exit: %s', (command) => {
    expect(shellObservation(command, report, failed)).toBeUndefined();
    expect(checkReport(command, 'Tests  1 passed')).toBeUndefined();
  });

  it('keeps startup failures, timeouts and other exit codes visible as tool errors', () => {
    const command = `${run} ${pipe}`;
    expect(shellObservation(command, 'Cannot find module vitest', failed)).toBeUndefined();
    expect(shellObservation(command, report, { kind: 'deadline', exitCode: 1 })).toBeUndefined();
    expect(
      shellObservation(command, report, { kind: 'exit_nonzero', exitCode: 127 })
    ).toBeUndefined();
  });
});
