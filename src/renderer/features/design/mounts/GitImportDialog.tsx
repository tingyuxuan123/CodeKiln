import { parseDesignGitUrl } from '@shared/design/gitUrl';
import type { DesignGitImportError } from '@shared/types/design';
import { ClipboardPaste, Loader2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useTranslation } from '../host/translation';
import { DesignRoot } from './DesignRoot';

interface Props {
  onClose(): void;
  onImported(reused: boolean): void;
}

// Other design.projects operations return arbitrary error text. Never render a CLI error or URL.
const errorKeys: Readonly<Record<string, string>> = {
  invalid_url: 'gallery.git.invalid',
  no_git: 'gitSync.error.no_git',
  auth_failed: 'gallery.git.auth',
  network_error: 'gitSync.error.network_error',
  unsafe_path: 'gallery.git.unsafe',
  no_designs: 'gallery.git.empty',
  no_remote: 'gallery.git.noRemote',
  busy: 'gitSync.error.busy',
  cancelled: 'gitSync.error.cancelled',
  git_error: 'gallery.git.failed',
  registration_failed: 'gallery.git.registration',
} satisfies Record<DesignGitImportError, string>;

type Phase = 'idle' | 'cloning' | 'cancelling' | 'registering';

export function GitImportDialog({ onClose, onImported }: Props) {
  const { t } = useTranslation();
  const form = useId();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const current = useRef<Phase>('idle');
  const mounted = useRef(true);
  const pasteAttempt = useRef(0);
  const parsed = parseDesignGitUrl(value);
  const busy = phase !== 'idle';
  const isCurrent = (expected: Phase) => current.current === expected;
  const changePhase = (next: Phase) => {
    current.current = next;
    if (mounted.current) setPhase(next);
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (current.current === 'cloning') {
        void window.electronAPI.design.projects({ op: 'cancelGitImport' }).catch(() => {});
      }
    };
  }, []);

  const close = async () => {
    if (isCurrent('idle')) return onClose();
    if (!isCurrent('cloning')) return;
    // The original request decides whether cancellation beat registration.
    changePhase('cancelling');
    try {
      const result = await window.electronAPI.design.projects({ op: 'cancelGitImport' });
      if (!result.ok) throw new Error();
    } catch {
      if (mounted.current && current.current === 'cancelling') {
        setError('gallery.git.cancelFailed');
        changePhase('cloning');
      }
    }
  };

  const paste = (text: string) => {
    ++pasteAttempt.current;
    const source = parseDesignGitUrl(text);
    setValue(source?.url ?? '');
    setError(source ? '' : 'gallery.git.invalid');
  };
  const readClipboard = async () => {
    const attempt = ++pasteAttempt.current;
    try {
      const text = await navigator.clipboard.readText();
      if (mounted.current && attempt === pasteAttempt.current) paste(text);
    } catch {
      if (mounted.current && attempt === pasteAttempt.current) setError('gallery.git.pasteFailed');
    }
  };

  const submit = async () => {
    if (!isCurrent('idle') || !parsed) return;
    ++pasteAttempt.current;
    changePhase('cloning');
    setError('');
    try {
      const result = await window.electronAPI.design.projects({ op: 'importGit', url: parsed.url });
      if (!mounted.current) return;
      if (!result.ok) {
        if (result.error === 'cancelled') return onClose();
        setError(
          Object.hasOwn(errorKeys, result.error) ? errorKeys[result.error] : 'gallery.git.failed'
        );
        return;
      }
      if (!('project' in result)) return setError('gallery.git.failed');
      changePhase('registering');
      const { registerGalleryProject } = await import('../host/projects');
      if (!mounted.current) return;
      await registerGalleryProject(result.project);
      if (mounted.current) onImported(!!result.reused);
    } catch {
      if (mounted.current)
        setError(
          current.current === 'registering' ? 'gallery.git.registration' : 'gallery.git.failed'
        );
    } finally {
      changePhase('idle');
    }
  };

  const errorKey = error || (value.trim() && !parsed ? 'gallery.git.invalid' : '');
  const closing = phase === 'cancelling';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <DialogPopup className="max-w-[500px]" bottomStickOnMobile={false} showCloseButton={!busy}>
        <DesignRoot>
          <DialogHeader>
            <DialogTitle>{t('gallery.git.title')}</DialogTitle>
            <DialogDescription>{t('gallery.git.description')}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <form
              id={form}
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <label className="mb-1.5 block text-xs font-medium" htmlFor={`${form}-url`}>
                {t('gallery.git.url')}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id={`${form}-url`}
                  className="min-w-0 flex-1"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  value={value}
                  placeholder="https://example.com/team/designs.git"
                  aria-describedby={`${form}-help`}
                  aria-invalid={!!value.trim() && !parsed}
                  onChange={(event) => {
                    ++pasteAttempt.current;
                    setValue(event.target.value);
                    setError('');
                  }}
                  onPaste={(event) => {
                    event.preventDefault();
                    paste(event.clipboardData.getData('text/plain'));
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void readClipboard()}
                >
                  <ClipboardPaste aria-hidden />
                  {t('gallery.git.paste')}
                </Button>
              </div>
              <p id={`${form}-help`} className="mt-2 text-xs leading-relaxed text-muted-foreground">
                {t('gallery.git.credentials')}
              </p>
              <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                {t('gallery.git.trust')}
              </p>
              {errorKey && (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  {t(errorKey)}
                </p>
              )}
            </form>
          </DialogPanel>
          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              disabled={closing || phase === 'registering'}
              onClick={() => void close()}
            >
              {t('gallery.action.cancel')}
            </Button>
            <Button size="sm" form={form} type="submit" disabled={busy || !parsed}>
              {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
              {t(
                closing
                  ? 'gallery.git.cancelling'
                  : busy
                    ? 'gallery.git.busy'
                    : 'gallery.action.import'
              )}
            </Button>
          </DialogFooter>
        </DesignRoot>
      </DialogPopup>
    </Dialog>
  );
}
