import { isReadOnlyCommand, isSimpleShellCommand } from './readOnlyCommand';
import { SHELL_FAILURE_DISPLAY } from './shellFailure';
import { stripAnsi } from './terminalText';
import type { ShellFailure } from './types/agent';

/** 只解释明确的工具回执，不根据模型的 description 或普通错误文本猜测退出码。 */
export function shellObservation(command: string, output: string, failure: ShellFailure) {
  if (failure.kind !== 'exit_nonzero' || failure.exitCode !== 1) return;
  const cmd = command.trim();
  if (
    /^(?:rg|[ef]?grep|git +grep) +\S/.test(cmd) &&
    isSimpleShellCommand(cmd) &&
    isReadOnlyCommand(cmd)
  ) {
    // 旧会话带有旧版 Next 提示。只认空输出，不能吞掉 stderr 或搜索工具自己的报错。
    const next = `Next: ${SHELL_FAILURE_DISPLAY.exit_nonzero.next}`;
    const text = output.endsWith(next) ? output.slice(0, -next.length) : output;
    if (/^(?:\(no output\)\s*)?Command exited with code 1$/.test(text.trim())) return 'no-match';
  }
  const report = checkReport(cmd, output);
  if (report?.failed) return report.kind;
}

/** 命令与报告必须同时匹配。脚本没启动、依赖缺失、只有退出码等情况仍是工具错误。 */
export function checkReport(
  command: string,
  output: string
): { kind: 'tests' | 'lint' | 'types'; failed: boolean } | undefined {
  const cmd = command.trim();
  if (
    !/^(?:(?:pnpm|npm|yarn|bun) +(?:(?:run|exec) +)?|npx +)?(?:vitest|jest|test|lint|biome|eslint|typecheck|tsc)(?: |$)/.test(
      cmd
    )
  )
    return;
  if (!isSimpleShellCommand(cmd)) return;
  const tail = stripAnsi(output.slice(-16000));
  if (/^[ \t]*(?:Test Files|Test Suites:|Tests:?) +[1-9]\d* failed\b/m.test(tail))
    return { kind: 'tests', failed: true };
  if (/^.+\(\d+,\d+\): error TS\d+:/m.test(tail)) return { kind: 'types', failed: true };
  const biome = /^Checked [1-9]\d* files? in .+\. No fixes applied\./m.test(tail);
  if (
    (biome && /^Found [1-9]\d* errors?\./m.test(tail)) ||
    /^\s*✖ [1-9]\d* problems? \(\d+ errors?/m.test(tail)
  )
    return { kind: 'lint', failed: true };
  if (/^[ \t]*(?:Test Files|Test Suites:|Tests:?) +[1-9]\d* passed\b/m.test(tail))
    return { kind: 'tests', failed: false };
  if (biome) return { kind: 'lint', failed: false };
}
