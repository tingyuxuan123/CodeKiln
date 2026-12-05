import type { GitStatusResult } from '@shared/types/git';
import { describe, expect, it } from 'vitest';
import {
  countGitChangedFiles,
  countRunningTasks,
  formatRailBadge,
  relativeDesignPaths,
  shouldShowSidePanelRail,
} from './sidePanelRailState';

describe('sidePanelRailState', () => {
  it('deduplicates staged and unstaged paths when counting Git changes', () => {
    const status: GitStatusResult = {
      ok: true,
      branch: 'main',
      head: 'abc',
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [
        { path: 'src/a.ts', status: 'modified' },
        { path: 'src/b.ts', status: 'added' },
      ],
      unstaged: [
        { path: 'src/a.ts', status: 'modified' },
        { path: 'src/c.ts', status: 'untracked' },
      ],
    };
    expect(countGitChangedFiles(status)).toBe(3);
    expect(countGitChangedFiles({ ok: false, error: 'unavailable' })).toBe(0);
    expect(countGitChangedFiles(null)).toBe(0);
  });

  it('formats badge counts cleanly with a 99+ cap', () => {
    expect(formatRailBadge(0)).toBeNull();
    expect(formatRailBadge(-2)).toBeNull();
    expect(formatRailBadge(6)).toBe('6');
    expect(formatRailBadge(99)).toBe('99');
    expect(formatRailBadge(120)).toBe('99+');
  });

  it('counts only running background tasks', () => {
    expect(countRunningTasks(undefined)).toBe(0);
    expect(
      countRunningTasks([{ status: 'running' }, { status: 'done' }, { status: 'running' }])
    ).toBe(2);
  });

  it('shows the rail only when the side panel is collapsed and a conversation is active', () => {
    expect(shouldShowSidePanelRail({ sideOpen: false, conversationId: 'conv-1' })).toBe(true);
    expect(shouldShowSidePanelRail({ sideOpen: true, conversationId: 'conv-1' })).toBe(false);
    expect(shouldShowSidePanelRail({ sideOpen: false, conversationId: undefined })).toBe(false);
  });

  it('extracts workspace-relative .vetd paths only for the active session when design is enabled', () => {
    const listing = {
      sessionId: 'conv-1',
      cwd: '/repo',
      paths: ['/repo/designs/home.vetd', '/repo/old.vetd', '/other/outside.vetd'],
    };
    expect(relativeDesignPaths(listing, 'conv-1', true)).toEqual(['designs/home.vetd', 'old.vetd']);
    expect(relativeDesignPaths(listing, 'conv-2', true)).toEqual([]);
    expect(relativeDesignPaths(listing, 'conv-1', false)).toEqual([]);
    expect(relativeDesignPaths(null, 'conv-1', true)).toEqual([]);
  });
});
