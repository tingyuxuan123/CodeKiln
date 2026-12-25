// @vitest-environment happy-dom
import type { SkillCatalogItem, SkillEntry } from '@shared/types/assets';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExtensionsPage } from './ExtensionsPage';

const fixture = vi.hoisted(() => ({
  stage: vi.fn(),
  stageFile: vi.fn(),
  marketList: vi.fn(),
  marketSetChinaMirror: vi.fn(),
  checkUpdates: vi.fn(),
  setPluginAutoUpdate: vi.fn(),
  empty: false,
  nativeError: '',
  native: {
    id: 'enso.example.notes',
    name: 'Local Notes',
    version: '1.0.0',
    description: 'Local plugin',
    state: 'disabled',
    permissions: [],
    configurable: false,
    icon: 'icon.svg' as string | undefined,
  },
  asset: vi.fn(),
  listSkillCatalog: vi.fn(),
  addSkills: vi.fn<(entries: SkillEntry[]) => number>(),
  imported: [] as SkillEntry[],
  disabledSkillKeys: [] as string[],
  setDiscoveredSkillEnabled: vi.fn(),
  pluginEnabled: true,
  loadLocalSkills: true,
  loadHarnessAssets: false,
  designEnabled: true,
  toast: vi.fn(),
  updateSkill: vi.fn(),
  updateMcp: vi.fn(),
  addPlugins: vi.fn(),
  removePlugin: vi.fn(),
  setLoadLocalSkills: vi.fn(),
  setLoadHarnessAssets: vi.fn(),
  listInstalled: vi.fn<() => Promise<unknown[]>>(),
}));

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key, locale: 'en' }) }));
vi.mock('@/components/ui/toast', () => ({ addToast: fixture.toast }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: object) => unknown) =>
    select({
      skills: fixture.empty
        ? []
        : [
            {
              id: 'skill',
              name: 'review',
              description: 'Review code changes',
              path: '/example/skills/review',
              source: 'Local',
              enabled: true,
            },
            ...fixture.imported,
          ],
      mcpServers: fixture.empty
        ? []
        : [
            {
              id: 'mcp',
              name: 'Docs',
              description: 'Project docs',
              source: 'Manual',
              transport: 'http',
              url: 'https://user:password-secret@example.test/mcp?token=query-secret',
              env: { TOKEN: 'env-secret' },
              headers: { Authorization: 'header-secret' },
              enabled: true,
            },
          ],
      plugins: fixture.empty
        ? []
        : [
            {
              id: 'claude',
              key: 'review@example',
              name: 'Claude review',
              source: 'Claude Code',
              enabled: fixture.pluginEnabled,
            },
          ],
      addSkills: fixture.addSkills,
      disabledSkillKeys: fixture.disabledSkillKeys,
      setDiscoveredSkillEnabled: fixture.setDiscoveredSkillEnabled,
      updateSkill: fixture.updateSkill,
      updateMcpServer: fixture.updateMcp,
      setPluginEnabled: vi.fn(),
      pluginAutoUpdate: false,
      setPluginAutoUpdate: fixture.setPluginAutoUpdate,
      addPlugins: fixture.addPlugins,
      removePlugin: fixture.removePlugin,
      loadLocalSkills: fixture.loadLocalSkills,
      setLoadLocalSkills: fixture.setLoadLocalSkills,
      loadHarnessAssets: fixture.loadHarnessAssets,
      setLoadHarnessAssets: fixture.setLoadHarnessAssets,
      designEnabled: fixture.designEnabled,
      removeSkill: vi.fn(),
      removeMcpServer: vi.fn(),
    }),
}));
vi.mock('@/stores/mcpStatus', () => {
  const state = {
    statuses: {},
    authorized: {},
    pending: {},
    bind: () => () => {},
    authorize: vi.fn(),
    revoke: vi.fn(),
  };
  const useMcpStatusStore = Object.assign((select: (state: object) => unknown) => select(state), {
    getState: () => state,
  });
  return { useMcpStatusStore };
});
vi.mock('@/plugins/useNativePluginManager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/plugins/useNativePluginManager')>()),
  useNativePluginManager: () => ({
    plugins: fixture.empty ? [] : [fixture.native],
    available: true,
    canManage: true,
    busy: null,
    loading: false,
    error: fixture.nativeError,
    registryError: '',
    stage: fixture.stage,
    stageFile: fixture.stageFile,
    checkUpdates: fixture.checkUpdates,
  }),
}));
vi.mock('@/plugins/NativePluginFlows', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/plugins/NativePluginFlows')>()),
  NativePluginFlows: () => null,
}));
vi.mock('./PluginAuthoringDialog', () => ({
  PluginAuthoringDialog: () => <div data-slot="plugin-authoring-dialog" />,
}));
vi.mock('@/components/settings/LocalAssetImportDialog', () => ({
  LocalAssetImportDialog: ({ kind, open }: { kind: string; open?: boolean }) =>
    open ? <div data-kind={kind} data-slot="asset-import-dialog" /> : null,
}));
vi.mock('@/components/settings/McpEditDialog', () => ({
  McpEditDialog: ({ server }: { server: unknown }) => (
    <div data-server={server === 'new' ? 'new' : 'existing'} data-slot="mcp-edit-dialog" />
  ),
}));
vi.mock('./ExtensionShowcase', () => ({
  ExtensionShowcase: ({
    entry,
    onManageInstalled,
  }: {
    entry: { kind: string; plugin: { id: string; name: string } };
    onManageInstalled: (id: string) => void;
  }) => (
    <section data-slot="test-extension-showcase">
      <h2>{entry.plugin.name}</h2>
      {entry.kind === 'installed' && (
        <button type="button" onClick={() => onManageInstalled(entry.plugin.id)}>
          Manage installed fixture
        </button>
      )}
    </section>
  ),
}));

let root: Root;
let container: HTMLDivElement;
const ICON_DATA = 'data:image/svg+xml;base64,PHN2Zy8+';
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  fixture.empty = false;
  fixture.nativeError = '';
  fixture.native.id = 'enso.example.notes';
  fixture.native.version = '1.0.0';
  fixture.native.icon = 'icon.svg';
  fixture.native.state = 'disabled';
  fixture.asset.mockReset();
  fixture.asset.mockResolvedValue({
    ok: true,
    mime: 'image/svg+xml',
    base64: ICON_DATA.slice(ICON_DATA.indexOf(',') + 1),
  });
  fixture.stageFile.mockClear();
  fixture.listInstalled.mockResolvedValue([]);
  fixture.listSkillCatalog.mockReset().mockResolvedValue({ ok: true, skills: [] });
  fixture.addSkills.mockReset();
  fixture.imported = [];
  fixture.disabledSkillKeys = [];
  fixture.pluginEnabled = true;
  fixture.loadLocalSkills = true;
  fixture.loadHarnessAssets = false;
  fixture.designEnabled = true;
  fixture.marketList.mockResolvedValue({
    ok: true,
    stale: false,
    chinaMirror: false,
    marketId: 'collabra',
    plugins: [
      {
        id: 'collabra.paper',
        name: 'Collabra Paper',
        description: 'Warm neutral theme',
        tier: 'official',
        tags: ['theme'],
        latest: '1.0.0',
        permissions: [],
        compatibility: { minAppVersion: '0.2.80', testedSurfaces: [] },
        updateAvailable: false,
      },
      {
        id: 'local.conflict',
        name: 'Community search',
        description: 'Search notes',
        tier: 'community',
        tags: ['search'],
        latest: '2.0.0',
        permissions: [],
        compatibility: { minAppVersion: '0.2.80', testedSurfaces: [] },
        installedSource: 'other',
        updateAvailable: false,
      },
    ],
  });
  fixture.marketSetChinaMirror.mockResolvedValue({ ok: true });
  Object.assign(window, {
    electronAPI: {
      extensionPlugins: {
        asset: fixture.asset,
        marketList: fixture.marketList,
        marketSetChinaMirror: fixture.marketSetChinaMirror,
        onChanged: vi.fn(() => () => {}),
      },
      assets: {
        listInstalledPlugins: fixture.listInstalled,
        listSkillCatalog: fixture.listSkillCatalog,
      },
      window: { openSettings: vi.fn() },
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<ExtensionsPage onBack={() => {}} />));
  const mine = container.querySelector<HTMLButtonElement>('[data-extension-scope="mine"]');
  if (mine) await act(async () => mine.click());
});
it('installs a dropped plugin package through the native staging path', async () => {
  const file = new File(['zip'], 'plugin.zip', { type: 'application/zip' });
  const page = container.querySelector('[data-slot="extensions-page"]');
  if (!(page instanceof HTMLElement)) throw new Error('Extensions page missing');
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { types: ['Files'], files: [file] },
  });
  await act(async () => page.dispatchEvent(event));
  expect(fixture.stageFile).toHaveBeenCalledWith(file);
});

it('shows the drop target while a file is dragged over the page', async () => {
  const page = container.querySelector('[data-slot="extensions-page"]');
  if (!(page instanceof HTMLElement)) throw new Error('Extensions page missing');
  const enter = new Event('dragenter', { bubbles: true, cancelable: true });
  Object.defineProperty(enter, 'dataTransfer', { value: { types: ['Files'] } });
  await act(async () => page.dispatchEvent(enter));
  expect(page.textContent).toContain('Drop to install plugin');
  const leave = new Event('dragleave', { bubbles: true, cancelable: true });
  Object.defineProperty(leave, 'dataTransfer', { value: { types: ['Files'] } });
  await act(async () => page.dispatchEvent(leave));
  expect(page.textContent).not.toContain('Drop to install plugin');
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  Reflect.deleteProperty(window, 'electronAPI');
  vi.unstubAllGlobals();
});

function button(text: string): HTMLButtonElement {
  const match = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) => entry.textContent?.trim() === text
  );
  if (!match) throw new Error(`Button not found: ${text}`);
  return match;
}

it('统一显示已注册技能、MCP、原生插件和 Claude Code 插件，分类筛选作用于真实目录', async () => {
  expect(container.querySelectorAll('[data-slot="extension-item"]')).toHaveLength(4);
  await act(async () => button('Plugins').click());
  const rows = [...container.querySelectorAll('[data-slot="extension-item"]')];
  expect(rows).toHaveLength(2);
  expect(rows.every((row) => row.getAttribute('data-kind') === 'plugin')).toBe(true);
  expect(container.textContent).toContain('Local Notes');
  expect(container.textContent).toContain('Claude review');
  expect(container.textContent).not.toContain('Project docs');
});

it('MCP 详情只展示用途和状态，不泄漏 URL 凭证、请求头或环境变量', async () => {
  const docs = [
    ...container.querySelectorAll<HTMLButtonElement>('[data-slot="extension-item"]'),
  ].find((entry) => entry.textContent?.includes('Docs'))!;
  await act(async () => docs.click());
  expect(document.body.textContent).toContain('Not connected');
  for (const value of ['password-secret', 'query-secret', 'env-secret', 'header-secret']) {
    expect(document.body.innerHTML).not.toContain(value);
  }
  expect(document.querySelector('[data-slot="sheet-popup"]')?.textContent).toContain(
    'Project docs'
  );
});

it('文件夹和 ZIP 安装都进入原有预览流程', async () => {
  await act(async () => button('Add extension').click());
  const folder = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
    entry.textContent?.includes('Install plugin from folder')
  )!;
  expect(folder).toBeDefined();
  await act(async () => folder.click());
  expect(fixture.stage).toHaveBeenCalledWith('dir');
  await act(async () => button('Add extension').click());
  const zip = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
    entry.textContent?.includes('Install plugin from ZIP')
  )!;
  await act(async () => zip.click());
  expect(fixture.stage).toHaveBeenCalledWith('zip');
});

it('制作入口打开插件需求表单，不触发安装', async () => {
  await act(async () => button('Add extension').click());
  const guide = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
    entry.textContent?.includes('Build your own plugin')
  );
  expect(guide).toBeDefined();
  await act(async () => guide?.click());
  expect(container.querySelector('[data-slot="plugin-authoring-dialog"]')).not.toBeNull();
  expect(fixture.stage).not.toHaveBeenCalled();
});

it('链接安装先收集地址，不接受明文 HTTP 和带凭证的地址', async () => {
  await act(async () => button('Add extension').click());
  await act(async () =>
    document.querySelector<HTMLElement>('[data-install-source="url"]')?.click()
  );
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Plugin URL"]')!;
  const preview = button('Preview URL');
  const inputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  async function type(value: string) {
    await act(async () => {
      inputValue.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  await type('http://example.test/plugin.zip');
  expect(preview.disabled).toBe(true);
  await type('https://user:pass@example.test/plugin.zip');
  expect(preview.disabled).toBe(true);
  await type('https://example.test/plugin.zip');
  expect(preview.disabled).toBe(false);
  expect(fixture.stage).not.toHaveBeenCalled();
  await act(async () => preview.click());
  expect(fixture.stage).toHaveBeenCalledExactlyOnceWith('url', 'https://example.test/plugin.zip');
});

it('旧安装深链在扩展页进入同一预览流程，重渲染不重复安装预览', async () => {
  const request = { serial: 1, pluginInstallUrl: 'https://example.test/plugin.zip' };
  await act(async () => root.render(<ExtensionsPage onBack={() => {}} request={request} />));
  expect(fixture.stage).toHaveBeenCalledExactlyOnceWith('url', request.pluginInstallUrl);
  await act(async () => root.render(<ExtensionsPage onBack={() => {}} request={request} />));
  expect(fixture.stage).toHaveBeenCalledTimes(1);
});

it('原生插件通知定位打开扩展详情，而不是 Claude Code 设置', async () => {
  await act(async () =>
    root.render(
      <ExtensionsPage onBack={() => {}} request={{ serial: 1, pluginId: fixture.native.id }} />
    )
  );
  expect(document.querySelector('[data-slot="sheet-popup"]')?.textContent).toContain('Local Notes');
  expect(fixture.stage).not.toHaveBeenCalled();
});

async function typeSearch(value: string) {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Search extensions"]')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('真正没有扩展时展示首个扩展引导，三个入口复用现有安装/导入动作', async () => {
  fixture.empty = true;
  await act(async () => root.render(<ExtensionsPage onBack={() => {}} />));
  expect(container.textContent).toContain('Add your first extension');
  expect(container.querySelector('[data-slot="extensions-empty"]')).not.toBeNull();
  await act(async () => button('Import skills').click());
  expect(
    container.querySelector('[data-slot="asset-import-dialog"]')?.getAttribute('data-kind')
  ).toBe('skill');
  await act(async () => button('Connect MCP').click());
  expect(
    container.querySelector('[data-slot="mcp-edit-dialog"]')?.getAttribute('data-server')
  ).toBe('new');
  await act(async () => button('Install plugin').click());
  expect(fixture.stage).toHaveBeenCalledWith('dir');
});

it('分类为空与搜索无结果提示不同，并能清除筛选回到首次空态', async () => {
  fixture.empty = true;
  await act(async () => root.render(<ExtensionsPage onBack={() => {}} />));
  await act(async () => button('MCP').click());
  expect(container.textContent).toContain('No extensions in this category');
  expect(container.textContent).not.toContain('Add your first extension');
  await act(async () => button('Show all extensions').click());
  expect(container.textContent).toContain('Add your first extension');

  await typeSearch('zzz');
  expect(container.textContent).toContain('No results');
  expect(container.textContent).not.toContain('Add your first extension');
  await act(async () => button('Clear search').click());
  expect(container.textContent).toContain('Add your first extension');
});

it('技能启停保存后在页面可见位置提示新会话生效，当前会话保持不变', async () => {
  const row = [
    ...container.querySelectorAll<HTMLButtonElement>('[data-slot="extension-item"]'),
  ].find((entry) => entry.textContent?.includes('review'))!;
  await act(async () => row.click());
  expect(container.textContent).not.toContain(
    'Changes apply to new conversations. The current conversation keeps what it already loaded.'
  );
  const toggle = document.querySelector<HTMLElement>('[role="switch"][aria-label="Enabled"]')!;
  await act(async () => toggle.click());
  expect(fixture.updateSkill).toHaveBeenCalledWith('skill', { enabled: false });
  expect(container.textContent).toContain(
    'Changes apply to new conversations. The current conversation keeps what it already loaded.'
  );
});

it('MCP 启停保存后同样提示新会话生效，不把启用说成已连接', async () => {
  const row = [
    ...container.querySelectorAll<HTMLButtonElement>('[data-slot="extension-item"]'),
  ].find((entry) => entry.textContent?.includes('Docs'))!;
  await act(async () => row.click());
  const toggle = document.querySelector<HTMLElement>('[role="switch"][aria-label="Enabled"]')!;
  await act(async () => toggle.click());
  expect(fixture.updateMcp).toHaveBeenCalledWith('mcp', { enabled: false });
  expect(container.textContent).toContain(
    'Changes apply to new conversations. The current conversation keeps what it already loaded.'
  );
  expect(document.querySelector('[data-slot="sheet-popup"]')?.textContent).not.toContain(
    'Connected'
  );
});

it('更多菜单保留检查插件更新和自动更新开关的真实能力', async () => {
  const more = document.querySelector<HTMLButtonElement>(
    'button[aria-label="More extension actions"]'
  )!;
  await act(async () => more.click());
  const check = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
    entry.textContent?.includes('Check plugin updates')
  )!;
  expect(check).toBeDefined();
  await act(async () => check.click());
  expect(fixture.checkUpdates).toHaveBeenCalledTimes(1);

  await act(async () => more.click());
  const autoUpdate = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(
    (entry) => entry.textContent?.includes('Automatically update plugins')
  )!;
  expect(autoUpdate).toBeDefined();
  await act(async () => autoUpdate.click());
  expect(fixture.setPluginAutoUpdate.mock.calls[0]?.[0]).toBe(true);
});

const contentRegion = () =>
  container.querySelector<HTMLElement>('[data-slot="extensions-content"]')!;
const headerRegion = () => container.querySelector<HTMLElement>('[data-slot="extensions-header"]')!;
const itemRows = () => [...container.querySelectorAll<HTMLElement>('[data-slot="extension-item"]')];

it('打开插件市场后只显示市场内容，已安装管理工具栏、列表和空态不再堆在下面', async () => {
  await act(async () => button('Public').click());
  expect(contentRegion().querySelector('[data-slot="extensions-discovery"]')).not.toBeNull();
  expect(container.textContent).toContain('Community search');
  expect(container.querySelector('input[aria-label="Search extensions"]')).toBeNull();
  expect(container.querySelector('[aria-label="Extension type"]')).toBeNull();
  expect(itemRows()).toHaveLength(0);
  expect(container.querySelector('[data-slot="extensions-empty"]')).toBeNull();
  expect(container.querySelector('[data-slot="extension-notice"]')).toBeNull();

  await act(async () => button('My extensions').click());
  expect(container.querySelector('[data-slot="extensions-discovery"]')).toBeNull();
  expect(itemRows()).toHaveLength(4);
  expect(container.querySelector('input[aria-label="Search extensions"]')).not.toBeNull();
});

it('没有已安装扩展时打开市场也不会冒出首个扩展空态', async () => {
  fixture.empty = true;
  await act(async () => root.render(<ExtensionsPage onBack={() => {}} />));
  expect(container.querySelector('[data-slot="extensions-empty"]')).not.toBeNull();
  await act(async () => button('Public').click());
  expect(container.querySelector('[data-slot="extensions-empty"]')).toBeNull();
  expect(container.textContent).not.toContain('Add your first extension');
});

it('往返插件市场后已安装页的搜索词与分类筛选保持不变', async () => {
  await act(async () => button('Plugins').click());
  await typeSearch('Local');
  expect(itemRows()).toHaveLength(1);
  expect(itemRows()[0].textContent).toContain('Local Notes');

  await act(async () => button('Public').click());
  await act(async () => button('My extensions').click());

  const input = container.querySelector<HTMLInputElement>('input[aria-label="Search extensions"]');
  expect(input?.value).toBe('Local');
  expect(itemRows()).toHaveLength(1);
  expect(itemRows()[0].textContent).toContain('Local Notes');
});

it('切换市场与管理时把内容滚动位置归零，避免从市场底部回来看到空白', async () => {
  contentRegion().scrollTop = 320;
  expect(contentRegion().scrollTop).toBe(320);
  await act(async () => button('Public').click());
  expect(contentRegion().scrollTop).toBe(0);
  contentRegion().scrollTop = 640;
  await act(async () => button('My extensions').click());
  expect(contentRegion().scrollTop).toBe(0);
});

it('标题和顶部操作不在内容滚动区里，整页只有一个纵向滚动区', async () => {
  const scrollers = () =>
    [...container.querySelectorAll<HTMLElement>('*')]
      .filter((element) =>
        (element.getAttribute('class') ?? '')
          .split(/\s+/)
          .some(
            (name) =>
              name === 'overflow-y-auto' || name === 'overflow-y-scroll' || name === 'overflow-auto'
          )
      )
      .map((element) => element.getAttribute('data-slot'));
  expect(scrollers()).toEqual(['extensions-content']);
  expect(headerRegion().querySelector('h1')?.textContent).toBe('Extensions');
  expect(headerRegion().textContent).toContain('My extensions');
  expect(contentRegion().contains(headerRegion())).toBe(false);
  expect(contentRegion().contains(button('Add extension'))).toBe(true);

  await act(async () => button('Public').click());
  expect(scrollers()).toEqual(['extensions-content']);
  expect(headerRegion().textContent).toContain('Public');
  expect(contentRegion().querySelector('[data-slot="extensions-discovery"]')).not.toBeNull();
});

it('插件市场操作失败的提示在市场态仍然可见', async () => {
  fixture.nativeError = 'Could not reach plugin registry';
  await act(async () => root.render(<ExtensionsPage onBack={() => {}} />));
  await act(async () => button('Public').click());
  expect(container.querySelector('[data-slot="extensions-discovery"]')).not.toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    'Could not reach plugin registry'
  );
});

it('市场打开时收到插件定位请求会退出市场并直接打开该插件详情', async () => {
  await act(async () => button('Public').click());
  expect(container.querySelector('[data-slot="extensions-discovery"]')).not.toBeNull();
  await act(async () =>
    root.render(
      <ExtensionsPage onBack={() => {}} request={{ serial: 1, pluginId: fixture.native.id }} />
    )
  );
  expect(container.querySelector('[data-slot="extensions-discovery"]')).toBeNull();
  expect(document.querySelector('[data-slot="sheet-popup"]')?.textContent).toContain('Local Notes');
  expect(fixture.stage).not.toHaveBeenCalled();
});

it('默认打开公开发现，只有实际市场条目可以被推荐，详情返回同一份目录', async () => {
  await act(async () => root.render(<ExtensionsPage key="fresh" onBack={() => {}} />));
  expect(button('Public').getAttribute('aria-selected')).toBe('true');
  const feature = container.querySelector('[data-slot="extension-feature"]');
  expect(feature?.textContent).toContain('Collabra Paper');
  expect(feature?.textContent).not.toContain('Local Notes');
  await act(async () => feature?.querySelector('button')?.click());
  const drawer = document.querySelector('[data-extension-detail-drawer]');
  expect(drawer?.getAttribute('role')).toBe('dialog');
  expect(drawer?.querySelector('[data-slot="test-extension-showcase"]')?.textContent).toContain(
    'Collabra Paper'
  );
  expect(feature).toBe(container.querySelector('[data-slot="extension-feature"]'));
  expect(feature?.closest('.hidden')).toBeNull();
  expect(fixture.stage).not.toHaveBeenCalled();
  await act(async () =>
    drawer?.querySelector<HTMLButtonElement>('[data-slot="sheet-close"]')?.click()
  );
  expect(document.querySelector('[data-extension-detail-drawer][data-open]')).toBeNull();
  expect(container.querySelector('[data-slot="extension-feature"]')).not.toBeNull();
});

it('详情抽屉开合不重置市场搜索、滚动位置或已选中的范围', async () => {
  await act(async () => button('Public').click());
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search plugins"]')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(search, 'paper');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const row = container.querySelector<HTMLButtonElement>(
    '[data-market-plugin="collabra.paper"] button'
  );
  const overview = contentRegion();
  overview.scrollTop = 134;
  row?.focus();
  await act(async () => row?.click());
  expect(document.querySelector('[data-extension-detail-drawer]')).not.toBeNull();
  expect(contentRegion().scrollTop).toBe(134);
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[data-extension-detail-drawer] [data-slot="sheet-close"]')
      ?.click()
  );
  expect(button('Public').getAttribute('aria-selected')).toBe('true');
  expect(contentRegion().scrollTop).toBe(134);
  expect(search.value).toBe('paper');
  expect(container.querySelector('[data-market-plugin="local.conflict"]')).toBeNull();
});

it('公开列表的添加只走安装预览，其他来源的同名插件不被覆盖', async () => {
  await act(async () => button('Public').click());
  const row = (id: string) => container.querySelector(`[data-market-plugin="${id}"]`);
  const paper = row('collabra.paper');
  const other = row('local.conflict');
  const add = paper?.querySelector<HTMLButtonElement>('[data-slot="market-row-action"]');
  expect(add).toBeDefined();
  expect(other?.querySelector('[data-slot="market-row-action"]')).toBeNull();
  await act(async () => add?.click());
  expect(fixture.stage).toHaveBeenCalledExactlyOnceWith('market', 'collabra.paper');
  expect(container.querySelector('[data-slot="test-extension-showcase"]')).toBeNull();
});

const rowOf = (name: string) =>
  itemRows().find((row) => row.textContent?.includes(name)) as HTMLElement;
const rowIconSrc = (name: string) =>
  rowOf(name).querySelector<HTMLImageElement>('[data-slot="plugin-icon"]')?.getAttribute('src') ??
  null;
const rerender = async () => act(async () => root.render(<ExtensionsPage onBack={() => {}} />));

const projectReview: SkillCatalogItem = {
  id: 'project:alpha:review',
  name: 'review',
  description: 'Review project changes',
  scope: 'project',
  source: '.agents/skills',
  location: '.agents/skills/review/SKILL.md',
};
const importable: SkillCatalogItem = {
  id: 'local:format',
  name: 'format',
  description: 'Format changes',
  scope: 'global',
  source: 'Codex',
  location: '~/.codex/skills/format',
  importPath: '/example/.codex/skills/format',
};
const renderProject = (projectId: string | null) =>
  act(async () => root.render(<ExtensionsPage onBack={() => {}} projectId={projectId} />));
const skillSwitches = () => [
  ...container.querySelectorAll<HTMLElement>('section[aria-label="Skills"] [role="switch"]'),
];

it('我的全部和技能分类按项目优先展示同名技能，独立开关不打开详情，支持来源搜索', async () => {
  fixture.listSkillCatalog.mockResolvedValue({
    ok: true,
    skills: [
      { ...projectReview, id: 'built-in', name: 'design', scope: 'global', source: 'Built-in' },
      projectReview,
    ],
  });
  fixture.disabledSkillKeys = [projectReview.id];
  await renderProject('alpha');
  expect(skillSwitches()).toHaveLength(3);
  expect(container.querySelector('button [role="switch"]')).toBeNull();
  expect(itemRows()[0].textContent).toContain('Current project');
  expect(itemRows()[0].textContent).toContain(projectReview.source);
  expect(rowOf('Review code changes').textContent).toContain('Global');
  expect(skillSwitches().map((toggle) => toggle.getAttribute('aria-checked'))).toEqual([
    'false',
    'true',
    'true',
  ]);
  const labels = skillSwitches().map((toggle) => toggle.getAttribute('aria-label'));
  expect(labels[0]).toContain('review');
  expect(new Set(labels).size).toBe(3);
  expect(container.textContent).not.toContain('only the highest-priority skill loads');
  fixture.setDiscoveredSkillEnabled.mockImplementationOnce(() => {
    fixture.disabledSkillKeys = [];
  });
  await act(async () => skillSwitches()[0].click());
  expect(fixture.setDiscoveredSkillEnabled).toHaveBeenCalledExactlyOnceWith(projectReview.id, true);
  expect(container.textContent).toContain('only the highest-priority skill loads');
  expect(skillSwitches().every((toggle) => toggle.getAttribute('aria-checked') === 'true')).toBe(
    true
  );
  expect(document.querySelector('[data-slot="sheet-popup"]')).toBeNull();
  expect(container.querySelector('[data-slot="extension-notice"]')).not.toBeNull();
  await act(async () => button('Skills').click());
  expect(skillSwitches()).toHaveLength(3);
  await typeSearch('review Local');
  expect(itemRows()).toHaveLength(1);
  await act(async () => skillSwitches()[0].click());
  expect(fixture.updateSkill).toHaveBeenCalledExactlyOnceWith('skill', { enabled: false });
  await typeSearch('Built-in');
  await act(async () => skillSwitches()[0].click());
  expect(fixture.setDiscoveredSkillEnabled).toHaveBeenLastCalledWith('built-in', false);
  expect(fixture.addSkills).not.toHaveBeenCalled();
});

it('发现项详情展示位置和作用域，可开关但不可移除', async () => {
  fixture.listSkillCatalog.mockResolvedValue({ ok: true, skills: [projectReview] });
  await renderProject('alpha');
  expect(container.textContent).toContain('only the highest-priority skill loads');
  expect(container.textContent).not.toContain('Project skills take precedence.');
  expect(rowOf(projectReview.description)).toBeDefined();
  await act(async () => rowOf(projectReview.description).click());
  const drawer = document.querySelector('[data-slot="sheet-popup"]')!;
  expect(drawer.textContent).toContain(projectReview.location);
  expect(drawer.textContent).toContain('Current project');
  expect(drawer.textContent).toContain('/skill:review');
  expect(drawer.textContent).not.toContain('Remove');
  await act(async () => drawer.querySelector<HTMLElement>('[role="switch"]')!.click());
  expect(fixture.setDiscoveredSkillEnabled).toHaveBeenCalledExactlyOnceWith(
    projectReview.id,
    false
  );
});

it('可导入项默认关闭；重复时不宣称成功，成功后重查并切换到可移除的登记项', async () => {
  fixture.listSkillCatalog.mockResolvedValueOnce({ ok: true, skills: [importable] });
  await renderProject('alpha');
  await typeSearch('format');
  expect(skillSwitches()).toHaveLength(1);
  expect(skillSwitches()[0].getAttribute('aria-checked')).toBe('false');
  expect(rowOf('format').textContent).toContain('Import');
  fixture.addSkills.mockReturnValueOnce(0);
  await act(async () => skillSwitches()[0].click());
  expect(fixture.toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  expect(skillSwitches()[0].getAttribute('aria-checked')).toBe('false');
  expect(container.querySelector('[data-slot="extension-notice"]')).toBeNull();
  fixture.addSkills.mockImplementationOnce((skills) => fixture.imported.push(...skills));
  await act(async () => rowOf('format').click());
  const detailSwitch = document.querySelector<HTMLElement>(
    '[data-slot="sheet-popup"] [role="switch"]'
  )!;
  expect(detailSwitch.getAttribute('aria-label')).toContain('Import');
  await act(async () => detailSwitch.click());
  expect(fixture.imported).toEqual([
    {
      id: expect.any(String),
      name: importable.name,
      description: importable.description,
      path: importable.importPath,
      source: importable.source,
      enabled: true,
    },
  ]);
  expect(fixture.imported[0].id).not.toBe(importable.id);
  expect(fixture.setDiscoveredSkillEnabled).not.toHaveBeenCalled();
  expect(skillSwitches()).toHaveLength(1);
  expect(skillSwitches()[0].getAttribute('aria-checked')).toBe('true');
  expect(document.querySelector('[data-slot="sheet-popup"]')?.textContent).toContain('Remove');
  expect(container.querySelector('[data-slot="extension-notice"]')).not.toBeNull();
});

it('只在我的加载技能，切换项目后忽略旧响应并立即隐藏旧目录', async () => {
  expect(fixture.listSkillCatalog).toHaveBeenCalledExactlyOnceWith(null);
  await act(async () => button('Public').click());
  await renderProject('alpha');
  expect(fixture.listSkillCatalog).toHaveBeenCalledTimes(1);
  const stale = Promise.withResolvers<unknown>();
  fixture.listSkillCatalog.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({
    ok: true,
    skills: [{ ...projectReview, id: 'beta', name: 'beta-only' }],
  });
  await act(async () => button('My extensions').click());
  expect(fixture.listSkillCatalog).toHaveBeenLastCalledWith('alpha');
  await renderProject('beta');
  expect(rowOf('beta-only')).toBeDefined();
  await act(async () => stale.resolve({ ok: true, skills: [{ ...projectReview, name: 'late' }] }));
  expect(rowOf('late')).toBeUndefined();
  expect(rowOf('beta-only')).toBeDefined();
  fixture.listSkillCatalog.mockReturnValueOnce(new Promise(() => {}));
  await renderProject(null);
  expect(rowOf('beta-only')).toBeUndefined();
  expect(container.textContent).toContain('Loading skills');
});

it('仅发现设置、插件和登记清单变化触发重查，不因搜索与新数组引用循环加载', async () => {
  await rerender();
  await typeSearch('review');
  expect(fixture.listSkillCatalog).toHaveBeenCalledTimes(1);
  for (const key of [
    'loadLocalSkills',
    'loadHarnessAssets',
    'designEnabled',
    'pluginEnabled',
  ] as const) {
    fixture[key] = !fixture[key];
    fixture.listSkillCatalog.mockClear();
    await rerender();
    expect(fixture.listSkillCatalog).toHaveBeenCalledExactlyOnceWith(null);
  }
  fixture.empty = true;
  fixture.listSkillCatalog.mockResolvedValue({ ok: true, skills: [importable] });
  await rerender();
  await typeSearch('');
  expect(rowOf('format')).toBeDefined();
});

it.each([
  ['id', 'enso.example.notes2'],
  ['version', '2.0.0'],
  ['state', 'enabled'],
] as const)('原生插件 %s 变化时重扫技能，不随数组引用重复加载', async (field, value) => {
  fixture.listSkillCatalog.mockClear().mockResolvedValue({ ok: true, skills: [importable] });
  fixture.native[field] = value;
  await rerender();
  expect(rowOf(importable.name)).toBeDefined();
  await rerender();
  expect(fixture.listSkillCatalog).toHaveBeenCalledExactlyOnceWith(null);
});

it('目录加载失败后仍能管理已登记技能，可重试；失败不展示首次空态', async () => {
  fixture.listSkillCatalog
    .mockResolvedValueOnce({ ok: false, error: 'unavailable' })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ok: true, skills: [projectReview] });
  await renderProject('alpha');
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(rowOf('Review code changes')).toBeDefined();
  fixture.empty = true;
  await rerender();
  expect(container.querySelector('[data-slot="extensions-empty"]')).toBeNull();
  await act(async () => button('Retry').click());
  expect(rowOf(projectReview.description)).toBeDefined();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('原生插件列表用安装包里的清单图标，停用状态不依赖运行期也能读到', async () => {
  expect(fixture.native.state).toBe('disabled');
  expect(fixture.asset).toHaveBeenCalledWith(fixture.native.id, 'icon.svg');
  expect(rowIconSrc('Local Notes')).toBe(ICON_DATA);
  expect(
    rowOf('Local Notes').querySelector('[data-slot="plugin-icon"]')?.classList.contains('size-8')
  ).toBe(true);
  expect(rowOf('Local Notes').querySelector('[data-slot="plugin-icon-fallback"]')).toBeNull();
});

it('插件启用或崩溃后沿用同一图标，技能、MCP 和 Claude 插件不冒用原生图标', async () => {
  for (const state of ['enabled', 'crashed'] as const) {
    fixture.native.state = state;
    await rerender();
    expect(rowIconSrc('Local Notes')).toBe(ICON_DATA);
  }
  expect(fixture.asset.mock.calls.every(([id]) => id === fixture.native.id)).toBe(true);
  for (const name of ['review', 'Docs', 'Claude review']) {
    const row = rowOf(name);
    expect(row.querySelector('[data-slot="plugin-icon"]')).toBeNull();
    expect(row.querySelector('[data-slot="plugin-icon-fallback"]')).toBeNull();
    expect(row.querySelector('svg')).not.toBeNull();
  }
});

it('图标读取失败或类型不受支持时回退到默认图标，不渲染破图', async () => {
  fixture.native.icon = 'missing.svg';
  fixture.asset.mockResolvedValueOnce({ ok: false, error: '资源不存在' });
  await rerender();
  expect(rowIconSrc('Local Notes')).toBeNull();
  expect(rowOf('Local Notes').querySelector('[data-slot="plugin-icon-fallback"]')).not.toBeNull();

  fixture.native.icon = 'page.html';
  fixture.asset.mockResolvedValueOnce({ ok: true, mime: 'text/html', base64: 'PHNjcmlwdD4=' });
  await rerender();
  expect(rowIconSrc('Local Notes')).toBeNull();
  expect(rowOf('Local Notes').querySelector('[data-slot="plugin-icon-fallback"]')).not.toBeNull();
});

it('返回了图片 mime 但内容损坏时，图片 error 事件回退到默认图标', async () => {
  const img = rowOf('Local Notes').querySelector<HTMLImageElement>('[data-slot="plugin-icon"]')!;
  expect(img.getAttribute('src')).toBe(ICON_DATA);
  await act(async () => img.dispatchEvent(new Event('error')));
  expect(rowIconSrc('Local Notes')).toBeNull();
  expect(rowOf('Local Notes').querySelector('[data-slot="plugin-icon-fallback"]')).not.toBeNull();
});

it('清单没声明图标时不请求 asset，保持默认图标', async () => {
  fixture.native.icon = undefined;
  fixture.asset.mockClear();
  await rerender();
  expect(fixture.asset).not.toHaveBeenCalled();
  expect(rowIconSrc('Local Notes')).toBeNull();
  expect(rowOf('Local Notes').querySelector('[data-slot="plugin-icon-fallback"]')).not.toBeNull();
});

it('已安装原生插件也在宽抽屉查看，并可进入原有管理抽屉', async () => {
  await act(async () => rowOf('Local Notes').click());
  const drawer = document.querySelector('[data-extension-detail-drawer][data-open]');
  expect(drawer?.textContent).toContain('Local Notes');
  await act(async () => button('Manage installed fixture').click());
  expect(document.querySelector('[data-extension-detail-drawer][data-open]')).toBeNull();
  const title = document.querySelector(
    '[data-slot="sheet-popup"][data-open] [data-slot="sheet-title"]'
  );
  const icon = title?.querySelector<HTMLImageElement>('[data-slot="plugin-icon"]');
  expect(icon?.getAttribute('src')).toBe(ICON_DATA);
  expect(fixture.asset).toHaveBeenCalledWith(fixture.native.id, 'icon.svg');
});

it('换图标后旧请求晚到不会覆盖当前图标', async () => {
  let resolveOld!: (value: { ok: true; mime: string; base64: string }) => void;
  fixture.asset.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveOld = resolve;
      })
  );
  fixture.native.icon = 'old.svg';
  await rerender();
  fixture.native.icon = 'new.svg';
  await rerender();
  expect(rowIconSrc('Local Notes')).toBe(ICON_DATA);

  await act(async () => resolveOld({ ok: true, mime: 'image/svg+xml', base64: 'T0xE' }));
  expect(rowIconSrc('Local Notes')).toBe(ICON_DATA);
});

it('旧设置深链带类型和条目 id 时，直接在扩展页打开对应详情', async () => {
  await act(async () =>
    root.render(
      <ExtensionsPage
        key="deep-link"
        onBack={() => {}}
        request={{ serial: 1, kind: 'mcp', entryId: 'mcp' }}
      />
    )
  );
  expect(document.querySelector('[data-slot="sheet-popup"]')?.textContent).toContain(
    'Project docs'
  );
});

it('装在 Claude Code 但未登记的插件出现在扩展页，首次启用登记整包配置', async () => {
  fixture.listInstalled.mockResolvedValue([
    {
      key: 'fresh@example',
      name: 'Fresh plugin',
      description: 'Newly installed',
      marketplace: 'example',
      components: {
        skills: ['fresh'],
        commands: [],
        agents: [],
        mcpServers: [],
        hooks: [],
        unsupported: [],
      },
    },
  ]);
  // 换 key 重新挂载，模拟重新扫描后目录刷新。
  await act(async () => root.render(<ExtensionsPage key="rescan" onBack={() => {}} />));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-extension-scope="mine"]')?.click()
  );
  expect(rowOf('Fresh plugin')).toBeDefined();
  await act(async () => rowOf('Fresh plugin').click());
  const drawer = document.querySelector('[data-slot="sheet-popup"]');
  expect(drawer?.textContent).toContain(
    'Installed in Claude Code but not enabled in CodeKiln yet.'
  );
  await act(async () => button('Enable in CodeKiln').click());
  expect(fixture.addPlugins).toHaveBeenCalledWith([
    expect.objectContaining({
      key: 'fresh@example',
      name: 'Fresh plugin',
      source: 'example',
      enabled: true,
    }),
  ]);
});

it('技能本地发现开关随设置页一起并入扩展页', async () => {
  await act(async () => button('Skill discovery').click());
  expect(document.body.textContent).toContain('Load local skills');
  const toggle = document.querySelector<HTMLElement>(
    '[role="switch"][aria-label="Load local skills"]'
  );
  expect(toggle).not.toBeNull();
  await act(async () => toggle?.click());
  // Switch 的 onCheckedChange 还会带上事件与 details，这里只关心选中值。
  expect(fixture.setLoadLocalSkills.mock.calls[0]?.[0]).toBe(false);
});

it('MCP 详情可直接切换加载方式', async () => {
  const docs = [
    ...container.querySelectorAll<HTMLButtonElement>('[data-slot="extension-item"]'),
  ].find((entry) => entry.textContent?.includes('Docs'));
  await act(async () => docs?.click());
  const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (entry) => entry.textContent?.trim() === 'On demand'
  );
  expect(tab).toBeDefined();
  expect(document.body.textContent).toContain('uses tool_search');
  expect(document.body.textContent).not.toContain('through the mcp tool');
  await act(async () => tab?.click());
  expect(fixture.updateMcp).toHaveBeenCalledWith('mcp', { loadMode: 'deferred' });
});
