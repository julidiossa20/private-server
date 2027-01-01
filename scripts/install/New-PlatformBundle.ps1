[CmdletBinding()]
param([Parameter(Mandatory)][string] $OutputDirectory)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$output = [IO.Directory]::CreateDirectory($OutputDirectory).FullName
$stage = Join-Path $output ('staging-' + [guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($stage) | Out-Null
Push-Location $root
try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Falló la compilación.' }
    Copy-Item -LiteralPath 'package.json','package-lock.json' -Destination $stage
    Push-Location $stage
    try {
        & npm.cmd ci --omit=dev --ignore-scripts --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Falló la instalación de producción.' }
    } finally { Pop-Location }
    Copy-Item -LiteralPath 'apps/admin-api/dist' -Destination (Join-Path $stage 'api') -Recurse
    Copy-Item -LiteralPath 'apps/admin-web/dist' -Destination (Join-Path $stage 'web') -Recurse
    Copy-Item -LiteralPath 'infrastructure' -Destination (Join-Path $stage 'infrastructure') -Recurse
    [IO.Directory]::CreateDirectory((Join-Path $stage 'guide')) | Out-Null
    Copy-Item -LiteralPath 'PRIVATE-SERVER.md' -Destination (Join-Path $stage 'guide')
    Copy-Item -LiteralPath 'templates' -Destination (Join-Path $stage 'guide/templates') -Recurse
    # The updater and future updates read the installed identity from release.json.
    [IO.Directory]::CreateDirectory((Join-Path $stage 'scripts')) | Out-Null
    Copy-Item -LiteralPath 'scripts/install/install.sh' -Destination (Join-Path $stage 'scripts/install.sh')
    $commit = (& git.exe rev-parse HEAD).Trim()
    $branch = (& git.exe rev-parse --abbrev-ref HEAD).Trim()
    $release = [ordered]@{
        repository = 'julidiossa20/private-server'
        branch = $branch
        commit = $commit
        version = (Get-Content -Raw 'package.json' | ConvertFrom-Json).version
        builtAt = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        source = 'manual'
    }
    [IO.File]::WriteAllText((Join-Path $stage 'release.json'), ($release | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
    $archive = Join-Path $output ('private-server-' + [guid]::NewGuid().ToString('N') + '.tar.gz')
    & tar.exe -czf $archive -C $stage .
    if ($LASTEXITCODE -ne 0) { throw 'Falló el empaquetado.' }
    Write-Output $archive
} finally {
    Pop-Location
    $resolvedStage = (Resolve-Path -LiteralPath $stage).Path
    if ([IO.Path]::GetDirectoryName($resolvedStage) -eq $output -and
        [IO.Path]::GetFileName($resolvedStage) -match '^staging-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $resolvedStage -Recurse -Force
    }
}
