export type SubagentNoticeStatus = 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface SubagentNotice {
  header: string;
  title: string;
  agentId: string;
  runId: string;
  status: SubagentNoticeStatus;
  elapsed: string;
  report: string;
  truncated?: { shown: number; total: number };
  usage: { tokens: number; toolUses: number; durationMs: number };
}

const HEADER =
  /^Subagent "([^\n"]*)" \(agentId ([^,\s]+), runId ([^)\s]+)\) (succeeded|failed|cancelled|interrupted) after ([^\n]+)\.\n/;
const FOOTER =
  /\n<usage>subagent_tokens: (\d+)\ntool_uses: (\d+)\nduration_ms: (\d+)<\/usage>\nUse subagent report with runId (\S+) for the full result\.(?: To continue this coworker, use subagent send with agentId (\S+)\.)?$/;
const TRUNCATED_TAIL =
  /\n?\[(?:…|\.\.\.)the subagent's report was cut from (\d+) to its first (\d+) characters\]$/;

function cleanTruncatedReport(raw: string): string {
  // 清理截断时末尾残留的未闭合行首单 `*`（如 `**Result:` 被切掉首星号）或孤立结尾符号
  const unwrapped = raw
    .replace(/\n\*([^\s*\n][^\n]*)$/, '\n$1')
    .replace(/^\*([^\s*\n][^\n]*)$/, '$1')
    .replace(/[*`]+$/, '');
  return unwrapped.trimEnd();
}

/** 只投影 Main completionText 的完整包络；未知格式退回原文，不修改模型收到的通知。 */
export function parseAgentNotification(body: string): SubagentNotice[] | null {
  const text = body.replaceAll('\r\n', '\n').trim();
  const chunks = text.split(/\n\n---\n\n(?=Subagent "[^\n]*" \(agentId )/);
  const notices: SubagentNotice[] = [];
  for (const chunk of chunks) {
    const header = HEADER.exec(chunk);
    const footer = FOOTER.exec(chunk);
    if (
      !header ||
      !footer ||
      footer.index < header[0].length - 1 ||
      footer[4] !== header[3] ||
      (footer[5] !== undefined && footer[5] !== header[2])
    )
      return null;
    const [tokens, toolUses, durationMs] = footer.slice(1, 4).map(Number);
    if (![tokens, toolUses, durationMs].every(Number.isSafeInteger)) return null;
    const rawReport = chunk.slice(header[0].length, footer.index).trim();
    const cutMatch = TRUNCATED_TAIL.exec(rawReport);
    let report = rawReport;
    let truncated: SubagentNotice['truncated'];
    if (cutMatch) {
      const total = Number(cutMatch[1]);
      const shown = Number(cutMatch[2]);
      if (Number.isSafeInteger(total) && Number.isSafeInteger(shown)) {
        truncated = { shown, total };
        report = cleanTruncatedReport(rawReport.slice(0, cutMatch.index));
      }
    }
    notices.push({
      header: header[0].trimEnd(),
      title: header[1],
      agentId: header[2],
      runId: header[3],
      status: header[4] as SubagentNoticeStatus,
      elapsed: header[5],
      report,
      ...(truncated ? { truncated } : {}),
      usage: { tokens, toolUses, durationMs },
    });
  }
  return notices;
}
