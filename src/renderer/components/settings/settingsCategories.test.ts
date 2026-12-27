import { describe, expect, it } from 'vitest';
import type { SettingsCategory } from './constants';
import {
  isCategoryVisible,
  resolveActiveCategory,
  resolveSettingsSubTab,
  visibleCategories,
  visibleCategoryGroups,
} from './settingsCategories';

const cats = [
  { id: 'general' as SettingsCategory },
  { id: 'tools' as SettingsCategory },
  { id: 'usage' as SettingsCategory },
];

const known = cats.map((category) => category.id);

describe('visibleCategories', () => {
  it('never hides pages that do not depend on a tool', () => {
    const ids = visibleCategories(cats, ['browser', 'web']).map((c) => c.id);
    expect(ids).toEqual(['general', 'tools', 'usage']);
  });
});

describe('resolveActiveCategory', () => {
  it('leaves the active page alone when it is still visible', () => {
    expect(resolveActiveCategory('usage', ['browser'], known)).toBe('usage');
  });
});

describe('已退役分页', () => {
  it('旧进程/热更新送来的不存在分页回落到通用页', () => {
    // 预设页与工作流页已移除：导航集合里没有它们，不能被当成合法选中项
    expect(resolveActiveCategory('presets' as SettingsCategory, [], known)).toBe('general');
    expect(resolveActiveCategory('workflows' as SettingsCategory, [], known)).toBe('general');
  });
});

describe('isCategoryVisible', () => {
  it('treats an unrelated disabled tool as irrelevant', () => {
    expect(isCategoryVisible('usage', ['browser'])).toBe(true);
  });
});

describe('visibleCategoryGroups', () => {
  it('keeps non-empty groups and omits empty groups', () => {
    const groups = [
      {
        id: 'core',
        items: [{ id: 'general' as SettingsCategory }, { id: 'chat' as SettingsCategory }],
      },
      { id: 'empty', items: [] as { id: SettingsCategory }[] },
      {
        id: 'agents',
        items: [{ id: 'agents' as SettingsCategory }],
      },
    ];
    expect(visibleCategoryGroups(groups, [])).toEqual([
      { id: 'core', items: [{ id: 'general' }, { id: 'chat' }] },
      { id: 'agents', items: [{ id: 'agents' }] },
    ]);
  });
});

describe('resolveSettingsSubTab', () => {
  it('maps providers deep links to the matching tab', () => {
    expect(resolveSettingsSubTab('providers', 'providers.root')).toBe('providers');
    expect(resolveSettingsSubTab('providers', 'providers.presets')).toBe('providers');
    expect(resolveSettingsSubTab('providers', 'providers.openai-1')).toBe('providers');
    expect(resolveSettingsSubTab('providers', 'providers.defaultModel')).toBe('routing');
    expect(resolveSettingsSubTab('providers', 'providers.virtualModels')).toBe('routing');
    expect(resolveSettingsSubTab('providers', 'providers.titleSummary')).toBe('routing');
    expect(resolveSettingsSubTab('providers', 'providers.approvalReviewer')).toBe('routing');
    expect(resolveSettingsSubTab('providers', 'providers.subagentModels')).toBe('routing');
  });

  it('maps appearance deep links to the matching tab', () => {
    expect(resolveSettingsSubTab('appearance', 'appearance.workspaceLayout')).toBe('theme');
    expect(resolveSettingsSubTab('appearance', 'appearance.themes')).toBe('theme');
    expect(resolveSettingsSubTab('appearance', 'appearance.theme')).toBe('theme');
    expect(resolveSettingsSubTab('appearance', 'appearance.accent')).toBe('theme');
    expect(resolveSettingsSubTab('appearance', 'appearance.uiFontSize')).toBe('typography');
    expect(resolveSettingsSubTab('appearance', 'appearance.chatTypography')).toBe('typography');
    expect(resolveSettingsSubTab('appearance', 'appearance.terminal')).toBe('typography');
    expect(resolveSettingsSubTab('appearance', 'appearance.background')).toBe('background');
  });

  it('returns null for categories without sub-tabs', () => {
    expect(resolveSettingsSubTab('general', 'general.language')).toBeNull();
    expect(resolveSettingsSubTab('chat', 'general.smartCompactEnabled')).toBeNull();
  });
});
