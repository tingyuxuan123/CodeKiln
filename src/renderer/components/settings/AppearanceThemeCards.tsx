import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import type { ThemeEntry, ThemePreviewPalette } from './appearanceThemes';
import {
  SETTINGS_SELECTABLE_CARD_CLASS,
  SETTINGS_SELECTABLE_CARD_IDLE_CLASS,
  SETTINGS_SELECTABLE_CARD_SELECTED_CLASS,
} from './SettingsLayout';

/** 模拟侧栏 / 内容区 / 输入框三层，用主题自己的调色板着色（与终端预览同一做法）。 */
function ThemeCardPreview({ preview }: { preview: ThemePreviewPalette }) {
  const line = (key: string, width: string, color = preview.border) => (
    <span
      key={key}
      className="block h-[3px] rounded-full"
      style={{ width, backgroundColor: color }}
    />
  );

  return (
    <div
      aria-hidden
      className="flex h-[calc(58rem/14)] w-full overflow-hidden rounded-[5px] border"
      style={{ backgroundColor: preview.surface, borderColor: preview.border }}
    >
      <div
        className="flex w-[26%] flex-col gap-[4px] border-r px-[5px] py-[6px]"
        style={{ backgroundColor: preview.canvas, borderColor: preview.border }}
      >
        {line('a', '72%', preview.accent)}
        {line('b', '86%')}
        {line('c', '60%')}
      </div>
      <div className="relative flex flex-1 flex-col gap-[4px] overflow-hidden px-[6px] py-[6px]">
        {preview.glow && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{ backgroundImage: preview.glow }}
          />
        )}
        {line('d', '78%')}
        {line('e', '56%')}
        <div
          className="relative mt-auto flex items-center gap-[4px] rounded-[3px] border px-[4px] py-[3px]"
          style={{ backgroundColor: preview.sunken, borderColor: preview.border }}
        >
          {line('f', '40%')}
          <span
            className="ml-auto size-[4px] shrink-0 rounded-full"
            style={{ backgroundColor: preview.accent }}
          />
        </div>
      </div>
    </div>
  );
}

export function AppearanceThemeCards({
  entries,
  selectedId,
  onSelect,
}: {
  entries: readonly ThemeEntry[];
  selectedId: string;
  onSelect: (entry: ThemeEntry) => void;
}) {
  const { t } = useI18n();

  return (
    <div
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-[12px]"
      role="group"
      aria-label={t('Themes')}
      data-slot="appearance-theme-cards"
    >
      {entries.map((entry) => {
        const selected = entry.id === selectedId;
        const unavailable = entry.kind === 'plugin-unavailable';
        const label =
          entry.kind === 'builtin'
            ? t(entry.labelKey ?? 'Default')
            : entry.kind === 'plugin'
              ? entry.name
              : t('Plugin theme unavailable');
        const source = entry.kind === 'builtin' ? t('Built-in') : t('Plugin');

        return (
          <button
            key={entry.id}
            type="button"
            data-theme-card={entry.kind}
            data-theme-id={entry.id}
            aria-pressed={selected}
            disabled={unavailable}
            title={entry.kind === 'plugin' ? `${entry.name} · ${entry.pluginName}` : label}
            onClick={() => onSelect(entry)}
            className={cn(
              SETTINGS_SELECTABLE_CARD_CLASS,
              'flex flex-col gap-[8px] p-[8px] text-left',
              selected
                ? SETTINGS_SELECTABLE_CARD_SELECTED_CLASS
                : SETTINGS_SELECTABLE_CARD_IDLE_CLASS,
              unavailable && 'cursor-default opacity-60'
            )}
          >
            {entry.preview ? (
              <ThemeCardPreview preview={entry.preview} />
            ) : (
              <div className="h-[calc(58rem/14)] rounded-[5px] border border-dashed" />
            )}
            <div className="flex w-full min-w-0 items-center justify-between gap-[6px]">
              <span className="truncate text-[calc(12rem/14)] font-medium" title={label}>
                {label}
              </span>
              <span className="shrink-0 rounded-full border px-[6px] text-[calc(11rem/14)] text-muted-foreground">
                {source}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
