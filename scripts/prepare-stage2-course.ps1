[CmdletBinding()]
param(
    [string]$RuntimeDirectory='D:\AI-MES-Stage2',
    [ValidateSet(5181,5418)][int]$Port=5181,
    [ValidateSet('all','baseline','proof','teacher')][string]$Scenario='all',
    [switch]$Apply
)

$ErrorActionPreference='Stop'
$zone=[TimeZoneInfo]::FindSystemTimeZoneById('China Standard Time')
$day=[TimeZoneInfo]::ConvertTime([DateTimeOffset]::UtcNow,$zone).ToString('yyyyMMdd')
$base="http://127.0.0.1:$Port"
$rehearsals=Join-Path $RuntimeDirectory 'operations/rehearsals'
$baseline="lamp-order-rehearsal-5181-$day-baseline"
$scenarios=if ($Scenario -eq 'all') {@('baseline','teacher')} else {@($Scenario)}
if (!$Apply) {
    [pscustomobject]@{date=$day; entrance=$base; intendedStages=$scenarios; databaseServer=351; preview=$true}
    return
}

$runtime=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'mes-runtime.clixml')
$native=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'native-mysql/client.clixml')
$login=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'operations/rehearsal-login.clixml')
if ($login -isnot [PSCredential] -or $runtime.Database -ne 'mes_lamp_stage2_20261108' -or
    $native.Schema -ne $runtime.Database -or $native.App.UserName -ne 'stage2_native_app') {
    throw 'Unexpected stage 2 or rehearsal configuration.'
}
$mysqlHome=Join-Path 'D:\MySQL\MySQL Server 8.0' 'bin'
$runner=Join-Path $PSScriptRoot 'run_lamp_order_rehearsal.py'
$allArgs=@('--stage2-demo','--database',$runtime.Database,'--port','3357','--api-base',$base,
    '--state-directory',$rehearsals,'--apply')
$variableNames='MYSQL_BIN','MYSQL_USER','MYSQL_PWD','RUNTIME_LOGIN_USER','RUNTIME_LOGIN_PASSWORD','PYTHONUTF8'
$previous=@{}
foreach($key in $variableNames) {
    $previous[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
}
$mutex=[Threading.Mutex]::new($false,'Local\AiMes5181CourseRehearsal')
$locked=$false
try {
    try {$locked=$mutex.WaitOne([TimeSpan]::Zero)}
    catch [Threading.AbandonedMutexException] {$locked=$true}
    if(!$locked){throw 'A local MES rehearsal is already running.'}
    $env:MYSQL_BIN=$mysqlHome
    $env:MYSQL_USER=$native.App.UserName
    $env:MYSQL_PWD=$native.App.GetNetworkCredential().Password
    $env:RUNTIME_LOGIN_USER=$login.UserName
    $env:RUNTIME_LOGIN_PASSWORD=$login.GetNetworkCredential().Password
    $env:PYTHONUTF8='1'
    foreach($item in $scenarios) {
        $key="lamp-order-rehearsal-5181-$day-$item"
        $stateArgs=@('--run-key',$key)
        if($item -eq 'baseline') {
            python -X utf8 $runner @allArgs @stateArgs --stage prepare
            if($LASTEXITCODE){throw "Preparation failed for $key."}
        } else {
            $stateArgs+=@('--reuse-preparation',$baseline)
        }
        python -X utf8 $runner @allArgs @stateArgs --stage purchase
        if($LASTEXITCODE){throw "Purchase rehearsal failed for $key."}
        if($item -ne 'baseline'){$stateArgs+='--pause-before-final-audit'}
        python -X utf8 $runner @allArgs @stateArgs --stage production
        if($LASTEXITCODE){throw "Production rehearsal failed for $key."}
        $path=Join-Path (Join-Path $rehearsals $key) 'result.json'
        $status=Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
        [pscustomobject]@{scenario=$item; productionOrderId=$status.productionOrderId;
            rootWorkOrderId=$status.rootWorkOrderId; pendingReport=$status.pendingCourseReport; record=$path}
    }
} finally {
    foreach($variable in $variableNames) {
        [Environment]::SetEnvironmentVariable($variable,$previous[$variable],'Process')
    }
    if($locked){$mutex.ReleaseMutex()}
    $mutex.Dispose()
}
