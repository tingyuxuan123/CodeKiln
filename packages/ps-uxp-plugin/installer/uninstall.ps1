$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$PluginId = 'com.ensocode.codekiln.ps.vetta'

Write-Host '正在卸载 CodeKiln Vetta Photoshop 插件...' -ForegroundColor Cyan

$UpiaCandidates = @(
  'C:\Program Files\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe',
  'C:\Program Files (x86)\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe',
  'C:\Program Files (x86)\Common Files\Adobe\Adobe Desktop Common\UPI\AdobePluginInstallerAgent.exe'
)

$Upia = $UpiaCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($Upia) {
  & $Upia /remove $PluginId *> $null
}

$UxpRoot = Join-Path $env:APPDATA 'Adobe\UXP'
$ExternalRoot = Join-Path $UxpRoot 'Plugins\External'
if (Test-Path $ExternalRoot) {
  Get-ChildItem -Path $ExternalRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq $PluginId -or $_.Name -like "${PluginId}_*" } |
    ForEach-Object { Remove-Item -Recurse -Force $_.FullName }
}

$PsJsonPath = Join-Path $UxpRoot 'PluginsInfo\v1\PS.json'
if (Test-Path $PsJsonPath) {
  try {
    $Raw = Get-Content -Raw -Encoding UTF8 $PsJsonPath | ConvertFrom-Json
    if ($Raw -and $Raw.plugins) {
      $Remaining = @($Raw.plugins | Where-Object { $_.pluginId -ne $PluginId })
      $Doc = [ordered]@{ plugins = @($Remaining) }
      $Json = $Doc | ConvertTo-Json -Depth 6
      [System.IO.File]::WriteAllText($PsJsonPath, $Json, (New-Object System.Text.UTF8Encoding($false)))
    }
  } catch {
    # 忽略损坏的 PS.json
  }
}

Write-Host '[完成] 已卸载插件，重启 Photoshop 后生效。' -ForegroundColor Green
