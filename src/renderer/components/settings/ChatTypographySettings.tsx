import {
  CHAT_FONT_SIZE_MAX,
  CHAT_FONT_SIZE_MIN,
  CHAT_FONT_WEIGHTS,
  CHAT_TYPOGRAPHY_PARTS,
  type ChatTypography,
  type ChatTypographyEntry,
  type ChatTypographyPart,
  chatTypographyVariables,
} from '@shared/chatTypography';
import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Markdown } from '@/components/chat/Markdown';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { useI18n } from '@/i18n';
import {
  normalizeDesktopChatTypography,
  resizeDesktopChatTypography,
} from '@/lib/desktopTypography';
import { useSettingsStore } from '@/stores/settings';
import { SettingsSection } from './SettingsLayout';

const LABELS: Record<ChatTypographyPart, string> = {
  body: 'Chat body',
  headings: 'Chat headings',
  table: 'Chat tables',
  codeBlock: 'Code blocks',
  inlineCode: 'Inline code',
};
const WEIGHT_ITEMS = CHAT_FONT_WEIGHTS.map((value) => ({
  value: String(value),
  label: String(value),
}));

function TypographyRow({
  part,
  value,
  onChange,
}: {
  part: ChatTypographyPart;
  value: ChatTypographyEntry;
  onChange: (value: ChatTypographyEntry) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(String(value.fontSize));
  useEffect(() => setDraft(String(value.fontSize)), [value.fontSize]);
  const label = t(LABELS[part]);
  return (
    <div className="settings-field-grid">
      <span className="font-medium text-[calc(13rem/14)]">{label}</span>
      <div className="flex items-center gap-2">
        <Input
          type="number"
          min={CHAT_FONT_SIZE_MIN}
          max={CHAT_FONT_SIZE_MAX}
          step={1}
          className="w-20"
          aria-label={`${label} ${t('Font size')}`}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            const fontSize = Number(event.target.value);
            if (
              Number.isInteger(fontSize) &&
              fontSize >= CHAT_FONT_SIZE_MIN &&
              fontSize <= CHAT_FONT_SIZE_MAX
            )
              onChange({ ...value, fontSize });
          }}
          onBlur={() => setDraft(String(value.fontSize))}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
        <span className="w-6 text-xs text-muted-foreground">px</span>
        <Select
          items={WEIGHT_ITEMS}
          value={String(value.fontWeight)}
          onValueChange={(weight) => {
            const fontWeight = CHAT_FONT_WEIGHTS.find((item) => String(item) === weight);
            if (fontWeight) onChange({ ...value, fontWeight });
          }}
        >
          <SelectTrigger className="w-24" aria-label={`${label} ${t('Font weight')}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {WEIGHT_ITEMS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </div>
  );
}

export function ChatTypographySettings() {
  const { t } = useI18n();
  const typography = useSettingsStore((state) => state.chatTypography);
  const setTypography = useSettingsStore((state) => state.setChatTypography);
  const labelId = useId();
  const [draft, setDraft] = useState<ChatTypography | null>(null);
  const preview = draft ?? typography;
  const variables = chatTypographyVariables(preview);
  const sample = [
    `## ${t('Start the development server')}`,
    t('Dependencies are installed. Run the `dev` script from the **project root**:'),
    '```sh\npnpm dev\n```',
  ];

  return (
    <SettingsSection
      rowId="appearance.chatTypography"
      title={t('Chat typography')}
      description={t('Only affects chats, not the interface or file previews.')}
      actions={
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-foreground"
          onClick={() => setTypography(normalizeDesktopChatTypography(undefined))}
        >
          {t('Reset to default')}
        </Button>
      }
    >
      <div className="space-y-1 py-1">
        {(['body', 'codeBlock'] as const).map((part) => (
          <div key={part} className="settings-field-grid">
            <span id={`${labelId}-${part}`} className="font-medium text-[calc(13rem/14)]">
              {part === 'body' ? t('Text size') : t('Code font size')}
            </span>
            <div className="flex min-w-0 items-center gap-3">
              <Slider
                aria-labelledby={`${labelId}-${part}`}
                min={CHAT_FONT_SIZE_MIN}
                max={CHAT_FONT_SIZE_MAX}
                value={preview[part].fontSize}
                className="h-8 items-center"
                onValueChange={(v) => {
                  setDraft(
                    resizeDesktopChatTypography(typography, part, typeof v === 'number' ? v : v[0])
                  );
                }}
                onValueCommitted={(v) => {
                  setDraft(null);
                  setTypography(
                    resizeDesktopChatTypography(typography, part, typeof v === 'number' ? v : v[0])
                  );
                }}
              />
              <span className="w-12 shrink-0 text-right text-[calc(13rem/14)] tabular-nums">
                {preview[part].fontSize} <span className="text-muted-foreground">px</span>
              </span>
            </div>
          </div>
        ))}
      </div>
      <figure
        data-chat-typography-preview=""
        style={variables}
        className="min-w-0 rounded-[10px] border border-border/70 bg-muted/20 px-5 py-3"
      >
        <figcaption className="text-xs text-muted-foreground">{t('Preview')}</figcaption>
        <div className="text-[calc(15rem/14)] leading-[calc(27rem/14)] [&_h1]:text-[calc(18rem/14)] [&_h2]:text-[calc(18rem/14)] [&_h3]:text-[calc(16rem/14)]">
          <Markdown text={sample.join('\n\n')} />
        </div>
      </figure>
      <Collapsible>
        <CollapsibleTrigger className="group flex items-center gap-1.5 rounded-md py-2 font-medium text-[calc(13rem/14)] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronRight className="size-4 transition-transform duration-(--duration-fast) ease-(--ease-smooth-out) group-aria-expanded:rotate-90 motion-reduce:transition-none" />
          {t('Advanced typography')}
        </CollapsibleTrigger>
        <CollapsiblePanel className="duration-(--duration-fast) ease-(--ease-smooth-out) motion-reduce:transition-none">
          <div className="space-y-2 py-2">
            <div className="settings-field-grid text-xs text-muted-foreground" aria-hidden="true">
              <span />
              <div className="flex gap-2">
                <span className="w-28">{t('Font size')}</span>
                <span>{t('Font weight')}</span>
              </div>
            </div>
            {CHAT_TYPOGRAPHY_PARTS.map((part) => (
              <TypographyRow
                key={part}
                part={part}
                value={typography[part]}
                onChange={(value) => setTypography({ ...typography, [part]: value })}
              />
            ))}
            <div className="settings-field-grid pt-2">
              <span className="text-xs text-muted-foreground">{t('Table preview')}</span>
              <div style={variables} className="min-w-0 text-[calc(15rem/14)]">
                <Markdown
                  text={`| ${t('Command')} | ${t('Description')} |\n| --- | --- |\n| pnpm build | ${t('Build for production')} |`}
                />
              </div>
            </div>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </SettingsSection>
  );
}
