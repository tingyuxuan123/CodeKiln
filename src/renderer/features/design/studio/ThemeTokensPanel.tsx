import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { layerColor } from '../vetta/src/canvas/layer-colors';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { readThemeTokens, replaceThemeToken } from '../vetta/src/vetd/theme-tokens';
import { useStudioStrings } from './useStudioStrings';

const empty = readThemeTokens('');
const Theme = createContext<{
  session: DesignSession;
  tokens: typeof empty;
  css: string;
} | null>(null);

export function useThemeTokens() {
  return useContext(Theme)?.tokens ?? empty;
}

export function ThemeTokensProvider({
  session,
  children,
}: {
  session: DesignSession;
  children: ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<{ owner: DesignSession; css: string }>();
  const generation = useRef(0);
  const refresh = useCallback(() => {
    const token = ++generation.current;
    void session.readThemeCss().then((value) => {
      if (generation.current === token) setSnapshot({ owner: session, css: value });
    });
  }, [session]);
  const css = snapshot?.owner === session ? snapshot.css : '';
  const theme = useMemo(
    () => ({
      session,
      css,
      tokens: readThemeTokens(css),
    }),
    [css, session]
  );
  useEffect(() => {
    refresh();
    const sub = session.on((change) => {
      if (change === 'theme' || change === 'externalReload') refresh();
    });
    return () => {
      generation.current++;
      sub.dispose();
    };
  }, [refresh, session]);
  return <Theme.Provider value={theme}>{children}</Theme.Provider>;
}

function ColorChip({
  name,
  value,
  disabled,
  onCommit,
}: {
  name: string;
  value: string;
  disabled: boolean;
  onCommit(value: string): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { rgb, replace } = layerColor(value);
  useEffect(() => {
    const node = input.current;
    if (!node) return;
    const commit = () => onCommit(replace(node.value));
    node.addEventListener('change', commit);
    return () => node.removeEventListener('change', commit);
  }, [onCommit, replace]);
  return (
    <span
      className="relative size-5 shrink-0 rounded border border-border"
      style={{ backgroundColor: value }}
    >
      {rgb && (
        <input
          ref={input}
          type="color"
          aria-label={name.slice(8)}
          defaultValue={rgb}
          disabled={disabled}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        />
      )}
    </span>
  );
}

export function ThemeTokensPanel({ session }: { session: DesignSession }) {
  const { t } = useStudioStrings();
  const theme = useContext(Theme);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!theme || theme.session !== session) return null;
  const { css, tokens } = theme;
  const write = async (name: string, value: string) => {
    const next = replaceThemeToken(css, name, value.trim());
    if (!next) return setError(t('Enter a valid color'));
    if (next === css || busy) return;
    setError('');
    setBusy(true);
    try {
      if (!(await session.replaceThemeCss(css, next)))
        setError(t('Theme changed. Check the latest colors and try again.'));
    } catch {
      setError(t('Could not save theme colors'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-col gap-2 text-xs">
      <h4 className="font-medium">{t('Document colors')}</h4>
      {!tokens.colors.length && (
        <p className="text-muted-foreground">{t('No editable colors in theme.css')}</p>
      )}
      {tokens.colors.map(({ name, value }) => (
        <div key={`${name}:${value}`} className="flex min-w-0 items-center gap-2" title={name}>
          <ColorChip
            name={name}
            value={value}
            disabled={busy}
            onCommit={(next) => void write(name, next)}
          />
          <span className="min-w-0 flex-1 truncate">{name.slice(8)}</span>
          <input
            disabled={busy}
            aria-label={name}
            defaultValue={value}
            className="h-7 w-24 select-text rounded bg-muted/65 px-2 tabular-nums"
            onBlur={(event) => void write(name, event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !['Escape', 'Enter'].includes(event.key)) return;
              event.stopPropagation();
              if (event.key === 'Escape') event.currentTarget.value = value;
              event.currentTarget.blur();
            }}
          />
        </div>
      ))}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
