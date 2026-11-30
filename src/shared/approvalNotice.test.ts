import { describe, expect, it } from 'vitest';
import { type ApprovalNotice, approvalNotice, noticeDetail } from './approvalNotice';
import type { ApprovalRequestInfo } from './types/agent';

const request = (over: Partial<ApprovalRequestInfo>): ApprovalRequestInfo => ({
  requestId: 'r1',
  tool: 'bash',
  kind: 'command',
  summary: 'git push origin main',
  ...over,
});

describe('审批通知文案', () => {
  it('按 kind 给出「它想做什么」，而不是工具名加参数', () => {
    expect(approvalNotice(request({}))).toEqual({
      key: 'approval-run',
      params: { detail: 'git push origin main' },
    });
    expect(
      approvalNotice(request({ kind: 'file-edit', tool: 'edit', summary: 'src/a.ts' })).key
    ).toBe('approval-edit');
    expect(
      approvalNotice(request({ kind: 'file-write', tool: 'write', summary: 'src/b.ts' })).key
    ).toBe('approval-write');
  });

  it('MCP 工具点名具体工具，否则用户不知道批的是什么', () => {
    const notice = approvalNotice(request({ kind: 'mcp', tool: 'github_create_pr', summary: '' }));
    expect(notice.key).toBe('approval-mcp');
    expect(notice.params.detail).toBe('github_create_pr');
  });

  it('命令只取首行，避免多行脚本把通知撑爆', () => {
    const notice = approvalNotice(request({ summary: 'npm test\nnpm run build\nrm -rf /' }));
    expect(notice.params.detail).toBe('npm test');
  });

  it('超长内容截断并补省略号，长度按通知可见区算', () => {
    const detail = noticeDetail('a'.repeat(200));
    expect(detail.length).toBeLessThanOrEqual(80);
    expect(detail.endsWith('…')).toBe(true);
  });

  it('没有可显示的内容时退化到工具名，不留空通知', () => {
    expect(approvalNotice(request({ tool: 'webfetch', summary: '   ' })).params.detail).toBe(
      'webfetch'
    );
  });

  it('返回结构里不含译文，main 才能在不引入 i18n 的情况下使用', () => {
    const notice: ApprovalNotice = approvalNotice(request({}));
    expect(Object.keys(notice)).toEqual(['key', 'params']);
  });
});
