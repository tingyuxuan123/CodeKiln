import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDesignLocale } from '../host/locale';
import { GalleryView } from '../vetta/src/gallery/GalleryView';

const fake = vi.hoisted(() => ({
  projects: vi.fn(),
  addProject: vi.fn(),
  load: vi.fn(),
  open: vi.fn(),
  notify: vi.fn(),
  header: vi.fn(),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: { getState: () => ({ projects: [], addProject: fake.addProject }) },
}));
vi.mock('../vetta/src/plugin-context', () => ({
  getPluginCtx: () => ({ ui: { setWorkspaceViewHeader: fake.header } }),
  notify: fake.notify,
}));
vi.mock('../vetta/src/design-systems/index', () => ({
  refreshDesignCatalog: vi.fn(),
  useCatalogState: () => ({ systems: [] }),
}));
vi.mock('../vetta/src/gallery/DesignSystemGrid', () => ({ DesignSystemGrid: () => null }));
vi.mock('../vetta/src/gallery/gallery-store', () => ({
  getCachedSnapshot: () => null,
  loadGallery: fake.load,
  isGalleryAbortError: () => false,
}));
vi.mock('../vetta/src/gallery/open-project', () => ({
  openProjectFromGallery: fake.open,
  startDesignProject: vi.fn(),
}));
vi.mock('../vetta/src/gallery/start-from-system', () => ({ startDesignFromSystem: vi.fn() }));
vi.mock('../vetta/src/gallery/use-gallery-columns', () => ({
  useGalleryColumns: () => ({ ref: null, columns: 1 }),
}));

const host = document.createElement('div');
let root: Root;
const url = 'https://git.example.org/team/shop.git';
const project = { projectId: 'shop', path: '/Designs/shop' };
const imported = { ok: true, project, reused: false };
const click = async (text: string) => {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === text);
  expect(button, text).toBeDefined();
  await act(async () => button?.click());
};
const field = () => document.querySelector<HTMLInputElement>('form input')!;
const submit = () => document.querySelector<HTMLButtonElement>('button[type=submit]')!;
const type = async (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field(), value);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
const paste = async (text: string) =>
  act(async () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    field().dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
    );
  });
const alert = () => document.querySelector('[role=alert]')?.textContent;
const card = (name: string) => {
  const cover = { name, vetdPath: `/Designs/${name}/designs/demo.vetd`, modifiedAt: 1 };
  return {
    name,
    cwd: `/Designs/${name}`,
    projectId: name,
    modifiedAt: 1,
    cover,
    designs: [cover],
    running: false,
    coverDataUrl: null,
    accent: null,
  };
};
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { design: { projects: fake.projects } });
  fake.load.mockResolvedValue({ cards: [], workspacePath: '/Designs' });
  fake.addProject.mockResolvedValue({ id: 'shop', path: project.path });
  fake.projects.mockResolvedValue(imported);
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<GalleryView />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  useDesignLocale.setState({ locale: 'zh' });
});

it('首页空态也可导入，粘贴只填一个仓库地址，确认后核对登记并刷新，不打开画布', async () => {
  fake.load.mockResolvedValue({ cards: [card('shop')], workspacePath: '/Designs' });
  await click('从 Git 导入');
  const popup = document.querySelector('[data-slot=dialog-popup]')!;
  expect(popup.textContent).toContain('可信');
  expect(popup.textContent).toContain('系统');
  expect(popup.textContent).toContain('designs/');
  expect(popup.textContent).toContain('.vetd');
  expect(popup.textContent).toContain('密码');
  expect(popup.querySelectorAll('input')).toHaveLength(1);
  expect(submit().disabled).toBe(true);
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(` ${url}\n`);
  await click('粘贴');
  expect(field().value).toBe(url);
  expect(fake.projects).not.toHaveBeenCalled();
  await act(async () => {
    submit().click();
    await vi.dynamicImportSettled();
  });
  expect(fake.projects).toHaveBeenCalledExactlyOnceWith({ op: 'importGit', url });
  expect(fake.addProject).toHaveBeenCalledExactlyOnceWith(project.path);
  expect(fake.load).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('shop');
  expect(fake.open).not.toHaveBeenCalled();
  expect(field()).toBeNull();
});

it('拒绝含凭据及多行地址，不能把敏感内容发往 Main 或错误提示', async () => {
  await click('从 Git 导入');
  await paste('https://u:secret@git.example.org/team/ui.git');
  expect(field().value).toBe('');
  expect(alert()).not.toContain('secret');
  await paste(`${url}\n${url}`);
  expect(submit().disabled).toBe(true);
  await type('https://token@git.example.org/team/ui.git');
  await act(async () =>
    document
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  );
  expect(fake.projects).not.toHaveBeenCalled();
  expect(fake.addProject).not.toHaveBeenCalled();
});

it('SSH 地址只发一次，取消请求必须等实际取消结果再关闭', async () => {
  const pending = Promise.withResolvers<unknown>();
  fake.projects.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ok: true });
  await click('从 Git 导入');
  const ssh = 'git@forge:team/shop.git';
  await paste(ssh);
  await act(async () => {
    submit().click();
    submit().click();
  });
  expect(fake.projects).toHaveBeenCalledExactlyOnceWith({ op: 'importGit', url: ssh });
  expect(field().disabled).toBe(true);
  await click('取消');
  expect(fake.projects).toHaveBeenLastCalledWith({ op: 'cancelGitImport' });
  expect(field()).not.toBeNull();
  await act(async () => pending.resolve({ ok: false, code: 'ABORTED', error: 'cancelled' }));
  expect(field()).toBeNull();
  expect(fake.addProject).not.toHaveBeenCalled();
  expect(fake.load).toHaveBeenCalledTimes(1);
});

it('取消时已经导入成功，仍登记并显示复用的项目', async () => {
  const pending = Promise.withResolvers<unknown>();
  fake.projects.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ok: true });
  await click('从 Git 导入');
  await type(url);
  await act(async () => submit().click());
  await click('取消');
  await act(async () => {
    pending.resolve({ ...imported, reused: true });
    await vi.dynamicImportSettled();
  });
  expect(fake.addProject).toHaveBeenCalledOnce();
  expect(fake.load).toHaveBeenCalledTimes(2);
  expect(fake.notify).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('已有') })
  );
});

it('失败时可重试，不显示后端私有信息，登记 ID 不符不能假报成功', async () => {
  fake.projects.mockResolvedValueOnce({
    ok: false,
    code: 'FAILED',
    error: 'https://secret@example.org',
  });
  await click('从 Git 导入');
  await type(url);
  await act(async () => submit().click());
  expect(alert()).toContain('导入失败');
  expect(alert()).not.toContain('secret');
  expect(fake.addProject).not.toHaveBeenCalled();
  expect(field().value).toBe(url);
  fake.addProject.mockResolvedValueOnce({ id: 'wrong' });
  await act(async () => {
    submit().click();
    await vi.dynamicImportSettled();
  });
  expect(alert()).toContain('登记');
  expect(fake.load).toHaveBeenCalledTimes(1);
  expect(fake.notify).not.toHaveBeenCalled();
});

it('离开画廊会取消仍在进行的导入，迟到结果不会抢回导航或刷新', async () => {
  const pending = Promise.withResolvers<unknown>();
  fake.projects.mockReturnValueOnce(pending.promise);
  await click('从 Git 导入');
  await type(url);
  await act(async () => submit().click());
  await act(async () => root.unmount());
  root = createRoot(host);
  expect(fake.projects).toHaveBeenLastCalledWith({ op: 'cancelGitImport' });
  await act(async () => pending.resolve(imported));
  expect(fake.load).toHaveBeenCalledTimes(1);
  expect(fake.open).not.toHaveBeenCalled();
  expect(fake.notify).not.toHaveBeenCalled();
});

it('全部项目页同样有入口，英文界面显示可操作的认证错误', async () => {
  fake.load.mockResolvedValue({ cards: ['A', 'B', 'C', 'D'].map(card), workspacePath: '/Designs' });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="刷新"]')?.click());
  await click('查看全部');
  const actions = document.createElement('div');
  document.body.append(actions);
  const header = createRoot(actions);
  try {
    await act(async () => {
      useDesignLocale.setState({ locale: 'en' });
    });
    const right = fake.header.mock.calls.at(-1)?.[1].right as ReactNode;
    await act(async () => header.render(right));
    await click('Import from Git');
    await type(url);
    fake.projects.mockResolvedValueOnce({ ok: false, error: 'auth_failed', code: 'FAILED' });
    await act(async () => submit().click());
    expect(alert()).toContain('access');
    expect(fake.addProject).not.toHaveBeenCalled();
  } finally {
    await act(async () => header.unmount());
    actions.remove();
  }
});
