import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from '@shared/localImage';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  FolderOpen,
  Heart,
  ImageIcon,
  Monitor,
  Moon,
  PanelLeft,
  RefreshCw,
  Sun,
} from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Combobox,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
} from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@/components/ui/tabs';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useI18n } from '@/i18n';
import {
  defaultDarkTheme,
  getThemeNames,
  getXtermTheme,
  type XtermTheme,
} from '@/lib/ghosttyTheme';
import { cn } from '@/lib/utils';
import { usePluginThemesStore } from '@/stores/pluginThemes';
import {
  ACCENT_COLORS,
  type AccentColor,
  type BackgroundSizeMode,
  type BackgroundSourceType,
  type FontWeight,
  type Theme,
  useSettingsStore,
} from '@/stores/settings';
import { AppearanceThemeCards } from './AppearanceThemeCards';
import { BUILTIN_THEME_ID, buildThemeEntries, builtinThemeId } from './appearanceThemes';
import { ChatTypographySettings } from './ChatTypographySettings';
import { fontWeightOptions } from './constants';
import { SettingsPageHeader, SettingsRow } from './SettingsLayout';
import { UiFontSizeSettings } from './UiFontSizeSettings';
import { WorkspacePreview } from './WorkspacePreview';

/** 背景图设置区：百分比滑块行（拖动时本地预览，松手才写 store，避免拖动中频繁 IPC） */
function PercentSliderRow({
  label,
  value,
  onCommit,
  min = 0,
  max = 100,
  unit = '%',
}: {
  label: string;
  value: number;
  onCommit: (value: number) => void;
  min?: number;
  max?: number;
  unit?: string;
}) {
  const [local, setLocal] = React.useState(value);
  React.useEffect(() => {
    setLocal(value);
  }, [value]);

  return (
    <div className="settings-field-grid">
      <span className="text-[calc(13rem/14)] font-medium">{label}</span>
      <div className="flex items-center gap-3">
        <Slider
          aria-label={label}
          min={min}
          max={max}
          value={local}
          onValueChange={(v) => setLocal(Array.isArray(v) ? v[0] : v)}
          onValueCommitted={(v) => onCommit(Array.isArray(v) ? v[0] : v)}
        />
        <span className="w-12 shrink-0 text-right text-[calc(13rem/14)] text-muted-foreground">
          {local}
          {unit}
        </span>
      </div>
    </div>
  );
}

function BackgroundImageSettings() {
  const { t } = useI18n();
  const enabled = useSettingsStore((s) => s.backgroundImageEnabled);
  const setEnabled = useSettingsStore((s) => s.setBackgroundImageEnabled);
  const sourceType = useSettingsStore((s) => s.backgroundSourceType);
  const setSourceType = useSettingsStore((s) => s.setBackgroundSourceType);
  const imagePath = useSettingsStore((s) => s.backgroundImagePath);
  const setImagePath = useSettingsStore((s) => s.setBackgroundImagePath);
  const folderPath = useSettingsStore((s) => s.backgroundFolderPath);
  const setFolderPath = useSettingsStore((s) => s.setBackgroundFolderPath);
  const urlPath = useSettingsStore((s) => s.backgroundUrlPath);
  const setUrlPath = useSettingsStore((s) => s.setBackgroundUrlPath);
  const randomEnabled = useSettingsStore((s) => s.backgroundRandomEnabled);
  const setRandomEnabled = useSettingsStore((s) => s.setBackgroundRandomEnabled);
  const randomInterval = useSettingsStore((s) => s.backgroundRandomInterval);
  const setRandomInterval = useSettingsStore((s) => s.setBackgroundRandomInterval);
  const opacity = useSettingsStore((s) => s.backgroundOpacity);
  const setOpacity = useSettingsStore((s) => s.setBackgroundOpacity);
  const blur = useSettingsStore((s) => s.backgroundBlur);
  const setBlur = useSettingsStore((s) => s.setBackgroundBlur);
  const brightness = useSettingsStore((s) => s.backgroundBrightness);
  const setBrightness = useSettingsStore((s) => s.setBackgroundBrightness);
  const saturation = useSettingsStore((s) => s.backgroundSaturation);
  const setSaturation = useSettingsStore((s) => s.setBackgroundSaturation);
  const composerOpacity = useSettingsStore((s) => s.backgroundComposerOpacity);
  const setComposerOpacity = useSettingsStore((s) => s.setBackgroundComposerOpacity);
  const codeOpacity = useSettingsStore((s) => s.backgroundCodeOpacity);
  const setCodeOpacity = useSettingsStore((s) => s.setBackgroundCodeOpacity);
  const sizeMode = useSettingsStore((s) => s.backgroundSizeMode);
  const setSizeMode = useSettingsStore((s) => s.setBackgroundSizeMode);
  const bumpRefresh = useSettingsStore((s) => s.bumpBackgroundRefresh);

  // 路径类输入框：本地编辑，blur/Enter 时提交（与字体设置同一惯例）
  const storedPath =
    sourceType === 'file' ? imagePath : sourceType === 'folder' ? folderPath : urlPath;
  const [localPath, setLocalPath] = React.useState(storedPath);
  React.useEffect(() => {
    setLocalPath(storedPath);
  }, [storedPath]);

  const commitPath = React.useCallback(() => {
    const value = localPath.trim();
    if (sourceType === 'file') setImagePath(value);
    else if (sourceType === 'folder') setFolderPath(value);
    else setUrlPath(value);
  }, [localPath, sourceType, setImagePath, setFolderPath, setUrlPath]);

  const [localInterval, setLocalInterval] = React.useState(randomInterval);
  React.useEffect(() => {
    setLocalInterval(randomInterval);
  }, [randomInterval]);

  const browse = async () => {
    if (sourceType === 'folder') {
      const dir = await window.electronAPI.dialog.selectDirectory();
      if (dir) setFolderPath(dir);
    } else {
      const file = await window.electronAPI.dialog.selectFile([
        ...IMAGE_EXTENSIONS,
        ...VIDEO_EXTENSIONS,
      ]);
      if (file) setImagePath(file);
    }
  };

  const sourceTypeOptions: { value: BackgroundSourceType; label: string }[] = [
    { value: 'file', label: t('Single image') },
    { value: 'folder', label: t('Folder (random)') },
    { value: 'url', label: t('Remote URL') },
  ];

  const sizeModeOptions: { value: BackgroundSizeMode; label: string }[] = [
    { value: 'cover', label: t('Cover') },
    { value: 'contain', label: t('Contain') },
    { value: 'repeat', label: t('Repeat') },
    { value: 'center', label: t('Center') },
  ];

  const pathLabel =
    sourceType === 'file'
      ? t('Image path')
      : sourceType === 'folder'
        ? t('Folder path')
        : t('Image URL');

  return (
    <section className="space-y-[12px]" data-settings-row="appearance.background">
      <div className="flex items-center justify-between gap-[16px]">
        <div>
          <h4 className="text-[calc(14rem/14)] font-medium">{t('Background image')}</h4>
          <p className="mt-[2px] text-[calc(12rem/14)] leading-[calc(18rem/14)] text-muted-foreground">
            {t('Show a custom image behind the interface')}
          </p>
        </div>
        <Switch
          aria-label={t('Background image')}
          checked={enabled}
          onCheckedChange={(checked) => setEnabled(checked === true)}
        />
      </div>

      {enabled && (
        <>
          {/* Source type */}
          <div className="settings-field-grid">
            <span className="text-[calc(13rem/14)] font-medium">{t('Source type')}</span>
            <Select
              items={sourceTypeOptions}
              value={sourceType}
              onValueChange={(v) => setSourceType(v as BackgroundSourceType)}
            >
              <SelectTrigger aria-label={t('Source type')} className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {sourceTypeOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          {/* Source path */}
          <div className="settings-field-grid">
            <span className="text-[calc(13rem/14)] font-medium">{pathLabel}</span>
            <div className="flex items-center gap-2">
              <Input
                aria-label={pathLabel}
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                onBlur={commitPath}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') {
                    commitPath();
                    e.currentTarget.blur();
                  }
                }}
                placeholder={sourceType === 'url' ? 'https://example.com/image.jpg' : ''}
                className="flex-1"
              />
              {sourceType !== 'url' && (
                <Button variant="outline" size="icon" onClick={browse} aria-label={t('Browse')}>
                  {sourceType === 'folder' ? (
                    <FolderOpen className="h-4 w-4" />
                  ) : (
                    <ImageIcon className="h-4 w-4" />
                  )}
                </Button>
              )}
              {sourceType !== 'file' && (
                <Button
                  variant="outline"
                  size="icon"
                  onClick={bumpRefresh}
                  aria-label={t('Refresh now')}
                >
                  <RefreshCw className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>

          {/* Auto switch interval（folder/url） */}
          {sourceType !== 'file' && (
            <div className="settings-field-grid">
              <span className="text-[calc(13rem/14)] font-medium">{t('Auto switch')}</span>
              <div className="flex items-center gap-2">
                <Switch
                  aria-label={t('Auto switch')}
                  checked={randomEnabled}
                  onCheckedChange={(checked) => setRandomEnabled(checked === true)}
                />
                {randomEnabled && (
                  <>
                    <Input
                      type="number"
                      min={5}
                      max={86400}
                      aria-label={t('Auto switch')}
                      value={localInterval}
                      onChange={(e) => setLocalInterval(Number(e.target.value))}
                      onBlur={() => setRandomInterval(localInterval)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          setRandomInterval(localInterval);
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-24"
                    />
                    <span className="text-[calc(13rem/14)] text-muted-foreground">
                      {t('seconds')}
                    </span>
                  </>
                )}
              </div>
            </div>
          )}

          <PercentSliderRow
            label={t('Background visibility')}
            value={Math.round(opacity * 100)}
            onCommit={(v) => setOpacity(v / 100)}
          />
          <PercentSliderRow label={t('Blur')} value={blur} onCommit={setBlur} max={20} unit="px" />
          <PercentSliderRow
            label={t('Brightness')}
            value={Math.round(brightness * 100)}
            onCommit={(v) => setBrightness(v / 100)}
            max={200}
          />
          <PercentSliderRow
            label={t('Saturation')}
            value={Math.round(saturation * 100)}
            onCommit={(v) => setSaturation(v / 100)}
            max={200}
          />
          <PercentSliderRow
            label={t('Composer opacity')}
            value={Math.round(composerOpacity * 100)}
            onCommit={(v) => setComposerOpacity(v / 100)}
          />
          <PercentSliderRow
            label={t('Code block opacity')}
            value={Math.round(codeOpacity * 100)}
            onCommit={(v) => setCodeOpacity(v / 100)}
          />

          {/* Size mode */}
          <div className="settings-field-grid">
            <span className="text-[calc(13rem/14)] font-medium">{t('Size mode')}</span>
            <Select
              items={sizeModeOptions}
              value={sizeMode}
              onValueChange={(v) => setSizeMode(v as BackgroundSizeMode)}
            >
              <SelectTrigger aria-label={t('Size mode')} className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {sizeModeOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </>
      )}
    </section>
  );
}

function TerminalPreview({
  theme,
  fontSize,
  fontFamily,
  fontWeight,
}: {
  theme: XtermTheme;
  fontSize: number;
  fontFamily: string;
  fontWeight: string;
}) {
  const sampleLines = [
    { id: 'prompt1', text: '$ ', color: theme.green },
    { id: 'cmd1', text: 'ls -la', color: theme.foreground },
    { id: 'nl1', text: '\n' },
    { id: 'perm1', text: 'drwxr-xr-x  ', color: theme.blue },
    { id: 'meta1', text: '5 user staff  160 Dec 23 ', color: theme.foreground },
    { id: 'dir1', text: 'Documents', color: theme.cyan },
    { id: 'nl2', text: '\n' },
    { id: 'perm2', text: '-rw-r--r--  ', color: theme.foreground },
    { id: 'meta2', text: '1 user staff 2048 Dec 22 ', color: theme.foreground },
    { id: 'file1', text: 'config.json', color: theme.yellow },
    { id: 'nl3', text: '\n\n' },
    { id: 'prompt2', text: '$ ', color: theme.green },
    { id: 'cmd2', text: 'echo "Hello, World!"', color: theme.foreground },
    { id: 'nl4', text: '\n' },
    { id: 'output1', text: 'Hello, World!', color: theme.magenta },
  ];

  return (
    <div
      className="rounded-[9px] border border-border p-4 h-40 overflow-auto"
      style={{
        backgroundColor: theme.background,
        fontSize: `${fontSize}px`,
        fontFamily,
        fontWeight,
      }}
    >
      {sampleLines.map((segment) =>
        segment.text === '\n' ? (
          <br key={segment.id} />
        ) : segment.text === '\n\n' ? (
          <React.Fragment key={segment.id}>
            <br />
            <br />
          </React.Fragment>
        ) : (
          <span key={segment.id} style={{ color: segment.color }}>
            {segment.text}
          </span>
        )
      )}
      <span
        className="inline-block w-2 h-4 animate-pulse"
        style={{ backgroundColor: theme.cursor }}
      />
    </div>
  );
}

function FavoriteButton({
  isFavorite,
  onClick,
  ariaLabel,
}: {
  isFavorite: boolean;
  onClick: (e: React.MouseEvent) => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={isFavorite}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        onClick(e);
      }}
      className="p-1 hover:text-destructive transition-colors"
    >
      {isFavorite ? (
        <Heart className="h-4 w-4 fill-destructive text-destructive" />
      ) : (
        <Heart className="h-4 w-4" />
      )}
    </button>
  );
}

function ThemeCombobox({
  value,
  onValueChange,
  themes,
  favoriteThemes,
  onToggleFavorite,
  onThemeHover,
  showFavoritesOnly,
  onShowFavoritesOnlyChange,
  showEmptyFavoritesHint,
}: {
  value: string;
  onValueChange: (value: string | null) => void;
  themes: string[];
  favoriteThemes: string[];
  onToggleFavorite: (theme: string) => void;
  onThemeHover?: (theme: string) => void;
  showFavoritesOnly: boolean;
  onShowFavoritesOnlyChange: (checked: boolean) => void;
  showEmptyFavoritesHint?: boolean;
}) {
  const { t } = useI18n();
  // 使用内部值与外部值解耦，防止悬停时下拉框关闭
  const [internalValue, setInternalValue] = React.useState(value);
  const [search, setSearch] = React.useState(value);
  const [isOpen, setIsOpen] = React.useState(false);
  const hoverTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const listRef = React.useRef<HTMLDivElement>(null);
  const originalValueRef = React.useRef<string>(value);
  const explicitSelectionRef = React.useRef(false);

  const favoriteSet = React.useMemo(() => new Set(favoriteThemes), [favoriteThemes]);

  // 仅在下拉框关闭时同步外部值
  React.useEffect(() => {
    if (!isOpen) {
      setInternalValue(value);
      setSearch(value);
    }
  }, [value, isOpen]);

  const filteredThemes = React.useMemo(() => {
    if (!search || search === internalValue) return themes;
    const query = search.toLowerCase();
    return themes.filter((name) => name.toLowerCase().includes(query));
  }, [themes, search, internalValue]);

  const handleValueChange = (newValue: string | null) => {
    if (newValue) {
      explicitSelectionRef.current = true;
      setInternalValue(newValue);
      setSearch(newValue);
    }
    onValueChange(newValue);
  };

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    if (open) {
      originalValueRef.current = value;
      explicitSelectionRef.current = false;
      setInternalValue(value);
      setSearch(value);
    } else {
      // 关闭时如果没有显式选择，恢复原始主题
      if (!explicitSelectionRef.current) {
        onThemeHover?.(originalValueRef.current);
      }
    }
  };

  const handleItemMouseEnter = (themeName: string) => {
    clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => {
      onThemeHover?.(themeName);
    }, 50);
  };

  const handleItemMouseLeave = () => {
    clearTimeout(hoverTimeoutRef.current);
  };

  // 键盘导航时同步预览悬停主题
  React.useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        requestAnimationFrame(() => {
          const highlighted = listRef.current?.querySelector('[data-highlighted]');
          if (highlighted) {
            const themeName = highlighted.getAttribute('data-value');
            if (themeName) {
              onThemeHover?.(themeName);
            }
          }
        });
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, onThemeHover]);

  React.useEffect(() => {
    return () => {
      clearTimeout(hoverTimeoutRef.current);
    };
  }, []);

  return (
    <Combobox<string>
      value={internalValue}
      onValueChange={handleValueChange}
      inputValue={search}
      onInputValueChange={setSearch}
      open={isOpen}
      onOpenChange={handleOpenChange}
    >
      <div className="relative">
        <ComboboxInput aria-label={t('Color scheme')} placeholder={t('Search themes...')} />
        <div className="absolute right-8 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
          <Checkbox
            id="show-favorites-only-inner"
            checked={showFavoritesOnly}
            onCheckedChange={(checked) => onShowFavoritesOnlyChange(checked === true)}
            onClick={(e) => e.stopPropagation()}
          />
          <label
            htmlFor="show-favorites-only-inner"
            className="text-[calc(12rem/14)] text-muted-foreground cursor-pointer whitespace-nowrap"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {t('Show favorites only')}
          </label>
        </div>
      </div>
      <ComboboxPopup>
        <ComboboxList ref={listRef}>
          {filteredThemes.length === 0 && (
            <div className="py-6 text-center text-[calc(13rem/14)] text-muted-foreground">
              {showEmptyFavoritesHint
                ? t('No favorite themes yet. Click the heart icon to add favorites.')
                : t('No themes found')}
            </div>
          )}
          {filteredThemes.map((name) => (
            <ComboboxItem
              key={name}
              value={name}
              data-value={name}
              onMouseEnter={() => handleItemMouseEnter(name)}
              onMouseLeave={handleItemMouseLeave}
              endAddon={
                <FavoriteButton
                  isFavorite={favoriteSet.has(name)}
                  onClick={() => onToggleFavorite(name)}
                  ariaLabel={
                    favoriteSet.has(name) ? t('Remove from favorites') : t('Add to favorites')
                  }
                />
              }
            >
              {name}
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

/** 亮/暗双态色块与前景对比色，与 shared.css 中的 --brand / --brand-foreground 保持一致 */
const ACCENT_SWATCHES: Record<
  AccentColor,
  { light: string; dark: string; lightFg: string; darkFg: string }
> = {
  fox: {
    light: '#f2581b',
    dark: '#f2581b',
    lightFg: '#ffffff',
    darkFg: '#ffffff',
  },
  ocean: {
    light: 'rgb(28 109 216)',
    dark: 'rgb(96 165 250)',
    lightFg: '#ffffff',
    darkFg: 'rgb(12 18 24)',
  },
  indigo: {
    light: 'rgb(78 88 214)',
    dark: 'rgb(144 152 248)',
    lightFg: '#ffffff',
    darkFg: 'rgb(12 18 24)',
  },
  violet: {
    light: 'rgb(140 68 184)',
    dark: 'rgb(192 138 236)',
    lightFg: '#ffffff',
    darkFg: 'rgb(12 18 24)',
  },
  rose: {
    light: 'rgb(196 48 96)',
    dark: 'rgb(244 122 158)',
    lightFg: '#ffffff',
    darkFg: 'rgb(12 18 24)',
  },
  teal: {
    light: 'rgb(22 126 102)',
    dark: 'rgb(74 198 164)',
    lightFg: '#ffffff',
    darkFg: 'rgb(12 18 24)',
  },
  amber: {
    light: 'rgb(176 90 16)',
    dark: 'rgb(240 180 76)',
    lightFg: '#ffffff',
    darkFg: 'rgb(12 18 24)',
  },
  graphite: {
    light: 'rgb(56 62 72)',
    dark: 'rgb(188 194 206)',
    lightFg: '#ffffff',
    darkFg: 'rgb(12 18 24)',
  },
};

const ACCENT_LABELS = {
  fox: 'Fox',
  ocean: 'Ocean',
  indigo: 'Indigo',
  violet: 'Violet',
  rose: 'Rose',
  teal: 'Teal',
  amber: 'Amber',
  graphite: 'Graphite',
} as const satisfies Record<AccentColor, string>;

export type AppearanceSettingsTab = 'theme' | 'typography' | 'background';

export function AppearanceSettings({
  requestedTab,
}: {
  requestedTab?: { tab: AppearanceSettingsTab; seq: number };
} = {}) {
  const [tab, setTab] = React.useState<AppearanceSettingsTab>(requestedTab?.tab ?? 'theme');
  React.useEffect(() => {
    if (requestedTab) setTab(requestedTab.tab);
  }, [requestedTab]);
  const workspaceLayout = useSettingsStore((state) => state.workspaceLayout);
  const setWorkspaceLayout = useSettingsStore((state) => state.setWorkspaceLayout);
  const pluginTheme = useSettingsStore((state) => state.pluginTheme);
  const setPluginTheme = useSettingsStore((state) => state.setPluginTheme);
  const builtinTheme = useSettingsStore((state) => state.builtinTheme);
  const setBuiltinTheme = useSettingsStore((state) => state.setBuiltinTheme);
  const pluginThemes = usePluginThemesStore((state) => state.themes);
  const {
    theme,
    setTheme,
    accentColor,
    setAccentColor,
    terminalTheme,
    setTerminalTheme,
    terminalFontSize: globalFontSize,
    setTerminalFontSize,
    terminalFontFamily: globalFontFamily,
    setTerminalFontFamily,
    terminalFontWeight,
    setTerminalFontWeight,
    terminalFontWeightBold,
    setTerminalFontWeightBold,
    favoriteTerminalThemes,
    toggleFavoriteTerminalTheme,
  } = useSettingsStore();
  const { t } = useI18n();
  const colorScheme = useColorScheme();

  const themeModeOptions: {
    value: Theme;
    icon: React.ElementType;
    label: string;
  }[] = [
    { value: 'light', icon: Sun, label: t('Light') },
    { value: 'dark', icon: Moon, label: t('Dark') },
    { value: 'system', icon: Monitor, label: t('Follow system') },
  ];

  const accentOptions = ACCENT_COLORS.map((value) => {
    const entry = ACCENT_SWATCHES[value];
    const isDark = colorScheme === 'dark';
    return {
      value,
      label: t(ACCENT_LABELS[value]),
      swatch: isDark ? entry.dark : entry.light,
      swatchFg: isDark ? entry.darkFg : entry.lightFg,
    };
  });

  const [localFontSize, setLocalFontSize] = React.useState(globalFontSize);
  const [localFontFamily, setLocalFontFamily] = React.useState(globalFontFamily);
  const [showFavoritesOnly, setShowFavoritesOnly] = React.useState(false);

  React.useEffect(() => {
    setLocalFontSize(globalFontSize);
  }, [globalFontSize]);

  React.useEffect(() => {
    setLocalFontFamily(globalFontFamily);
  }, [globalFontFamily]);

  const applyFontSizeChange = React.useCallback(() => {
    const validFontSize = Math.max(8, Math.min(32, localFontSize || 8));
    if (validFontSize !== localFontSize) {
      setLocalFontSize(validFontSize);
    }
    if (validFontSize !== globalFontSize) {
      setTerminalFontSize(validFontSize);
    }
  }, [localFontSize, globalFontSize, setTerminalFontSize]);

  const applyFontFamilyChange = React.useCallback(() => {
    const validFontFamily = localFontFamily.trim() || globalFontFamily;
    if (validFontFamily !== localFontFamily) {
      setLocalFontFamily(validFontFamily);
    }
    if (validFontFamily !== globalFontFamily) {
      setTerminalFontFamily(validFontFamily);
    }
  }, [localFontFamily, globalFontFamily, setTerminalFontFamily]);

  const themeNames = React.useMemo(() => getThemeNames(), []);

  const displayThemes = React.useMemo(() => {
    if (!showFavoritesOnly) {
      return themeNames;
    }
    const favorites = themeNames.filter((name) => favoriteTerminalThemes.includes(name));
    // 当前选中的非收藏配色临时显示在列表第1位
    if (!favoriteTerminalThemes.includes(terminalTheme)) {
      return [terminalTheme, ...favorites];
    }
    return favorites;
  }, [themeNames, showFavoritesOnly, favoriteTerminalThemes, terminalTheme]);

  const showEmptyFavoritesHint = showFavoritesOnly && favoriteTerminalThemes.length === 0;

  const themeEntries = React.useMemo(
    () => buildThemeEntries({ pluginThemes, pluginTheme, mode: colorScheme }),
    [pluginThemes, pluginTheme, colorScheme]
  );
  const previewTheme = React.useMemo(() => {
    return getXtermTheme(terminalTheme) ?? defaultDarkTheme;
  }, [terminalTheme]);

  const handleThemeChange = (value: string | null) => {
    if (value) {
      setTerminalTheme(value);
    }
  };

  const handlePrevTheme = () => {
    const list = showFavoritesOnly ? displayThemes : themeNames;
    const idx = list.indexOf(terminalTheme);
    const newIndex = idx <= 0 ? list.length - 1 : idx - 1;
    setTerminalTheme(list[newIndex]);
  };

  const handleNextTheme = () => {
    const list = showFavoritesOnly ? displayThemes : themeNames;
    const idx = list.indexOf(terminalTheme);
    const newIndex = idx >= list.length - 1 ? 0 : idx + 1;
    setTerminalTheme(list[newIndex]);
  };

  return (
    <div className="space-y-[24px]" data-slot="settings-page">
      <SettingsPageHeader title={t('Appearance')} />
      <Tabs value={tab} onValueChange={(value) => setTab(value as AppearanceSettingsTab)}>
        <TabsList variant="underline">
          <TabsTab value="theme">{t('Interface & theme')}</TabsTab>
          <TabsTab value="typography">{t('Typography & terminal')}</TabsTab>
          <TabsTab value="background">{t('Background')}</TabsTab>
        </TabsList>

        <TabsPanel value="theme" className="space-y-[16px] pt-[12px]">
          <WorkspacePreview layout={workspaceLayout} />
          <div className="divide-y divide-border/60">
            <SettingsRow
              rowId="appearance.theme"
              title={t('Appearance mode')}
              control={
                <div role="group" aria-label={t('Appearance mode')} className="settings-options">
                  {themeModeOptions.map((option) => (
                    <button
                      type="button"
                      key={option.value}
                      onClick={() => setTheme(option.value)}
                      aria-pressed={theme === option.value}
                      className={cn(
                        theme === option.value
                          ? 'border-selection-border bg-selection text-selection-foreground'
                          : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
                      )}
                    >
                      <option.icon />
                      {option.label}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsRow
              rowId="appearance.workspaceLayout"
              title={t('Workspace layout')}
              description={
                workspaceLayout === 'classic'
                  ? t('Activity bar, sidebar and editor')
                  : t('Sidebar, chat and a wide side panel')
              }
              control={
                <div className="settings-options" role="group" aria-label={t('Workspace layout')}>
                  {(['classic', 'panes'] as const).map((layout) => (
                    <button
                      key={layout}
                      type="button"
                      onClick={() => setWorkspaceLayout(layout)}
                      aria-pressed={workspaceLayout === layout}
                      className={cn(
                        workspaceLayout === layout
                          ? 'border-selection-border bg-selection text-selection-foreground'
                          : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
                      )}
                    >
                      {layout === 'classic' ? <PanelLeft /> : <Columns3 />}
                      {layout === 'classic' ? t('Classic layout') : t('Split layout')}
                    </button>
                  ))}
                </div>
              }
            />
            <SettingsRow
              rowId="appearance.accent"
              title={t('Accent color')}
              description={t('Highlight color used across the interface')}
              control={
                <div
                  role="group"
                  aria-label={t('Accent color')}
                  className="flex flex-wrap items-center justify-end gap-[calc(9rem/14)] px-1 py-1"
                >
                  {accentOptions.map((option) => {
                    const selected = accentColor === option.value;
                    return (
                      <button
                        type="button"
                        key={option.value}
                        aria-label={option.label}
                        title={option.label}
                        data-accent-option={option.value}
                        aria-pressed={selected}
                        onClick={() => setAccentColor(option.value)}
                        className={cn(
                          'inline-flex h-[calc(28rem/14)] shrink-0 items-center gap-[6px] rounded-full border px-[10px] text-[calc(12rem/14)] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                          selected
                            ? 'border-foreground/30 bg-accent font-medium text-foreground shadow-2xs'
                            : 'border-border/80 bg-card text-muted-foreground hover:border-foreground/20 hover:text-foreground'
                        )}
                      >
                        <span
                          style={{ backgroundColor: option.swatch, color: option.swatchFg }}
                          className="grid size-[calc(15rem/14)] shrink-0 place-items-center rounded-full"
                        >
                          {selected && (
                            <Check className="size-[calc(10rem/14)]" strokeWidth={2.75} />
                          )}
                        </span>
                        <span>{option.label}</span>
                      </button>
                    );
                  })}
                </div>
              }
            />
          </div>
          {themeEntries.length > 1 && (
            <section className="space-y-[12px]" data-settings-row="appearance.themes">
              <h4 className="text-[calc(14rem/14)] font-medium">{t('Themes')}</h4>
              <AppearanceThemeCards
                entries={themeEntries}
                selectedId={
                  pluginTheme || (builtinTheme ? builtinThemeId(builtinTheme) : BUILTIN_THEME_ID)
                }
                onSelect={(entry) => {
                  if (entry.kind === 'plugin-unavailable') return;
                  if (entry.kind === 'builtin') {
                    setPluginTheme('');
                    setBuiltinTheme(entry.preset ?? 'kiln');
                  } else {
                    setPluginTheme(entry.id);
                  }
                }}
              />
            </section>
          )}
        </TabsPanel>

        <TabsPanel value="typography" className="space-y-[20px] pt-[16px]">
          <div className="min-w-0">
            <UiFontSizeSettings />
          </div>
          <div className="min-w-0 border-t border-border pt-[22px]">
            <ChatTypographySettings />
          </div>
          <section
            className="space-y-[14px] border-t border-border pt-[22px]"
            data-settings-row="appearance.terminal"
          >
            <div>
              <h4 className="text-[calc(14rem/14)] font-medium">{t('Terminal')}</h4>
              <p className="mt-[2px] text-[calc(12rem/14)] leading-[calc(18rem/14)] text-muted-foreground">
                {t('Terminal appearance')}
              </p>
            </div>

            {/* Preview */}
            <div className="space-y-2">
              <p className="text-[calc(13rem/14)] font-medium">{t('Preview')}</p>
              <TerminalPreview
                theme={previewTheme}
                fontSize={localFontSize}
                fontFamily={localFontFamily}
                fontWeight={terminalFontWeight}
              />
            </div>

            {/* Theme Selector */}
            <div className="settings-field-grid">
              <span className="text-[calc(13rem/14)] font-medium">{t('Color scheme')}</span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="icon"
                  aria-label={t('Previous color scheme')}
                  onClick={handlePrevTheme}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <div className="min-w-0 flex-1">
                  <ThemeCombobox
                    value={terminalTheme}
                    onValueChange={handleThemeChange}
                    themes={displayThemes}
                    favoriteThemes={favoriteTerminalThemes}
                    onToggleFavorite={toggleFavoriteTerminalTheme}
                    onThemeHover={setTerminalTheme}
                    showFavoritesOnly={showFavoritesOnly}
                    onShowFavoritesOnlyChange={setShowFavoritesOnly}
                    showEmptyFavoritesHint={showEmptyFavoritesHint}
                  />
                </div>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label={t('Next color scheme')}
                  onClick={handleNextTheme}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {/* Font Family */}
            <div className="settings-field-grid">
              <span className="text-[calc(13rem/14)] font-medium">{t('Font')}</span>
              <Input
                aria-label={t('Font')}
                value={localFontFamily}
                onChange={(e) => setLocalFontFamily(e.target.value)}
                onBlur={applyFontFamilyChange}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') {
                    applyFontFamilyChange();
                    e.currentTarget.blur();
                  }
                }}
                placeholder="JetBrains Mono, monospace"
              />
            </div>

            {/* Font Size */}
            <div className="settings-field-grid">
              <span className="text-[calc(13rem/14)] font-medium">{t('Font size')}</span>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  aria-label={t('Font size')}
                  value={localFontSize}
                  onChange={(e) => setLocalFontSize(Number(e.target.value))}
                  onBlur={applyFontSizeChange}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      applyFontSizeChange();
                      e.currentTarget.blur();
                    }
                  }}
                  min={8}
                  max={32}
                  className="w-20"
                />
                <span className="text-[calc(13rem/14)] text-muted-foreground">px</span>
              </div>
            </div>

            {/* Font Weight */}
            <div className="settings-field-grid">
              <span className="text-[calc(13rem/14)] font-medium">{t('Font weight')}</span>
              <Select
                items={fontWeightOptions}
                value={terminalFontWeight}
                onValueChange={(v) => setTerminalFontWeight(v as FontWeight)}
              >
                <SelectTrigger aria-label={t('Font weight')} className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {fontWeightOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            {/* Font Weight Bold */}
            <div className="settings-field-grid">
              <span className="text-[calc(13rem/14)] font-medium">{t('Bold font weight')}</span>
              <Select
                items={fontWeightOptions}
                value={terminalFontWeightBold}
                onValueChange={(v) => setTerminalFontWeightBold(v as FontWeight)}
              >
                <SelectTrigger aria-label={t('Bold font weight')} className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {fontWeightOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </section>
        </TabsPanel>

        <TabsPanel value="background" className="space-y-[24px] pt-[16px]">
          <div className="min-w-0">
            <BackgroundImageSettings />
          </div>
        </TabsPanel>
      </Tabs>
    </div>
  );
}
