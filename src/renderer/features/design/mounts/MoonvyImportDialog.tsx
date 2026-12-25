import {
  type DesignErrorCode,
  MOONVY_SELECTION_LIMIT,
  type MoonvyBoard,
} from '@shared/types/design';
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
import type { CreatedDesign } from '../vetta/src/gallery/gallery-actions';
import { notify } from '../vetta/src/plugin-context';
import { DesignRoot } from './DesignRoot';

interface Props {
  onClose(): void;
  onCreated(created: CreatedDesign): Promise<void>;
}

function moonvyErrorKey(code: DesignErrorCode, converting: boolean) {
  switch (code) {
    case 'INVALID_ARGUMENT':
      return 'gallery.moonvy.invalid';
    case 'TOO_LARGE':
      return 'gallery.moonvy.large';
    case 'TIMEOUT':
      return 'gallery.moonvy.timeout';
    case 'PERMISSION_DENIED':
      return 'gallery.moonvy.denied';
    case 'NOT_FOUND':
      return converting ? 'gallery.moonvy.changed' : 'gallery.moonvy.unavailable';
    default:
      return converting ? 'gallery.moonvy.failed' : 'gallery.moonvy.unavailable';
  }
}

export function MoonvyImportDialog({ onClose, onCreated }: Props) {
  const { t } = useTranslation();
  const [url, setUrl] = useState('');
  const [folder, setFolder] = useState<{ name: string; boards: MoonvyBoard[] } | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'scan' | 'convert' | 'save' | null>(null);
  const live = useRef(true);
  const reading = useRef(false);
  const form = useId();
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (reading.current) void window.electronAPI.design.moonvy({ op: 'cancel' }).catch(() => {});
    };
  }, []);
  const close = () => {
    if (busy === 'save') return;
    live.current = false;
    onClose();
  };
  const canSubmit = !busy && !!url.trim() && (!folder || ids.length > 0);
  const submit = async () => {
    if (!canSubmit || reading.current) return;
    reading.current = true;
    setError('');
    setBusy(folder ? 'convert' : 'scan');
    try {
      const result = await window.electronAPI.design.moonvy(
        folder ? { op: 'convert', url: url.trim(), ids } : { op: 'scan', url: url.trim() }
      );
      reading.current = false;
      if (!live.current) return;
      if (!result.ok) {
        const failed = folder?.boards.find((b) => b.id === result.boardId && ids.includes(b.id));
        setError(
          failed && result.code === 'FAILED'
            ? t('gallery.moonvy.downloadFailed', { title: failed.title })
            : t(moonvyErrorKey(result.code, !!folder))
        );
        return;
      }
      if ('cancelled' in result) return;
      if ('boards' in result) {
        setFolder(result);
        setIds(result.boards.length === 1 ? [result.boards[0].id] : []);
        return;
      }
      const { saveMoonvyDesign } = await import('../host/moonvy-import');
      if (!live.current) return;
      setBusy('save');
      const created = await saveMoonvyDesign(result);
      const plain = result.frames.filter((frame) => !frame.layerCount).length;
      const counts = {
        count: result.frames.length,
        plain,
        text: result.frames.reduce((sum, f) => sum + f.textCount, 0),
        slices: result.frames.reduce((sum, f) => sum + f.sliceCount, 0),
      };
      notify({
        message:
          t('gallery.moonvy.done', counts) + (plain ? t('gallery.moonvy.plain', counts) : ''),
        durationMs: 6000,
      });
      if (live.current) await onCreated(created);
    } catch {
      if (live.current) setError(t('gallery.import.failed'));
    } finally {
      reading.current = false;
      if (live.current) setBusy(null);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup
        className="max-w-[540px]"
        bottomStickOnMobile={false}
        showCloseButton={busy !== 'save'}
      >
        <DesignRoot>
          <DialogHeader>
            <DialogTitle>{t('gallery.moonvy.title')}</DialogTitle>
            <DialogDescription>{t('gallery.moonvy.description')}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="max-h-[55vh]">
            <form
              id={form}
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <Input
                aria-label={t('gallery.moonvy.url')}
                type="url"
                value={url}
                disabled={!!busy}
                placeholder="https://moonvy.com/project/…/…"
                onChange={(event) => {
                  setUrl(event.target.value);
                  setError('');
                  setIds([]);
                  setFolder(null);
                }}
              />
              {error && (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  {error}
                </p>
              )}
              {folder && (
                <>
                  <div className="mt-4 flex items-center justify-between gap-3 border-b border-line pb-2 text-xs">
                    <strong className="truncate font-medium">{folder.name}</strong>
                    <span className="ml-auto shrink-0 text-muted-foreground">
                      {t('gallery.moonvy.count', {
                        selected: ids.length,
                        total: folder.boards.length,
                      })}
                    </span>
                    {folder.boards.length <= MOONVY_SELECTION_LIMIT && (
                      <button
                        type="button"
                        className="shrink-0 text-foreground hover:underline disabled:opacity-50"
                        disabled={!!busy}
                        onClick={() =>
                          setIds(
                            ids.length === folder.boards.length
                              ? []
                              : folder.boards.map((b) => b.id)
                          )
                        }
                      >
                        {t(
                          ids.length === folder.boards.length
                            ? 'gallery.moonvy.clear'
                            : 'gallery.moonvy.all'
                        )}
                      </button>
                    )}
                  </div>
                  {folder.boards.length > MOONVY_SELECTION_LIMIT && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {t('gallery.moonvy.limit', { count: MOONVY_SELECTION_LIMIT })}
                    </p>
                  )}
                  <div className="mt-1">
                    {folder.boards.map((b) => {
                      const checked = ids.includes(b.id);
                      return (
                        <label
                          key={b.id}
                          className="flex cursor-pointer items-center gap-2.5 rounded px-1 py-2 text-xs hover:bg-accent"
                        >
                          <input
                            aria-label={b.title}
                            type="checkbox"
                            className="size-3.5 shrink-0 accent-brand"
                            checked={checked}
                            disabled={!!busy || (!checked && ids.length >= MOONVY_SELECTION_LIMIT)}
                            onChange={() =>
                              setIds((prev) =>
                                checked ? prev.filter((id) => id !== b.id) : [...prev, b.id]
                              )
                            }
                          />
                          <span className="truncate" title={b.title}>
                            {b.title}
                          </span>
                          <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                            {b.width} × {b.height}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
            </form>
          </DialogPanel>
          <DialogFooter>
            {folder && (
              <span className="mr-auto self-center text-xs text-muted-foreground">
                {t('gallery.moonvy.fallback')}
              </span>
            )}
            <Button variant="outline" size="sm" disabled={busy === 'save'} onClick={close}>
              {t('gallery.action.cancel')}
            </Button>
            <Button size="sm" type="submit" form={form} disabled={!canSubmit}>
              {busy
                ? t(busy === 'scan' ? 'gallery.moonvy.scanning' : 'gallery.moonvy.converting')
                : folder
                  ? t('gallery.moonvy.import', { count: ids.length })
                  : t('gallery.moonvy.scan')}
            </Button>
          </DialogFooter>
        </DesignRoot>
      </DialogPopup>
    </Dialog>
  );
}
