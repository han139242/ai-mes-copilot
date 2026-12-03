# Offline startup contract. No real DB, Docker daemon, or existing credentials are used.
$ErrorActionPreference='Stop'
$launcher=Join-Path $PSScriptRoot 'start-stage2-projection.ps1'
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('stage2-projection-test-'+[guid]::NewGuid().ToString('N'))
$dir=Join-Path $fixture 'replica'
[void](New-Item -ItemType Directory -Path $dir)
$uuid='11111111-1111-4111-8111-111111111111'
$pass=ConvertTo-SecureString 'offline-fixture' -AsPlainText -Force
$reader=[PSCredential]::new('stage2_projection_reader',$pass)
$writer=[PSCredential]::new('fixture_write',$pass)
$projectionFixture=@{Healthy=$true;SourceQueries=0;Checks=0;DockerCalls=[Collections.Generic.List[string]]::new()}
function mysql.exe {
    $command=$args -join ' '
    $global:LASTEXITCODE=0
    if($command -match '-P 3307'){
        $projectionFixture.sourceQueries++
        if($env:MYSQL_PWD -ne 'offline-fixture'){throw 'Wrong source credential'}
        return $uuid
    }
    if($command -notmatch '-P 3349' -or $env:MYSQL_PWD -ne 'offline-fixture'){throw 'Unexpected reader connection'}
    if($command -notmatch 'INTERVAL 15 SECOND' -or $command -notmatch '@@server_id=349'){throw 'Bad health query'}
    $projectionFixture.checks++
    if($projectionFixture.healthy){return "349`t1`t$uuid`tmes_lamp_stage2_20261108`t2"}
}
function docker {
    $line=$args -join ' '
    $projectionFixture.dockerCalls.Add($line)
    $global:LASTEXITCODE=0
    if($line -match '^ps -a'){return 'stage2-mes-list-projection'}
    if($line -match '^volume ls'){return 'stage2-mes-list-projection-data'}
    throw ('Warm start should not alter Docker: '+$line)
}
function Get-CimInstance { [PSCustomObject]@{CommandLine=(Join-Path $PSScriptRoot 'stage2_projection.py')} }
$originalPwd=[Environment]::GetEnvironmentVariable('MYSQL_PWD')
$originalWriter=[Environment]::GetEnvironmentVariable('STAGE2_PROJECTION_WRITER_PASSWORD')
try {
    $env:MYSQL_PWD='caller-value'
    $env:STAGE2_PROJECTION_WRITER_PASSWORD='caller-writer'
    [PSCustomObject]@{SourceUuid=$uuid;Reader=$reader} | Export-Clixml -LiteralPath (Join-Path $dir 'reader.clixml')
    $result=& $launcher -RuntimeDirectory $fixture -VerifyOnly
    if($result -notmatch '^349' -or $projectionFixture.sourceQueries -ne 0 -or $projectionFixture.dockerCalls.Count -ne 0){throw 'VerifyOnly contacted source or Docker'}
    if($env:MYSQL_PWD -ne 'caller-value'){throw 'VerifyOnly leaked credentials'}
    if(@(Get-ChildItem -LiteralPath $dir).Count -ne 1){throw 'VerifyOnly wrote files'}
    $loader=Join-Path $PSScriptRoot 'load-stage2-projection.ps1'
    & {
        $keys=@('ENABLED','MODE','SOURCE_UUID','EXPECTED_SERVER_ID','URL','USERNAME','PASSWORD')
        $saved=@{}
        foreach($key in $keys){$saved[$key]=[Environment]::GetEnvironmentVariable('MES_COURSE_REPLICA_'+$key)}
        try{
            . $loader -RuntimeDirectory $fixture
            if($env:MES_COURSE_REPLICA_EXPECTED_SERVER_ID -ne '349' -or $env:MES_COURSE_REPLICA_PASSWORD -ne 'offline-fixture'){throw 'Reader loader contract failed'}
            [PSCustomObject]@{SourceUuid=$uuid;Reader=$writer} | Export-Clixml -LiteralPath (Join-Path $dir 'reader.clixml')
            $invalidRejected=$false
            try{. $loader -RuntimeDirectory $fixture}catch{$invalidRejected=$_.Exception.Message -match 'invalid'}
            if(-not $invalidRejected -or $env:MES_COURSE_REPLICA_USERNAME -ne $reader.UserName){throw 'Unexpected writer credentials accepted'}
            [PSCustomObject]@{SourceUuid=$uuid;Reader=$reader} | Export-Clixml -LiteralPath (Join-Path $dir 'reader.clixml')
        }finally{foreach($key in $keys){[Environment]::SetEnvironmentVariable('MES_COURSE_REPLICA_'+$key,$saved[$key])}}
    }
    $projectionFixture.healthy=$false
    $staleRejected=$false
    try{ & $launcher -RuntimeDirectory $fixture -VerifyOnly }catch{$staleRejected=$_.Exception.Message -match 'unavailable or stale'}
    if(-not $staleRejected){throw 'Stale watermark accepted'}
    $projectionFixture.healthy=$true
    [PSCustomObject]@{Database='mes_lamp_stage2_20261108';DatabasePort=3307;DbCredential=$writer} | Export-Clixml -LiteralPath (Join-Path $fixture 'mes-runtime.clixml')
    [PSCustomObject]@{SourceUuid=$uuid;Reader=$reader;Writer=$writer} | Export-Clixml -LiteralPath (Join-Path $dir 'credentials.clixml')
    [IO.File]::WriteAllText((Join-Path $dir 'feeder.pid'),'123')
    $msg=& $launcher -RuntimeDirectory $fixture
    if($msg -ne 'Projection feeder and read node ready' -or $projectionFixture.sourceQueries -ne 1){throw 'Healthy feeder was not reused'}
    if($env:MYSQL_PWD -ne 'caller-value' -or $env:STAGE2_PROJECTION_WRITER_PASSWORD -ne 'caller-writer'){throw 'Warm launch leaked private variables'}
    # Conflicting private state must not be regenerated even if the correct source is reachable.
    [PSCustomObject]@{SourceUuid='22222222-2222-4222-8222-222222222222';Reader=$reader;Writer=$writer} | Export-Clixml -LiteralPath (Join-Path $dir 'credentials.clixml')
    $wrongRejected=$false
    try{& $launcher -RuntimeDirectory $fixture}catch{$wrongRejected=$_.Exception.Message -match 'Saved projection identity mismatch'}
    if(-not $wrongRejected -or $env:MYSQL_PWD -ne 'caller-value'){throw 'Source identity mismatch was not safely rejected'}
    Remove-Item -LiteralPath (Join-Path $dir 'credentials.clixml')
    $noSecretRejected=$false
    try{& $launcher -RuntimeDirectory $fixture}catch{$noSecretRejected=$_.Exception.Message -match 'No saved credentials for existing projection'}
    if(-not $noSecretRejected -or (Test-Path -LiteralPath (Join-Path $dir 'credentials.clixml'))){throw 'Cold launch attempted to replace credentials for an existing volume'}
    # Prove a second process waits before it can even inspect cold-start state. Use a private mutex for this test.
    $isolatedGuard='Local\ProjectionFixture'+[guid]::NewGuid().ToString('N')
    $copy=Join-Path $fixture 'launcher.ps1'
    $launcherText=[IO.File]::ReadAllText($launcher)
    [IO.File]::WriteAllText($copy,$launcherText.Replace('Local\AiMesStage2Projection3349Startup',$isolatedGuard))
    $gate=[Threading.Mutex]::new($true,$isolatedGuard)
    $job=$null
    $marker=Join-Path $fixture 'waiting'
    try{
        $job=Start-Job -ScriptBlock {
            param($copy,$fixture,$marker)
            [IO.File]::WriteAllText($marker,'waiting')
            try{& $copy -RuntimeDirectory (Join-Path $fixture 'intentionally-absent')}catch{'reached cold launch check'}
        } -ArgumentList @($copy,$fixture,$marker)
        $until=[datetime]::UtcNow.AddSeconds(10)
        while(-not (Test-Path -LiteralPath $marker) -and [datetime]::UtcNow -lt $until){Start-Sleep -Milliseconds 40}
        if(-not (Test-Path -LiteralPath $marker)){throw 'Parallel fixture did not start'}
        if(Wait-Job -Job $job -Timeout 1){throw 'Concurrent startup was not serialized'}
    }finally{$gate.ReleaseMutex();$gate.Dispose()}
    try{
        if(-not (Wait-Job -Job $job -Timeout 10)){throw 'Startup remained blocked after first caller exited'}
        if((Receive-Job -Job $job) -ne 'reached cold launch check'){throw 'Unexpected second startup path'}
    }finally{if($job){Remove-Job -Job $job -Force}}
    Write-Output 'PASS reader-only verify and loader, stale rejection, healthy worker reuse, source-identity rejection, cold volume preservation, concurrent startup, caller environment preserved'
}finally{
    [Environment]::SetEnvironmentVariable('MYSQL_PWD',$originalPwd)
    [Environment]::SetEnvironmentVariable('STAGE2_PROJECTION_WRITER_PASSWORD',$originalWriter)
    $tempRoot=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')+'\'
    $resolved=[IO.Path]::GetFullPath($fixture)
    if($resolved.StartsWith($tempRoot,[StringComparison]::OrdinalIgnoreCase) -and [IO.Path]::GetFileName($resolved) -match '^stage2-projection-test-[0-9a-f]{32}$'){
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
