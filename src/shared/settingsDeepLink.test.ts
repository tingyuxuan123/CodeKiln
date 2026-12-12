import { describe, expect, it } from 'vitest';
import {
  extensionEntryIdForRow,
  extensionKindForCategory,
  isExtensionsCategory,
  parseSettingsDeepLink,
} from './settingsDeepLink';

describe('parseSettingsDeepLink', () => {
  it('安装链接限定插件页并沿HTTPS安装地址校验，插件定位不允许磁盘路径', () => {
    expect(
      parseSettingsDeepLink({
        category: 'plugins',
        rowId: 'plugins.enso',
        pluginInstallUrl: 'https://example.com/plugin.zip',
        pluginId: 'a.b',
      })
    ).toEqual({
      category: 'plugins',
      rowId: 'plugins.enso',
      pluginInstallUrl: 'https://example.com/plugin.zip',
      pluginId: 'a.b',
    });
    expect(
      parseSettingsDeepLink({
        category: 'general',
        rowId: 'general.language',
        pluginInstallUrl: 'https://example.com/a.zip',
      })
    ).toBeNull();
    expect(
      parseSettingsDeepLink({
        category: 'plugins',
        rowId: 'plugins.enso',
        pluginId: '../../secret',
      })
    ).toBeNull();
  });
  it('解析合法深链', () => {
    expect(parseSettingsDeepLink({ category: 'general', rowId: 'general.language' })).toEqual({
      category: 'general',
      rowId: 'general.language',
    });
  });

  it('接受所有合法分类', () => {
    const categories = [
      'general',
      'chat',
      'shortcuts',
      'appearance',
      'providers',
      'images',
      'computer',
      'skills',
      'plugins',
      'mcp',
      'instructions',
      'agents',
      'tools',
      'phone',
      'ssh',
      'usage',
      'resources',
    ];
    for (const category of categories) {
      expect(parseSettingsDeepLink({ category, rowId: `${category}.row` })).toEqual({
        category,
        rowId: `${category}.row`,
      });
    }
  });

  it('已退役的预设和工作流分类深链被拒绝，设置窗口回落到通用页', () => {
    expect(parseSettingsDeepLink({ category: 'presets', rowId: 'presets.root' })).toBeNull();
    expect(parseSettingsDeepLink({ category: 'workflows', rowId: 'workflows.root' })).toBeNull();
  });

  it('已移除的语音输入设置深链被拒绝', () => {
    expect(parseSettingsDeepLink({ category: 'voice', rowId: 'voice.root' })).toBeNull();
  });

  it('非法分类返回 null', () => {
    expect(parseSettingsDeepLink({ category: 'nope', rowId: 'x' })).toBeNull();
  });

  it('缺失 rowId 返回 null', () => {
    expect(parseSettingsDeepLink({ category: 'general' })).toBeNull();
  });

  it('空字符串 rowId 返回 null', () => {
    expect(parseSettingsDeepLink({ category: 'general', rowId: '' })).toBeNull();
  });

  it('rowId 非字符串返回 null', () => {
    expect(parseSettingsDeepLink({ category: 'general', rowId: 1 })).toBeNull();
  });

  it('非对象输入返回 null', () => {
    expect(parseSettingsDeepLink(null)).toBeNull();
    expect(parseSettingsDeepLink(undefined)).toBeNull();
    expect(parseSettingsDeepLink('general')).toBeNull();
    expect(parseSettingsDeepLink(42)).toBeNull();
  });
});

describe('扩展页接管的设置分类', () => {
  it('技能 / MCP / 插件归扩展页，其余分类仍归设置窗口', () => {
    for (const category of ['skills', 'mcp', 'plugins']) {
      expect(isExtensionsCategory(category)).toBe(true);
    }
    for (const category of ['general', 'instructions', 'appearance', 'nope']) {
      expect(isExtensionsCategory(category)).toBe(false);
    }
  });

  it('分类映射到扩展页的类型筛选', () => {
    expect(extensionKindForCategory('skills')).toBe('skill');
    expect(extensionKindForCategory('mcp')).toBe('mcp');
    expect(extensionKindForCategory('plugins')).toBe('plugin');
    expect(extensionKindForCategory('instructions')).toBeNull();
  });

  it('只有带条目 id 的 rowId 才定位到扩展页条目', () => {
    expect(extensionEntryIdForRow('skills', 'skills.abc')).toBe('abc');
    expect(extensionEntryIdForRow('mcp', 'mcp.docs')).toBe('docs');
    expect(extensionEntryIdForRow('plugins', 'plugins.review')).toBe('review');
    // 分类根条目与原生插件安装条目没有对应条目。
    expect(extensionEntryIdForRow('skills', 'skills.root')).toBeNull();
    expect(extensionEntryIdForRow('mcp', 'mcp.root')).toBeNull();
    expect(extensionEntryIdForRow('plugins', 'plugins.enso')).toBeNull();
    // 跨分类的 rowId 不误认。
    expect(extensionEntryIdForRow('mcp', 'skills.abc')).toBeNull();
  });
});
