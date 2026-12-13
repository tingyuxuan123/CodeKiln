import { RotateCcw, X } from 'lucide-react';
import * as React from 'react';
import { Kbd } from '@/components/ui/kbd';
import { useI18n } from '@/i18n';
import {
  ACTION_HINT_KEYS,
  ACTION_LABEL_KEYS,
  DEFAULT_KEYBINDINGS,
  effectiveKeybindings,
  eventToBinding,
  formatBinding,
  KEYBINDING_ACTIONS,
  type KeybindingAction,
} from '@/lib/keybindings';
import { cn } from '@/lib/utils';
import { type PluginCommandRef, pluginCommandRefs } from '@/plugins/commands';
import { resolvePluginKeybindings } from '@/plugins/keybindings';
import { useSettingsStore } from '@/stores/settings';
import { SETTINGS_CARD_CLASS, SettingsPageHeader } from './SettingsLayout';

export function KeybindingsSettings() {
  const { t } = useI18n();
  return (
    <div className="space-y-[24px]" data-slot="settings-page">
      <SettingsPageHeader
        rowId="shortcuts.root"
        title={t('Shortcuts')}
        description={t('Click a shortcut to rebind it. Backspace removes it; Esc cancels.')}
      />
      <KeybindingsSection />
      <PluginKeybindingsSection />
    </div>
  );
}
function PluginKeybindingsSection() {
  const { t } = useI18n();
  const [commands, setCommands] = React.useState<PluginCommandRef[]>([]);
  const [capturing, setCapturing] = React.useState<string | null>(null);
  const overrides = useSettingsStore((state) => state.keybindings);
  const setKeybinding = useSettingsStore((state) => state.setKeybinding);
  const resetKeybinding = useSettingsStore((state) => state.resetKeybinding);
  React.useEffect(() => {
    const api = window.electronAPI.extensionPlugins;
    if (!api) return;
    let generation = 0;
    const load = async () => {
      const mine = ++generation;
      try {
        const result = await api.list();
        if (mine === generation)
          setCommands(result.registryError ? [] : pluginCommandRefs(result.plugins));
      } catch {
        if (mine === generation) setCommands([]);
      }
    };
    void load();
    const unsubscribe = api.onChanged(() => void load());
    return () => {
      generation++;
      unsubscribe();
    };
  }, []);
  const { rows } = resolvePluginKeybindings(commands, overrides, effectiveKeybindings(overrides));
  if (!rows.length) return null;
  return (
    <section className="space-y-3">
      <h4 className="font-medium text-[calc(14rem/14)]">{t('Plugin shortcuts')}</h4>
      <div className={SETTINGS_CARD_CLASS}>
        {rows.map((row) => {
          const isCapturing = capturing === row.action;
          return (
            <div
              key={row.action}
              className="flex min-h-[calc(42rem/14)] flex-wrap items-center gap-[10px] py-[8px] text-[calc(13rem/14)] transition-colors hover:bg-accent/50 focus-within:bg-accent/50"
            >
              <span className="mr-auto min-w-0 truncate">
                <span className="font-medium text-foreground">{row.command.title}</span>
                <span className="text-muted-foreground"> · {row.command.pluginName}</span>
              </span>
              {row.conflict && (
                <span className="rounded-full bg-destructive/10 px-[8px] py-[2px] text-[calc(11.5rem/14)] text-destructive">
                  {t('Shortcut conflict')}: {row.conflict}
                </span>
              )}
              {row.custom && (
                <button
                  type="button"
                  title={t('Reset to default')}
                  aria-label={t('Reset to default')}
                  onClick={() => resetKeybinding(row.action)}
                  className="rounded-[6px] p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <RotateCcw className="size-3.5" />
                </button>
              )}
              <button
                type="button"
                className={cn(
                  'rounded-[6px] px-1 py-0.5 transition-colors',
                  isCapturing ? 'bg-accent ring-1 ring-ring' : 'hover:bg-muted'
                )}
                onClick={() => setCapturing(row.action)}
                onBlur={() => setCapturing(null)}
                onKeyDown={(event) => {
                  if (capturing !== row.action) return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === 'Escape') {
                    setCapturing(null);
                    return;
                  }
                  if (event.key === 'Backspace' || event.key === 'Delete') {
                    setKeybinding(row.action, '');
                    setCapturing(null);
                    return;
                  }
                  const binding = eventToBinding(event);
                  if (!binding) return;
                  setKeybinding(row.action, binding);
                  setCapturing(null);
                }}
              >
                {isCapturing ? (
                  <span className="px-1 text-[calc(12rem/14)] text-muted-foreground">
                    {t('Press shortcut…')}
                  </span>
                ) : row.binding ? (
                  <Kbd>{formatBinding(row.binding)}</Kbd>
                ) : (
                  <span className="px-1 text-[calc(12rem/14)] text-muted-foreground">
                    {t('No shortcut')}
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** 快捷键改绑:点击当前键位进入录制,按下新组合保存;Esc 取消;与其它动作冲突时拒绝并提示 */
function KeybindingsSection() {
  const { t } = useI18n();
  const keybindings = useSettingsStore((s) => s.keybindings);
  const setKeybinding = useSettingsStore((s) => s.setKeybinding);
  const resetKeybinding = useSettingsStore((s) => s.resetKeybinding);
  const [capturing, setCapturing] = React.useState<KeybindingAction | null>(null);
  const [conflictWith, setConflictWith] = React.useState<KeybindingAction | null>(null);
  const bindings = effectiveKeybindings(keybindings);

  const capture = (e: React.KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!capturing) return;
    if (e.key === 'Escape') {
      setCapturing(null);
      setConflictWith(null);
      return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      setKeybinding(capturing, '');
      setCapturing(null);
      setConflictWith(null);
      return;
    }
    const binding = eventToBinding(e, {
      allowBare: capturing === 'send-message',
    });
    if (!binding) return;
    const taken = KEYBINDING_ACTIONS.find(
      (action) => action !== capturing && bindings[action] === binding
    );
    if (taken) {
      setConflictWith(taken);
      return;
    }
    if (binding === DEFAULT_KEYBINDINGS[capturing]) resetKeybinding(capturing);
    else setKeybinding(capturing, binding);
    setCapturing(null);
    setConflictWith(null);
  };

  return (
    <div className={SETTINGS_CARD_CLASS}>
      {KEYBINDING_ACTIONS.map((action) => {
        const isCapturing = capturing === action;
        const isCustom = keybindings[action] !== undefined;
        const binding = bindings[action];
        return (
          <div
            key={action}
            className="group flex min-h-[calc(42rem/14)] items-center gap-3 py-[8px] transition-colors hover:bg-accent/50 focus-within:bg-accent/50"
          >
            <div className="min-w-0 flex-1">
              <p className="font-medium text-[calc(13rem/14)]">{t(ACTION_LABEL_KEYS[action])}</p>
              {ACTION_HINT_KEYS[action] && (
                <p className="text-muted-foreground text-[calc(12rem/14)]">
                  {t(ACTION_HINT_KEYS[action])}
                </p>
              )}
            </div>
            {isCapturing && conflictWith && (
              <span className="rounded-full bg-destructive/10 px-[8px] py-[2px] text-[calc(11.5rem/14)] text-destructive">
                {t('Already used by "{{label}}"', { label: t(ACTION_LABEL_KEYS[conflictWith]) })}
              </span>
            )}
            {binding && !isCapturing && (
              <button
                type="button"
                title={t('Remove shortcut')}
                aria-label={t('Remove shortcut')}
                onClick={() => setKeybinding(action, '')}
                // 行内操作默认隐藏：17 行常驻 × 会盖过键位本身，悬停或键盘聚焦时再出现。
                className="rounded-[6px] p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            {isCustom && !isCapturing && (
              <button
                type="button"
                title={t('Reset to default')}
                aria-label={t('Reset to default')}
                onClick={() => resetKeybinding(action)}
                className="rounded-[6px] p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setCapturing(action);
                setConflictWith(null);
              }}
              onKeyDown={isCapturing ? capture : undefined}
              onBlur={() => {
                if (isCapturing) {
                  setCapturing(null);
                  setConflictWith(null);
                }
              }}
              // biome-ignore lint/a11y/noAutofocus: 进入录制态即聚焦以捕获按键是预期交互
              autoFocus={isCapturing}
              className={cn(
                'rounded-[6px] px-1 py-0.5 transition-colors',
                isCapturing ? 'bg-accent ring-1 ring-ring' : 'hover:bg-muted'
              )}
            >
              {isCapturing ? (
                <span className="px-1 text-[calc(12rem/14)] text-muted-foreground">
                  {t('Press shortcut…')}
                </span>
              ) : binding ? (
                <Kbd>{formatBinding(binding)}</Kbd>
              ) : (
                <span className="px-1 text-[calc(12rem/14)] text-muted-foreground">
                  {t('No shortcut')}
                </span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}
