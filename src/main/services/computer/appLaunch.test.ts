import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  backgroundFileOpenArgs,
  backgroundOpenArgs,
  parseFileOpenRequest,
  resolveFileOpenTarget,
  resolveOpenArgs,
  resolveSettingsPaneUrl,
} from './appLaunch';

describe('resolveOpenArgs', () => {
  it('系统设置走 bundle id，不把本地化名传给 open -a', () => {
    expect(resolveOpenArgs('系统设置')).toEqual(['-b', 'com.apple.systempreferences']);
    expect(resolveOpenArgs('System Settings')).toEqual(['-b', 'com.apple.systempreferences']);
    expect(resolveOpenArgs('System Preferences')).toEqual(['-b', 'com.apple.systempreferences']);
  });

  it('访达走 Finder bundle', () => {
    expect(resolveOpenArgs('访达')).toEqual(['-b', 'com.apple.finder']);
    expect(resolveOpenArgs('Finder')).toEqual(['-b', 'com.apple.finder']);
  });

  it('未知应用仍 open -a 原名', () => {
    expect(resolveOpenArgs('Safari')).toEqual(['-a', 'Safari']);
  });

  it('显示器使用系统设置面板，而不是只打开应用', () => {
    expect(resolveOpenArgs('系统设置', { pane: '显示器' })).toEqual([
      'x-apple.systempreferences:com.apple.Displays-Settings.extension',
    ]);
    expect(resolveSettingsPaneUrl('显示器')).toBe(resolveSettingsPaneUrl('displays'));
  });

  it('未知面板明确失败，不静默打开错误页面', () => {
    expect(() => resolveOpenArgs('系统设置', { pane: 'unknown-pane' })).toThrow(
      /unsupported.*pane/i
    );
  });

  it('系统设置 pane 走 appearance URL', () => {
    expect(resolveSettingsPaneUrl('外观')).toMatch(/Appearance-Settings/);
    expect(resolveSettingsPaneUrl('Appearance')).toMatch(/Appearance-Settings/);
    expect(resolveSettingsPaneUrl('锁屏')).toMatch(/Lock-Screen-Settings/);
    expect(resolveSettingsPaneUrl('Lock Screen')).toMatch(/Lock-Screen-Settings/);
    expect(resolveSettingsPaneUrl('电池')).toMatch(/Battery-Settings/);
    expect(resolveSettingsPaneUrl('nope')).toBeUndefined();
  });
});

describe('backgroundOpenArgs', () => {
  it('打开应用与设置面板时向系统请求不激活目标（open -g）', () => {
    expect(backgroundOpenArgs('Safari')).toEqual(['-g', '-a', 'Safari']);
    expect(backgroundOpenArgs('系统设置', { pane: '外观' })).toEqual([
      '-g',
      'x-apple.systempreferences:com.apple.Appearance-Settings.extension',
    ]);
  });
});

describe('后台打开本地文档', () => {
  const bundleId = 'test.document.viewer';
  let dir: string;
  let document: string;
  let app: string;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'enso-open-file-')));
    document = path.join(dir, "技术 汇总's.docx");
    app = path.join(dir, 'Document Viewer.app');
    writeFileSync(document, 'fixture');
    mkdirSync(app);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const candidate = (appPath: string, id = bundleId) => ({
    bundleId: id,
    name: 'Document Viewer',
    path: appPath,
  });

  it('保留中文、空格和引号，按唯一登记应用把文件作为单个 open 参数', () => {
    expect(parseFileOpenRequest({ path: "/tmp/技术 汇总's.docx", options: { bundleId } })).toEqual({
      path: "/tmp/技术 汇总's.docx",
      bundleId,
    });
    const request = { path: document, bundleId };
    const resolveApps = vi.fn(() => [candidate(app, 'other.viewer'), candidate(app)]);
    const target = resolveFileOpenTarget(request, resolveApps);
    expect(resolveApps).toHaveBeenCalledWith(document);
    expect(target).toMatchObject({ file: document, app: candidate(app) });
    expect(backgroundFileOpenArgs(target)).toEqual(['-g', '-a', app, '--', document]);
    // 原位改写与删除后重建都不能沿用旧的文件身份。
    writeFileSync(document, 'new fixture content');
    expect(resolveFileOpenTarget(request, resolveApps).revision).not.toBe(target.revision);
  });

  it.each(['https://example.com/x.docx', 'file:///tmp/x.docx', 'a.docx', '/tmp/a\0.docx'])(
    '拒绝非绝对本机文件路径 %s',
    (invalid) => {
      expect(() => parseFileOpenRequest({ path: invalid, options: { bundleId } })).toThrow(
        /absolute local file/
      );
    }
  );

  it('只接受明确的 bundle ID，不接受额外选项或应用路径', () => {
    for (const options of [undefined, [], { bundleId: app }, { bundleId, foreground: true }]) {
      expect(() => parseFileOpenRequest({ path: '/tmp/doc.docx', options })).toThrow(/bundle ID/);
    }
  });

  it('拒绝目录、执行位文档、脚本及缺失的文件，不查询接收方', () => {
    const script = path.join(dir, 'sample.sh');
    const folder = path.join(dir, 'directory.docx');
    writeFileSync(script, '# fixture');
    mkdirSync(folder);
    if (process.platform !== 'win32') chmodSync(document, 0o755);
    const resolveApps = vi.fn(() => [candidate(app)]);
    for (const file of [
      script,
      folder,
      path.join(dir, 'missing.docx'),
      ...(process.platform === 'win32' ? [] : [document]),
    ]) {
      expect(() => resolveFileOpenTarget({ path: file, bundleId }, resolveApps)).toThrow(
        /non-executable local/
      );
    }
    expect(resolveApps).not.toHaveBeenCalled();
  });

  it('同一个 bundle ID 的两个不同安装位置不能任选其一', () => {
    const other = path.join(dir, 'Other.app');
    mkdirSync(other);
    expect(() =>
      resolveFileOpenTarget({ path: document, bundleId }, () => [candidate(app), candidate(other)])
    ).toThrow(/multiple|ambiguous/i);
    expect(() => resolveFileOpenTarget({ path: document, bundleId }, () => [])).toThrow(
      /registered|not found/i
    );
  });
});
