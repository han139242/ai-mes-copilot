[CmdletBinding()]
param(
    [ValidateSet('operations','quality')][string]$Check='operations',
    [ValidateSet(5181,5418)][int]$Port=5181,
    [Parameter(Mandatory=$true)][string]$EvidenceDirectory,
    [string]$RuntimeDirectory='D:\AI-MES-Stage2',
    [switch]$RequireMaterials
)

$ErrorActionPreference='Stop'
$localLogin=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'operations/rehearsal-login.clixml')
if($localLogin -isnot [PSCredential]) { throw 'Invalid local rehearsal credential.' }
$origin="http://127.0.0.1:$Port"
$null=New-Item -ItemType Directory -Path $EvidenceDirectory -Force
$repository=Split-Path -Parent $PSScriptRoot
$saved=@{}
$environment=@{
    MES_STAGE2_RUNTIME=$RuntimeDirectory
    RUNTIME_LOGIN_USER=$localLogin.UserName
    RUNTIME_LOGIN_PASSWORD=$localLogin.GetNetworkCredential().Password
}
if($Check -eq 'quality'){
    $native=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'native-mysql/client.clixml')
    if($native.Schema -ne 'mes_lamp_stage2_20261108' -or $native.App.UserName -ne 'stage2_native_app'){
        throw 'T13 requires the protected native Stage 2 database.'
    }
    $environment.COURSE_BENCH_ORIGIN=$origin
    $environment.COURSE_BENCH_MYSQL_PORT='3357'
    $environment.COURSE_BENCH_MYSQL_USER=$native.App.UserName
    $environment.COURSE_BENCH_MYSQL='D:\MySQL\MySQL Server 8.0\bin\mysql.exe'
    $environment.MYSQL_PWD=$native.App.GetNetworkCredential().Password
} else {
    $environment.COURSE_VERIFY_RABBIT_PORT='15673'
}
try {
    foreach($key in $environment.Keys){
        $saved[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
        [Environment]::SetEnvironmentVariable($key,$environment[$key],'Process')
    }
    if($Check -eq 'quality'){
        $script=Join-Path $repository 'services/course-demo/verify-quality-closure.mjs'
        & node $script (Join-Path $EvidenceDirectory 't13-quality.json') --stage2 --require-sql
    } else {
        $script=Join-Path $repository 'services/stage2-operations/verify.mjs'
        $arguments=@('--production','--require-replica')
        if($RequireMaterials){$arguments+='--require-materials'}
        $report=& node $script $origin @arguments
        if($LASTEXITCODE -eq 0){
            $report | Set-Content -LiteralPath (Join-Path $EvidenceDirectory 'stage2-operations.json') -Encoding utf8
            $report
        }
    }
    if($LASTEXITCODE){throw "Stage 2 $Check verification failed with exit code $LASTEXITCODE."}
} finally {
    foreach($key in $saved.Keys){[Environment]::SetEnvironmentVariable($key,$saved[$key],'Process')}
}
