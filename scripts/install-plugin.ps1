<#
.SYNOPSIS
  Builds and installs the AutoCAD MCP .NET plugin as an AutoCAD autoload bundle.

.DESCRIPTION
  - Builds autocad-plugin/AutoCAD.MCP.Plugin.csproj in Release by default.
  - Copies the plugin DLL and runtime dependencies into an AutoCAD ApplicationPlugins bundle.
  - Writes PackageContents.xml so AutoCAD can load the plugin automatically on startup.
  - Ensures MCP_AUTOCAD_TOKEN exists as a User environment variable.

.EXAMPLE
  pwsh -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1

.EXAMPLE
  pwsh -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -SkipBuild

.EXAMPLE
  pwsh -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1 -Token "my-token" -ForceToken
#>

[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [ValidateSet('Debug', 'Release')]
  [string]$Configuration = 'Release',

  [string]$BundleRoot = (Join-Path $env:APPDATA 'Autodesk\ApplicationPlugins\AutoCAD.MCP.Plugin.bundle'),

  [string]$Token = 'default-secret-token',

  [switch]$ForceToken,

  [switch]$SkipBuild,

  [switch]$NoAutoload,

  [switch]$Uninstall
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Step([string]$Message) {
  Write-Host "[install-plugin] $Message" -ForegroundColor Cyan
}

function Write-Ok([string]$Message) {
  Write-Host "[ok] $Message" -ForegroundColor Green
}

function Write-Warn([string]$Message) {
  Write-Host "[warn] $Message" -ForegroundColor Yellow
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ProjectPath = Join-Path $RepoRoot 'autocad-plugin\AutoCAD.MCP.Plugin.csproj'
$DefaultBuildDir = Join-Path $RepoRoot "autocad-plugin\bin\$Configuration\net8.0-windows"
$StagingBuildDir = Join-Path ([System.IO.Path]::GetTempPath()) "AutoCAD-MCP-Plugin-build\$Configuration"
$BuildDir = if ($SkipBuild) { $DefaultBuildDir } else { $StagingBuildDir }
$BundleContentsDir = Join-Path $BundleRoot 'Contents\Windows'
$PackageContentsPath = Join-Path $BundleRoot 'PackageContents.xml'

if ($Uninstall) {
  if (Test-Path $BundleRoot) {
    if ($PSCmdlet.ShouldProcess($BundleRoot, 'Remove AutoCAD MCP autoload bundle')) {
      Remove-Item -LiteralPath $BundleRoot -Recurse -Force
      Write-Ok "Removed bundle: $BundleRoot"
    }
  } else {
    Write-Ok "Bundle is not installed: $BundleRoot"
  }
  return
}

if (-not (Test-Path $ProjectPath)) {
  throw "Project file not found: $ProjectPath"
}

if (-not $SkipBuild) {
  $dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
  if (-not $dotnet) {
    throw 'dotnet SDK was not found in PATH. Install .NET SDK 8.0 or rerun with -SkipBuild if the DLL is already built.'
  }

  Write-Step "Building plugin ($Configuration) into staging folder..."
  if (Test-Path $StagingBuildDir) {
    Remove-Item -LiteralPath $StagingBuildDir -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path $StagingBuildDir | Out-Null

  # Build to a staging folder instead of autocad-plugin/bin/... so the installer still works
  # when AutoCAD has the previous DLL loaded and locked.
  & dotnet build $ProjectPath -c $Configuration -o $StagingBuildDir
  if ($LASTEXITCODE -ne 0) {
    throw "dotnet build failed with exit code $LASTEXITCODE"
  }
}

$PluginDll = Join-Path $BuildDir 'AutoCAD.MCP.Plugin.dll'
if (-not (Test-Path $PluginDll)) {
  throw "Plugin DLL not found: $PluginDll. Build first or check -Configuration."
}

if (-not $NoAutoload) {
  Write-Step "Installing AutoCAD ApplicationPlugins bundle..."
  New-Item -ItemType Directory -Force -Path $BundleContentsDir | Out-Null

  $copyPatterns = @('AutoCAD.MCP.Plugin.dll', 'AutoCAD.MCP.Plugin.deps.json', 'AutoCAD.MCP.Plugin.pdb', 'Newtonsoft.Json.dll')
  foreach ($pattern in $copyPatterns) {
    $source = Join-Path $BuildDir $pattern
    if (Test-Path $source) {
      Copy-Item -LiteralPath $source -Destination $BundleContentsDir -Force
    } else {
      Write-Warn "Optional file not found, skipped: $source"
    }
  }

  $packageContents = @'
<?xml version="1.0" encoding="utf-8"?>
<ApplicationPackage
  SchemaVersion="1.0"
  AutodeskProduct="AutoCAD"
  ProductType="Application"
  Name="AutoCAD MCP Plugin"
  AppVersion="1.0.0"
  Description="Local HTTP bridge used by the AutoCAD MCP server."
  Author="OpenClaw / MCP CAD"
  ProductCode="{8C0F34F2-7A56-4C30-A861-33DA90D5489C}"
  UpgradeCode="{E0F7E875-4506-43F1-9F8C-6E2FB86EC5D6}">
  <CompanyDetails Name="OpenClaw" />
  <Components Description="AutoCAD MCP Plugin">
    <RuntimeRequirements OS="Win64" Platform="AutoCAD" />
    <ComponentEntry
      AppName="AutoCAD.MCP.Plugin"
      Version="1.0.0"
      ModuleName="./Contents/Windows/AutoCAD.MCP.Plugin.dll"
      AppDescription="AutoCAD MCP Plugin"
      LoadOnAutoCADStartup="True"
      LoadOnCommandInvocation="True">
      <Commands GroupName="MCP">
        <Command Global="MCP_STATUS" Local="MCP_STATUS" />
      </Commands>
    </ComponentEntry>
  </Components>
</ApplicationPackage>
'@

  Set-Content -LiteralPath $PackageContentsPath -Value $packageContents -Encoding UTF8
  Write-Ok "Installed bundle: $BundleRoot"
}

$currentUserToken = [Environment]::GetEnvironmentVariable('MCP_AUTOCAD_TOKEN', 'User')
if ([string]::IsNullOrWhiteSpace($currentUserToken)) {
  [Environment]::SetEnvironmentVariable('MCP_AUTOCAD_TOKEN', $Token, 'User')
  $env:MCP_AUTOCAD_TOKEN = $Token
  Write-Ok 'Set User environment variable MCP_AUTOCAD_TOKEN.'
} elseif ($ForceToken) {
  [Environment]::SetEnvironmentVariable('MCP_AUTOCAD_TOKEN', $Token, 'User')
  $env:MCP_AUTOCAD_TOKEN = $Token
  Write-Ok 'Updated User environment variable MCP_AUTOCAD_TOKEN because -ForceToken was used.'
} else {
  Write-Ok 'User environment variable MCP_AUTOCAD_TOKEN already exists; left unchanged.'
}

Write-Host ''
Write-Host 'Next steps:' -ForegroundColor White
Write-Host '  1. Restart AutoCAD 2026 if it is currently open.'
Write-Host '  2. Open AutoCAD and run MCP_STATUS.'
Write-Host '  3. Expected message: [MCP] Plugin is loaded and running.'
Write-Host ''
Write-Host 'Manual fallback if autoload is disabled:' -ForegroundColor White
Write-Host "  NETLOAD -> $(Join-Path $BundleContentsDir 'AutoCAD.MCP.Plugin.dll')"
Write-Host "  Source build DLL -> $PluginDll"
Write-Host ''
Write-Host 'If MCP clients were already running before setting/changing the token, restart them too.'
