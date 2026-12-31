import {
  AlignCenterHorizontal,
  AlignEndHorizontal,
  AlignStartHorizontal,
  ChevronDown,
  MoveHorizontal,
  RectangleHorizontal,
  WrapText,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { control, Field, type LayerActions, LayerChoice } from '../vetta/src/canvas/LayerFields';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import { validStyle } from '../vetta/src/vetd/layer-style';
import { type LayerControlProps, optionClass } from './AutoLayoutSection';
import { StudioPopup, StudioSegmented } from './controls';
import { useIsStudio, useThemeTokens } from './ThemeTokensContext';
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
  const studio = useIsStudio();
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
      className={`flex flex-col gap-1 rounded-md bg-popover p-1 text-xs ${studio ? '' : 'border border-border'}`}
    >
      <input
        ref={input}
        className={`${control} w-full select-text`}
        aria-label={t('Search fonts')}
        placeholder={t('Search fonts')}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter' && query.trim() && validStyle('fontFamily', query.trim())) {
            e.preventDefault();
            actions.commit({ style: { fontFamily: query.trim() } });
            close();
          }
        }}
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
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const studio = useIsStudio();
  return (
    <div
      className="grid min-w-0 gap-1"
      onBlur={(event) => {
        if (!studio && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <div className="flex items-center gap-1 [&>div:first-child]:flex-1">
        <Field
          name="fontFamily"
          short={studio ? '' : undefined}
          value={value}
          actions={actions}
          patch={(raw) => ({ style: { fontFamily: raw.trim() } })}
        />
        <button
          type="button"
          aria-label={t('Search fonts')}
          aria-expanded={open}
          className={
            studio
              ? 'inline-flex h-[28px] w-7 shrink-0 items-center justify-center rounded-[6px] bg-muted/65 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-brand'
              : optionClass
          }
          onClick={(e) => {
            setAnchor(e.currentTarget);
            setOpen(!open);
          }}
        >
          <ChevronDown size={14} />
        </button>
      </div>
      {open &&
        (studio && anchor ? (
          <StudioPopup
            anchor={anchor}
            label={t('Search fonts')}
            className="w-[236px]"
            onDismiss={() => setOpen(false)}
          >
            <FontList
              actions={actions}
              close={() => {
                setOpen(false);
                anchor.focus({ preventScroll: true });
              }}
            />
          </StudioPopup>
        ) : (
          <FontList actions={actions} close={() => setOpen(false)} />
        ))}
    </div>
  );
}

export function TypeModes({
  layer,
  actions,
  weight,
  heightMode,
}: LayerControlProps & { weight: EditableLayer['style'][string] | null; heightMode?: string }) {
  const { t } = useStudioStrings();
  const { style } = layer;
  const column = String(style.flexDirection).startsWith('column');
  const axis = column ? 'justifyContent' : 'alignItems';
  const flex = style.display === 'flex' || style.display === 'inline-flex';
  const studio = useIsStudio();
  const Modes = studio ? StudioSegmented : LayerChoice;
  return (
    <>
      <LayerChoice
        label={t('Font weight preset')}
        value={String(weight ?? '')}
        placeholder="—"
        options={weights.map((name, i) => ({
          value: String((i + 1) * 100),
          label: `${(i + 1) * 100} ${name}`,
        }))}
        onChange={(value) => actions.commit({ style: { fontWeight: Number(value) } })}
      />
      <Modes
        label={t('Vertical text alignment')}
        placeholder={t('Vertical alignment')}
        value={flex ? String(style[axis] ?? '') : 'flex-start'}
        options={[
          { value: 'flex-start', label: t('Top'), icon: <AlignStartHorizontal size={14} /> },
          { value: 'center', label: t('Middle'), icon: <AlignCenterHorizontal size={14} /> },
          { value: 'flex-end', label: t('Bottom'), icon: <AlignEndHorizontal size={14} /> },
        ]}
        onChange={(value) => {
          const fields: EditableLayer['style'] = {
            display: 'flex',
            [axis]: value,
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
      />
      <Modes
        className={studio ? '' : 'col-span-2'}
        label={t('Text box sizing')}
        placeholder={t('Text box sizing')}
        options={[
          { value: 'hug', label: t('Auto width'), icon: <MoveHorizontal size={14} /> },
          { value: 'wrap', label: t('Fixed width, wrap text'), icon: <WrapText size={14} /> },
          { value: 'fixed', label: t('Fixed text box'), icon: <RectangleHorizontal size={14} /> },
        ]}
        value={
          studio
            ? style.whiteSpace === 'pre'
              ? 'hug'
              : (heightMode ?? style.height) === 'auto'
                ? 'wrap'
                : 'fixed'
            : ''
        }
        onChange={(mode) => {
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
      />
    </>
  );
}
