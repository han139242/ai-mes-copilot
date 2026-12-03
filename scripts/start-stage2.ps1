param(
    [ValidateSet('all','assistant','backend','frontend','app-a','app-b','worker')][string]$Service='all',
    [string]$RuntimeDirectory='D:\AI-MES-Stage2',
    [switch]$NoCloud,
    [switch]$Open
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'load-stage2-mes-environment.ps1') -RuntimeDirectory $RuntimeDirectory -NoCloud:$NoCloud
$operationsRuntime = Join-Path $RuntimeDirectory 'operations'
$nativeProduction = Test-Path -LiteralPath (Join-Path $operationsRuntime 'native-production-release.json') -PathType Leaf
$operationsEnabled = Test-Path -LiteralPath (Join-Path $operationsRuntime 'gateway-active') -PathType Leaf
$useOperationsGateway = $operationsEnabled -and $Service -in @('all','frontend')
if($Service -eq 'all' -and ($operationsEnabled -or $nativeProduction)) {
    $privatePort=if($env:PRIVATE_PG_PORT){[int]$env:PRIVATE_PG_PORT}else{55432}
    & (Join-Path $PSScriptRoot 'ensure-stage2-local-dependencies.ps1') -RuntimeDirectory $RuntimeDirectory `
        -StageState $stage2State -PrivatePostgresPort $privatePort -SkipOriginalMySql:$nativeProduction
}
function Assert-Stage2Listener([string]$HostName,[int]$Port,[string]$Dependency) {
    $socket=[Net.Sockets.TcpClient]::new()
    try {
        $connection=$socket.ConnectAsync($HostName,$Port)
        if(-not $connection.Wait(2000) -or -not $socket.Connected) { throw 'unavailable' }
    } catch {
        throw ($Dependency+' is not listening on '+$HostName+':'+$Port+'. Start the existing database instance and retry. No database was initialized or replaced.')
    } finally { $socket.Dispose() }
}
if ($nativeProduction -and $Service -ne 'assistant') {
    if ($Service -ne 'all') { throw 'Use -Service all to resume the published native Stage 2 stack.' }
    & (Join-Path $PSScriptRoot 'start-stage2-native-mysql.ps1') -RuntimeDirectory $RuntimeDirectory
    & (Join-Path $PSScriptRoot 'ensure-stage2-dify.ps1') -StartExisting
    if (!(Get-NetTCPConnection -LocalPort $stage2State.AssistantPort -State Listen -ErrorAction SilentlyContinue)) {
        & (Join-Path $PSScriptRoot 'start-stage2.ps1') -Service assistant -RuntimeDirectory $RuntimeDirectory -NoCloud:$NoCloud
    }
    $assistantReady=$false
    for ($attempt=0; $attempt -lt 35 -and !$assistantReady; $attempt++) {
        try {
            $probe=Invoke-RestMethod "http://127.0.0.1:$($stage2State.AssistantPort)/health" -TimeoutSec 2
            $assistantReady=$probe.ready -eq $true
        } catch { }
        if (!$assistantReady) { Start-Sleep -Seconds 2 }
    }
    if (!$assistantReady) { throw 'The original local private assistant did not become ready.' }
    & (Join-Path $PSScriptRoot 'publish-stage2-containers.ps1') -RuntimeDirectory $RuntimeDirectory -Action Resume -Slot Production -NoCloud:$NoCloud
    if ($Open) { Start-Process 'http://127.0.0.1:5181/#/big-screen/production' }
    return
}
if($Service -in @('all','backend','app-a','app-b','worker')) {
    Assert-Stage2Listener '127.0.0.1' $stage2State.DatabasePort 'MES MySQL'
}
if($Service -in @('all','assistant')) {
    $privatePgHost=if($env:PRIVATE_PG_HOST) { $env:PRIVATE_PG_HOST } else { '127.0.0.1' }
    $privatePgPort=if($env:PRIVATE_PG_PORT) { [int]$env:PRIVATE_PG_PORT } else { 55432 }
    Assert-Stage2Listener $privatePgHost $privatePgPort 'Private PostgreSQL'
}
$logs=Join-Path $RuntimeDirectory 'logs'
New-Item -ItemType Directory -Path $logs -Force | Out-Null
$services=if($Service -eq 'all' -and $operationsEnabled) {
    @('assistant','backend','worker','app-a','app-b')
} elseif($Service -eq 'all') {
    @('assistant','backend','frontend')
} elseif($useOperationsGateway) {
    @()
} else {
    @($Service)
}
if($Service -eq 'all' -and $operationsEnabled) {
    $stack = Join-Path (Split-Path -Parent $PSScriptRoot) 'services/stage2-operations'
    Push-Location -LiteralPath $stack
    try {
        docker compose --env-file (Join-Path $operationsRuntime '.env') up -d --wait --wait-timeout 60 redis memcached rabbitmq neo4j
        if ($LASTEXITCODE) { throw 'Stage 2 middleware did not start.' }
    } finally { Pop-Location }
    & (Get-Command pwsh.exe -ErrorAction Stop).Source -NoProfile -File `
        (Join-Path $PSScriptRoot 'start-stage2-projection.ps1') -RuntimeDirectory $RuntimeDirectory
    if ($LASTEXITCODE) { Write-Warning 'Stage 2 read-only projection did not start. Reads will fall back to the original MySQL.' }
}
$powershell=Join-Path $PSHOME 'pwsh.exe'
if(-not (Test-Path -LiteralPath $powershell)) { $powershell=Join-Path $PSHOME 'powershell.exe' }
if(-not (Test-Path -LiteralPath $powershell)) { throw 'Could not locate this PowerShell host.' }
foreach($entry in $services) {
    $port=switch($entry) {
        'assistant' {$stage2State.AssistantPort}
        'backend' {$stage2State.BackendPort}
        'frontend' {$stage2State.FrontendPort}
        'app-a' {8189}
        'app-b' {8190}
        'worker' {8191}
    }
    if(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        Write-Output ($entry + ' port is already listening: ' + $port + '. No existing process was changed.')
        continue
    }
    $script=Join-Path $PSScriptRoot 'run-stage2-service.ps1'
    $arguments=@('-NoProfile','-ExecutionPolicy','Bypass','-File',('"'+$script+'"'),'-Service',$entry,'-RuntimeDirectory',('"'+$RuntimeDirectory+'"'))
    if($NoCloud) { $arguments+='-NoCloud' }
    $stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
    $toolsKey=$env:PRIVATE_DEEPSEEK_TOOLS_KEY
    if($entry -ne 'assistant' -or $NoCloud) { $env:PRIVATE_DEEPSEEK_TOOLS_KEY='' }
    try {
        $child=Start-Process -FilePath $powershell -ArgumentList $arguments -WorkingDirectory (Split-Path -Parent $PSScriptRoot) -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logs ($entry+'-'+$stamp+'.log')) -RedirectStandardError (Join-Path $logs ($entry+'-'+$stamp+'.err')) -PassThru
    } finally {
        $env:PRIVATE_DEEPSEEK_TOOLS_KEY=$toolsKey
        $toolsKey=$null
    }
    [pscustomobject]@{Service=$entry;ParentProcessId=$child.Id;Port=$port;StartedUtc=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $RuntimeDirectory ($entry+'-process.json')) -Encoding UTF8
    Write-Output ($entry + ' starting on 127.0.0.1:' + $port)
}
if($useOperationsGateway) {
    & (Join-Path $PSScriptRoot 'start-stage2-operations-web.ps1') -RuntimeDirectory $RuntimeDirectory
    if($Open) { Start-Process 'http://127.0.0.1:5181/#/dashboard' }
}
