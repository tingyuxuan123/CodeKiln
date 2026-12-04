import type { BrowserTarget, ExternalBrowserUiState } from '@shared/browser/target';
import { AppWindow, Check, ChevronDown, Globe, KeyRound } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Popover, PopoverPopup, PopoverTrigger } from '@/components/ui/popover';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

const TARGET_META: Record<
  BrowserTarget,
  { icon: typeof Globe; labelKey: string; descKey: string }
> = {
  builtin: {
    icon: Globe,
    labelKey: 'Built-in browser',
    descKey: "CodeKiln's own browser, with its own sign-ins",
  },
  external: {
    icon: AppWindow,
    labelKey: 'Your browser',
    descKey: 'Your own Chrome, on the tabs in the CodeKiln group',
  },
};

interface BrowserTargetToggleProps {
  conversationId: string;
  /** composer 工具行放不下时只留图标 */
  compact?: boolean;
}

/**
 * composer 工具行的浏览器目标开关。默认内置；切到「你自己的浏览器」是提高
 * 权限（用户的登录态、扩展、内网站点），所以只有用户能拨，模型不能自己切。
 */
export function BrowserTargetToggle({ conversationId, compact = false }: BrowserTargetToggleProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ExternalBrowserUiState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () => {
      void window.electronAPI.browser.externalState(conversationId).then((next) => {
        if (live) setState(next);
      });
    };
    load();
    const off = window.electronAPI.browser.onExternalChanged(load);
    return () => {
      live = false;
      off();
    };
  }, [conversationId]);

  const choose = useCallback(
    async (next: BrowserTarget) => {
      setError(null);
      try {
        const updated = await window.electronAPI.browser.setExternalTarget(conversationId, next);
        if (updated) setState(updated);
        setOpen(false);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [conversationId]
  );

  const target = state?.target ?? 'builtin';
  const meta = TARGET_META[target];
  const CurrentIcon = meta.icon;
  const blocked = state?.unavailableReason ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          'flex h-[calc(28rem/14)] min-w-0 max-w-full shrink-0 items-center gap-[4px] rounded-[6px] text-[calc(12rem/14)] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
          compact ? 'px-[7px]' : 'px-[8px]',
          target === 'external' && 'text-foreground'
        )}
        aria-label={t(meta.labelKey)}
        title={`${t(meta.labelKey)}\n${t(meta.descKey)}`}
      >
        <CurrentIcon className="size-[calc(14rem/14)] shrink-0" />
        {!compact && <span className="min-w-0 truncate">{t(meta.labelKey)}</span>}
        {!compact && <ChevronDown className="h-3 w-3 shrink-0" />}
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" className="w-96 [&_[data-slot=popover-viewport]]:p-1">
        {(Object.keys(TARGET_META) as BrowserTarget[]).map((option) => {
          const optionMeta = TARGET_META[option];
          const Icon = optionMeta.icon;
          const selected = option === target;
          const disabled = option === 'external' && blocked !== null && !selected;
          return (
            <button
              key={option}
              type="button"
              disabled={disabled}
              onClick={() => void choose(option)}
              className={cn(
                'flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                selected ? 'bg-selection text-selection-foreground' : 'hover:bg-muted/60',
                disabled && 'cursor-not-allowed opacity-50 hover:bg-transparent'
              )}
            >
              <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block">{t(optionMeta.labelKey)}</span>
                <span className="block text-[calc(11rem/14)] text-muted-foreground">
                  {disabled ? t(blocked ?? '') : t(optionMeta.descKey)}
                </span>
              </span>
              {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            </button>
          );
        })}
        {blocked && (
          <div className="mt-1 space-y-2 rounded-md bg-muted/40 px-2 py-2 text-[calc(11rem/14)] text-muted-foreground">
            <p className="m-0">{t(blocked)}</p>
            {state?.pairingToken && (
              <div className="flex items-center gap-2">
                <KeyRound className="h-3 w-3 shrink-0" />
                <code className="min-w-0 flex-1 truncate font-mono text-[calc(10rem/14)]">
                  {state.pairingToken}
                </code>
                <button
                  type="button"
                  className="shrink-0 rounded border border-border px-1.5 py-0.5 hover:bg-muted"
                  onClick={() => void navigator.clipboard.writeText(state.pairingToken ?? '')}
                >
                  {t('Copy')}
                </button>
              </div>
            )}
            <p className="m-0">
              {t(
                'Install the bundled CodeKiln extension in your browser, then paste this token on its options page.'
              )}
            </p>
          </div>
        )}
        {error && (
          <p className="m-0 px-2 py-1 text-[calc(11rem/14)] text-destructive" role="alert">
            {error}
          </p>
        )}
      </PopoverPopup>
    </Popover>
  );
}
