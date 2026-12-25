import { describe, expect, it } from 'vitest';
import { splitPowerShellCommand } from './powershell';

describe('PowerShell 顶层命令分段', () => {
  it('保留引号内的分号、参数内的井号、行尾注释和短路分隔符', () => {
    const command =
      "Set-Location 'C:\\repo;one'; dotnet build --property=a#b # keep ; ignored\r\ngit diff && Get-ChildItem || pnpm test";
    expect(splitPowerShellCommand(command)).toEqual([
      { kind: 'statement', text: "Set-Location 'C:\\repo;one'" },
      { kind: 'separator', text: ';' },
      { kind: 'statement', text: ' dotnet build --property=a#b ' },
      { kind: 'comment', text: '# keep ; ignored\r' },
      { kind: 'separator', text: '\n' },
      { kind: 'statement', text: 'git diff ' },
      { kind: 'separator', text: '&&' },
      { kind: 'statement', text: ' Get-ChildItem ' },
      { kind: 'separator', text: '||' },
      { kind: 'statement', text: ' pnpm test' },
    ]);
  });

  it.each([
    'Write-Output "a; b && c"',
    "$value = @'\ngit status; git diff\n'@",
    'Write-Output one`\ntwo',
    'Write-Output one`\r\ngit status',
    '$x = ( # start\n git status # end\n)',
    'git status | Out-String',
    'git diff > diff.txt',
  ])('不切分引号、续行或嵌套结构内部：%s', (statement) => {
    expect(splitPowerShellCommand(`${statement}; git log -1`)).toEqual([
      { kind: 'statement', text: statement },
      { kind: 'separator', text: ';' },
      { kind: 'statement', text: ' git log -1' },
    ]);
  });

  it.each([
    'Get-Content input.txt |\n git status',
    'Get-Content input.txt\n | git status',
    'git status |\n# note\ngit diff',
    'git status |\n\ngit diff',
    'git status\n# note\n| git diff',
    'git status\n\n| git diff',
    'Write-Output one,\n git status',
    '$value =\n git status',
    'git --% status; git diff',
    '#requires -Version 7.0\ngit status',
    'using namespace System.Text\ngit status',
    'param($Path)\ngit status',
    'Write-Output "$(Get-Item ";")"\ngit status',
    "$value = @'\ntext\n  '@\ngit status",
    '<# outer <# inner #> ; git status #>\ngit log -1',
    'Write-Output “a; git status”\ngit diff',
    'Write-Output ‘a; git status’\ngit diff',
    'if ($?) { Write-Output ok }; git status',
    '$Error.Clear(); git status',
    "function git { 'stub' }; git status",
    'filter git { $_ }; git status',
    'Set-Alias git Get-Item; git status',
    'New-Alias git Get-Item; git status',
    "$function:git = { 'stub' }; git status",
    "$alias:git = 'Get-Item'; git status",
    '<#comment#> using namespace System; git status',
    '<#comment#> param($x)\ngit status',
    '[CmdletBinding()] param(); git status',
  ])('语义不确定时整条放弃分段：%s', (command) => {
    expect(splitPowerShellCommand(command)).toBeUndefined();
  });
});
