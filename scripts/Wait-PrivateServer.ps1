[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]*$')]
    [string] $User,

    [Parameter(Mandatory)]
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9.-]*$')]
    [string] $HostKeyAlias,

    [Parameter(Mandatory)]
    [ValidateNotNullOrEmpty()]
    [string[]] $ComputerName,

    [Parameter(Mandatory)]
    [ValidateNotNullOrEmpty()]
    [string] $IdentityFile,

    [string[]] $MacAddress = @(),

    [guid] $PreviousBootId = [guid]::Empty,

    [ValidateRange(1, 1800)]
    [int] $TimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'
$identity = (Resolve-Path -LiteralPath $IdentityFile).Path
$ssh = (Get-Command ssh.exe -CommandType Application).Source

foreach ($name in $ComputerName) {
    $parsedIp = $null
    if ($name -notmatch '^[a-zA-Z0-9][a-zA-Z0-9.-]*$' -and
        -not [Net.IPAddress]::TryParse($name, [ref] $parsedIp)) {
        throw "Dirección SSH no válida ($name)."
    }
}

$macs = foreach ($mac in $MacAddress) {
    $normalized = $mac -replace '[-:]', ''
    if ($normalized -notmatch '^[0-9A-Fa-f]{12}$') {
        throw "Dirección MAC no válida ($mac)."
    }
    $normalized
}

$timer = [Diagnostics.Stopwatch]::StartNew()
$lastSshError = $null
do {
    $neighbors = if ($macs) {
        Get-NetNeighbor -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object {
                $_.State -notin 'Unreachable', 'Incomplete' -and
                ($_.LinkLayerAddress -replace '[-:]', '') -in $macs
            } |
            Select-Object -ExpandProperty IPAddress
    }
    $candidates = @($ComputerName) + @($neighbors) | Where-Object { $_ } | Select-Object -Unique

    foreach ($candidate in $candidates) {
        $remaining = $TimeoutSeconds - $timer.Elapsed.TotalSeconds
        if ($remaining -le 0) { break }
        $connectTimeout = [math]::Min(4, [math]::Ceiling($remaining))
        $sshOptions = @(
            '-i', $identity,
            '-o', 'IdentitiesOnly=yes',
            '-o', 'BatchMode=yes',
            '-o', 'StrictHostKeyChecking=yes',
            '-o', 'PreferredAuthentications=publickey',
            '-o', 'UpdateHostKeys=no',
            '-o', "ConnectTimeout=$connectTimeout",
            '-o', 'ServerAliveInterval=3',
            '-o', 'ServerAliveCountMax=1',
            '-o', "HostKeyAlias=$HostKeyAlias"
        )

        $savedErrorActionPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $reply = & $ssh @sshOptions "$User@$candidate" 'cat /proc/sys/kernel/random/boot_id && hostname -s' 2>&1
            $sshExit = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $savedErrorActionPreference
        }

        $bootId = [guid]::Empty
        if ($sshExit -ne 0) {
            $lastSshError = "$candidate ($($reply -join ' '))"
        } elseif ($reply.Count -ge 2 -and [guid]::TryParse($reply[0], [ref] $bootId)) {
            if ($PreviousBootId -eq [guid]::Empty -or $bootId -ne $PreviousBootId) {
                [pscustomobject] @{
                    Address = $candidate
                    Hostname = $reply[1]
                    BootId = $bootId
                }
                return
            }
            $lastSshError = "$candidate sigue en el arranque anterior ($bootId)."
        }
    }

    $remainingMs = [math]::Floor(1000 * ($TimeoutSeconds - $timer.Elapsed.TotalSeconds))
    if ($remainingMs -gt 0) {
        Start-Sleep -Milliseconds ([math]::Min(3000, $remainingMs))
    }
} while ($timer.Elapsed.TotalSeconds -lt $TimeoutSeconds)

throw "No se recuperó la conexión SSH en el plazo indicado. $lastSshError"
