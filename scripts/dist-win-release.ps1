# 生成 Windows release 安装包（默认 NSIS .exe）。PowerShell 版，便于在原生 Windows 上使用。
#
# 用法:
#   .\scripts\dist-win-release.ps1
#   .\scripts\dist-win-release.ps1 nsis portable
#   $env:SKIP_BUILD=1; .\scripts\dist-win-release.ps1
#   $env:USE_MIRROR=1; .\scripts\dist-win-release.ps1

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $Root

$Targets = @($args | Where-Object { $_ -ne $null -and $_ -ne "" })
if ($Targets.Count -eq 0) {
  $Targets = @("nsis")
}

$Allowed = @("nsis", "portable", "zip", "msi", "dir", "appx")
foreach ($t in $Targets) {
  if ($Allowed -notcontains $t) {
    Write-Error "未知参数: $t（支持: $($Allowed -join ' ')）"
  }
}

if ($env:USE_MIRROR -eq "1") {
  if (-not $env:ELECTRON_MIRROR) {
    $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
  }
  if (-not $env:ELECTRON_BUILDER_BINARIES_MIRROR) {
    $env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
  }
  Write-Host "使用镜像:"
  Write-Host "  ELECTRON_MIRROR=$($env:ELECTRON_MIRROR)"
  Write-Host "  ELECTRON_BUILDER_BINARIES_MIRROR=$($env:ELECTRON_BUILDER_BINARIES_MIRROR)"
}

if ($env:SKIP_BUILD -ne "1") {
  Write-Host "==> npm run build"
  npm run build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Host "==> SKIP_BUILD=1，跳过编译"
  if (-not (Test-Path "dist-electron\main\index.js") -or -not (Test-Path "dist-renderer\index.html")) {
    Write-Error "缺少 dist-electron 或 dist-renderer，请先 npm run build"
  }
}

Write-Host "==> electron-builder --win $($Targets -join ' ')"
$ebArgs = @("--win") + $Targets
& npx electron-builder @ebArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host ""
Write-Host "==> 产物（release/）"
Get-ChildItem release -File | Sort-Object LastWriteTime -Descending | Select-Object -First 20 | Format-Table Name, Length, LastWriteTime
Write-Host "安装示例: 运行 release\visual-agent-shell-*-setup-*.exe（NSIS）。"
