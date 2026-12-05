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
$manifests = @{}

foreach ($id in $moduleIds) {
  $manifestPath = Join-Path $modulesRoot "$id/module.json"
  $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
  if ($manifest.id -ne $id -or $manifest.version -ne $Version) {
    throw "Manifest id or version does not match the release for $id."
  }
  if ($manifest.download -ne "$releaseUrl/$id.zip") {
    throw "Update the download URL in $id/module.json before packaging."
  }
  $manifests[$id] = $manifest
}

$coreRequirements = @($manifests['cyberpunk-ffg-armory'].relationships.requires |
  Where-Object { $_.id -eq 'cyberpunk-ffg-core' -and $_.type -eq 'module' })
# Core 0.8.0 is the first package with the registry, domains and migration API used by Armory.
$coreApiVersion = [version]'0.8.0'
$minimumCore = $null
if ($coreRequirements.Count -ne 1 -or
    -not [version]::TryParse($coreRequirements[0].compatibility.minimum, [ref]$minimumCore) -or
    $minimumCore -lt $coreApiVersion -or $minimumCore -gt [version]$Version) {
  throw "Armory must require a Core version between $coreApiVersion and $Version."
}

New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
foreach ($id in $moduleIds) {
  $moduleDir = Join-Path $modulesRoot $id
  $entries = Get-ChildItem -LiteralPath $moduleDir | Select-Object -ExpandProperty FullName
  $archivePath = Join-Path $outputDir "$id.zip"
  Compress-Archive -LiteralPath $entries -DestinationPath $archivePath -Force
  Copy-Item -LiteralPath (Join-Path $moduleDir 'module.json') -Destination (Join-Path $outputDir "$id.json")
}
