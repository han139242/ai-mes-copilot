param([string]$RuntimeDirectory='D:\AI-MES-Stage2', [string]$SnapshotLabel='candidate',
      [ValidateSet('Original','Native')][string]$Endpoint='Original')
$ErrorActionPreference='Stop'
if($SnapshotLabel -notmatch '^[A-Za-z0-9-]{1,30}$'){throw 'Unexpected snapshot label'}
$db='mes_lamp_stage2_20261108'
if($Endpoint -eq 'Original'){
    $stage=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'mes-runtime.clixml')
    if($stage.Database -ne $db -or $stage.DatabasePort -ne 3307){throw 'Original Stage 2 reader does not identify the enrolled source'}
    $expected=(Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'replica/reader.clixml')).SourceUuid
    $credential=$stage.DbCredential
    $port=3307; $internalPort=3307; $serverId=1
    $objectOptions=@('--routines','--events','--triggers')
}else{
    $client=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'native-mysql/client.clixml')
    if($client.Schema -ne $db){throw 'Native enrollment does not identify the Stage 2 schema'}
    $expected=$client.SourceUuid
    $credential=$client.App
    $port=3357; $internalPort=3306; $serverId=351
    # The business credential can export data but cannot enumerate every privileged database object.
    $objects="SELECT (SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema='$db')+(SELECT COUNT(*) FROM information_schema.events WHERE event_schema='$db')+(SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema='$db');"
    $objectCount=$objects | docker exec -i stage2-native-mysql-source sh -c 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysql -uroot --protocol=SOCKET --batch --skip-column-names'
    if($LASTEXITCODE -ne 0 -or $objectCount -ne '0'){throw 'Native staging schema gained privileged database objects; use a complete privileged backup before proceeding.'}
    $objectOptions=@('--skip-triggers')
}
$dir=Join-Path $RuntimeDirectory ('backups/native-stage2-'+$SnapshotLabel+'-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
[void](New-Item -ItemType Directory -Path $dir -ErrorAction Stop)
# Restrict the folder before mysqldump opens it; inherited permissions apply to the SQL and its manifest.
$acl=[Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
foreach($who in @($sid,([Security.Principal.SecurityIdentifier]::new('S-1-5-18')),([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')))){
    $rule=[Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
    $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $dir -AclObject $acl
$original=[Environment]::GetEnvironmentVariable('MYSQL_PWD')
try{
    $env:MYSQL_PWD=$credential.GetNetworkCredential().Password
    $argsDb=@('--protocol=TCP','--host=127.0.0.1',('--port='+$port),('--user='+$credential.UserName))
    $id=& mysql.exe @argsDb -D $db --batch --skip-column-names -e "SELECT @@server_uuid WHERE @@server_id=$serverId AND @@port=$internalPort"
    if($LASTEXITCODE -ne 0 -or $id -ne $expected){throw 'Source identity mismatch'}
    $auditedQuery="SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND (data_type IN ('blob','mediumblob','tinyblob','longblob') OR column_name REGEXP 'biometric|embedding|face_|^face$|portrait|avatar'); SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND (table_type<>'BASE TABLE' OR engine<>'InnoDB'); SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE();"
    $scope=@(& mysql.exe @argsDb -D $db --batch --skip-column-names -e $auditedQuery)
    if($LASTEXITCODE -ne 0 -or $scope.Count -ne 3 -or $scope[0] -ne '0' -or $scope[1] -ne '0'){throw 'Snapshot scope changed; inspect metadata before export'}
    $sql=Join-Path $dir 'stage2.sql'
    # Result-file keeps native bytes on Windows. Credentials never enter command arguments.
    & mysqldump.exe @argsDb --single-transaction --quick --order-by-primary --skip-lock-tables --no-tablespaces --set-gtid-purged=OFF --column-statistics=0 --hex-blob --default-character-set=utf8mb4 --skip-dump-date @objectOptions --result-file=$sql --databases $db
    if($LASTEXITCODE -ne 0){throw 'Backup did not finish; the incomplete directory is preserved for diagnosis'}
    $manifest=[ordered]@{schema=$db;sourceUuid=$id;sourcePort=$port;sourceServerId=$serverId;endpoint=$Endpoint;tables=[int]$scope[2];capturedAt=(Get-Date -Format o);sqlSha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $sql).Hash.ToLowerInvariant();byteLength=(Get-Item -LiteralPath $sql).Length;scope='Only the enrolled Stage 2 MES schema. No other schemas, PostgreSQL, uploaded files or biometric data.'}
    $manifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir 'manifest.json') -Encoding utf8
    Write-Output $dir
} finally {[Environment]::SetEnvironmentVariable('MYSQL_PWD',$original)}
