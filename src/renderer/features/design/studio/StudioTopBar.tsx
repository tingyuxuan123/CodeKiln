import { useTranslation } from '@vetta-org/plugin-sdk';
import {
  Check,
  ChevronDown,
  Circle,
  Crop,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FolderOpen,
  Frame,
  Group,
  Hand,
  History,
  ImagePlus,
  LayoutGrid,
  ListOrdered,
  type LucideIcon,
  Menu,
  MessageSquare,
  Minus,
  MousePointer2,
  PanelLeft,
  Redo2,
  RefreshCw,
  Shapes,
  Sparkles,
  Square,
  Type,
  Undo2,
  Ungroup,
  Upload,
  Workflow,
} from 'lucide-react';
import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { FRAME_ASSET_ACCEPT } from '../vetta/src/assets/frame-assets';
import type { CanvasCornerActionsProps } from '../vetta/src/canvas/CanvasCornerActions';
import type { CanvasTool } from '../vetta/src/canvas/ControlBar';
import type { DrawTool } from '../vetta/src/canvas/layer-commands';
import type { TreeCommand } from '../vetta/src/canvas/use-layer-commands';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { StudioPopup } from './controls/StudioSelect';
import type { CanvasOptions } from './StudioInspector';
import { StudioButton, useStudioShell } from './StudioShell';
import { useStudioStrings } from './useStudioStrings';

const IconPicker = lazy(() => import('./IconPickerPopover'));
const shapes = { rect: Square, ellipse: Circle, line: Minus };
type Shape = keyof typeof shapes;
export type CreationTool = Exclude<DrawTool, 'image'>;
export type StudioTool = Extract<CanvasTool, 'select' | 'hand' | 'note' | 'frame'> | CreationTool;
export type StudioZoom = 'zoomIn' | 'zoomOut' | 'fit' | 'focus' | number;
export interface StudioFileActions {
  create(): void;
  importFile(): void;
  exportFile(): void;
  reveal(): void;
  busy: boolean;
}
export interface StudioCapabilities {
  group: boolean;
  ungroup: boolean;
  autoLayout: boolean;
  crop: boolean;
  name?: string;
}
interface Props {
  actions: CanvasCornerActionsProps;
  files?: StudioFileActions;
  saveState: DesignSession['saveState'];
  tool: CanvasTool | CreationTool;
  canEdit: boolean;
  canImport: boolean;
  canAsk: boolean;
  canUndo: boolean;
  canRedo: boolean;
  pending: number;
  notesVisible: boolean;
  options: CanvasOptions;
  zoom: { get(): number; subscribe(fn: () => void): () => void };
  layer?: StudioCapabilities;
  onChange(tool: StudioTool): void;
  onToggleNotes(): void;
  onOptions(options: CanvasOptions): void;
  onZoom(action: StudioZoom): void;
  onAction(action: TreeCommand | 'crop' | 'ask' | 'undo' | 'redo'): void;
  icons: boolean;
  closeIcons(): void;
  onPrepareAsset(icon: boolean): boolean;
  onInsertIcon(data: unknown): void;
  onImage(file: File): void;
  onFocus(): void;
}

interface Item {
  label: string;
  run(): void;
  icon?: LucideIcon;
  key?: string;
  checked?: boolean;
  disabled?: boolean;
  id?: string;
}
const toolButton =
  'inline-flex size-8 shrink-0 items-center justify-center rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-35';
const divider = <span className="mx-2 h-4 w-px shrink-0 bg-border" />;

function CommandMenu({
  anchor,
  label,
  groups,
  close,
}: {
  anchor: HTMLElement;
  label: string;
  groups: Item[][];
  close(): void;
}) {
  return (
    <StudioPopup
      anchor={anchor}
      label={label}
      onDismiss={close}
      maxHeight={620}
      className="min-w-[200px]"
      onKeyDown={(e) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(e.key)) return;
        const items = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
        );
        if (!items.length) return;
        const i =
          document.activeElement instanceof HTMLButtonElement
            ? items.indexOf(document.activeElement)
            : -1;
        if (e.key === 'Enter' && i !== -1) return;
        e.preventDefault();
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : e.key === 'ArrowUp'
                ? i <= 0
                  ? items.length - 1
                  : i - 1
                : (i + 1) % items.length;
        items[next].focus();
      }}
    >
      <div role="menu" aria-label={label} className="divide-y divide-border">
        {groups
          .filter((group) => group.length)
          .map((group) => (
            <div key={group[0].label} className="py-1 first:pt-0 last:pb-0">
              {group.map(({ label: name, icon: Icon, key, checked, disabled, run, id }) => (
                <button
                  key={name}
                  type="button"
                  role="menuitem"
                  data-layer-tool={id}
                  aria-label={name}
                  disabled={disabled}
                  className="flex h-[30px] w-full items-center gap-2.5 rounded-[5px] px-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:opacity-40"
                  onClick={() => {
                    close();
                    run();
                  }}
                >
                  <span className="flex size-4 items-center justify-center">
                    {checked ? <Check size={14} /> : Icon ? <Icon size={14} /> : null}
                  </span>
                  <span className="flex-1 truncate">{name}</span>
                  {key && <span className="ml-4 text-[11px] text-muted-foreground">{key}</span>}
                </button>
              ))}
            </div>
          ))}
      </div>
    </StudioPopup>
  );
}

function Zoom({ zoom, onZoom, actions, options, onOptions, onFocus }: Props) {
  const value = useSyncExternalStore(zoom.subscribe, zoom.get);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { t } = useTranslation();
  const { t: st } = useStudioStrings();
  const action = (label: string, key: string, op: StudioZoom): Item => ({
    label,
    key,
    run: () => onZoom(op),
    checked: typeof op === 'number' && value === op,
  });
  const label = `${Math.round(value * 100)}%`;
  return (
    <>
      <button
        type="button"
        data-studio-zoom=""
        className="inline-flex h-8 min-w-[62px] items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium tabular-nums hover:bg-accent aria-expanded:bg-accent"
        aria-expanded={!!anchor}
        aria-haspopup="menu"
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        {label}
        <ChevronDown size={12} />
      </button>
      {anchor && (
        <CommandMenu
          anchor={anchor}
          label={label}
          close={() => {
            setAnchor(null);
            onFocus();
          }}
          groups={[
            [
              action(t('controlbar.zoomIn'), '⌘ +', 'zoomIn'),
              action(t('controlbar.zoomOut'), '⌘ −', 'zoomOut'),
            ],
            [action('50%', '', 0.5), action('100%', '⌘ 0', 1), action('200%', '', 2)],
            [
              action(st('Fit all artboards'), '⌘ 1', 'fit'),
              {
                ...action(t('studio.fitSelection'), '⌘ 2', 'focus'),
                disabled: !actions.materials.selectedCount,
              },
            ],
            [
              ...(['dots', 'pixels'] as const).map((grid) => ({
                label: st(grid === 'dots' ? 'Dot grid' : 'Pixel grid'),
                checked: options.grid === grid,
                run: () => onOptions({ ...options, grid: options.grid === grid ? 'none' : grid }),
              })),
              {
                label: st('Snap to objects'),
                checked: options.snap,
                run: () => onOptions({ ...options, snap: !options.snap }),
              },
            ],
          ]}
        />
      )}
    </>
  );
}

/** The editor can mount or go away without moving the tools or losing a pending stroke. */
export function StudioTopBar(props: Props) {
  const shell = useStudioShell()!;
  const { t } = useTranslation();
  const { t: st } = useStudioStrings();
  const { actions: a, files, canEdit, layer, saveState, tool, onAction, onChange, onFocus } = props;
  const [menu, setMenu] = useState<{
    anchor: HTMLElement;
    kind: 'file' | 'shapes' | 'context';
  } | null>(null);
  const [lastShape, setLastShape] = useState<Shape>('rect');
  const trigger = useRef<HTMLButtonElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const open = (kind: NonNullable<typeof menu>['kind'], anchor: HTMLElement) =>
    setMenu(menu?.kind === kind ? null : { kind, anchor });
  useEffect(() => {
    if (tool === 'rect' || tool === 'line' || tool === 'ellipse') setLastShape(tool);
  }, [tool]);
  const selectedShape = tool === 'rect' || tool === 'line' || tool === 'ellipse' ? tool : lastShape;
  const hotkeys = {
    rect: 'R',
    ellipse: 'O',
    line: 'L',
    text: 'T',
    select: 'V',
    frame: 'F',
    hand: 'H',
    note: 'C',
  };
  const button = (name: StudioTool, Icon: LucideIcon, extra?: ReactNode) => {
    const label = t(
      name === 'rect' || name === 'line' || name === 'ellipse' || name === 'text'
        ? `layer.${name}`
        : `controlbar.${name}`
    );
    const active = tool === name;
    return (
      <button
        type="button"
        data-layer-tool={name}
        title={`${label} (${hotkeys[name]})`}
        aria-label={label}
        aria-pressed={active}
        className={cn(
          toolButton,
          active ? 'bg-brand text-brand-foreground hover:brightness-95' : 'hover:bg-accent'
        )}
        disabled={!canEdit && name !== 'hand' && name !== 'select'}
        onClick={() => onChange(active ? 'select' : name)}
      >
        <Icon size={17} strokeWidth={1.75} />
        {extra}
      </button>
    );
  };
  const contextual: Item[] = [
    {
      label: st('Group layers'),
      key: '⌘G',
      icon: Group,
      disabled: !layer?.group,
      run: () => onAction('group'),
    },
    {
      label: st('Ungroup'),
      key: '⇧⌘G',
      icon: Ungroup,
      disabled: !layer?.ungroup,
      run: () => onAction('ungroup'),
    },
    {
      label: st('Auto layout'),
      key: '⇧A',
      icon: LayoutGrid,
      disabled: !layer?.autoLayout,
      run: () => onAction('autoLayout'),
    },
    { label: st('Crop image'), icon: Crop, disabled: !layer?.crop, run: () => onAction('crop') },
    {
      label: t('studio.ask'),
      key: '⌘K',
      icon: Sparkles,
      disabled: !props.canAsk,
      run: () => onAction('ask'),
    },
  ];
  const m = a.materials;
  const documents: Item[][] = [
    files
      ? [
          {
            label: t('canvas.empty.create'),
            icon: FilePlus2,
            run: files.create,
            disabled: files.busy || !canEdit,
          },
          {
            label: `${t('gallery.action.import')} .vetdz`,
            icon: Upload,
            run: files.importFile,
            disabled: files.busy || !canEdit,
          },
          {
            label: `${t('gallery.menu.export')} .vetdz`,
            icon: Download,
            run: files.exportFile,
            disabled: files.busy,
          },
        ]
      : [],
    [
      {
        label: t('canvas.export.mockup'),
        icon: ImagePlus,
        run: a.onExport,
        disabled: !m.totalCount,
      },
      ...(['selected-images', 'all-images', 'selected-pdf', 'all-pdf'] as const).map(
        (value, i) => ({
          label: t(
            `canvas.download.${['selectedImages', 'allImages', 'selectedPdf', 'allPdf'][i]}`
          ),
          run: () => m.onPick(value),
          disabled: !!m.progress || !(i % 2 ? m.totalCount : m.selectedCount),
        })
      ),
    ],
    [
      {
        label: t('canvas.arrange.all'),
        icon: LayoutGrid,
        disabled: !a.onArrangeAll,
        run: () => a.onArrangeAll?.(),
      },
      {
        label: t('canvas.sort.mode'),
        icon: ListOrdered,
        checked: a.sort?.active,
        disabled: !a.sort,
        run: () => a.sort?.onToggle(),
      },
      {
        label: t('controlbar.history'),
        icon: History,
        checked: a.historyOpen,
        run: a.onToggleHistory,
      },
      ...(a.moonvyUpdate
        ? [{ label: t('canvas.moonvy.update'), icon: RefreshCw, run: a.moonvyUpdate.onOpen }]
        : []),
      ...(a.gitSync && a.gitSync.status.state !== 'unavailable'
        ? [
            {
              label: t(`gitSync.${a.gitSync.status.state}`, {
                count: a.gitSync.status.behindCount,
              }),
              icon: Workflow,
              disabled: a.gitSync.busy || a.historyOpen,
              run: a.gitSync.onOpen,
            },
          ]
        : []),
      ...(files ? [{ label: t('gallery.menu.reveal'), icon: FolderOpen, run: files.reveal }] : []),
    ],
  ];
  const shapeMenu: Item[][] = [
    (Object.keys(shapes) as Shape[]).map((id) => ({
      id,
      label: t(`layer.${id}`),
      icon: shapes[id],
      key: hotkeys[id],
      run: () => onChange(id),
    })),
    [
      {
        label: t('layer.importImage'),
        id: 'image',
        icon: ImagePlus,
        disabled: !props.canImport,
        run: () => {
          if (props.onPrepareAsset(false)) file.current?.click();
        },
      },
      {
        label: st('Insert icon'),
        id: 'icon',
        icon: Shapes,
        key: 'I',
        run: () => props.onPrepareAsset(true),
      },
    ],
  ];
  const sync = a.gitSync && a.gitSync.status.state !== 'unavailable' ? a.gitSync : undefined;
  const syncNotice = sync && sync.status.state !== 'synced' ? sync.status.state : undefined;
  const syncLabel = sync
    ? t(`gitSync.${sync.status.state}`, { count: sync.status.behindCount })
    : undefined;
  const trailing = (
    <div className="flex items-center gap-1">
      {a.trailing}
      <Zoom {...props} />
    </div>
  );
  return (
    <div
      className="flex min-w-0 items-center"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
    >
      <div data-studio-heading="" className="flex min-w-0 flex-1 items-center gap-1">
        <button
          type="button"
          data-studio-menu=""
          aria-label={t('studio.menu')}
          title={syncNotice && syncLabel ? `${t('studio.menu')} · ${syncLabel}` : t('studio.menu')}
          aria-haspopup="menu"
          aria-expanded={menu?.kind === 'file'}
          className={cn(
            toolButton,
            'relative',
            menu?.kind === 'file' ? 'bg-muted' : 'hover:bg-accent'
          )}
          onClick={(e) => open('file', e.currentTarget)}
        >
          <Menu size={17} />
          {syncNotice && (
            <span
              data-studio-sync-dot={syncNotice}
              aria-hidden="true"
              className={cn(
                'absolute top-1 right-1 size-1.5 rounded-full',
                syncNotice === 'diverged'
                  ? 'bg-warning'
                  : syncNotice === 'offline'
                    ? 'bg-muted-foreground'
                    : 'bg-brand'
              )}
            />
          )}
        </button>
        {shell.projectName && (
          <span
            data-studio-project=""
            className="min-w-0 max-w-32 items-center gap-1 text-muted-foreground"
            title={shell.projectName}
          >
            <span className="min-w-0 truncate">{shell.projectName}</span>
            <span aria-hidden="true" className="shrink-0">
              /
            </span>
          </span>
        )}
        <div className="min-w-0 max-w-44">{a.titleSlot}</div>
        <span
          role="status"
          data-design-save={saveState}
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            saveState === 'failed'
              ? 'bg-destructive'
              : saveState === 'saving'
                ? 'bg-brand'
                : 'hidden'
          )}
          title={t(saveState === 'failed' ? 'mockup.save.failed' : 'layer.saving')}
        />
        <StudioButton
          title={st('Show frame list')}
          active={!!shell.left}
          onClick={() => shell.toggle?.('left')}
        >
          <PanelLeft size={15} />
        </StudioButton>
      </div>
      <div data-studio-creation="" className="flex shrink-0 items-center gap-0.5">
        {button('select', MousePointer2)}
        {button('frame', Frame)}
        <div className="flex items-center">
          {button(selectedShape, shapes[selectedShape])}
          <button
            type="button"
            ref={trigger}
            data-studio-shapes=""
            aria-label={t('studio.shapes')}
            title={t('studio.shapes')}
            className={cn(
              toolButton,
              'w-4',
              menu?.kind === 'shapes' ? 'bg-muted' : 'hover:bg-accent'
            )}
            disabled={!canEdit}
            aria-haspopup="menu"
            aria-expanded={menu?.kind === 'shapes'}
            onClick={(e) => open('shapes', e.currentTarget)}
          >
            <ChevronDown size={12} />
          </button>
        </div>
        {button('text', Type)}
        {button('hand', Hand)}
        <div className="relative">
          {button(
            'note',
            MessageSquare,
            props.pending > 0 ? (
              <span className="absolute -top-0.5 -right-0.5 rounded-full bg-brand px-1 text-[10px] text-brand-foreground tabular-nums">
                {props.pending}
              </span>
            ) : null
          )}
        </div>
        <StudioButton title={`${t('studio.notes')} (⇧C)`} onClick={props.onToggleNotes}>
          {props.notesVisible ? <Eye size={15} /> : <EyeOff size={15} />}
        </StudioButton>
        {divider}
        <div data-studio-context="" className="items-center gap-0.5">
          {contextual.map(({ label, icon: Icon, disabled, run, key }) => (
            <StudioButton
              key={label}
              title={key ? `${label} (${key})` : label}
              disabled={!canEdit || disabled}
              onClick={run}
              className="size-8"
            >
              {Icon && <Icon size={16} />}
            </StudioButton>
          ))}
        </div>
        <button
          type="button"
          data-studio-context-menu=""
          className={cn(toolButton, menu?.kind === 'context' ? 'bg-muted' : 'hover:bg-accent')}
          aria-label={t('layer.properties')}
          aria-expanded={menu?.kind === 'context'}
          disabled={!canEdit}
          onClick={(e) => open('context', e.currentTarget)}
        >
          <Group size={16} />
        </button>
        {divider}
        <StudioButton
          title={`${t('controlbar.undo')} (⌘Z)`}
          disabled={!canEdit || !props.canUndo}
          onClick={() => onAction('undo')}
        >
          <Undo2 size={16} />
        </StudioButton>
        <StudioButton
          title={`${t('controlbar.redo')} (⇧⌘Z)`}
          disabled={!canEdit || !props.canRedo}
          onClick={() => onAction('redo')}
        >
          <Redo2 size={16} />
        </StudioButton>
      </div>
      {m.progress && (
        <span role="status" className="ml-auto text-muted-foreground tabular-nums">
          {m.progress.done}/{m.progress.total}
        </span>
      )}
      {shell.trailing ? createPortal(trailing, shell.trailing) : trailing}
      {menu && (
        <CommandMenu
          anchor={menu.anchor}
          label={t(
            menu.kind === 'file'
              ? 'studio.menu'
              : menu.kind === 'shapes'
                ? 'studio.shapes'
                : 'layer.properties'
          )}
          groups={
            menu.kind === 'file' ? documents : menu.kind === 'shapes' ? shapeMenu : [contextual]
          }
          close={() => {
            setMenu(null);
            onFocus();
          }}
        />
      )}
      <input
        hidden
        type="file"
        ref={file}
        aria-label={t('layer.importImage')}
        accept={FRAME_ASSET_ACCEPT}
        onChange={(e) => {
          const selected = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (selected) props.onImage(selected);
        }}
      />
      {props.icons && trigger.current && (
        <Suspense fallback={null}>
          <IconPicker
            anchor={trigger.current}
            close={props.closeIcons}
            insert={props.onInsertIcon}
          />
        </Suspense>
      )}
    </div>
  );
}
