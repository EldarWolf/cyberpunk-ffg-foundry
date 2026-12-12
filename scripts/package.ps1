param(
  [Parameter(Mandatory)]
  [ValidatePattern('^\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?$')]
  [string] $Version
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$modulesRoot = Join-Path $repoRoot 'modules'
$outputDir = Join-Path $repoRoot 'dist'
$releaseUrl = "https://github.com/EldarWolf/cyberpunk-ffg-foundry/releases/download/v$Version"
$moduleIds = 'cyberpunk-ffg-core', 'cyberpunk-ffg-armory', 'cyberpunk-ffg-ui'
$manifests = @{}

foreach ($id in $moduleIds) {
  $manifestPath = Join-Path $modulesRoot "$id/module.json"
  $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
  if ($manifest.id -ne $id -or ($id -ne 'cyberpunk-ffg-ui' -and $manifest.version -ne $Version)) {
    throw "Manifest id or version does not match the release for $id."
  }
  if ($manifest.download -ne "$releaseUrl/$id.zip" -or $manifest.manifest -ne "$releaseUrl/$id.json") {
    throw "Pin both manifest and download to this tag for $id."
  }
  $manifests[$id] = $manifest
}

$coreRequirements = @($manifests['cyberpunk-ffg-armory'].relationships.requires |
  Where-Object { $_.id -eq 'cyberpunk-ffg-core' -and $_.type -eq 'module' })
if ($coreRequirements.Count -ne 1 -or
    $coreRequirements[0].manifest -ne $manifests['cyberpunk-ffg-core'].manifest -or
    $coreRequirements[0].compatibility.minimum -ne $Version) {
  throw "Armory must reference the Core build packaged in this release."
}

New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
foreach ($id in $moduleIds) {
  $moduleDir = Join-Path $modulesRoot $id
  $archivePath = Join-Path $outputDir "$id.zip"
  $stream = [IO.File]::Open($archivePath, [IO.FileMode]::Create)
  try {
    $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
    try {
      foreach ($file in Get-ChildItem -LiteralPath $moduleDir -Recurse -File | Sort-Object FullName) {
        $path = [IO.Path]::GetRelativePath($moduleDir, $file.FullName).Replace('\', '/')
        if ($path -notmatch '^(module\.json|scripts/[\w-]+\.mjs|lang/[\w-]+\.json|styles/[\w-]+\.css|templates/[\w-]+\.hbs|assets/[\w/-]+\.(png|svg))$') {
          throw "Unexpected file in $id package at $path."
        }
        $entry = $archive.CreateEntry($path)
        $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
        $target = $entry.Open()
        try {
          $source = $file.OpenRead()
          try { $source.CopyTo($target) } finally { $source.Dispose() }
        } finally { $target.Dispose() }
      }
    } finally { $archive.Dispose() }
  } finally { $stream.Dispose() }
  Copy-Item -LiteralPath (Join-Path $moduleDir 'module.json') -Destination (Join-Path $outputDir "$id.json")
}
