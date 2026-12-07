import {
  buildSettingsCatalog,
  type SettingsSearchEntry,
  searchSettingsEntries,
} from '@shared/searchAnything';
import type { SettingsDeepLink } from '@shared/settingsDeepLink';
import {
  BarChart3,
  Bot,
  ChevronRight,
  ExternalLink,
  FileText,
  Gauge,
  Keyboard,
  MessageSquare,
  Palette,
  Search,
  Server,
  Smartphone,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import * as React from 'react';
import { GeneralPreferencesIcon } from '@/components/app/NavIcons';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings';
import { AgentTypesSettings } from './AgentTypesSettings';
import { AppearanceSettings, type AppearanceSettingsTab } from './AppearanceSettings';
import { BuiltinToolsSettings } from './BuiltinToolsSettings';
import { ChatSettings } from './ChatSettings';
import type { SettingsCategory } from './constants';
import { DevicesSettings } from './DevicesSettings';
import { GeneralSettings } from './GeneralSettings';
import { InstructionsSettings } from './InstructionsSettings';
import { KeybindingsSettings } from './KeybindingsSettings';
import { ProvidersSettings, type ProvidersSettingsTab } from './ProvidersSettings';
import { ResourcesSettings } from './ResourcesSettings';
import { SETTINGS_CARD_CLASS, SettingsPageHeader, SettingsSection } from './SettingsLayout';
import { SshSettings } from './SshSettings';
import {
  isCategoryVisible,
  resolveActiveCategory,
  resolveSettingsSubTab,
  visibleCategoryGroups,
} from './settingsCategories';
import { UsageSettings } from './UsageSettings';

const WIDE_CATEGORIES = new Set<SettingsCategory>(['usage', 'resources']);

function flashSettingsRow(rowId: string): void {
  // 等两帧：首帧提交分类/页内 Tab 切换后的 DOM，次帧再滚动与高亮。
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-settings-row="${CSS.escape(rowId)}"]`);
      if (!(el instanceof HTMLElement)) return;
      el.scrollIntoView({ block: 'center' });
      el.dataset.settingsFlash = 'true';
      window.setTimeout(() => {
        delete el.dataset.settingsFlash;
      }, 1600);
    });
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return <>{text}</>;
  const regex = new RegExp(`(${tokens.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(regex);
  let offset = 0;
  return (
    <>
      {parts.map((part, index) => {
        const key = `${offset}-${index}`;
        offset += part.length;
        return index % 2 === 1 ? (
          <mark key={key} className="rounded-[3px] bg-brand/16 px-[1px] text-foreground">
            {part}
          </mark>
        ) : (
          <React.Fragment key={key}>{part}</React.Fragment>
        );
      })}
    </>
  );
}

interface NavCategoryItem {
  id: SettingsCategory;
  icon: React.ElementType;
  label: string;
}

interface NavCategoryGroup {
  id: string;
  label: string;
  items: NavCategoryItem[];
}

/** 搜索结果分组：`external` 表示该分类的页面已迁到主窗口扩展页。 */
interface SearchSection {
  id: SettingsCategory;
  label: string;
  external?: boolean;
}

export function SettingsContent() {
  const { t } = useI18n();
  const [activeCategory, setActiveCategory] = React.useState<SettingsCategory>('general');
  const [flashRowId, setFlashRowId] = React.useState<string | null>(null);
  const [subTabRequest, setSubTabRequest] = React.useState<{
    category: SettingsCategory;
    tab: string;
    seq: number;
  } | null>(null);
  const [searchQuery, setSearchQuery] = React.useState('');
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);

  const disabledBuiltinTools = useSettingsStore((state) => state.disabledBuiltinTools);
  const providers = useSettingsStore((state) => state.providers);
  const skills = useSettingsStore((state) => state.skills);
  const mcpServers = useSettingsStore((state) => state.mcpServers);
  const instructions = useSettingsStore((state) => state.instructions);

  const navigateToLink = React.useCallback((link: SettingsDeepLink) => {
    setSearchQuery('');
    setActiveCategory(link.category);
    const subTab = resolveSettingsSubTab(link.category, link.rowId);
    if (subTab) {
      setSubTabRequest((prev) => ({
        category: link.category,
        tab: subTab,
        seq: (prev?.seq ?? 0) + 1,
      }));
    }
    setFlashRowId(link.rowId);
  }, []);

  React.useEffect(() => {
    void window.electronAPI.window.consumeSettingsDeepLink().then((link) => {
      if (link) navigateToLink(link);
    });
    return window.electronAPI.window.onSettingsDeepLink(navigateToLink);
  }, [navigateToLink]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  React.useLayoutEffect(() => {
    if (!flashRowId) return;
    flashSettingsRow(flashRowId);
    const timer = window.setTimeout(() => setFlashRowId(null), 1600);
    return () => window.clearTimeout(timer);
  }, [flashRowId]);

  const allGroups: NavCategoryGroup[] = React.useMemo(
    () => [
      {
        id: 'preferences',
        label: t('Preferences'),
        items: [
          { id: 'general', icon: GeneralPreferencesIcon, label: t('General') },
          { id: 'chat', icon: MessageSquare, label: t('Conversations') },
          { id: 'appearance', icon: Palette, label: t('Appearance') },
          { id: 'shortcuts', icon: Keyboard, label: t('Shortcuts') },
        ],
      },
      {
        id: 'models-agents',
        label: t('Models & Agents'),
        items: [
          { id: 'providers', icon: Server, label: t('Model Providers') },
          { id: 'tools', icon: Wrench, label: t('Built-in tools') },
          { id: 'agents', icon: Bot, label: t('Agent types') },
          { id: 'instructions', icon: FileText, label: t('Instruction Files') },
        ],
      },
      {
        id: 'remote',
        label: t('Remote & Devices'),
        items: [
          { id: 'phone', icon: Smartphone, label: t('Devices') },
          { id: 'ssh', icon: Terminal, label: t('SSH') },
        ],
      },
      {
        id: 'insights',
        label: t('Insights'),
        items: [
          { id: 'usage', icon: BarChart3, label: t('Usage') },
          { id: 'resources', icon: Gauge, label: t('Resources') },
        ],
      },
    ],
    [t]
  );

  const categoryGroups = visibleCategoryGroups(allGroups, disabledBuiltinTools);
  const visibleItems = React.useMemo(
    () => categoryGroups.flatMap((group) => group.items),
    [categoryGroups]
  );
  const knownCategories = allGroups.flatMap((group) => group.items.map((item) => item.id));

  // 当前页随功能开关隐藏时，落到能重新启用该功能的地方。
  const resolvedCategory = resolveActiveCategory(
    activeCategory,
    disabledBuiltinTools,
    knownCategories
  );
  React.useEffect(() => {
    if (resolvedCategory !== activeCategory) setActiveCategory(resolvedCategory);
  }, [resolvedCategory, activeCategory]);

  const trimmedQuery = searchQuery.trim();
  const isSearching = trimmedQuery.length > 0;

  const searchHits = React.useMemo(() => {
    if (!trimmedQuery) return [];
    const catalog = buildSettingsCatalog({
      providers: providers.map((p) => ({ id: p.id, name: p.name })),
      skills: skills.map((s) => ({ id: s.id, name: s.name })),
      mcpServers: mcpServers.map((m) => ({ id: m.id, name: m.name })),
      instructions: instructions.map((i) => ({ id: i.id, name: i.name })),
    }).filter((entry) =>
      isCategoryVisible(entry.category as SettingsCategory, disabledBuiltinTools)
    );
    return searchSettingsEntries(catalog, trimmedQuery, { translate: t, limit: 60 });
  }, [trimmedQuery, providers, skills, mcpServers, instructions, disabledBuiltinTools, t]);

  const hitsByCategory = React.useMemo(() => {
    const map = new Map<SettingsCategory, SettingsSearchEntry[]>();
    for (const entry of searchHits) {
      const cat = entry.category as SettingsCategory;
      const list = map.get(cat);
      if (list) list.push(entry);
      else map.set(cat, [entry]);
    }
    return map;
  }, [searchHits]);

  const isWidePage = !isSearching && WIDE_CATEGORIES.has(activeCategory);
  const isMac = window.electronAPI?.env?.platform === 'darwin';
  const selectCategory = (id: SettingsCategory) => {
    setSearchQuery('');
    setActiveCategory(id);
    if (panelRef.current) panelRef.current.scrollTop = 0;
  };

  // 技能 / MCP / 插件已迁到主窗口「扩展」页：搜索仍能命中，但只能跳到扩展页打开。
  const searchSections = React.useMemo<SearchSection[]>(
    () => [
      ...visibleItems.map((item) => ({ id: item.id, label: item.label })),
      { id: 'skills', label: t('Skills'), external: true },
      { id: 'mcp', label: t('MCP Servers'), external: true },
      { id: 'plugins', label: t('Claude Code plugins'), external: true },
    ],
    [visibleItems, t]
  );
  const openInExtensions = React.useCallback((link: SettingsDeepLink) => {
    // Main 识别扩展分类后改投主窗口扩展页；设置窗口保持当前搜索结果。
    void window.electronAPI.window.openSettings(link);
  }, []);

  return (
    <div className="flex h-full w-full border-t border-line/80" data-slot="settings-content">
      {/* Left: Grouped Navigation + Elevated Search */}
      <nav
        aria-label={t('Settings')}
        className="flex w-[236px] shrink-0 flex-col border-r border-line/80 bg-nav px-[10px] pt-[12px] pb-[12px] max-sm:w-[184px]"
        data-slot="settings-navigation"
      >
        <div className="mb-[8px]">
          <div className="relative flex h-[calc(32rem/14)] items-center rounded-[9px] border border-line/90 bg-card shadow-xs transition-shadow focus-within:border-ring/60 focus-within:ring-[3px] focus-within:ring-ring/15">
            <Search className="pointer-events-none absolute left-[10px] size-[calc(14rem/14)] text-muted-foreground" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
                event.stopPropagation();
                if (searchQuery) setSearchQuery('');
                else event.currentTarget.blur();
              }}
              placeholder={t('Search settings…')}
              aria-label={t('Search settings…')}
              className="h-full w-full bg-transparent pr-[36px] pl-[30px] text-[calc(12.5rem/14)] text-foreground placeholder:text-muted-foreground/75 outline-none"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
                aria-label={t('Clear')}
                className="absolute right-[7px] grid size-[18px] place-items-center rounded-full bg-muted text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-[10px]" />
              </button>
            ) : (
              <kbd
                aria-hidden
                className="pointer-events-none absolute right-[8px] font-sans text-[calc(11rem/14)] text-muted-foreground/65"
              >
                {isMac ? '⌘F' : 'Ctrl+F'}
              </kbd>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-[2px]">
          <div>
            {categoryGroups.map((group, groupIndex) => (
              <div
                key={group.id}
                className={cn(
                  'space-y-[1px]',
                  groupIndex > 0 && 'mt-[5px] border-t border-line/65 pt-[5px]'
                )}
              >
                <p className="px-[9px] pb-[2px] font-medium text-[calc(11rem/14)] leading-[calc(15rem/14)] text-muted-foreground/75">
                  {group.label}
                </p>
                {group.items.map((category) => {
                  const matchCount = isSearching
                    ? (hitsByCategory.get(category.id)?.length ?? 0)
                    : null;
                  return (
                    <button
                      type="button"
                      key={category.id}
                      onClick={() => selectCategory(category.id)}
                      aria-current={
                        !isSearching && activeCategory === category.id ? 'page' : undefined
                      }
                      className={cn(
                        'flex min-h-[calc(26rem/14)] w-full items-center gap-[8px] rounded-[7px] px-[9px] py-[3px] text-left text-[calc(13rem/14)] outline-none transition-[background-color,color,opacity] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-nav',
                        activeCategory === category.id
                          ? 'bg-selection font-medium text-selection-foreground'
                          : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                        isSearching &&
                          activeCategory === category.id &&
                          'bg-transparent font-normal',
                        isSearching && matchCount === 0 && 'opacity-45'
                      )}
                    >
                      <category.icon className="size-[calc(15rem/14)] shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{category.label}</span>
                      {matchCount !== null && matchCount > 0 && (
                        <span className="shrink-0 rounded-full bg-muted px-[6px] py-[1px] font-medium text-[calc(11rem/14)] text-muted-foreground tabular-nums">
                          {matchCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </nav>

      {/* Right: Soft Canvas + Centered Editorial Column */}
      <div
        ref={panelRef}
        className="min-w-0 flex-1 overflow-y-auto bg-shell/55 px-[36px] pt-[36px] pb-[52px] max-sm:px-[20px] max-sm:pt-[24px]"
        data-slot="settings-panel"
      >
        <div className={cn('mx-auto w-full', isWidePage ? 'max-w-[980px]' : 'max-w-[660px]')}>
          {isSearching ? (
            <SettingsSearchResults
              query={trimmedQuery}
              sections={searchSections}
              hitsByCategory={hitsByCategory}
              totalCount={searchHits.length}
              onSelect={navigateToLink}
              onOpenExternal={openInExtensions}
            />
          ) : (
            <>
              {activeCategory === 'general' && <GeneralSettings />}
              {activeCategory === 'chat' && <ChatSettings />}
              {activeCategory === 'shortcuts' && <KeybindingsSettings />}
              {activeCategory === 'appearance' && (
                <AppearanceSettings
                  requestedTab={
                    subTabRequest?.category === 'appearance'
                      ? {
                          tab: subTabRequest.tab as AppearanceSettingsTab,
                          seq: subTabRequest.seq,
                        }
                      : undefined
                  }
                />
              )}
              {activeCategory === 'providers' && (
                <ProvidersSettings
                  requestedTab={
                    subTabRequest?.category === 'providers'
                      ? {
                          tab: subTabRequest.tab as ProvidersSettingsTab,
                          seq: subTabRequest.seq,
                        }
                      : undefined
                  }
                />
              )}
              {activeCategory === 'instructions' && <InstructionsSettings />}
              {activeCategory === 'agents' && <AgentTypesSettings />}
              {activeCategory === 'tools' && <BuiltinToolsSettings focusRowId={flashRowId} />}
              {activeCategory === 'phone' && <DevicesSettings />}
              {activeCategory === 'ssh' && <SshSettings />}
              {activeCategory === 'usage' && <UsageSettings />}
              {activeCategory === 'resources' && <ResourcesSettings />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function SettingsSearchResults({
  query,
  sections,
  hitsByCategory,
  totalCount,
  onSelect,
  onOpenExternal,
}: {
  query: string;
  sections: SearchSection[];
  hitsByCategory: Map<SettingsCategory, SettingsSearchEntry[]>;
  totalCount: number;
  onSelect: (link: SettingsDeepLink) => void;
  onOpenExternal: (link: SettingsDeepLink) => void;
}) {
  const { t } = useI18n();

  return (
    <div className="space-y-[28px]" data-slot="settings-search-results">
      <SettingsPageHeader
        title={t('Search results')}
        description={
          totalCount > 0
            ? t('{{count}} results for "{{query}}"', { count: totalCount, query })
            : undefined
        }
      />

      {totalCount === 0 ? (
        <div
          className={cn(
            SETTINGS_CARD_CLASS,
            'flex flex-col items-center justify-center px-[24px] py-[44px] text-center'
          )}
        >
          <span className="mb-[10px] grid size-[36px] place-items-center rounded-[10px] bg-muted text-muted-foreground">
            <Search className="size-[16px]" />
          </span>
          <p className="font-medium text-[calc(14rem/14)] text-foreground">
            {t('No settings match "{{query}}"', { query })}
          </p>
          <p className="mt-[4px] text-[calc(12.5rem/14)] text-muted-foreground">
            {t('Try a different keyword or browse the sections on the left.')}
          </p>
        </div>
      ) : (
        <div className="space-y-[24px]">
          {sections.map((section) => {
            const rows = hitsByCategory.get(section.id);
            if (!rows || rows.length === 0) return null;
            return (
              <SettingsSection
                key={section.id}
                title={section.label}
                count={rows.length}
                note={section.external ? t('Managed in Extensions.') : undefined}
                card
              >
                {rows.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    data-external={section.external ? 'true' : undefined}
                    onClick={() => {
                      const link = { category: section.id, rowId: row.id };
                      if (section.external) onOpenExternal(link);
                      else onSelect(link);
                    }}
                    className="flex min-h-[calc(54rem/14)] w-full items-center justify-between gap-[16px] px-[16px] py-[11px] text-left outline-none transition-colors hover:bg-accent/55 focus-visible:bg-accent/65"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-[calc(13rem/14)] leading-[calc(19rem/14)] text-foreground">
                        <HighlightedText text={t(row.title)} query={query} />
                      </p>
                      {row.description && (
                        <p className="mt-[2px] line-clamp-2 text-[calc(12rem/14)] leading-[calc(17rem/14)] text-muted-foreground">
                          <HighlightedText text={t(row.description)} query={query} />
                        </p>
                      )}
                    </div>
                    {section.external ? (
                      <span className="flex shrink-0 items-center gap-[4px] text-[calc(12rem/14)] text-muted-foreground">
                        {t('Open in Extensions')}
                        <ExternalLink className="size-[14px]" />
                      </span>
                    ) : (
                      <ChevronRight className="size-[15px] shrink-0 text-muted-foreground/70" />
                    )}
                  </button>
                ))}
              </SettingsSection>
            );
          })}
        </div>
      )}
    </div>
  );
}
