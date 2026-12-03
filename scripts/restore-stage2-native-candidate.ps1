param([Parameter(Mandatory)][string]$Snapshot,[Parameter(Mandatory)][string]$Evidence,
      [ValidateSet('initialize','verify')][string]$Action='verify',[string]$RuntimeDirectory='D:\AI-MES-Stage2')
$ErrorActionPreference='Stop'
$dir=Join-Path $RuntimeDirectory 'native-mysql'
$state=Import-Clixml -LiteralPath (Join-Path $dir 'operator.clixml')
$old=@{}
foreach($k in @('STAGE2_NATIVE_APP','STAGE2_NATIVE_READER','STAGE2_NATIVE_SYNC')){$old[$k]=[Environment]::GetEnvironmentVariable($k)}
try{
    $env:STAGE2_NATIVE_APP=$state.App.GetNetworkCredential().Password
    $env:STAGE2_NATIVE_READER=$state.Reader.GetNetworkCredential().Password
    $env:STAGE2_NATIVE_SYNC=$state.Replication.GetNetworkCredential().Password
    & python.exe (Join-Path $PSScriptRoot 'stage2_native_mysql.py') $Action --snapshot $Snapshot --evidence $Evidence
    if($LASTEXITCODE -ne 0){throw 'Native candidate verification failed, no production routing was changed'}
    $report=Get-Content -Raw -Encoding utf8 -LiteralPath $Evidence|ConvertFrom-Json
    [PSCustomObject]@{Schema=$report.schema;SourceUuid=$report.newSource.uuid;ReplicaUuid=$report.newReplica.uuid;App=$state.App;Reader=$state.Reader} | Export-Clixml -LiteralPath (Join-Path $dir 'client.clixml')
}finally{foreach($item in $old.GetEnumerator()){[Environment]::SetEnvironmentVariable($item.Key,$item.Value)}}
