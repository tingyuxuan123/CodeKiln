import { UI_FONT_SIZE_DEFAULT, UI_FONT_SIZE_MAX, UI_FONT_SIZE_MIN } from '@shared/uiFontSize';
import { FolderOpen } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { useI18n } from '@/i18n';
import { useSettingsStore } from '@/stores/settings';
import { SettingsSection } from './SettingsLayout';

export function UiFontSizeSettings() {
  const { t } = useI18n();
  const uiFontSize = useSettingsStore((state) => state.uiFontSize);
  const setUiFontSize = useSettingsStore((state) => state.setUiFontSize);
  const labelId = useId();
  const [draft, setDraft] = useState<number | null>(null);
  const preview = draft ?? uiFontSize;
  const previewBodyPx = (13 * preview) / UI_FONT_SIZE_DEFAULT;
  const previewMetaPx = (11 * preview) / UI_FONT_SIZE_DEFAULT;
  const previewIconPx = (16 * preview) / UI_FONT_SIZE_DEFAULT;

  return (
    <SettingsSection
      rowId="appearance.uiFontSize"
      title={t('Interface text size')}
      description={t(
        'Adjusts the sidebar, tabs, composer, settings and other interface text without affecting chat content or the terminal.'
      )}
      actions={
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-foreground"
          onClick={() => {
            setDraft(null);
            setUiFontSize(UI_FONT_SIZE_DEFAULT);
          }}
        >
          {t('Reset to default')}
        </Button>
      }
    >
      <div className="space-y-1 py-1">
        <div className="settings-field-grid">
          <span id={labelId} className="font-medium text-[calc(13rem/14)]">
            {t('Font size')}
          </span>
          <div className="flex min-w-0 items-center gap-3">
            <Slider
              aria-labelledby={labelId}
              min={UI_FONT_SIZE_MIN}
              max={UI_FONT_SIZE_MAX}
              value={preview}
              className="h-8 items-center"
              onValueChange={(v) => setDraft(typeof v === 'number' ? v : v[0])}
              onValueCommitted={(v) => {
                setDraft(null);
                setUiFontSize(typeof v === 'number' ? v : v[0]);
              }}
            />
            <span className="w-12 shrink-0 text-right text-[calc(13rem/14)] tabular-nums">
              {preview} <span className="text-muted-foreground">px</span>
            </span>
          </div>
        </div>
      </div>
      <figure
        data-ui-font-size-preview=""
        className="min-w-0 rounded-[10px] border border-border/70 bg-muted/20 px-4 py-3"
      >
        <figcaption className="text-xs text-muted-foreground">{t('Preview')}</figcaption>
        <div className="mt-2 flex items-center gap-2 rounded-[7px] bg-selection px-2.5 py-1.5 text-selection-foreground">
          <FolderOpen
            aria-hidden
            className="shrink-0 text-muted-foreground"
            style={{ width: `${previewIconPx}px`, height: `${previewIconPx}px` }}
          />
          <span
            className="min-w-0 flex-1 truncate font-medium leading-snug"
            style={{ fontSize: `${previewBodyPx}px` }}
          >
            {t('Sidebar, tabs and controls')}
          </span>
          <span
            className="shrink-0 tabular-nums text-muted-foreground"
            style={{ fontSize: `${previewMetaPx}px` }}
          >
            ⌘1
          </span>
        </div>
      </figure>
    </SettingsSection>
  );
}
