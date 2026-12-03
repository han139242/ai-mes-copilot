param(
    [ValidateSet(5418,5181)][int]$Port=5418,
    [string]$RuntimeDirectory='D:\AI-MES-Stage2',
    [Parameter(Mandatory)][string]$EvidenceDirectory
)
$ErrorActionPreference='Stop'
$repository=Split-Path -Parent $PSScriptRoot
$evidence=(New-Item -ItemType Directory -Path $EvidenceDirectory -Force).FullName
$proofDirectory=Join-Path $evidence ((Get-Date -Format 'yyyyMMdd-HHmmssfff')+"-$Port-javafx")
$null=New-Item -ItemType Directory -Path $proofDirectory
$login=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'operations/rehearsal-login.clixml')
if($login -isnot [PSCredential] -or $login.UserName -ne 'admin'){throw 'JavaFX snapshot requires its authorized local administrator credential'}
$oldPassword=[Environment]::GetEnvironmentVariable('COURSE_LOGIN_PASSWORD','Process')
$env:COURSE_LOGIN_PASSWORD=$login.GetNetworkCredential().Password
$env:JAVA_HOME='C:\Program Files\Java\jdk-21'
try{
    $java=Join-Path $repository 'workspace/idea/ems'
    $pom=Join-Path $repository 'services/course-demo/javafx/pom.xml'
    $log=Join-Path $proofDirectory 'viewer.log'
    Push-Location -LiteralPath $java
    try{
        & .\mvnw.cmd -o -q -f $pom ("-Dcourse.viewer.args=--base=http://127.0.0.1:$Port --snapshot-dir="+$proofDirectory) compile javafx:run *> $log
        if($LASTEXITCODE){throw 'JavaFX snapshot failed; see the viewer log'}
    }finally{Pop-Location}
}finally{[Environment]::SetEnvironmentVariable('COURSE_LOGIN_PASSWORD',$oldPassword,'Process')}
$data=Get-Content -Raw -LiteralPath (Join-Path $proofDirectory 'course-javafx.json') | ConvertFrom-Json -DateKind String
$csv=@(Import-Csv -LiteralPath (Join-Path $proofDirectory 'course-javafx-shift.csv'))
if($csv.Count -ne 1){throw 'Expected one exported shift summary row'}
$station=[long]$data.station.id
if($station -lt 1){throw 'Invalid station in JavaFX result'}
$start=[DateTime]::ParseExact([string]$data.start,'yyyy-MM-ddTHH:mm:ss',$null)
$end=[DateTime]::ParseExact([string]$data.end,'yyyy-MM-ddTHH:mm:ss',$null)
$sql="SELECT @@server_id,COUNT(*),COALESCE(SUM(qualified_quantity),0),COALESCE(SUM(defect_quantity),0) FROM mfg_work_report WHERE audit_status='APPROVED' AND deleted_flag=0 AND station_id=$station AND report_time >= '"+$start.ToString('yyyy-MM-dd HH:mm:ss')+"' AND report_time < '"+$end.ToString('yyyy-MM-dd HH:mm:ss')+"'"
. (Join-Path $PSScriptRoot 'load-stage2-native-mysql.ps1') -RuntimeDirectory $RuntimeDirectory -NetworkMode host -PrimaryOnly
$oldMysql=[Environment]::GetEnvironmentVariable('MYSQL_PWD','Process')
try{
    $env:MYSQL_PWD=$env:DB_PASSWORD
    $row=mysql.exe --protocol=TCP -h 127.0.0.1 -P 3357 -u $env:DB_USERNAME -D mes_lamp_stage2_20261108 -N -B -e $sql
    if($LASTEXITCODE){throw 'Independent primary aggregate failed'}
}finally{[Environment]::SetEnvironmentVariable('MYSQL_PWD',$oldMysql,'Process')}
$values=$row -split '\t'
if($values.Count -ne 4 -or [int]$values[0] -ne 351 -or [int]$values[1] -ne [int]$data.reportCount -or
    [decimal]$values[2] -ne [decimal]$data.qualifiedQuantity -or [decimal]$values[3] -ne [decimal]$data.defectQuantity -or
    [int]$csv[0].'报工笔数' -ne [int]$values[1] -or [decimal]$csv[0].'合格件数' -ne [decimal]$values[2] -or
    [decimal]$csv[0].'不良件数' -ne [decimal]$values[3] -or $csv[0].'工位' -cne $data.station.name -or $csv[0].'班次' -cne $data.shift.name -or
    $csv[0].'统计开始' -cne $data.start -or $csv[0].'统计结束' -cne $data.end){
    throw 'CSV/Java RMI response/primary SQL comparison failed'
}
$png=Get-Item -LiteralPath (Join-Path $proofDirectory 'course-javafx.png')
if($png.Length -lt 1024){throw 'Rendered JavaFX scene missing'}
[ordered]@{checkedAt=[DateTimeOffset]::Now.ToString('o');gateway="http://127.0.0.1:$Port";sourceServerId=351;shiftId=$data.shift.id;stationId=$station;shift=$data.shift.name;station=$data.station.name;start=$data.start;end=$data.end;approvedReports=[int]$values[1];qualified=[decimal]$values[2];defects=[decimal]$values[3];csvMatchesRmiAndSql=$true;screenshotSha256=(Get-FileHash -LiteralPath $png.FullName).Hash} | ConvertTo-Json |Set-Content -LiteralPath (Join-Path $proofDirectory 'verified.json') -Encoding utf8
Write-Host $proofDirectory
