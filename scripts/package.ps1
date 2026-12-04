param(
  [Parameter(Mandatory)]
  [ValidatePattern('^\d+\.\d+\.\d+$')]
  [string] $Version
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$modulesRoot = Join-Path $repoRoot 'modules'
$outputDir = Join-Path $repoRoot 'dist'
$releaseUrl = "https://github.com/EldarWolf/cyberpunk-ffg-foundry/releases/download/v$Version"
$moduleIds = 'cyberpunk-ffg-core', 'cyberpunk-ffg-armory'

foreach ($id in $moduleIds) {
  $manifestPath = Join-Path $modulesRoot "$id/module.json"
  $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
  if ($manifest.id -ne $id -or $manifest.version -ne $Version) {
    throw "Manifest id or version does not match the release for $id."
  }
  if ($manifest.download -ne "$releaseUrl/$id.zip") {
    throw "Update the download URL in $id/module.json before packaging."
  }
}

New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
foreach ($id in $moduleIds) {
  $moduleDir = Join-Path $modulesRoot $id
  $entries = Get-ChildItem -LiteralPath $moduleDir | Select-Object -ExpandProperty FullName
  $archivePath = Join-Path $outputDir "$id.zip"
  Compress-Archive -LiteralPath $entries -DestinationPath $archivePath -Force
  Copy-Item -LiteralPath (Join-Path $moduleDir 'module.json') -Destination (Join-Path $outputDir "$id.json")
}
