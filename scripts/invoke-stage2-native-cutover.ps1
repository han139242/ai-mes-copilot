param(
    [Parameter(Mandatory)][ValidateSet('Compare','Freeze','Merge','Release')][string]$Action,
    [Parameter(Mandatory)][string]$SnapshotDirectory,
    [Parameter(Mandatory)][string]$CandidateEvidence,
    [ValidatePattern('^[A-Za-z0-9-]{1,60}$')][string]$Window,
    [string]$Report,
    [ValidateRange(60,1200)][int]$LeaseSeconds=600,
    [switch]$ApplicationsFenced,
    [string]$RuntimeDirectory='D:\AI-MES-Stage2'
)
$ErrorActionPreference='Stop'
if($Action -ne 'Compare' -and (-not $ApplicationsFenced -or -not $Window)){
    throw 'A named, coordinated maintenance window and fenced application writers are required.'
}
$store=Join-Path $RuntimeDirectory 'native-mysql'
$controlRoot=Join-Path $store 'cutover'
$control=if($Window){Join-Path $controlRoot $Window}
if($Action -eq 'Release'){
    if(-not (Test-Path -LiteralPath (Join-Path $control 'ready.json'))){throw 'This window did not acquire the original read fence.'}
    [void](New-Item -Path (Join-Path $control 'release') -ItemType File -Force)
    return
}
if(($Action -in @('Merge','Compare')) -and (-not $Report -or (Test-Path -LiteralPath $Report))){
    throw 'Supply a new evidence file for the result. Previous comparisons are retained.'
}
$state=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'mes-runtime.clixml')
if($state.DatabasePort -ne 3307 -or $state.Database -ne 'mes_lamp_stage2_20261108'){throw 'Original runtime enrollment changed.'}
$candidate=Import-Clixml -LiteralPath (Join-Path $store 'client.clixml')
$privateLib=Join-Path $RuntimeDirectory 'replica/python-lib'
$vars=@('NATIVE_APP_USER','NATIVE_APP_PASSWORD','ORIG_APP_USER','ORIG_APP_PASSWORD','PYTHONPATH','PYTHONDONTWRITEBYTECODE')
$before=@{}
foreach($name in $vars){$before[$name]=[Environment]::GetEnvironmentVariable($name)}
try{
    $env:NATIVE_APP_USER=$candidate.App.UserName
    $env:NATIVE_APP_PASSWORD=$candidate.App.GetNetworkCredential().Password
    $env:ORIG_APP_USER=$state.DbCredential.UserName
    $env:ORIG_APP_PASSWORD=$state.DbCredential.GetNetworkCredential().Password
    $env:PYTHONPATH=if($before['PYTHONPATH']){$privateLib+[IO.Path]::PathSeparator+$before['PYTHONPATH']}else{$privateLib}
    $env:PYTHONDONTWRITEBYTECODE='1'
    $argsPy=@('--snapshot',$SnapshotDirectory,'--candidate-evidence',$CandidateEvidence)
    if($Action -eq 'Compare'){
        & python (Join-Path $PSScriptRoot 'stage2_native_drift.py') compare @argsPy --report $Report
    }else{
        $argsPy+=@('--control',$control,'--applications-fenced')
        if($Action -eq 'Freeze'){$argsPy+=@('--lease-seconds',$LeaseSeconds)}
        else{$argsPy+=@('--report',$Report)}
        & python (Join-Path $PSScriptRoot 'stage2_native_merge.py') $Action.ToLowerInvariant() @argsPy
    }
    if($LASTEXITCODE -ne 0){throw ('Native cutover '+$Action+' failed. No traffic switch was performed by this script.')}
}finally{
    foreach($name in $vars){[Environment]::SetEnvironmentVariable($name,$before[$name])}
}
