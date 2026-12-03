param([string]$RuntimeDirectory='D:\AI-MES-Stage2', [switch]$VerifyOnly)
$ErrorActionPreference='Stop'
$dir=Join-Path $RuntimeDirectory 'replica'
$readerFile=Join-Path $dir 'reader.clixml'
function Get-HealthyProjection([switch]$RequireFeeder) {
    if(-not (Test-Path -LiteralPath $readerFile)){return}
    $readConfig=Import-Clixml -LiteralPath $readerFile
    if($readConfig.SourceUuid -notmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$'){throw 'Invalid saved source identity'}
    $ownerCheck=if($RequireFeeder){"AND IS_USED_LOCK('stage2-five-table-projection') IS NOT NULL"}else{''}
    $sql="SELECT @@server_id,@@read_only,source_uuid,source_schema,TIMESTAMPDIFF(SECOND,checked_at,UTC_TIMESTAMP(6)) FROM course_replica_watermark WHERE id=1 AND @@server_id=349 AND @@read_only=1 AND source_uuid='$($readConfig.SourceUuid)' AND source_schema=DATABASE() AND checked_at BETWEEN UTC_TIMESTAMP(6) - INTERVAL 15 SECOND AND UTC_TIMESTAMP(6) $ownerCheck"
    $priorPwd=[Environment]::GetEnvironmentVariable('MYSQL_PWD')
    try {
        $env:MYSQL_PWD=$readConfig.Reader.GetNetworkCredential().Password
        $record=& mysql.exe --connect-timeout=2 --protocol=TCP -h 127.0.0.1 -P 3349 -u $readConfig.Reader.UserName -D mes_lamp_stage2_20261108 --batch --skip-column-names -e $sql 2>$null
        if($LASTEXITCODE -eq 0 -and $record){return $record}
    } finally { [Environment]::SetEnvironmentVariable('MYSQL_PWD',$priorPwd) }
}
if($VerifyOnly){
    $record=Get-HealthyProjection
    if(-not $record){throw 'Read-only node snapshot is unavailable or stale'}
    Write-Output $record
    return
}
function Start-Projection {
    $stage=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'mes-runtime.clixml')
    if($stage.Database -ne 'mes_lamp_stage2_20261108' -or $stage.DatabasePort -ne 3307){throw 'Unexpected original MES database'}
    $credentialPath=Join-Path $dir 'credentials.clixml'
    $serviceName='stage2-mes-list-projection'
    $volume='stage2-mes-list-projection-data'
    $network='stage2-mes-list-projection-net'
    $image='mysql:8.0@sha256:64756cc92f707eb504496d774353990bcb0f6999ddf598b6ad188f2da66bd000'
    $python=(Get-Command python.exe -ErrorAction Stop).Source
    $projectScript=Join-Path $PSScriptRoot 'stage2_projection.py'
    $env:PYTHONPATH=Join-Path $dir 'python-lib'
    $env:STAGE2_PROJECTION_SOURCE_USER=$stage.DbCredential.UserName
    $env:STAGE2_PROJECTION_SOURCE_PASSWORD=$stage.DbCredential.GetNetworkCredential().Password
    $env:MYSQL_PWD=$env:STAGE2_PROJECTION_SOURCE_PASSWORD
    $sourceId=& mysql.exe --protocol=TCP -h 127.0.0.1 -P 3307 -u $stage.DbCredential.UserName -D $stage.Database --skip-column-names --batch -e 'SELECT @@server_uuid WHERE @@port=3307 AND @@server_id=1 AND @@read_only=0'
    if($LASTEXITCODE -ne 0 -or $sourceId -notmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$'){throw 'Original database identity mismatch'}
    $identity=$sourceId
    Remove-Item Env:MYSQL_PWD
    if(-not (Test-Path -LiteralPath $dir)){ [void](New-Item -ItemType Directory -Path $dir) }
    function New-LocalCredential([string]$user){
        $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
        try {$bytes=New-Object byte[] 32; $rng.GetBytes($bytes)} finally {$rng.Dispose()}
        $secret=[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
        [PSCredential]::new($user,(ConvertTo-SecureString $secret -AsPlainText -Force))
    }
    $containers=@(& docker ps -a --format '{{.Names}}')
    if($LASTEXITCODE -ne 0){throw 'Docker unavailable'}
    $volumes=@(& docker volume ls --format '{{.Name}}')
    if($LASTEXITCODE -ne 0){throw 'Cannot inspect Docker volumes'}
    if(-not (Test-Path -LiteralPath $credentialPath)){
        if($containers -contains $serviceName -or $volumes -contains $volume){throw 'No saved credentials for existing projection, preserving it'}
        $credentials=[PSCustomObject]@{ SourceUuid=$identity; Root=(New-LocalCredential 'root'); Writer=(New-LocalCredential 'stage2_projection_writer'); Reader=(New-LocalCredential 'stage2_projection_reader') }
        $credentials | Export-Clixml -LiteralPath $credentialPath
    }
    $credentials=Import-Clixml -LiteralPath $credentialPath
    if($credentials.SourceUuid -ne $identity){throw 'Saved projection identity mismatch'}
    $env:STAGE2_PROJECTION_SOURCE_UUID=$credentials.SourceUuid
    if(-not (Test-Path -LiteralPath $readerFile)){
        [PSCustomObject]@{SourceUuid=$identity;Reader=$credentials.Reader} | Export-Clixml -LiteralPath $readerFile
    }
    $env:STAGE2_PROJECTION_WRITER_USER=$credentials.Writer.UserName
    $env:STAGE2_PROJECTION_WRITER_PASSWORD=$credentials.Writer.GetNetworkCredential().Password
    $pidPath=Join-Path $dir 'feeder.pid'
    $feederAlive=$false
    if(Test-Path -LiteralPath $pidPath){
        [int]$feederPid=0
        if([int]::TryParse((Get-Content -Raw -LiteralPath $pidPath),[ref]$feederPid) -and $feederPid -gt 0){
            $existing=Get-CimInstance Win32_Process -Filter "ProcessId=$feederPid"
            $feederAlive=$existing.CommandLine -and $existing.CommandLine.Contains($projectScript)
        }
    }
    if($feederAlive -and (Get-HealthyProjection -RequireFeeder)){Write-Output 'Projection feeder and read node ready';return}
    & $python -c 'import pymysql,cryptography' 2>$null
    if($LASTEXITCODE -ne 0){
        & $python -m pip install --disable-pip-version-check --target $env:PYTHONPATH 'PyMySQL[rsa]==1.1.2'
        if($LASTEXITCODE -ne 0){throw 'PyMySQL dependency installation failed'}
    }
    if($containers -notcontains $serviceName){
        if($volumes -notcontains $volume){
            & docker volume create --label ai-mes-stage2.role=projection $volume | Out-Null
            if($LASTEXITCODE -ne 0){throw 'Cannot create isolated projection volume'}
        } else {
            $labels=& docker volume inspect --format '{{json .Labels}}' $volume | ConvertFrom-Json
            if($labels.'ai-mes-stage2.role' -ne 'projection'){throw 'Refusing unrelated volume'}
        }
        $networks=@(& docker network ls --format '{{.Name}}')
        if($networks -notcontains $network){
            & docker network create --label ai-mes-stage2.role=projection $network | Out-Null
            if($LASTEXITCODE -ne 0){throw 'Cannot create isolated network'}
        }else{
            $netLabels=& docker network inspect --format '{{json .Labels}}' $network | ConvertFrom-Json
            if($netLabels.'ai-mes-stage2.role' -ne 'projection'){throw 'Refusing unrelated network'}
        }
        $env:MYSQL_ROOT_PASSWORD=$credentials.Root.GetNetworkCredential().Password
        $env:MYSQL_DATABASE=$stage.Database
        try {
            & docker run -d --name $serviceName --label ai-mes-stage2.role=projection --network $network --restart unless-stopped --publish 127.0.0.1:3349:3306 --memory 448m --volume "${volume}:/var/lib/mysql" --env MYSQL_ROOT_PASSWORD --env MYSQL_DATABASE $image --server-id=349 --skip-log-bin --read-only=ON --innodb-buffer-pool-size=80M --max-connections=28 | Out-Null
            if($LASTEXITCODE -ne 0){throw 'Projection failed to start'}
        } finally { Remove-Item Env:MYSQL_ROOT_PASSWORD,Env:MYSQL_DATABASE -ErrorAction SilentlyContinue }
    } else {
        $labels=& docker inspect --format '{{json .Config.Labels}}' $serviceName | ConvertFrom-Json
        $mounts=& docker inspect --format '{{json .Mounts}}' $serviceName | ConvertFrom-Json
        $targetMount=@($mounts | Where-Object Destination -eq '/var/lib/mysql' | Select-Object -ExpandProperty Name)
        if($labels.'ai-mes-stage2.role' -ne 'projection' -or $targetMount.Count -ne 1 -or $targetMount[0] -ne $volume){throw 'Refusing unrelated database container'}
        & docker start $serviceName | Out-Null
        if($LASTEXITCODE -ne 0){throw 'Cannot start existing projection'}
    }
    # SQL and credentials never appear in process command lines. Bootstrap runs on the dedicated node only.
    $rootQuery='export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysql -uroot --protocol=TCP -h127.0.0.1 --skip-column-names --batch'
    $ready=$false
    for($attempt=0;$attempt -lt 40;$attempt++){
        $result='SELECT @@server_id,@@read_only;' | docker exec -i $serviceName sh -c $rootQuery 2>$null
        if($LASTEXITCODE -eq 0 -and $result -eq "349`t1"){$ready=$true;break}
        Start-Sleep -Seconds 1
    }
    if(-not $ready){throw 'Projection MySQL is not ready'}
    $writer=$env:STAGE2_PROJECTION_WRITER_PASSWORD
    $reader=$credentials.Reader.GetNetworkCredential().Password
    foreach($secret in @($writer,$reader)){ if($secret -notmatch '^[0-9a-f]{64}$'){throw 'Unexpected local secret encoding'} }
    $bootstrap=@"
CREATE USER IF NOT EXISTS 'stage2_projection_writer'@'%' IDENTIFIED BY '$writer';
CREATE USER IF NOT EXISTS 'stage2_projection_reader'@'%' IDENTIFIED BY '$reader';
GRANT CONNECTION_ADMIN ON *.* TO 'stage2_projection_writer'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE ON `mes_lamp_stage2_20261108`.* TO 'stage2_projection_writer'@'%';
GRANT SELECT ON `mes_lamp_stage2_20261108`.* TO 'stage2_projection_reader'@'%';
"@
    $bootstrap | docker exec -i $serviceName sh -c $rootQuery | Out-Null
    if($LASTEXITCODE -ne 0){throw 'Cannot establish isolated projection roles'}
    if(-not $feederAlive){
        & $python -u $projectScript --initialize --once
        if($LASTEXITCODE -ne 0){throw 'Initial projection failed, source remains available'}
        $proc=Start-Process -FilePath $python -ArgumentList @('-u',('"' + $projectScript + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $dir 'feeder.log') -RedirectStandardError (Join-Path $dir 'feeder-error.log')
        [IO.File]::WriteAllText($pidPath,[string]$proc.Id)
    }
    for($attempt=0;$attempt -lt 15;$attempt++){
        if(Get-HealthyProjection -RequireFeeder){Write-Output 'Stage 2 read-only node and feeder ready on port 3349';return}
        Start-Sleep -Seconds 1
    }
    throw 'Projection worker has no fresh verified snapshot. Reads can fall back to the original MySQL.'
}

# A second cold launch must never overwrite saved keys or start a second feeder.
$startupMutex=[Threading.Mutex]::new($false,'Local\AiMesStage2Projection3349Startup')
$locked=$false
$savedEnvironment=@{}
foreach($name in @('PYTHONPATH','MYSQL_PWD','MYSQL_DATABASE','MYSQL_ROOT_PASSWORD','STAGE2_PROJECTION_SOURCE_UUID','STAGE2_PROJECTION_SOURCE_USER','STAGE2_PROJECTION_SOURCE_PASSWORD','STAGE2_PROJECTION_WRITER_USER','STAGE2_PROJECTION_WRITER_PASSWORD')){
    $savedEnvironment[$name]=[Environment]::GetEnvironmentVariable($name)
}
try{
    try{$locked=$startupMutex.WaitOne([TimeSpan]::FromMinutes(2))}catch [Threading.AbandonedMutexException]{$locked=$true}
    if(-not $locked){throw 'Another projection startup is still in progress'}
    Start-Projection
}finally{
    foreach($item in $savedEnvironment.GetEnumerator()){[Environment]::SetEnvironmentVariable($item.Key,$item.Value)}
    if($locked){$startupMutex.ReleaseMutex()}
    $startupMutex.Dispose()
}
