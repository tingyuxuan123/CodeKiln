$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$PluginId = 'com.ensocode.codekiln.ps.vetta'
$PluginName = 'CodeKiln Vetta 导出'
$PluginVersion = '0.1.3'
$HostMinVersion = '23.3.0'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$CcxPath = Join-Path $ScriptDir 'codekiln-ps-vetta.ccx'
$PluginDir = Join-Path $ScriptDir 'plugin'

Write-Host '==================================================' -ForegroundColor Cyan
Write-Host "  CodeKiln Vetta Photoshop UXP 插件一键安装 v$PluginVersion" -ForegroundColor Cyan
Write-Host '==================================================' -ForegroundColor Cyan
Write-Host ''

if (-not (Test-Path $PluginDir)) {
  Write-Host '[错误] 未找到 plugin 目录，请先完整解压整个压缩包后再运行。' -ForegroundColor Red
  exit 1
}

function Install-Sideload {
  $UxpRoot = Join-Path $env:APPDATA 'Adobe\UXP'
  $ExternalRoot = Join-Path $UxpRoot 'Plugins\External'
  $FolderName = "${PluginId}_${PluginVersion}"
  $TargetDir = Join-Path $ExternalRoot $FolderName
  $InfoDir = Join-Path $UxpRoot 'PluginsInfo\v1'
  $PsJsonPath = Join-Path $InfoDir 'PS.json'

  New-Item -ItemType Directory -Force -Path $ExternalRoot | Out-Null
  New-Item -ItemType Directory -Force -Path $InfoDir | Out-Null

  # 清理同 ID 的旧版本目录
  Get-ChildItem -Path $ExternalRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq $PluginId -or $_.Name -like "${PluginId}_*" } |
    ForEach-Object { Remove-Item -Recurse -Force $_.FullName }

  Copy-Item -Recurse -Force $PluginDir $TargetDir
  Write-Host "[1/2] 已复制插件文件到: $TargetDir" -ForegroundColor Green

  # 备份并更新 PS.json（与 OpenUXP 侧载机制一致）
  $Plugins = @()
  if (Test-Path $PsJsonPath) {
    $Stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $BackupPath = Join-Path (Join-Path $UxpRoot 'PluginsInfo') "PS.json.codekiln-backup-$Stamp"
    Copy-Item -Force $PsJsonPath $BackupPath
    Write-Host "[备份] 已备份原注册文件: $BackupPath" -ForegroundColor DarkGray
    try {
      $Raw = Get-Content -Raw -Encoding UTF8 $PsJsonPath | ConvertFrom-Json
      if ($Raw -and $Raw.plugins) {
        $Plugins = @($Raw.plugins | Where-Object { $_.pluginId -ne $PluginId })
      }
    } catch {
      Write-Host '[警告] 原 PS.json 解析失败，将重新生成（原文件已备份）' -ForegroundColor Yellow
      $Plugins = @()
    }
  }

  $Entry = [ordered]@{
    hostMinVersion = $HostMinVersion
    name           = $PluginName
    path           = "`$localPlugins\External\$FolderName"
    pluginId       = $PluginId
    status         = 'enabled'
    type           = 'uxp'
    versionString  = $PluginVersion
  }
  $Plugins += $Entry

  $Doc = [ordered]@{ plugins = @($Plugins) }
  $Json = $Doc | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText($PsJsonPath, $Json, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "[2/2] 已写入 Photoshop 注册文件: $PsJsonPath" -ForegroundColor Green
  Write-Host ''
  Write-Host '[成功] 侧载安装完成！' -ForegroundColor Green
  Write-Host '请【彻底关闭并重新启动 Photoshop】，然后在顶部菜单打开：' -ForegroundColor Yellow
  Write-Host '  增效工具 -> CodeKiln Vetta 导出' -ForegroundColor Yellow
}

# 优先尝试官方 UPIA（仅当电脑已完整安装 Adobe Creative Cloud 时可用）
$UpiaCandidates = @(
  'C:\Program Files\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe',
  'C:\Program Files (x86)\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe',
  'C:\Program Files (x86)\Common Files\Adobe\Adobe Desktop Common\UPI\AdobePluginInstallerAgent.exe'
)
$Upia = $UpiaCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($Upia -and (Test-Path $CcxPath)) {
  Write-Host '[模式] 检测到 Adobe 官方安装服务，尝试官方安装...' -ForegroundColor Cyan
  & $Upia /remove $PluginId *> $null
  & $Upia /install $CcxPath
  if ($LASTEXITCODE -eq 0) {
    Write-Host ''
    Write-Host '[成功] 官方通道安装完成！' -ForegroundColor Green
    Write-Host '请【彻底关闭并重新启动 Photoshop】，然后在顶部菜单打开：' -ForegroundColor Yellow
    Write-Host '  增效工具 -> CodeKiln Vetta 导出' -ForegroundColor Yellow
    exit 0
  }
  Write-Host "[提示] 官方安装返回代码 $LASTEXITCODE，自动切换为「侧载安装」..." -ForegroundColor Yellow
} else {
  Write-Host '[模式] 未检测到 Creative Cloud，使用「侧载安装」（无需 Creative Cloud）...' -ForegroundColor Cyan
}

Install-Sideload
exit 0
