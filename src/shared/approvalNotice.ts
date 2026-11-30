/**
 * 审批请求 →「它想做什么」的一行描述。
 *
 * 系统通知与手机推送此前都只给工具名 + 参数截断（`bash · git push origin main`），
 * 用户得自己推断这一批到底改不改文件。这里按 `kind` 换成一句人话，
 * 让通知在被瞥一眼时就能决定要不要回去看。
 *
 * 只产出 `{ key, params }`，不产出译文：main 段不能 import `@shared/i18n`
 * （会触发 rollup 多入口 chunk 异常），译文表留在各自模块内联。
 */

import type { ApprovalRequestInfo } from './types/agent';

export type ApprovalNoticeKey =
  | 'approval-run'
  | 'approval-edit'
  | 'approval-write'
  | 'approval-mcp';

export interface ApprovalNotice {
  key: ApprovalNoticeKey;
  params: { detail: string };
}

/** 通知可见区能放下的长度；超了给省略号，不要靠系统截断成半句。 */
const DETAIL_LIMIT = 80;
const ELLIPSIS = '…';

/** 压成一行并截断，保留首行语义（命令常带多行脚本）。 */
export function noticeDetail(text: string, fallback = ''): string {
  const firstLine = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '');
  const single = (firstLine ?? fallback).replace(/\s+/g, ' ').trim() || fallback;
  if (single.length <= DETAIL_LIMIT) return single;
  return `${single.slice(0, DETAIL_LIMIT - ELLIPSIS.length).trimEnd()}${ELLIPSIS}`;
}

const KEYS: Record<ApprovalRequestInfo['kind'], ApprovalNoticeKey> = {
  command: 'approval-run',
  'file-edit': 'approval-edit',
  'file-write': 'approval-write',
  mcp: 'approval-mcp',
};

/** 一条审批要做的事；`detail` 永远非空（退化到工具名）。 */
export function approvalNotice(
  request: Pick<ApprovalRequestInfo, 'kind' | 'tool' | 'summary'>
): ApprovalNotice {
  return {
    key: KEYS[request.kind] ?? 'approval-run',
    params: { detail: noticeDetail(request.summary, request.tool) },
  };
}
