import type { MemoryCreateRequest } from '@shared/contextMemoryIpc';
import type { Audience, Scope } from '@shared/memory/types';
import { CircleX, Loader2, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { Z_INDEX } from '@/lib/z-index';

type CreateKind = MemoryCreateRequest['kind'];

interface MemoryCreateDialogProps {
  disabled: boolean;
  scope: Scope;
  projectId?: string;
  projectName?: string;
  initialKind: CreateKind;
  onCreated: (kind: CreateKind) => void;
}

const BODY_LIMIT = 65_536;
const APPLIES_LIMIT = 80;

function Counter({ length, limit }: { length: number; limit: number }) {
  return (
    <span
      className={cn(
        'ml-auto font-normal text-muted-foreground tabular-nums',
        length > limit && 'text-destructive'
      )}
    >
      {length} / {limit}
    </span>
  );
}

export function MemoryCreateDialog({
  disabled,
  scope,
  projectId,
  projectName,
  initialKind,
  onCreated,
}: MemoryCreateDialogProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<CreateKind>(initialKind);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<Audience>('both');
  const [applies, setApplies] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(false);

  useEffect(() => {
    if (!open) return;
    active.current = true;
    setKind(initialKind);
    setTitle('');
    setBody('');
    setAudience('both');
    setApplies('');
    setBusy(false);
    setError(null);
    return () => {
      // 切换项目时整个弹窗卸载，旧请求完成后不能影响新项目。
      active.current = false;
    };
  }, [open, initialKind]);

  const kindItems = [
    { value: 'user_rule', label: t('User rule') },
    { value: 'note', label: t('Project note'), disabled: scope === 'global' },
  ];
  const audienceItems = [
    { value: 'both', label: t('Main agent and subagents') },
    { value: 'main', label: t('Main agent only') },
    { value: 'worker', label: t('Subagents only') },
  ];
  const isRule = kind === 'user_rule';
  const titleLimit = isRule ? 40 : 80;
  const titleLength = Array.from(title).length;
  const appliesLength = Array.from(applies).length;
  const canCreate =
    !disabled &&
    !busy &&
    !!title.trim() &&
    titleLength <= titleLimit &&
    !!body.trim() &&
    body.length <= BODY_LIMIT &&
    (isRule ? appliesLength <= APPLIES_LIMIT : scope === 'project');

  const handleCreate = async () => {
    if (!canCreate) return;
    const request: MemoryCreateRequest = { scope, kind, title: title.trim(), body: body.trim() };
    if (scope === 'project') request.projectId = projectId;
    if (isRule) {
      request.audience = audience;
      if (applies.trim()) request.applies = applies.trim();
    }
    setBusy(true);
    setError(null);
    try {
      const result = await window.electronAPI.knowledgeMemory.create(request);
      if (!active.current) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      onCreated(kind);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <DialogTrigger disabled={disabled} render={<Button size="sm" />}>
        <Plus aria-hidden />
        {t('New')}
      </DialogTrigger>
      <DialogContent className="max-w-[520px]" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t('New memory')}</DialogTitle>
          <DialogDescription className="break-words">
            {scope === 'global'
              ? t('Global rules apply across projects. Notes are only available in projects.')
              : t('Add a rule or note to {{project}}.', {
                  project: projectName ?? projectId ?? '',
                })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel>{t('Type')}</FieldLabel>
              <Select
                items={kindItems}
                value={kind}
                disabled={busy}
                onValueChange={(value) => {
                  if (value === 'user_rule' || (value === 'note' && scope === 'project')) {
                    setKind(value);
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup zIndex={Z_INDEX.DROPDOWN_IN_MODAL}>
                  {kindItems.map((item) => (
                    <SelectItem key={item.value} value={item.value} disabled={item.disabled}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>
            {isRule && (
              <Field>
                <FieldLabel>{t('Audience')}</FieldLabel>
                <Select
                  items={audienceItems}
                  value={audience}
                  disabled={busy}
                  onValueChange={(value) => {
                    if (value === 'both' || value === 'main' || value === 'worker')
                      setAudience(value);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup zIndex={Z_INDEX.DROPDOWN_IN_MODAL}>
                    {audienceItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </Field>
            )}
          </div>
          <Field>
            <FieldLabel className="w-full">
              {t('Title (required)')}
              <Counter length={titleLength} limit={titleLimit} />
            </FieldLabel>
            <Input
              name="title"
              required
              disabled={busy}
              aria-invalid={titleLength > titleLimit}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel className="w-full">
              {t('Content (required)')}
              <Counter length={body.length} limit={BODY_LIMIT} />
            </FieldLabel>
            <Textarea
              name="body"
              className="[&_textarea]:max-h-[32vh] [&_textarea]:min-h-28"
              required
              disabled={busy}
              aria-invalid={body.length > BODY_LIMIT}
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
          </Field>
          {isRule && (
            <Field>
              <FieldLabel className="w-full">
                {t('Applies to (optional)')}
                <Counter length={appliesLength} limit={APPLIES_LIMIT} />
              </FieldLabel>
              <Input
                name="applies"
                disabled={busy}
                aria-invalid={appliesLength > APPLIES_LIMIT}
                value={applies}
                onChange={(event) => setApplies(event.target.value)}
              />
            </Field>
          )}
          {error && (
            <div role="alert" className="flex items-center gap-1.5 text-destructive text-xs">
              <CircleX className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate" title={error}>
                {error}
              </span>
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setOpen(false)}>
            {t('Cancel')}
          </Button>
          <Button size="sm" disabled={!canCreate} onClick={handleCreate}>
            {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
            {busy ? t('Creating…') : t('Create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
