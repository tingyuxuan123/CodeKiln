import { describe, expect, it } from 'vitest';
import { exploreStepsKey, foldTimeline, type TimelineItem } from '@/stores/sessions/timeline';
import { diffFoldMotion, EMPTY_FOLD_MOTION } from './foldMotion';

const tool = (key: string, name: string, state: 'ok' | 'running' = 'ok'): TimelineItem => ({
  kind: 'tool',
  key,
  name,
  summary: key,
  output: null,
  state,
  edits: null,
  writeContent: null,
  todos: null,
  durationMs: null,
  agentMeta: null,
});
const user: TimelineItem = { kind: 'user', key: 'u', text: 'q', images: [] };
const live = [
  user,
  tool('m', 'explore_mark'),
  tool('r', 'read'),
  tool('f', 'explore_fold', 'running'),
];
const paired = [user, tool('m', 'explore_mark'), tool('r', 'read'), tool('f', 'explore_fold')];
const KEY = 'explore-m';
const STEPS = new Set([KEY, exploreStepsKey(KEY)]);

function measurer(height = 90) {
  const spans: string[] = [];
  const measure = (from: string, to: string) => {
    spans.push(`${from}->${to}`);
    return height;
  };
  return { spans, measure };
}

describe('diffFoldMotion', () => {
  it('刚配对：上一帧平铺的 mark 到 fold 收拢，从 mark 顶量到 fold 底', () => {
    const { spans, measure } = measurer();
    const first = diffFoldMotion(EMPTY_FOLD_MOTION, foldTimeline(live, true, new Set()), measure);
    expect(first.collapses).toEqual([]);
    const second = diffFoldMotion(first.next, foldTimeline(paired, true, new Set()), measure);
    expect(second.collapses).toEqual([{ key: KEY, height: 90, pair: true }]);
    expect(spans).toEqual(['m->f']);
  });

  it('展开过程时子行带组内序号；再收起从组头量到最后一行；只展开目标与结果不播', () => {
    const { spans, measure } = measurer();
    const first = diffFoldMotion(
      EMPTY_FOLD_MOTION,
      foldTimeline(paired, false, new Set()),
      measure
    );
    expect(first.collapses).toEqual([]);
    const summary = diffFoldMotion(
      first.next,
      foldTimeline(paired, false, new Set([KEY])),
      measure
    );
    expect(summary.expands).toEqual([]);
    expect(summary.children.size).toBe(0);
    const opened = diffFoldMotion(summary.next, foldTimeline(paired, false, STEPS), measure);
    expect(opened.expands).toEqual([KEY]);
    expect(opened.children.get('r')).toEqual({ group: KEY, index: 1 });
    const closed = diffFoldMotion(
      opened.next,
      foldTimeline(paired, false, new Set([KEY])),
      measure
    );
    expect(closed.collapses).toEqual([{ key: KEY, height: 90, pair: false }]);
    expect(spans).toEqual([`${KEY}->f`]);
  });

  it('首帧已是组、测不到折前高度时不播', () => {
    const { measure } = measurer(0);
    const first = diffFoldMotion(EMPTY_FOLD_MOTION, foldTimeline(live, true, new Set()), measure);
    expect(
      diffFoldMotion(first.next, foldTimeline(paired, true, new Set()), measure).collapses
    ).toEqual([]);
    expect(
      diffFoldMotion(EMPTY_FOLD_MOTION, foldTimeline(paired, true, STEPS), measure).expands
    ).toEqual([]);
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
    expect(second.collapses).toEqual([{ key: 'worklog-u', height: 360, pair: false }]);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatch(/^worklog-u->/);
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
    expect(second.collapses).toEqual([{ key: 'group-t-1', height: 84, pair: false }]);
    expect(spans).toEqual(['t-1->t-2']);
  });

  it('普通工具组展开时子行错峰揭示、再次收起时平滑收拢', () => {
    const { measure } = measurer(120);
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
    expect(third.collapses).toEqual([{ key: 'group-t-1', height: 120, pair: false }]);
  });
});
