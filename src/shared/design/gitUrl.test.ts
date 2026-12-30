import { describe, expect, it } from 'vitest';
import { parseDesignGitUrl } from './gitUrl';

describe('画廊导入设计仓库地址', () => {
  it.each([
    ['https://github.com/team/Design-kit.git', 'Design-kit'],
    ['https://code.local:8443/部门/设计组/商城_2026', '商城_2026'],
    ['https://git-server/demo.git/', 'demo'],
    ['ssh://git@forge:2222/subgroup/demo.mobile.git', 'demo.mobile'],
    ['ssh://git@192.168.1.4:22/team/ui', 'ui'],
    ['https://[2001:db8::1]:443/dashboard', 'dashboard'],
    ['git@GitLab.internal:team/mobile.app.git', 'mobile.app'],
    ['git@forge:group/subgroup/a_git', 'a_git'],
  ])('保留 Git 原始地址 %s，只去掉剪贴板两端空白，并从仓库名派生目录', (url, name) => {
    expect(parseDesignGitUrl(` \t${url}\r\n`)).toEqual({ url, name });
  });

  it('拒绝非文本、空值、本地目录和其他传输方式', () => {
    for (const value of [
      null,
      undefined,
      {},
      [],
      123,
      '',
      '  ',
      '/tmp/repo.git',
      'C:\\repo.git',
      'C:/repo.git',
      './repo',
      '//forge/team/repo.git',
      'file:///tmp/demo.git',
      'git://forge/team/demo',
      'http://forge/team/demo',
      'ext::ssh forge %S demo',
      'forge:team/repo.git',
      '--upload-pack=x',
    ])
      expect(parseDesignGitUrl(value)).toBeNull();
  });

  it('拒绝内嵌凭据、查询参数、片段、SSH 选项和不明确的用户标识', () => {
    for (const url of [
      'https://token@forge/team/demo',
      'https://me:pwd@forge/team/demo',
      'https://@forge/team/demo',
      'ssh://git:pwd@forge/team/demo',
      'ssh://root@forge/team/demo',
      'git:token@forge:team/repo.git',
      'git@-oProxyCommand=whoami:team/demo',
      'git@-oHost:team/demo',
      'ssh://git@-V/demo',
      'git@forge:-upload-pack',
      'git@forge:~/demo',
      'git@forge:--help/repo',
      'https://forge/team/demo?key=secret',
      'https://forge/team/demo?',
      'git@forge:team/repo#branch',
      'https://forge/team/demo#',
      'ssh://git@forge/a/repo;run',
      'git@forge:team/repo\n--opt',
    ])
      expect(parseDesignGitUrl(url)).toBeNull();
  });

  it('拒绝需要自动修正地址、解释转义或消除路径段才能访问的输入', () => {
    for (const url of [
      'https:/forge/demo',
      'https:///forge/demo',
      'https://forge',
      'https://forge/',
      'https://forge//demo',
      'https://forge/demo//',
      'https://forge/team/./demo',
      'git@forge:../demo',
      'git@forge:/demo',
      'https://forge/group/%2e%2e/demo',
      'ssh://git@forge/group%2frepo.git',
      'git@forge:repo%00.git',
      'https://forge\\group/repo',
      'https://for\nge/team/demo',
      'https://forge/a b/repo',
      'https://forge/te\tam/demo',
      'https://forge/team/demo\0',
      'https://forge/group/\ud800',
      'https://forge/te\u200bam/demo',
      'git@forge:team/re\u202epo.git',
    ])
      expect(parseDesignGitUrl(url)).toBeNull();
  });

  it('拒绝歧义主机、残缺地址和无效端口', () => {
    for (const host of [
      '',
      'forge:',
      'forge:0',
      'forge:65536',
      'forge:0080',
      'forge:xyz',
      'forge.:443',
      '.forge',
      'a..b',
      '-forge',
      'localhost-',
      '[::1',
      '[foo]',
      '127.1',
      '010.0.0.1',
      '0x7f000001',
      '256.1.2.3',
      'for%67e',
      `${'a'.repeat(64)}.internal`,
    ])
      expect(parseDesignGitUrl(`https://${host}/team/repo`)).toBeNull();
  });

  it('移除 .git 后仍应是跨平台安全的项目目录名', () => {
    for (const file of [
      '.git',
      '.private.git',
      'a..b.git',
      'NUL.git',
      'aux.md.git',
      'COM1.git',
      'lpt9.ext',
      'trailing.',
      'col:on.git',
      'a'.repeat(121),
      '画'.repeat(86),
      'x'.repeat(4096),
    ])
      expect(parseDesignGitUrl(`https://forge/team/${file}`)).toBeNull();
  });
});
