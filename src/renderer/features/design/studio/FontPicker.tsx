import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { control, Field, type LayerActions } from '../vetta/src/canvas/LayerFields';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import { validStyle } from '../vetta/src/vetd/layer-style';
import { type LayerControlProps, optionClass } from './AutoLayoutSection';
import { useThemeTokens } from './ThemeTokensPanel';
import { useStudioStrings } from './useStudioStrings';

const builtins = [
  'system-ui',
  'sans-serif',
  'serif',
  'monospace',
  'Arial',
  'Helvetica Neue',
  'PingFang SC',
  'Microsoft YaHei',
  'Noto Sans CJK SC',
];
const weights = [
  'Thin',
  'Extra Light',
  'Light',
  'Regular',
  'Medium',
  'Semi Bold',
  'Bold',
  'Extra Bold',
  'Black',
];

function FontList({ actions, close }: { actions: LayerActions; close(): void }) {
  const { t } = useStudioStrings();
  const { fonts } = useThemeTokens();
  const [query, setQuery] = useState('');
  const [local, setLocal] = useState<string[]>();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    let live = true;
    void (async () => {
      try {
        const result = await window.electronAPI?.design?.listFonts?.();
        if (live) setLocal(result?.ok ? result.families : []);
      } catch {
        if (live) setLocal([]);
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  const groups = [
    [t('Project fonts'), fonts],
    [t('Built-in fonts'), builtins],
    [t('System fonts'), local ?? []],
  ] as const;
  const seen = new Set<string>();
  const choose = (name: string) => {
    const fontFamily = /\s/.test(name) ? `"${name}"` : name;
    if (validStyle('fontFamily', fontFamily)) actions.commit({ style: { fontFamily } });
    close();
  };
  return (
    <div
      data-layer-menu=""
      className="flex flex-col gap-1 rounded-md border border-border bg-popover p-1 text-xs"
    >
      <input
        ref={input}
        className={`${control} w-full select-text`}
        aria-label={t('Search fonts')}
        placeholder={t('Search fonts')}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
      />
      <div className="max-h-44 overflow-y-auto">
        {groups.map(([label, items]) => {
          const results = items.filter((name) => {
            if (!name.toLowerCase().includes(query.trim().toLowerCase()) || seen.has(name))
              return false;
            seen.add(name);
            return true;
          });
          return results.length ? (
            <div key={label}>
              <h5 className="px-1.5 py-1 text-[11px] text-muted-foreground">{label}</h5>
              {results.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="block w-full truncate rounded px-1.5 py-1 text-left hover:bg-accent"
                  style={{ fontFamily: name }}
                  onClick={() => choose(name)}
                >
                  {name}
                </button>
              ))}
            </div>
          ) : null;
        })}
        {(!local || !seen.size) && (
          <p className="p-1 text-muted-foreground">
            {t(!local ? 'Loading fonts…' : 'No matching fonts')}
          </p>
        )}
      </div>
    </div>
  );
}

export function FontPicker({
  actions,
  value,
}: {
  actions: LayerActions;
  value: string | number | null;
}) {
  const { t } = useStudioStrings();
  const [open, setOpen] = useState(false);
  return (
    <div
      className="grid min-w-0 gap-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <div className="flex items-center gap-1">
        <Field
          name="fontFamily"
          value={value}
          actions={actions}
          patch={(raw) => ({ style: { fontFamily: raw.trim() } })}
        />
        <button
          type="button"
          aria-label={t('Search fonts')}
          aria-expanded={open}
          className={optionClass}
          onClick={() => setOpen(!open)}
        >
          <ChevronDown size={14} />
        </button>
      </div>
      {open && <FontList actions={actions} close={() => setOpen(false)} />}
    </div>
  );
}

export function TypeModes({
  layer,
  actions,
  weight,
}: LayerControlProps & { weight: EditableLayer['style'][string] | null }) {
  const { t } = useStudioStrings();
  const { style } = layer;
  const column = String(style.flexDirection).startsWith('column');
  const axis = column ? 'justifyContent' : 'alignItems';
  const flex = style.display === 'flex' || style.display === 'inline-flex';
  return (
    <>
      <select
        className={`${control} text-xs`}
        aria-label={t('Font weight preset')}
        value={weight ?? ''}
        onChange={(e) => actions.commit({ style: { fontWeight: Number(e.currentTarget.value) } })}
      >
        <option disabled value="">
          —
        </option>
        {weights.map((name, i) => (
          <option value={(i + 1) * 100} key={name}>
            {(i + 1) * 100} {name}
          </option>
        ))}
      </select>
      <select
        className={`${control} text-xs`}
        aria-label={t('Vertical text alignment')}
        value={flex ? (style[axis] ?? '') : 'flex-start'}
        onChange={(event) => {
          const fields: EditableLayer['style'] = {
            display: 'flex',
            [axis]: event.currentTarget.value,
          };
          if (!flex && !column && style.textAlign)
            fields.justifyContent =
              style.textAlign === 'center'
                ? 'center'
                : style.textAlign === 'right'
                  ? 'flex-end'
                  : 'flex-start';
          actions.commit({ style: fields });
        }}
      >
        <option disabled value="">
          {t('Vertical alignment')}
        </option>
        <option value="flex-start">{t('Top')}</option>
        <option value="center">{t('Middle')}</option>
        <option value="flex-end">{t('Bottom')}</option>
      </select>
      <select
        className={`${control} col-span-2 text-xs`}
        aria-label={t('Text box sizing')}
        value=""
        onChange={(event) => {
          const mode = event.currentTarget.value;
          const width = mode === 'hug' ? 'fit-content' : style.width;
          const height = mode === 'fixed' ? style.height : 'auto';
          actions.commit({
            style: {
              width,
              height,
              whiteSpace: mode === 'hug' ? 'pre' : 'pre-wrap',
              overflowWrap: mode === 'hug' ? 'normal' : 'anywhere',
            },
          });
        }}
      >
        <option value="" disabled>
          {t('Text box sizing')}
        </option>
        <option value="hug">{t('Auto width')}</option>
        <option value="wrap">{t('Fixed width, wrap text')}</option>
        <option value="fixed">{t('Fixed text box')}</option>
      </select>
    </>
  );
}
