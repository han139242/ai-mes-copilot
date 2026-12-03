param([string]$RuntimeDirectory='D:\AI-MES-Stage2')
$projectionCredentials = Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'replica\reader.clixml') -ErrorAction Stop
if($projectionCredentials.SourceUuid -notmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
   $projectionCredentials.Reader -isnot [PSCredential] -or $projectionCredentials.Reader.UserName -ne 'stage2_projection_reader'){
    throw 'Saved read-only projection identity or credential is invalid'
}
$projectionPassword=$projectionCredentials.Reader.GetNetworkCredential().Password
if([string]::IsNullOrEmpty($projectionPassword)){throw 'The projection reader credential is empty'}
$env:MES_COURSE_REPLICA_ENABLED='true'
$env:MES_COURSE_REPLICA_MODE='projection'
$env:MES_COURSE_REPLICA_SOURCE_UUID=$projectionCredentials.SourceUuid
$env:MES_COURSE_REPLICA_EXPECTED_SERVER_ID='349'
$env:MES_COURSE_REPLICA_URL='jdbc:mysql://127.0.0.1:3349/mes_lamp_stage2_20261108?serverTimezone=Asia/Shanghai&sslMode=DISABLED&allowPublicKeyRetrieval=true&connectTimeout=900&socketTimeout=5000'
$env:MES_COURSE_REPLICA_USERNAME=$projectionCredentials.Reader.UserName
$env:MES_COURSE_REPLICA_PASSWORD=$projectionPassword
Remove-Variable projectionPassword,projectionCredentials
