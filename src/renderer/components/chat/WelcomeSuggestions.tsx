import { ArrowUpRight, Bug, Compass, FlaskConical, History, type LucideIcon } from 'lucide-react';
import { useI18n } from '@/i18n';

const SUGGESTIONS: { icon: LucideIcon; title: string; hint: string; prompt: string }[] = [
  {
    icon: Compass,
    title: 'Map the project',
    hint: 'Entry points, modules and key dependencies',
    prompt:
      "Walk me through this project's structure: entry points, module layout and key dependencies.",
  },
  {
    icon: Bug,
    title: 'Find potential issues',
    hint: 'Suspicious logic and unhandled edge cases',
    prompt:
      'Review this project for potential bugs, suspicious logic and unhandled edge cases, and list them by severity.',
  },
  {
    icon: FlaskConical,
    title: 'Add unit tests',
    hint: 'Cover the core modules with tests',
    prompt: 'Find the core modules that lack tests and add unit tests for them.',
  },
  {
    icon: History,
    title: 'Summarize recent changes',
    hint: 'A digest based on git log',
    prompt: 'Summarize the recent changes in this repository based on git log.',
  },
];

/** 空会话的建议卡片：点击把对应提示词填进输入框，由用户确认后发送 */
export function WelcomeSuggestions({ onPick }: { onPick: (prompt: string) => void }) {
  const { t } = useI18n();
  return (
    <div className="grid w-full grid-cols-1 gap-[10px] text-left @min-[36rem]:grid-cols-2">
      {SUGGESTIONS.map(({ icon: Icon, title, hint, prompt }) => (
        <button
          key={title}
          type="button"
          onClick={() => onPick(t(prompt))}
          data-slot="welcome-suggestion"
          className="group relative flex min-h-[calc(60rem/14)] items-center gap-[calc(12rem/14)] overflow-hidden rounded-xl border border-border/60 bg-transparent px-[calc(14rem/14)] py-[calc(11rem/14)] pr-[calc(34rem/14)] text-left transition-[border-color,background-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:border-border hover:bg-accent focus-visible:border-brand/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 motion-reduce:transition-none"
        >
          <span
            data-slot="welcome-suggestion-icon"
            className="flex size-[calc(20rem/14)] shrink-0 items-center justify-center text-muted-foreground transition-colors duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] group-hover:text-foreground motion-reduce:transition-none"
          >
            <Icon className="size-[calc(16rem/14)] stroke-[1.75]" />
          </span>
          <span className="min-w-0">
            <span className="block truncate font-medium text-[calc(13rem/14)] text-foreground leading-[calc(18rem/14)]">
              {t(title)}
            </span>
            <span className="mt-[calc(2rem/14)] block truncate text-[calc(12rem/14)] text-muted-foreground leading-[calc(17rem/14)]">
              {t(hint)}
            </span>
          </span>
          <ArrowUpRight
            aria-hidden="true"
            className="absolute top-1/2 right-[calc(12rem/14)] size-[calc(14rem/14)] -translate-x-[3px] -translate-y-1/2 text-muted-foreground opacity-0 transition-[opacity,transform] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] group-hover:translate-x-0 group-hover:opacity-75 group-focus-visible:translate-x-0 group-focus-visible:opacity-75 motion-reduce:transition-none"
          />
        </button>
      ))}
    </div>
  );
}
