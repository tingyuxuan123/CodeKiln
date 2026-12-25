import { describe, expect, it } from 'vitest';
import { foldTimeline, type TimelineItem } from '@/stores/sessions/timeline';
import { diffFoldMotion, EMPTY_FOLD_MOTION } from './foldMotion';

const tool = (key: string, name: string): TimelineItem => ({
  kind: 'tool',
  key,
  name,
  summary: key,
  output: null,
  state: 'ok',
  edits: null,
  writeContent: null,
  todos: null,
  durationMs: null,
  agentMeta: null,
});
const user: TimelineItem = { kind: 'user', key: 'u', text: 'q', images: [] };

function measurer(height = 90) {
  const spans: string[] = [];
  const measure = (from: string, to: string) => {
    spans.push(`${from}->${to}`);
    return height;
  };
  return { spans, measure };
}

describe('diffFoldMotion', () => {
  it('首帧已是组、测不到折前高度时不播', () => {
    const { measure } = measurer(0);
    const items = [user, tool('a', 'bash'), tool('b', 'read')];
    const opened = foldTimeline(items, false, new Set(['group-a']), { compact: true });
    const first = diffFoldMotion(EMPTY_FOLD_MOTION, opened, measure);
    expect(first.expands).toEqual([]);
    const closed = foldTimeline(items, false, new Set(), { compact: true });
    expect(diffFoldMotion(first.next, closed, measure).collapses).toEqual([]);
  });

  it('回合结束工作日志自动收起时记录平滑收拢高度（且封顶避免超长拖曳）', () => {
    const { spans, measure } = measurer(640);
    const items: TimelineItem[] = [
      user,
      tool('t-1', 'bash'),
      tool('t-2', 'bash'),
      { kind: 'text', key: 'a-1', text: '最终回复', streaming: false, turnEnd: true },
    ];
    const runningFolded = foldTimeline(items, true, new Set(), {
      compact: true,
      collapseCompletedActivity: true,
    });
    const first = diffFoldMotion(EMPTY_FOLD_MOTION, runningFolded, measure);
    expect(first.collapses).toEqual([]);

    const doneFolded = foldTimeline(items, false, new Set(), {
      compact: true,
      collapseCompletedActivity: true,
    });
    const second = diffFoldMotion(first.next, doneFolded, measure);
    expect(second.collapses).toEqual([{ key: 'worklog-u', height: 360 }]);
    expect(spans).toEqual(['group-t-1->group-t-1']);
  });

  it('连续工具就地合并成工具组时记录平滑收拢', () => {
    const { spans, measure } = measurer(84);
    const liveTwo = foldTimeline(
      [user, tool('t-1', 'bash'), tool('t-2', 'bash')],
      true,
      new Set(),
      {
        compact: false,
      }
    );
    const first = diffFoldMotion(EMPTY_FOLD_MOTION, liveTwo, measure);
    const grouped = foldTimeline(
      [user, tool('t-1', 'bash'), tool('t-2', 'bash')],
      false,
      new Set(),
      { compact: true }
    );
    const second = diffFoldMotion(first.next, grouped, measure);
    expect(second.collapses).toEqual([{ key: 'group-t-1', height: 84 }]);
    expect(spans).toEqual(['t-1->t-2']);
  });

  it('普通工具组展开时子行错峰揭示、再次收起时平滑收拢', () => {
    const { measure, spans } = measurer(120);
    const items: TimelineItem[] = [user, tool('t-1', 'bash'), tool('t-2', 'bash')];
    const closed = foldTimeline(items, false, new Set(), { compact: true });
    const first = diffFoldMotion(EMPTY_FOLD_MOTION, closed, measure);
    const opened = foldTimeline(items, false, new Set(['group-t-1']), { compact: true });
    const second = diffFoldMotion(first.next, opened, measure);
    expect(second.expands).toEqual(['group-t-1']);
    expect(second.children.get('t-1')).toEqual({ group: 'group-t-1', index: 0 });
    expect(second.children.get('t-2')).toEqual({ group: 'group-t-1', index: 1 });
    const reclosed = foldTimeline(items, false, new Set(), { compact: true });
    const third = diffFoldMotion(second.next, reclosed, measure);
    expect(third.collapses).toEqual([{ key: 'group-t-1', height: 120 }]);
    expect(spans).toEqual(['group-t-1->t-2']);
  });
});
