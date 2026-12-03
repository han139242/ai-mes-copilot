param(
    [Parameter(Mandatory=$true)][string]$RuntimeDirectory,
    [Parameter(Mandatory=$true)]$StageState,
    [Parameter(Mandatory=$true)][int]$PrivatePostgresPort,
    [switch]$SkipOriginalMySql
)

$ErrorActionPreference='Stop'

function Test-LocalTcp([int]$Port) {
    $socket=[Net.Sockets.TcpClient]::new()
    try {
        $socket.ConnectAsync('127.0.0.1', $Port).Wait(700) -and $socket.Connected
    } catch {
        $false
    } finally {
        $socket.Dispose()
    }
}

function Wait-Local([scriptblock]$Ready, [string]$Name, [int]$Seconds) {
    $deadline=[DateTimeOffset]::UtcNow.AddSeconds($Seconds)
    do {
        if (& $Ready) { return }
        Start-Sleep -Seconds 1
    } while ([DateTimeOffset]::UtcNow -lt $deadline)
    throw "$Name did not become ready within $Seconds seconds."
}

$location=Join-Path $RuntimeDirectory 'operations/local-dependencies.json'
if (!(Test-Path -LiteralPath $location -PathType Leaf)) {
    throw 'Local dependency settings missing. Supply the existing MySQL instance and private PostgreSQL identity.'
}
$local=Get-Content -LiteralPath $location -Raw | ConvertFrom-Json
if ($local.mysqlServerUuid -notmatch '^[0-9a-f-]{36}$' -or
    $local.privatePostgresContainer -notmatch '^[a-zA-Z0-9_.-]+$' -or
    $StageState.Database -notmatch '^mes_lamp_stage2_[0-9]{8}(_[a-z0-9]+)?$') {
    throw 'Unexpected Stage 2 database identity settings.'
}

function Start-OriginalMySql {
    $settingsPath=(Resolve-Path -LiteralPath $local.mysqlSettings).Path
    if ($settingsPath -match '\s') { $fileArg='"' + $settingsPath + '"' } else { $fileArg=$settingsPath }
    $settings=ConvertFrom-StringData ((Get-Content -LiteralPath $settingsPath |
        Where-Object { $_ -match '^\s*(datadir|port|bind-address)\s*=' }) -join "`n")
    $configuredData=(Resolve-Path -LiteralPath $settings.datadir).Path
    $originalData=(Resolve-Path -LiteralPath $local.mysqlDataDirectory).Path
    if ($configuredData -ne $originalData -or [int]$settings.port -ne [int]$StageState.DatabasePort -or
        $settings['bind-address'] -ne '127.0.0.1' -or
        !(Test-Path -LiteralPath (Join-Path $originalData $StageState.Database) -PathType Container)) {
        throw 'Original MySQL configuration or schema directory did not match.'
    }
    $dataIdentity=Select-String -LiteralPath (Join-Path $originalData 'auto.cnf') -Pattern '^server-uuid=(.*)$'
    if ($dataIdentity.Matches.Groups[1].Value -ne $local.mysqlServerUuid) {
        throw 'Original MySQL data directory identity did not match.'
    }
    Start-Process -FilePath $local.mysqlServer -ArgumentList "--defaults-file=$fileArg" -WindowStyle Hidden
    Write-Output 'Starting the existing Stage 2 MySQL instance.'
}

& docker --context desktop-linux info --format '{{.ServerVersion}}' *> $null
if ($LASTEXITCODE) {
    docker desktop start --detach
    if ($LASTEXITCODE) { throw 'Docker Desktop did not start.' }
}

if (!$SkipOriginalMySql) {
    $lock=[Threading.Mutex]::new($false, "Local\AiMesStage2Mysql-$($StageState.DatabasePort)")
    $locked=$false
    try {
        try { $locked=$lock.WaitOne([TimeSpan]::FromSeconds(85)) }
        catch [Threading.AbandonedMutexException] { $locked=$true }
        if (!$locked) { throw 'Another Stage 2 startup is still preparing MySQL.' }
        if (!(Test-LocalTcp $StageState.DatabasePort)) { Start-OriginalMySql }
        Wait-Local { Test-LocalTcp $StageState.DatabasePort } 'Original MySQL' 80
    } finally {
        if ($locked) { $lock.ReleaseMutex() }
        $lock.Dispose()
    }
}

Wait-Local {
    & docker --context desktop-linux info --format '{{.ServerVersion}}' *> $null
    $LASTEXITCODE -eq 0
} 'Docker Desktop' 90

$container=$local.privatePostgresContainer
$volumeRecord=Get-Content -LiteralPath (Join-Path $RuntimeDirectory 'postgres-volume.json') -Raw | ConvertFrom-Json
$postgresMounts=& docker --context desktop-linux inspect $container --format '{{json .Mounts}}'
if ($LASTEXITCODE) { throw 'Existing private PostgreSQL container was not found.' }
$mounts=$postgresMounts | ConvertFrom-Json
$pgData=@($mounts | Where-Object { $_.Destination -eq '/var/lib/postgresql/data' -and $_.Type -eq 'volume' })
if ($pgData.Count -ne 1 -or $pgData[0].Name -ne $volumeRecord.volume) {
    throw 'Original private PostgreSQL volume did not match.'
}
$originalPorts=& docker --context desktop-linux inspect $container --format '{{json .HostConfig.PortBindings}}'
if ($LASTEXITCODE) { throw 'Cannot verify the original private PostgreSQL bind address.' }
$pgBind=@(($originalPorts | ConvertFrom-Json).'5432/tcp')
if ($pgBind.Count -ne 1 -or $pgBind[0].HostIp -ne '127.0.0.1' -or [int]$pgBind[0].HostPort -ne $PrivatePostgresPort) {
    throw 'Original private PostgreSQL is configured on an unexpected port.'
}
$pgState=& docker --context desktop-linux inspect $container --format '{{.State.Running}}'
if ($pgState -ne 'true') {
    if (Test-LocalTcp $PrivatePostgresPort) { throw 'Another program is already listening on the private PostgreSQL port.' }
    & docker --context desktop-linux start $container | Out-Null
    if ($LASTEXITCODE) { throw 'Original private PostgreSQL did not start.' }
}
Wait-Local {
    $health=& docker --context desktop-linux inspect $container --format '{{.State.Health.Status}}'
    $health -eq 'healthy' -and (Test-LocalTcp $PrivatePostgresPort)
} 'Private PostgreSQL' 75

if ($SkipOriginalMySql) {
    Write-Output 'Original private PostgreSQL verified.'
    return
}

$savedPassword=$env:MYSQL_PWD
$env:MYSQL_PWD=$StageState.DbCredential.GetNetworkCredential().Password
try {
    $mysqlIdentity=& $local.mysqlClient --protocol=TCP -h 127.0.0.1 -P $StageState.DatabasePort `
        -u $StageState.DbCredential.UserName -D $StageState.Database --skip-column-names --batch `
        -e 'SELECT @@server_uuid'
    if ($LASTEXITCODE -or $mysqlIdentity -ne $local.mysqlServerUuid) { throw 'Original MySQL identity did not match.' }
} finally {
    $env:MYSQL_PWD=$savedPassword
}
Write-Output 'Original Stage 2 databases verified.'
