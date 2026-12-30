import { buildDefaultPublishMessage } from '@shared/design/gitSync';
import type { DesignGitConflictChoice } from '@shared/types/design';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';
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
import type { GitSyncDialog } from '../host/git-sync';
import { useTranslation } from '../host/translation';
import { DesignRoot } from './DesignRoot';

type Choices = Record<string, DesignGitConflictChoice>;
interface Props {
  name: string;
  dialog: GitSyncDialog;
  busy: boolean;
  onClose(): void;
  onPublish(message: string): void;
  onApply(resolutions: Choices): void;
}

export function DesignGitSyncDialog({ name, dialog, busy, onClose, onPublish, onApply }: Props) {
  const { t } = useTranslation();
  const [message, setMessage] = useState('');
  const [choices, setChoices] = useState<Choices>({});
  const publish = dialog.kind === 'publish';
  const conflicts = publish ? [] : dialog.preview.conflicts;
  const resolving = conflicts.length > 0;
  const changes = publish ? dialog.changes : resolving ? conflicts : dialog.preview.incoming;
  const title = publish ? 'publish' : resolving ? 'conflict' : 'pull';
  const complete = conflicts.every(({ rel }) => choices[rel]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-[540px]" bottomStickOnMobile={false} showCloseButton={!busy}>
        <DesignRoot>
          <DialogHeader>
            <DialogTitle>{t(`gitSync.${title}`)}</DialogTitle>
            <DialogDescription>{t(`gitSync.${title}Hint`, { name })}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="max-h-[55vh]">
            {!changes.length && (
              <p className="text-sm">{t(publish ? 'gitSync.pendingVersion' : 'gitSync.noFiles')}</p>
            )}
            <ul className="divide-y divide-line">
              {changes.map(({ rel, label, status }) => (
                <li
                  key={rel}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1 basis-32">
                    <p className="truncate text-sm font-medium" title={label}>
                      {label}
                    </p>
                    {rel !== label && (
                      <p className="truncate text-xs text-muted-foreground" title={rel}>
                        {rel}
                      </p>
                    )}
                  </div>
                  {resolving ? (
                    <div role="group" aria-label={label} className="flex gap-1">
                      {(['remote', 'local'] as const).map((choice) => (
                        <Button
                          key={choice}
                          size="sm"
                          variant={choices[rel] === choice ? 'default' : 'outline'}
                          aria-pressed={choices[rel] === choice}
                          disabled={busy}
                          onClick={() => setChoices((prev) => ({ ...prev, [rel]: choice }))}
                        >
                          {t(`gitSync.${choice}`)}
                        </Button>
                      ))}
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">{t(`gitSync.${status}`)}</span>
                  )}
                </li>
              ))}
            </ul>
            {publish && changes.length > 0 && (
              <label className="mt-4 block space-y-1.5 text-xs text-muted-foreground">
                <span>{t('gitSync.note')}</span>
                <Input
                  disabled={busy}
                  maxLength={1000}
                  placeholder={buildDefaultPublishMessage(name, changes)}
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                />
              </label>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>
              {t('gallery.action.cancel')}
            </Button>
            <Button
              size="sm"
              disabled={busy || !complete}
              onClick={() => (publish ? onPublish(message.trim()) : onApply(choices))}
            >
              {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
              {t(busy ? 'gitSync.busy' : publish ? 'gitSync.publish' : 'gitSync.apply')}
            </Button>
          </DialogFooter>
        </DesignRoot>
      </DialogPopup>
    </Dialog>
  );
}
