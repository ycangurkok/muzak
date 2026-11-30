param(
  [string]$BundleDir = "release-staging\muzak",
  [string]$OutDir = "release-artifacts",
  [string]$Version = "0.1.0"
)

$ErrorActionPreference = "Stop"

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$ResolvedBundle = (Resolve-Path $BundleDir).Path
$ResolvedOut = (Resolve-Path $OutDir).Path

Write-Host "=== Creating Windows portable .zip ==="
$ZipPath = Join-Path $ResolvedOut "muzak-win-x64.zip"
if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
Compress-Archive -Path $ResolvedBundle -DestinationPath $ZipPath -CompressionLevel Optimal
Write-Host "Created $ZipPath"

Write-Host "=== Creating Windows Inno Setup installer .exe ==="
$Iscc = Get-Command iscc -ErrorAction SilentlyContinue
if (-not $Iscc) {
  $Candidates = @(
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles}\Inno Setup 6\ISCC.exe",
    "C:\ProgramData\chocolatey\bin\ISCC.exe"
  )
  foreach ($c in $Candidates) {
    if (Test-Path $c) {
      $Iscc = $c
      break
    }
  }
} else {
  $Iscc = $Iscc.Source
}

if (-not $Iscc) {
  throw "Inno Setup (ISCC.exe) not found. Install Inno Setup 6 before packaging."
}

$IssPath = Join-Path $PSScriptRoot "muzak.iss"
& $Iscc `
  "/DMyAppVersion=$Version" `
  "/DSourceDir=$ResolvedBundle" `
  "/DOutputDir=$ResolvedOut" `
  $IssPath

if ($LASTEXITCODE -ne 0) {
  throw "ISCC failed with exit code $LASTEXITCODE"
}

Write-Host "Windows packaging complete in $ResolvedOut"
