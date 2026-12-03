param(
    [string]$RuntimeDirectory='D:\AI-MES-Stage2',
    [ValidateSet('host','docker-host','same-network')][string]$NetworkMode='host',
    [switch]$PrimaryOnly
)
$nativeClient=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'native-mysql/client.clixml') -ErrorAction Stop
if($nativeClient.Schema -ne 'mes_lamp_stage2_20261108' -or $nativeClient.SourceUuid -notmatch '^[0-9a-f-]{36}$' -or
   $nativeClient.App.UserName -ne 'stage2_native_app' -or $nativeClient.Reader.UserName -ne 'stage2_native_reader'){
    throw 'Native Stage 2 client credentials are invalid'
}
$primaryEndpoint=switch($NetworkMode){'same-network'{'mysql-source:3306'} 'docker-host'{'host.docker.internal:3357'} default{'127.0.0.1:3357'}}
$readEndpoint=switch($NetworkMode){'same-network'{'mysql-replica:3306'} 'docker-host'{'host.docker.internal:3358'} default{'127.0.0.1:3358'}}
$dbOpts='serverTimezone=Asia/Shanghai&characterEncoding=utf8&sslMode=PREFERRED&allowPublicKeyRetrieval=true&connectTimeout=1000&socketTimeout=8000'
$env:DB_URL='jdbc:mysql://'+$primaryEndpoint+'/'+$nativeClient.Schema+'?'+$dbOpts
$env:DB_USERNAME=$nativeClient.App.UserName
$env:DB_PASSWORD=$nativeClient.App.GetNetworkCredential().Password
$env:MES_COURSE_REPLICA_ENABLED=if($PrimaryOnly){'false'}else{'true'}
$env:MES_COURSE_REPLICA_MODE='native'
$env:MES_COURSE_REPLICA_EXPECTED_SERVER_ID='352'
$env:MES_COURSE_REPLICA_SOURCE_UUID=$nativeClient.SourceUuid
$env:MES_COURSE_REPLICA_URL='jdbc:mysql://'+$readEndpoint+'/'+$nativeClient.Schema+'?'+$dbOpts
$env:MES_COURSE_REPLICA_USERNAME=$nativeClient.Reader.UserName
$env:MES_COURSE_REPLICA_PASSWORD=$nativeClient.Reader.GetNetworkCredential().Password
Remove-Variable nativeClient,primaryEndpoint,readEndpoint,dbOpts
