import { ChevronRight, Palette, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import {
  addThemeToken,
  deleteThemeToken,
  initialThemeColor,
  renameThemeToken,
  replaceThemeToken,
} from '../vetta/src/vetd/theme-tokens';
import { StudioColorRow } from './controls/StudioColorRow';
import { StudioSection, studioAction } from './controls/StudioSection';
import { useLeftRailStrings } from './left-rail-strings';
import { useThemeSnapshot } from './ThemeTokensContext';

export { ThemeTokensProvider, useThemeTokens } from './ThemeTokensContext';

export function ThemeTokensPanel({
  session,
  editable = true,
  onOpenDesignSystem,
}: {
  session: DesignSession;
  editable?: boolean;
  onOpenDesignSystem?(): void;
}) {
  const { t } = useLeftRailStrings();
  const theme = useThemeSnapshot();
  const adding = useRef<string | null>(null);
  const fields = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!adding.current || busy || !theme?.loaded) return;
    const field = fields.current?.querySelector<HTMLInputElement>(
      `[data-token-name="${adding.current}"]`
    );
    if (field) {
      adding.current = null;
      field.focus();
      field.select();
    }
  }, [theme, busy]);
  if (!theme || theme.session !== session) return null;
  const { css, tokens } = theme;
  const disabled = !editable || busy || !theme.loaded;
  const write = async (next: string | null, failure = 'Enter a valid color') => {
    if (disabled) return;
    if (next === null) return setError(t(failure));
    setError('');
    if (next === css) return;
    setBusy(true);
    try {
      if (!(await session.replaceThemeCss(css, next))) {
        adding.current = null;
        setError(t('Theme changed. Check the latest colors and try again.'));
      }
      theme.refresh();
    } catch {
      adding.current = null;
      setError(t('Could not save theme colors'));
    } finally {
      setBusy(false);
    }
  };
  const add = () => {
    let n = 1;
    const used = new Set(css.match(/--color-accent-\d+/g));
    while (used.has(`--color-accent-${n}`)) n++;
    const name = `--color-accent-${n}`;
    const next = addThemeToken(css, name, initialThemeColor);
    adding.current = next ? name : null;
    void write(next, 'Could not save theme colors');
  };
  return (
    <div data-studio-variables="" ref={fields}>
      <StudioSection
        title={t('Document colors')}
        actions={
          <button
            type="button"
            data-add-token=""
            aria-label={t('Add color variable')}
            title={t('Add color variable')}
            className={studioAction}
            disabled={disabled}
            onClick={add}
          >
            <Plus size={15} />
          </button>
        }
      >
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {theme.loaded && !tokens.colors.length && (
          <p className="text-muted-foreground">{t('No editable colors in theme.css')}</p>
        )}
        {tokens.colors.map(({ name, value }) => (
          <div
            key={`${name}:${value}`}
            data-theme-token={name}
            className="flex min-w-0 flex-col gap-1"
          >
            <input
              type="text"
              aria-label={t('Variable name')}
              title={name}
              data-token-name={name}
              defaultValue={name.slice(8)}
              spellCheck={false}
              maxLength={101}
              disabled={disabled}
              className="h-6 min-w-0 select-text truncate rounded-[5px] px-1 text-xs outline-none hover:bg-muted/65 focus:bg-muted focus:ring-1 focus:ring-brand"
              onBlur={(e) => {
                const next = `--color-${e.currentTarget.value.trim()}`;
                if (next === name) return;
                e.currentTarget.value = name.slice(8);
                void write(
                  renameThemeToken(css, name, next),
                  'Choose a unique name starting with a letter. Use lowercase letters, numbers and hyphens.'
                );
              }}
              onKeyDown={(event) => {
                if (
                  event.nativeEvent.isComposing ||
                  event.keyCode === 229 ||
                  !['Escape', 'Enter'].includes(event.key)
                )
                  return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Escape') event.currentTarget.value = name.slice(8);
                event.currentTarget.blur();
              }}
            />
            <StudioColorRow
              label={name}
              value={value}
              disabled={disabled}
              onChange={(next) => void write(replaceThemeToken(css, name, next))}
              removeLabel={t('Delete color variable')}
              onRemove={() =>
                void write(deleteThemeToken(css, name), 'Could not save theme colors')
              }
            />
          </div>
        ))}
      </StudioSection>
      {onOpenDesignSystem && (
        <StudioSection>
          <button
            type="button"
            disabled={disabled}
            data-open-design-system=""
            className="flex h-[28px] items-center gap-2 rounded-[6px] px-1 text-left hover:bg-accent disabled:opacity-40"
            onClick={onOpenDesignSystem}
          >
            <Palette size={14} />
            <span className="min-w-0 flex-1 truncate">{t('Design system presets')}</span>
            <ChevronRight size={14} />
          </button>
        </StudioSection>
      )}
    </div>
  );
}
