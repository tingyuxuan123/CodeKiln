import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createComposerDrafts } from './composerDraft';

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    values,
  };
}

describe('composer drafts (not session history)', () => {
  it('重载草稿保留所选工蜂和所属轮次，不接受无效工蜂名', () => {
    const disk = storage();
    const draft = {
      segments: [{ type: 'text' as const, text: '@alice hello' }],
      images: [],
      slash: null,
      swarmRecipient: { swarmId: 'A', name: 'alice' },
    };
    const drafts = createComposerDrafts(() => disk);
    drafts.set('a', draft);
    drafts.flush();
    expect(createComposerDrafts(() => disk).get('a')).toEqual(draft);
    drafts.set('b', {
      ...draft,
      swarmRecipient: { swarmId: 'A', name: 'all' },
    });
    drafts.flush();
    expect(createComposerDrafts(() => disk).get('b')?.swarmRecipient).toBeUndefined();
  });
  it('旧版string草稿仍可读，多技能只持久化命令不保存技能正文', () => {
    const disk = storage();
    const draft = {
      segments: [{ type: 'text' as const, text: '任务' }],
      images: [],
      slash: '/skill:a /skill:b',
    };
    const drafts = createComposerDrafts(() => disk);
    drafts.set('a', draft);
    drafts.flush();
    expect(createComposerDrafts(() => disk).get('a')).toEqual(draft);
    expect([...disk.values.values()].join('')).not.toContain('<skill');
  });
  it('survives a new repository with Unicode and ordered mentions isolated by focusKey', () => {
    const disk = storage();
    const drafts = createComposerDrafts(() => disk);
    const draft = {
      segments: [
        { type: 'text' as const, text: '中文 👨‍👩‍👧‍👦\n' },
        { type: 'file' as const, path: 'src/你好.ts', label: '你好' },
        { type: 'chat' as const, label: '讨论 😀', sessionFile: '/sessions/one.jsonl' },
      ],
      images: [],
      slash: '/review',
    };
    drafts.set('a', draft);
    drafts.set('b', { segments: [{ type: 'text', text: 'other' }], images: [], slash: null });
    drafts.flush();
    expect(createComposerDrafts(() => disk).get('a')).toEqual(draft);
    expect(createComposerDrafts(() => disk).get('b')?.segments).not.toEqual(draft.segments);
  });

  it('restores only the style id, and only on the draft that chose the design skill', () => {
    const disk = storage();
    const drafts = createComposerDrafts(() => disk);
    const draft = { segments: [], images: [], slash: '/skill:vetta-ui-design' };
    drafts.set('a', { ...draft, designStyleId: 'linear' });
    drafts.set('b', { ...draft, designStyleId: '../other' });
    drafts.set('c', { ...draft, slash: '/skill:review', designStyleId: 'linear' });
    drafts.flush();
    const restored = createComposerDrafts(() => disk);
    expect(restored.get('a')?.designStyleId).toBe('linear');
    expect(restored.get('b')?.designStyleId).toBeUndefined();
    expect(restored.get('c')?.designStyleId).toBeUndefined();
  });

  it('keeps images only in memory, removes dangling screenshot bindings on reload', () => {
    const disk = storage();
    const drafts = createComposerDrafts(() => disk);
    drafts.set('a', {
      segments: [
        {
          type: 'ui-element',
          id: 'e',
          label: '按钮',
          path: 'button',
          text: '提交',
          imageId: 'img',
        },
      ],
      images: [{ data: 'SECRET_BASE64', mimeType: 'image/png', id: 'img' }],
      slash: null,
    });
    drafts.flush();
    expect(drafts.get('a')?.images).toHaveLength(1);
    expect([...disk.values.values()].join('')).not.toContain('SECRET_BASE64');
    expect(createComposerDrafts(() => disk).get('a')).toMatchObject({
      images: [],
      segments: [{ imageId: '' }],
    });
  });

  it('validates dirty persisted input and strips unknown fields', () => {
    const disk = storage();
    disk.setItem(
      'enso-composer-draft:a',
      JSON.stringify({
        version: 1,
        segments: [
          null,
          { type: 'file', path: 1 },
          { type: 'text', text: '好😀', images: 'secret' },
          { type: 'chat', label: 'bad', sessionFile: null },
          { type: 'unknown', text: 'bad' },
        ],
        slash: {},
        recipient: { kind: 'agent-type', id: 'invalid' },
        images: [{ data: 'bad' }],
      })
    );
    expect(createComposerDrafts(() => disk).get('a')).toEqual({
      segments: [{ type: 'text', text: '好😀' }],
      images: [],
      slash: null,
    });
    disk.setItem('enso-composer-draft:b', '{broken');
    expect(createComposerDrafts(() => disk).get('b')).toBeUndefined();
  });

  it('clears empty/sent/deleted drafts and tolerates unavailable storage', () => {
    const disk = storage();
    const drafts = createComposerDrafts(() => disk);
    const draft = {
      segments: [{ type: 'text' as const, text: 'unsent' }],
      images: [],
      slash: null,
    };
    drafts.set('a', draft);
    drafts.delete('a');
    expect(createComposerDrafts(() => disk).get('a')).toBeUndefined();
    drafts.set('b', draft);
    drafts.set('b', { segments: [], images: [], slash: null });
    expect(disk.values.size).toBe(0);
    const unavailable = createComposerDrafts(() => {
      throw new Error('disabled');
    });
    expect(() => unavailable.set('c', draft)).not.toThrow();
    expect(() => unavailable.flush()).not.toThrow();
    expect(unavailable.get('c')).toEqual(draft);
  });
});

describe('草稿延迟写盘', () => {
  const draft = (text: string) => ({
    segments: [{ type: 'text' as const, text }],
    slash: null,
    images: [],
  });
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([0, 50])(
    '连续输入 50 字（间隔 %ims）内存立即可见，最后一次输入后 200ms 才写一次',
    (interval) => {
      const disk = storage();
      const writes = vi.spyOn(disk, 'setItem');
      const drafts = createComposerDrafts(() => disk);
      for (let i = 1; i <= 50; i++) {
        vi.advanceTimersByTime(interval);
        drafts.set('a', draft('字'.repeat(i)));
        expect(drafts.get('a')).toEqual(draft('字'.repeat(i)));
      }
      vi.advanceTimersByTime(199);
      expect(writes).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(writes).toHaveBeenCalledOnce();
      expect(createComposerDrafts(() => disk).get('a')).toEqual(draft('字'.repeat(50)));
      drafts.set('a', draft('字'.repeat(50)));
      vi.advanceTimersByTime(200);
      expect(writes).toHaveBeenCalledOnce();
    }
  );

  it.each(['delete', 'empty'])('删除或清空后待写内容不会复活（%s）', (mode) => {
    const disk = storage();
    const writes = vi.spyOn(disk, 'setItem');
    const remove = vi.spyOn(disk, 'removeItem');
    const drafts = createComposerDrafts(() => disk);
    drafts.set('a', draft('old'));
    vi.advanceTimersByTime(50);
    if (mode === 'delete') drafts.delete('a');
    else drafts.set('a', draft(''));
    expect(remove).toHaveBeenCalledWith('enso-composer-draft:a');
    vi.advanceTimersByTime(1000);
    expect(writes).not.toHaveBeenCalled();
    expect(drafts.get('a')).toBeUndefined();
    expect(disk.values.size).toBe(0);
  });

  it('按会话 flush，卸载与隐藏时同步写完，dispose 后不再监听', () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    const disk = storage();
    const drafts = createComposerDrafts(() => disk);
    drafts.set('a', draft('A'));
    drafts.set('b', draft('B'));
    drafts.flush('a');
    expect([...disk.values.keys()]).toEqual(['enso-composer-draft:a']);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(disk.values.size).toBe(1);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(disk.values.size).toBe(2);
    drafts.set('c', draft('C'));
    win.dispatchEvent(new Event('beforeunload'));
    expect(disk.values.size).toBe(3);
    drafts.dispose();
    drafts.set('d', draft('D'));
    win.dispatchEvent(new Event('beforeunload'));
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(disk.values.size).toBe(3);
    drafts.flush();
  });
});
