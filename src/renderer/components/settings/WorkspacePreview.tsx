import type { WorkspaceLayout } from '@shared/workspaceLayout';
import {
  ArrowUp,
  FileCode2,
  FolderOpen,
  Images,
  MessageSquare,
  PanelLeft,
  PanelRight,
  PenTool,
  Plus,
  Settings,
  SquarePen,
  SquareTerminal,
} from 'lucide-react';
import { useI18n } from '@/i18n';

/** Inherit the actual window tokens, including plugin overrides. No session or terminal is opened. */
export function WorkspacePreview({ layout }: { layout: WorkspaceLayout }) {
  const { t } = useI18n();
  const split = layout === 'panes';
  const links = [
    { icon: SquarePen, label: t('New task') },
    { icon: Images, label: t('Image studio') },
    { icon: PenTool, label: t('Design') },
  ];
  return (
    <div
      data-slot="workspace-preview"
      data-layout={layout}
      role="img"
      aria-label={`${t('Workspace preview')} · ${split ? t('Split layout') : t('Classic layout')}`}
      className="@container/preview select-none overflow-hidden rounded-[12px] border border-border bg-shell text-muted-foreground"
    >
      <div
        aria-hidden="true"
        className="flex flex-col gap-[5px] p-[6px] pt-0 text-[clamp(9px,1.7cqi,12px)] leading-[1.5] [&_svg]:size-[1.18em] [&_svg]:shrink-0"
      >
        <div className="flex h-[2.45em] items-center gap-[1em] px-[.65em]">
          <div className="flex gap-[.4em] text-muted-foreground/35">
            {[0, 1, 2].map((dot) => (
              <span key={dot} className="size-[.62em] rounded-full bg-current" />
            ))}
          </div>
          <PanelLeft />
          <span className="ml-auto font-medium">{t('Workspace preview')}</span>
          <PanelRight />
        </div>
        <div className="flex h-[17em] gap-[5px]">
          {!split && (
            <div
              data-preview-rail=""
              className="flex w-[2.7em] flex-col items-center gap-[1.45em] py-[.8em]"
            >
              {links.map(({ icon: Icon, label }) => (
                <Icon key={label} />
              ))}
              <Settings className="mt-auto" />
            </div>
          )}
          <div className="flex w-[23%] min-w-0 flex-col gap-[.6em] overflow-hidden rounded-[8px] border border-line bg-nav p-[.7em]">
            {split &&
              links.map(({ icon: Icon, label }) => (
                <div className="flex items-center gap-[.65em]" key={label}>
                  <Icon />
                  <span className="truncate">{label}</span>
                </div>
              ))}
            <div className="flex items-center gap-[.55em] font-medium text-foreground">
              <FolderOpen />
              CodeKiln
            </div>
            <div className="truncate rounded-[5px] bg-selection px-[.6em] py-[.38em] text-selection-foreground">
              {t('Workspace layout')}
            </div>
            <div className="truncate pl-[.6em]">{t('Shortcuts')}</div>
            <div className="truncate pl-[.6em]">{t('Terminal')}</div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[8px] border border-border/70 bg-background px-[1em] pb-[.75em]">
            <div className="flex items-center gap-[.6em] border-b border-line py-[.55em]">
              <MessageSquare />
              {t('Workspace layout')}
              <Plus className="ml-auto" />
            </div>
            <div className="mt-[.85em] self-end rounded-[9px] bg-muted px-[1em] py-[.42em] text-foreground">
              {t('Review these changes')}
            </div>
            <div className="mt-[.65em] font-semibold text-foreground">CodeKiln</div>
            <div className="mt-[.2em] truncate text-foreground">
              {t('The layout now adapts to the window width.')}
            </div>
            <div className="mt-[.5em] flex items-center gap-[.5em]">
              <FileCode2 />
              Sidebar.tsx
            </div>
            <div className="mt-auto flex items-center gap-[.55em] rounded-[8px] border border-input bg-card p-[.6em]">
              <Plus />
              {t('Plan')}
              <span className="ml-auto grid size-[1.85em] place-items-center rounded-full bg-brand text-brand-foreground">
                <ArrowUp />
              </span>
            </div>
          </div>
          <div className="hidden w-[23%] flex-col overflow-hidden rounded-[8px] border border-border/70 bg-panel px-[.8em] @min-[420px]/preview:flex">
            <div className="flex items-center gap-[.6em] border-b border-line py-[.55em]">
              <SquareTerminal />
              {t('Terminal')}
            </div>
            <div className="pt-[1em] font-mono leading-relaxed text-foreground">
              ❯ git status
              <br />
              On branch main
              <br />
              <br />❯{' '}
              <span className="inline-block h-[1em] w-[.54em] translate-y-[.14em] bg-foreground/70" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
