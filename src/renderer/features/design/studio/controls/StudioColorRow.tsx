import { themeReference, validStyle } from '@design-engine/src/layer-style';
import { useTranslation } from '@vetta-org/plugin-sdk';
import { Eye, EyeOff, Minus, X } from 'lucide-react';
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { LayerColorSwatch, type PaintModeControl } from '../../vetta/src/canvas/LayerColorSwatch';
import { layerColor } from '../../vetta/src/canvas/layer-colors';
import { withAlpha } from '../../vetta/src/canvas/layer-values';
import { useThemeTokens } from '../ThemeTokensContext';
import { useStudioStrings } from '../useStudioStrings';
import { StudioNumberPill } from './StudioNumberPill';
import { studioAction, studioPill } from './StudioSection';

export interface StudioColorRowProps {
  label: string;
  value: string | null;
  onChange(value: string): void;
  onPreview?(value: string | null): void;
  allowVariables?: boolean;
  paintMode?: PaintModeControl;
  hidden?: boolean;
  onToggle?(): void;
  onRemove?(): void;
  toggleLabel?: string;
  removeLabel?: string;
  disabled?: boolean;
  className?: string;
}

export function StudioColorRow({
  value,
  label,
  onChange,
  onPreview,
  allowVariables = false,
  paintMode,
  hidden,
  onToggle,
  onRemove,
  disabled,
  className,
  toggleLabel,
  removeLabel,
}: StudioColorRowProps) {
  const { t } = useStudioStrings();
  const { t: vt } = useTranslation();
  const { colors } = useThemeTokens();
  const ref = themeReference(value ?? '');
  const resolved = ref
    ? (colors.find((item) => item.name === ref.name)?.value ?? ref.fallback)
    : value;
  const { rgb, alpha, replace } = layerColor(resolved ?? null);
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef(false);
  const display = rgb?.slice(1).toUpperCase() ?? value ?? '';
  const parse = (raw: string) => {
    const trim = raw.trim();
    const css = /^(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(trim) ? `#${trim}` : trim;
    if (!validStyle('color', css) || (!allowVariables && themeReference(css))) return null;
    const color = layerColor(css);
    return color.rgb && /^(?:#(?:[\da-f]{3}|[\da-f]{6})$|rgb\()/i.test(css) && !css.includes('/')
      ? replace(color.rgb)
      : css;
  };
  const finish = (apply: boolean) => {
    if (!pending.current) return;
    pending.current = false;
    const next = draft !== null && draft !== display ? parse(draft) : null;
    setDraft(null);
    if (apply && !disabled && next && next !== value) onChange(next);
    else onPreview?.(null);
  };
  const cancel = useEffectEvent(() => finish(false));
  useLayoutEffect(
    () => () => {
      cancel();
    },
    []
  );
  const toggle = toggleLabel ?? t(hidden ? 'Show fill' : 'Hide fill');
  const remove = removeLabel ?? vt('layer.removeFill');
  return (
    <div data-studio-color="" className={cn('flex min-w-0 items-center gap-1', className)}>
      <div className={cn(studioPill, 'flex-1 pr-1', hidden && 'opacity-60')}>
        <LayerColorSwatch
          label={label}
          value={value}
          displayed={draft === null ? (value ?? '') : (parse(draft) ?? value ?? '')}
          studio
          allowVariables={allowVariables}
          paintMode={paintMode}
          disabled={disabled}
          actions={{
            preview: (patch) => onPreview?.(patch ? String(patch.style?.color) : null),
            commit: (patch) => onChange(String(patch.style?.color)),
          }}
          patch={(color) => ({ style: { color } })}
        />
        {ref ? (
          <span
            className="flex h-5 min-w-0 flex-1 items-center rounded bg-selection pl-1 text-selection-foreground"
            title={value ?? undefined}
          >
            <span className="min-w-0 flex-1 truncate text-[11px]">{ref.name.slice(8)}</span>
            <button
              data-unlink-color=""
              type="button"
              aria-label={t('Unlink theme color')}
              disabled={!resolved || disabled}
              onClick={() => resolved && onChange(resolved)}
              className={cn(studioAction, 'size-5')}
            >
              <X size={12} />
            </button>
          </span>
        ) : (
          <input
            disabled={disabled}
            aria-label={label}
            aria-invalid={draft !== null && !parse(draft)}
            value={draft ?? display}
            placeholder={value === null ? vt('layer.mixed') : '—'}
            className="h-full min-w-0 flex-1 select-text bg-transparent outline-none aria-invalid:text-destructive"
            onChange={(e) => {
              pending.current = true;
              setDraft(e.currentTarget.value);
              onPreview?.(parse(e.currentTarget.value));
            }}
            onBlur={() => finish(true)}
            onKeyDown={(e) => {
              if (
                e.nativeEvent.isComposing ||
                e.keyCode === 229 ||
                (e.key !== 'Enter' && e.key !== 'Escape')
              )
                return;
              e.preventDefault();
              e.stopPropagation();
              finish(e.key === 'Enter');
              e.currentTarget.blur();
            }}
          />
        )}
      </div>
      {rgb && !ref && (
        <StudioNumberPill
          label={vt('layer.alpha')}
          prefix=""
          className="w-[48px] shrink-0 gap-0.5 px-1.5"
          disabled={disabled}
          value={Number((alpha * 100).toFixed(2))}
          min={0}
          max={100}
          unit="%"
          onChange={(n) => onChange(withAlpha(rgb, n / 100))}
          onPreview={(n) => onPreview?.(n === null ? null : withAlpha(rgb, n / 100))}
        />
      )}
      {onToggle && (
        <button
          type="button"
          data-toggle-color=""
          className={studioAction}
          disabled={disabled}
          aria-label={toggle}
          title={toggle}
          aria-pressed={!hidden}
          onClick={onToggle}
        >
          {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          data-remove-color=""
          className={studioAction}
          disabled={disabled}
          aria-label={remove}
          title={remove}
          onClick={onRemove}
        >
          <Minus size={14} />
        </button>
      )}
    </div>
  );
}
