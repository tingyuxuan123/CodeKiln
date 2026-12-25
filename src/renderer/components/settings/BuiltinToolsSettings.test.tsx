import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { BuiltinToolsSettings } from './BuiltinToolsSettings';
import { ComputerSettings } from './ComputerSettings';
import { ImageGenerationSettings } from './ImageGenerationSettings';

const controls = vi.hoisted(() => ({
  designEnabled: true,
  openLinksInBuiltinBrowser: true,
  setOpenLinksInBuiltinBrowser: vi.fn(),
  setDesignEnabled: vi.fn(),
  toggleBuiltinTool: vi.fn(),
  switches: [] as Array<{
    checked?: boolean;
    'aria-label'?: string;
    onCheckedChange?: (checked: boolean) => void;
  }>,
}));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: unknown) => unknown) =>
    select({
      disabledBuiltinTools: ['memory', 'computer', 'code_search'],
      subagentAllowedModes: ['task'],
      webSearchChain: [],
      providers: [],
      imageGeneration: { textToImage: null, imageToImage: null },
      editMode: 'apply_patch',
      designEnabled: controls.designEnabled,
      setDesignEnabled: controls.setDesignEnabled,
      toggleBuiltinTool: controls.toggleBuiltinTool,
      openLinksInBuiltinBrowser: controls.openLinksInBuiltinBrowser,
      setOpenLinksInBuiltinBrowser: controls.setOpenLinksInBuiltinBrowser,
    }),
}));
vi.mock('@/components/ui/switch', () => ({
  Switch: (props: (typeof controls.switches)[number]) => {
    controls.switches.push(props);
    return (
      <button
        type="button"
        role="switch"
        aria-checked={props.checked}
        aria-label={props['aria-label']}
      />
    );
  },
}));
vi.mock('@/stores/modelDirectory/useProviders', () => ({ useMaterializedProviders: () => [] }));
vi.mock('./OccupancyMark', () => ({
  useOccupancyRows: () => ({ rows: {}, pending: false }),
  enabledOccupancyTotal: () => 0,
  OccupancyEnabledTotal: () => null,
  OccupancyMark: () => null,
}));
vi.mock('./CodeSearchSettings', () => ({ CodeSearchSettings: () => null }));
vi.mock('./NewSessionBadge', () => ({
  NewSessionBadge: ({ note }: { note?: string }) => (
    <span data-spawn-only="true">{note ?? 'New sessions only'}</span>
  ),
}));
vi.mock('@/components/chat/ModelPicker', () => ({ ModelPicker: () => null }));

beforeEach(() => {
  controls.openLinksInBuiltinBrowser = true;
  controls.setOpenLinksInBuiltinBrowser.mockClear();
  controls.switches = [];
  controls.setDesignEnabled.mockClear();
  controls.toggleBuiltinTool.mockClear();
});

it('explains idle-boundary hot toggles and spawn-time wording', () => {
  const html = renderToStaticMarkup(<BuiltinToolsSettings />);
  expect(html).toContain(
    'Open sessions apply tool changes when the current turn finishes. Running tools and agents are not stopped.'
  );
  expect(html).not.toContain('Turning a tool on applies to new sessions');
  expect(html).toContain(
    'Workspace write access and goal tools keep their spawn-time configuration.'
  );
  expect(html).not.toMatch(/Code search<span data-spawn-only/);
  expect(html).not.toMatch(/Browser<span data-spawn-only/);
});

it('no longer lists script orchestration as a built-in tool', () => {
  const html = renderToStaticMarkup(<BuiltinToolsSettings />);
  expect(html).not.toContain('Script orchestration');
  expect(controls.switches.map((s) => s['aria-label'])).not.toContain('Script orchestration');
});

it('remaining built-in tools keep their persisted tool ids when toggled', () => {
  renderToStaticMarkup(<BuiltinToolsSettings />);
  const web = controls.switches.find((control) => control['aria-label'] === 'Web search');
  expect(web?.checked).toBe(true);
  web?.onCheckedChange?.(false);
  expect(controls.toggleBuiltinTool).toHaveBeenCalledWith('web', false);
});

it('no longer lists the built-in long-term memory tool', () => {
  const html = renderToStaticMarkup(<BuiltinToolsSettings />);
  expect(html).not.toContain('Long-term memory');
});

it('聊天链接偏好独立于 browser 工具开关，并解释 Ctrl/Cmd 外部打开', () => {
  const html = renderToStaticMarkup(<BuiltinToolsSettings />);
  expect(html).toContain('data-settings-row="tools.openLinksInBuiltinBrowser"');
  expect(html).toContain('Ctrl/Cmd-click uses your system browser.');
  const links = controls.switches.find(
    (control) => control['aria-label'] === 'Open chat links in built-in browser'
  );
  expect(links?.checked).toBe(true);
  links?.onCheckedChange?.(false);
  expect(controls.setOpenLinksInBuiltinBrowser).toHaveBeenCalledWith(false);
  expect(controls.toggleBuiltinTool).not.toHaveBeenCalled();
});

it('只保留独立设置入口，不再重复提供电脑和图片工具开关', () => {
  const html = renderToStaticMarkup(<BuiltinToolsSettings />);
  expect(html).not.toContain('data-settings-row="tools.lcuEnabled"');
  expect(html).not.toContain('LCU computer control');
  expect(html).toContain('Computer control');
  expect(html).toContain('Image generation');
  expect(controls.switches.map((s) => s['aria-label'])).not.toContain('Computer');
  expect(controls.switches.map((s) => s['aria-label'])).not.toContain('Image generation');
  expect(controls.switches.map((s) => s['aria-label'])).not.toContain('Computer control');
});

it('design has one independent device setting row, with no duplicate generic builtin toggle', () => {
  const html = renderToStaticMarkup(<BuiltinToolsSettings />);
  expect(html).toContain('data-settings-row="tools.designEnabled"');
  expect(html).toContain('Design (UI design canvas)');
  const design = controls.switches.find(
    (control) => control['aria-label'] === 'Design (UI design canvas)'
  );
  expect(design?.checked).toBe(true);
  design?.onCheckedChange?.(false);
  expect(controls.setDesignEnabled).toHaveBeenCalledWith(false);
  expect(controls.switches.filter((control) => control['aria-label'] === 'Design')).toHaveLength(0);
  expect(controls.toggleBuiltinTool).not.toHaveBeenCalled();
});

it('独立页面使用原工具 ID，电脑默认关闭，图片服务加载时也能管理开关', () => {
  renderToStaticMarkup(<ComputerSettings />);
  renderToStaticMarkup(<ImageGenerationSettings />);
  expect(controls.switches.map((s) => s.checked)).toEqual([false, true]);
  controls.switches[0].onCheckedChange?.(true);
  controls.switches[1].onCheckedChange?.(false);
  expect(controls.toggleBuiltinTool.mock.calls).toEqual([
    ['computer', true],
    ['image_generation', false],
  ]);
});

it('内置工具卡片对无 data-settings-row 的行与按钮统一提供左右内边距', () => {
  const html = renderToStaticMarkup(<BuiltinToolsSettings />);
  expect(html).toContain('rounded-[12px]');
  expect(html).toContain('[&amp;&gt;*]:px-[16px]');
});
