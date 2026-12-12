import { ENSO_AGENT_TYPE_KEY } from '@shared/builtinAgents';
import { resolveChatModel } from '@shared/defaultModel';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Box,
  ChevronRight,
  FileText,
  type LucideIcon,
  Plug,
  Sparkles,
  X,
} from 'lucide-react';
import * as React from 'react';
import { AskCodeKilnIcon } from '@/components/app/NavIcons';
import { EnsoMark } from '@/components/chat/EnsoMark';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useOverlayGuard } from '@/hooks/useOverlayGuard';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useMaterializedProviders } from '@/stores/modelDirectory/useProviders';
import { oauthCredentialContext, useOauthCredentialStore } from '@/stores/oauthCredentials';
import { useSettingsStore } from '@/stores/settings';
import { AgentTypeList } from '../settings/AgentTypesSettings';
import { LocalAssetImportDialog } from '../settings/LocalAssetImportDialog';
import { LocalImportDialog } from '../settings/LocalImportDialog';
import { ProviderSetupWizard } from '../settings/ProviderSetupWizard';
import fox from './fox-at-work.webp';

const SETUP_ORDER = ['provider', 'skill', 'mcp', 'instruction', 'agentType'] as const;
type SetupId = (typeof SETUP_ORDER)[number];
type SetupItem = { icon: LucideIcon; title: string; desc: string; content: React.ReactNode };

/** 勾选只决定本次引导的路径，实际配置仍由各自的弹窗完成。 */
export function Onboarding() {
  const { t } = useI18n();
  useOverlayGuard();
  const setOnboarded = useSettingsStore((s) => s.setOnboarded);
  const providers = useMaterializedProviders();
  const virtualModels = useSettingsStore((s) => s.virtualModels);
  const skills = useSettingsStore((s) => s.skills);
  const mcpServers = useSettingsStore((s) => s.mcpServers);
  const instructions = useSettingsStore((s) => s.instructions);
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const oauthSnapshot = useOauthCredentialStore((s) => s.snapshot);
  // 「询问 Enso」会关掉引导并召唤 Enso，而 Enso 自己也要模型才能干活——
  // 模型就绪前展示这个入口只会把用户引到死胡同（发不出消息且引导已被关）。
  // 口径与 ChatView 一致：resolveChatModel 含默认模型/provider 启用/凭证三重判定。
  const modelReady =
    resolveChatModel({
      defaultModel,
      providers,
      credentials: oauthCredentialContext(oauthSnapshot),
      virtualModels,
    }).source !== 'none';

  const [selected, setSelected] = React.useState<readonly SetupId[]>(SETUP_ORDER);
  const steps: (SetupId | 'welcome' | 'choose' | 'done')[] = ['welcome', 'choose', ...selected];
  if (selected.length) steps.push('done');
  const [stepIndex, setStepIndex] = React.useState(0);
  const step = steps[stepIndex];
  const [importKind, setImportKind] = React.useState<'skill' | 'mcp' | 'instruction' | null>(null);
  const [providerOpen, setProviderOpen] = React.useState(false);
  const [setupOpen, setSetupOpen] = React.useState(false);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const nestedOpen = React.useRef(false);
  nestedOpen.current = Boolean(importKind || providerOpen || setupOpen);
  React.useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previous = document.activeElement;
    const focusable = () =>
      [
        ...dialog.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'
        ),
      ].filter(
        (element) =>
          element.tabIndex >= 0 && !element.closest('[hidden], [inert], [aria-hidden="true"]')
      );
    const focusFirst = () => (focusable()[0] ?? dialog).focus();
    const nestedHasFocus = () => {
      const activeDialog = document.activeElement?.closest('[role="dialog"], [role="alertdialog"]');
      return Boolean(activeDialog && activeDialog !== dialog && !dialog.contains(activeDialog));
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Existing nested Dialogs own focus while open, including their portalled popups.
      if (nestedOpen.current || nestedHasFocus() || event.key !== 'Tab') return;
      const items = focusable();
      const first = items[0];
      const last = items.at(-1);
      if (
        !first ||
        (event.shiftKey ? document.activeElement === first : document.activeElement === last) ||
        !dialog.contains(document.activeElement)
      ) {
        event.preventDefault();
        (event.shiftKey ? (last ?? dialog) : (first ?? dialog)).focus();
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (!nestedOpen.current && !nestedHasFocus() && !dialog.contains(event.target as Node))
        focusFirst();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocus);
    focusFirst();
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocus);
      // Restore after React removes the modal DOM, without stealing another dialog's focus.
      queueMicrotask(() => {
        if (
          previous instanceof HTMLElement &&
          previous.isConnected &&
          (document.activeElement === document.body || dialog.contains(document.activeElement))
        )
          previous.focus();
      });
    };
  }, []);

  React.useLayoutEffect(() => {
    const panel = dialogRef.current?.querySelector<HTMLElement>('[data-slot="onboarding-step"]');
    panel?.querySelector<HTMLElement>(step === 'welcome' ? 'button' : 'h2')?.focus();
  }, [step]);

  const finish = () => setOnboarded(true);
  const summonEnso = () => {
    finish();
    void window.electronAPI.window.summonAgent({ typeKey: ENSO_AGENT_TYPE_KEY });
  };
  const next = () => setStepIndex((i) => Math.min(steps.length - 1, i + 1));
  const prev = () => setStepIndex((i) => Math.max(0, i - 1));

  const items: Record<SetupId, SetupItem> = {
    provider: {
      icon: Box,
      title: t('Model Providers'),
      desc: t('Add a provider subscription or API Key, or import providers from local AI apps'),
      content: (
        <ImportActions count={providers.length}>
          <ImportAction onClick={() => setSetupOpen(true)}>
            {t('Add model or provider')}
          </ImportAction>
          <ImportAction onClick={() => setProviderOpen(true)}>
            {t('Import from local apps')}
          </ImportAction>
        </ImportActions>
      ),
    },
    skill: {
      icon: Sparkles,
      title: t('Skills'),
      desc: t('Import skills from Claude Code, Codex or Cursor'),
      content: <AssetImport count={skills.length} onClick={() => setImportKind('skill')} />,
    },
    mcp: {
      icon: Plug,
      title: t('MCP Servers'),
      desc: t('Import MCP servers configured in local AI apps'),
      content: <AssetImport count={mcpServers.length} onClick={() => setImportKind('mcp')} />,
    },
    instruction: {
      icon: FileText,
      title: t('Instruction Files'),
      desc: t('Import global instruction files configured in local AI tools'),
      content: (
        <AssetImport count={instructions.length} onClick={() => setImportKind('instruction')} />
      ),
    },
    agentType: {
      icon: Bot,
      title: t('Agent types'),
      desc: t('Give subagents their own model, skills and MCP servers (optional)'),
      content: (
        <div className="max-h-[36vh] overflow-y-auto pr-1">
          <AgentTypeList />
        </div>
      ),
    },
  };
  const active = step === 'choose' || step === 'welcome' || step === 'done' ? null : items[step];
  const welcome = step === 'welcome';
  const exit = step === 'done' || (step === 'choose' && !selected.length);
  const forward = (
    <Button
      size="xl"
      className={cn('gap-[12px] px-[24px]', welcome && 'min-w-[192px]')}
      onClick={exit ? finish : next}
    >
      {welcome ? t('Start setup') : exit ? t('Open workbench') : t('Next')}
      <ArrowRight className="size-[16px]" />
    </Button>
  );
  const back = (
    <Button variant="ghost" size="lg" className="text-muted-foreground" onClick={prev}>
      <ArrowLeft />
      {t('Back')}
    </Button>
  );

  return (
    <div
      className="fixed inset-0 z-[45] bg-[var(--background)] text-foreground"
      data-enso-float=""
      data-slot="onboarding"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('Welcome to CodeKiln')}
        tabIndex={-1}
        className="flex h-full flex-col"
      >
        <div className="drag-region h-[44px] shrink-0" />
        <div
          key={step}
          className="flex min-h-0 flex-1 overflow-y-auto px-[24px] py-[12px]"
          data-slot="onboarding-step"
        >
          <div className="m-auto w-full max-w-[584px]">
            {welcome || step === 'done' ? (
              <div className="flex flex-col items-center text-center">
                <img
                  src={fox}
                  alt=""
                  draggable={false}
                  width={1200}
                  height={649}
                  className={cn(
                    'h-auto max-h-[26vh] max-w-full object-contain',
                    welcome ? 'w-[360px]' : 'w-[224px]'
                  )}
                />
                <h2
                  tabIndex={-1}
                  className={cn(
                    'mt-[32px] font-semibold leading-tight tracking-[-0.035em] outline-none',
                    welcome ? 'text-[calc(40rem/14)]' : 'text-[calc(32rem/14)]'
                  )}
                >
                  {welcome ? t('Welcome to CodeKiln') : t('All set')}
                </h2>
                <p className="mt-[16px] text-balance text-[calc(16rem/14)] leading-relaxed text-muted-foreground">
                  {welcome
                    ? t('Connect a model or import your settings from local AI apps.')
                    : t('You can always import more from Settings later.')}
                </p>
                <div className="mt-[36px] flex flex-col items-center gap-[8px]">
                  {forward}
                  {welcome ? (
                    <Button
                      variant="ghost"
                      size="lg"
                      className="text-[1rem] text-muted-foreground"
                      onClick={finish}
                    >
                      {t('Set up later')}
                    </Button>
                  ) : (
                    back
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="mb-[28px] flex items-start gap-[20px]">
                  {active ? (
                    <active.icon className="mt-[4px] size-[32px] shrink-0" />
                  ) : (
                    <EnsoMark className="size-[64px] shrink-0" />
                  )}
                  <div className="flex-1">
                    <h2
                      tabIndex={-1}
                      className="text-[calc(30rem/14)] font-semibold leading-tight tracking-tight outline-none"
                    >
                      {active?.title ?? t('Choose what to set up')}
                    </h2>
                    <p className="mt-[8px] text-[1rem] leading-relaxed text-muted-foreground">
                      {active?.desc ??
                        t('Choose what you need now. You can add the rest in Settings later.')}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('Close')}
                    className="-mr-[8px] text-muted-foreground"
                    onClick={finish}
                  >
                    <X />
                  </Button>
                </div>
                {active ? (
                  active.content
                ) : (
                  <SetupChoices items={items} selected={selected} onChange={setSelected} />
                )}
                <div className="mt-[28px] -ml-[12px] flex items-center justify-between gap-[8px]">
                  {back}
                  <div className="flex items-center gap-[8px]">
                    {active && (
                      <Button
                        variant="ghost"
                        size="lg"
                        className="text-muted-foreground"
                        onClick={next}
                      >
                        {t('Skip')}
                      </Button>
                    )}
                    {forward}
                  </div>
                </div>
              </>
            )}
            {modelReady && (
              <div className="mt-[20px] flex flex-wrap items-center justify-center gap-[8px] text-[calc(13rem/14)] text-muted-foreground">
                {t('Need help choosing a setup? Ask CodeKiln.')}
                <Button variant="ghost" size="sm" onClick={summonEnso}>
                  <AskCodeKilnIcon className="size-3.5" />
                  {t('Ask CodeKiln')}
                </Button>
              </div>
            )}
          </div>
        </div>
        <div
          role="progressbar"
          aria-label={t('Setup progress')}
          aria-valuemin={1}
          aria-valuenow={stepIndex + 1}
          aria-valuemax={steps.length}
          className="flex shrink-0 items-center justify-center gap-[8px] pt-[16px] pb-[min(5vh,48px)]"
        >
          {steps.map((id, i) => (
            <span
              key={id}
              className={cn(
                'h-[6px] rounded-full',
                i === stepIndex ? 'w-[20px] bg-brand' : 'w-[6px]',
                i < stepIndex && 'bg-foreground',
                i > stepIndex && 'bg-foreground/15'
              )}
            />
          ))}
        </div>
      </div>

      {/* 复用现有导入弹窗（受控） */}
      <LocalImportDialog open={providerOpen} onOpenChange={setProviderOpen} />
      <ProviderSetupWizard open={setupOpen} onOpenChange={setSetupOpen} />
      {importKind && (
        <LocalAssetImportDialog
          kind={importKind}
          open
          onOpenChange={(open) => !open && setImportKind(null)}
        />
      )}
    </div>
  );
}

function SetupChoices({
  items,
  selected,
  onChange,
}: {
  items: Record<SetupId, SetupItem>;
  selected: readonly SetupId[];
  onChange: (ids: readonly SetupId[]) => void;
}) {
  const { t } = useI18n();
  const all = selected.length === SETUP_ORDER.length;
  const groupId = React.useId();
  return (
    <>
      <div className="mb-[6px] flex items-center justify-between text-[calc(13rem/14)] text-muted-foreground">
        <span aria-live="polite" className="tabular-nums">
          {t('{{count}} selected', { count: selected.length })}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="-mr-[10px]"
          onClick={() => onChange(all ? [] : SETUP_ORDER)}
        >
          {all ? t('Deselect all') : t('Select all')}
        </Button>
      </div>
      <ul className="divide-y divide-line border-y border-line">
        {SETUP_ORDER.map((id) => {
          const { icon: Icon, title, desc } = items[id];
          return (
            <li key={id}>
              <div className="relative -mx-[12px] flex items-center rounded-[8px] hover:bg-accent">
                <label
                  htmlFor={`${groupId}-${id}`}
                  className="flex min-h-[clamp(60px,9vh,76px)] w-full cursor-pointer items-center gap-[16px] py-[10px] pr-[48px] pl-[12px]"
                >
                  <Icon className="size-[20px] shrink-0 text-muted-foreground" />
                  <span className="flex flex-1 flex-col gap-[4px]">
                    <span className="text-[calc(15rem/14)] font-medium">{title}</span>
                    <span className="text-[calc(13rem/14)] leading-normal text-muted-foreground">
                      {desc}
                    </span>
                  </span>
                </label>
                <Checkbox
                  id={`${groupId}-${id}`}
                  aria-label={title}
                  className="absolute right-[12px] size-[18px]"
                  checked={selected.includes(id)}
                  onCheckedChange={(checked) =>
                    onChange(
                      SETUP_ORDER.filter((key) => (key === id ? checked : selected.includes(key)))
                    )
                  }
                />
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function AssetImport({ count, onClick }: { count: number; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <ImportActions count={count}>
      <ImportAction onClick={onClick}>{t('Scan and import')}</ImportAction>
    </ImportActions>
  );
}

function ImportActions({ count, children }: { count: number; children: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-[12px]">
      {children}
      {count > 0 && (
        <p className="text-[calc(13rem/14)] text-success">{t('{{count}} imported', { count })}</p>
      )}
    </div>
  );
}

function ImportAction({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <Button
      variant="outline"
      size="xl"
      className="h-auto min-h-[56px] justify-between gap-[12px] rounded-[8px] py-[10px] text-left whitespace-normal"
      onClick={onClick}
    >
      {children}
      <ChevronRight className="size-[16px] text-muted-foreground" />
    </Button>
  );
}
