param(
    [ValidateSet('Check','StartCore','Start','Resume','StopIngress')][string]$Action='Check',
    [ValidateSet('Candidate','Production')][string]$Slot='Candidate',
    [string]$RuntimeDirectory='D:\AI-MES-Stage2',
    [string]$ReleaseFile,
    [switch]$NoCloud,
    [switch]$EnableScheduling
)
$ErrorActionPreference='Stop'
if($EnableScheduling -and ($Slot -ne 'Production' -or $Action -ne 'Resume')){
    throw 'Background scheduling can only be enabled by resuming an active Production release.'
}
$runtime=Join-Path $RuntimeDirectory 'operations'
$pointer=Join-Path $runtime ("native-"+$Slot.ToLowerInvariant()+"-release.json")
$schedulerMarker=Join-Path $runtime 'native-production-schedulers.json'
if(!$ReleaseFile) {
    if(!(Test-Path -LiteralPath $pointer -PathType Leaf)){throw "No published $Slot release. Supply the validated release.json path."}
    $ReleaseFile=(Get-Content -Raw -LiteralPath $pointer | ConvertFrom-Json).release
}
$release=(Get-Item -LiteralPath $ReleaseFile -ErrorAction Stop).FullName
$manifest=Get-Content -Raw -LiteralPath $release | ConvertFrom-Json
if($manifest.version -ne 1 -or $manifest.jarSha256 -notmatch '^[0-9a-f]{64}$'){throw 'Invalid container release descriptor'}
foreach($item in @(@($manifest.backendImage,$manifest.backendId),@($manifest.webImage,$manifest.webId))) {
    $actual=docker image inspect --format '{{.Id}}' $item[0] 2>$null
    if($LASTEXITCODE -or $actual -ne $item[1]){throw 'Published image identity differs from the release descriptor'}
}
$env:MES_HTTP_PORT=if($Slot -eq 'Production'){'5181'}else{'5418'}
$env:MES_HTTPS_PORT=if($Slot -eq 'Production'){'5443'}else{'15443'}
$deployment=Join-Path (Split-Path -Parent $release) 'deployment/production/compose.yaml'
. (Join-Path $PSScriptRoot 'load-stage2-mes-environment.ps1') -RuntimeDirectory $RuntimeDirectory -OperationsNode worker -NoCloud:$NoCloud
. (Join-Path $PSScriptRoot 'load-stage2-native-mysql.ps1') -RuntimeDirectory $RuntimeDirectory -NetworkMode same-network
if($env:DB_URL -notlike 'jdbc:mysql://mysql-source:3306/mes_lamp_stage2_20261108?*' -or
   $env:MES_COURSE_REPLICA_URL -notlike 'jdbc:mysql://mysql-replica:3306/mes_lamp_stage2_20261108?*' -or
   $env:MES_COURSE_REPLICA_SOURCE_UUID -notmatch '^[a-fA-F0-9-]{36}$' -or $env:MES_COURSE_REPLICA_EXPECTED_SERVER_ID -ne '352'){
    throw 'Candidate must use its pinned native source and replica'
}
$scheduling=$false
if($Slot -eq 'Production' -and $Action -in 'Start','Resume' -and
    ($EnableScheduling -or (Test-Path -LiteralPath $schedulerMarker -PathType Leaf))){
    if(!(Test-Path -LiteralPath $pointer -PathType Leaf)){throw 'Publish and validate Production before enabling scheduling.'}
    $published=Get-Content -Raw -LiteralPath $pointer | ConvertFrom-Json
    if($published.slot -ne 'Production' -or $published.http -ne 5181){throw 'Unexpected Production release pointer.'}
    if(!$EnableScheduling){
        $marker=Get-Content -Raw -LiteralPath $schedulerMarker | ConvertFrom-Json
        if($marker.schema -ne 'mes_lamp_stage2_20261108' -or $marker.sourceUuid -ne $env:MES_COURSE_REPLICA_SOURCE_UUID -or
           $marker.serverId -ne 351){throw 'Production scheduler enrollment does not match the native primary.'}
    } else {
        $ports=@(docker ps --filter 'label=com.docker.compose.project=stage2-mes-production' `
            --filter 'label=com.docker.compose.service=gateway' --format '{{.Ports}}')
        if($LASTEXITCODE -or !($ports -match '127\.0\.0\.1:5181->8080/tcp')){
            throw 'The native gateway must already serve the original port 5181.'
        }
        $probe=Invoke-WebRequest 'http://127.0.0.1:5181/_gateway-ready' -UseBasicParsing -TimeoutSec 5
        if($probe.StatusCode -ne 200){throw 'The native Production gateway is not ready.'}
    }
    $legacyPorts=@([int]$stage2State.BackendPort,8189,8190,8191)
    $listeners=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if($listeners | Where-Object {$_.Port -in $legacyPorts}){throw 'A legacy Stage 2 writer is still listening. Scheduling is not enabled.'}
    $savedPassword=$env:MYSQL_PWD
    $env:MYSQL_PWD=$env:DB_PASSWORD
    try {
        $identity=@(docker exec --env MYSQL_PWD stage2-native-mysql-source mysql --protocol=TCP --host=127.0.0.1 `
            --user=$env:DB_USERNAME --batch --skip-column-names --execute 'SELECT @@server_uuid, @@server_id, @@read_only, @@super_read_only' 2>$null)
        $expected=$env:MES_COURSE_REPLICA_SOURCE_UUID+"`t351`t0`t0"
        if($LASTEXITCODE -or $identity.Count -ne 1 -or $identity[0] -ne $expected){
            throw 'A scheduler can only run on the live enrolled writable MySQL primary 351.'
        }
    } finally { $env:MYSQL_PWD=$savedPassword }
    $scheduling=$true
}
# Distinct signing keys keep revoked sessions from the preceding Redis store invalid.
$key=[Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($env:JWT_SECRET))
try {$env:JWT_SECRET=[Convert]::ToBase64String($key.ComputeHash([Text.Encoding]::UTF8.GetBytes('stage2-native-session-v1')))} finally {$key.Dispose()}
$env:PRIVATE_ASSISTANT_URL='http://host.docker.internal:8091'
if($env:AI_ENABLED -eq 'true'){$env:AI_API_URL=$env:PRIVATE_ASSISTANT_URL+'/internal/model/v1/chat/completions'}
$env:MES_BACKEND_IMAGE=$manifest.backendImage
$env:MES_WEB_IMAGE=$manifest.webImage
$phoneKeys=@('PHONE_CRYPTO_ACTIVE_KEY_ID','PHONE_CRYPTO_KEY_IDS','PHONE_LOOKUP_HMAC_KEY')
foreach($id in $env:PHONE_CRYPTO_KEY_IDS.Split(',')){
    if($id.Trim() -notmatch '^[A-Za-z0-9_-]+$'){throw 'Invalid registered telephone data key name'}
    $phoneKeys+='PHONE_CRYPTO_KEY_'+$id.Trim().ToUpperInvariant().Replace('-','_')
}
if($env:PHONE_CRYPTO_LEGACY_READ_ENABLED){$phoneKeys+='PHONE_CRYPTO_LEGACY_READ_ENABLED'}
# Only variable names enter this override. Values are inherited at container creation.
$override=@('services:')
foreach($service in 'app-a','app-b','worker'){
    $override+=("  "+$service+":");$override+='    environment:'
    foreach($name in $phoneKeys){
        if(![Environment]::GetEnvironmentVariable($name,'Process')){throw ("Missing registered telephone data key "+$name)}
        $override+='      '+$name+': ${'+$name+':?existing key required}'
    }
    if($scheduling -and $service -eq 'worker'){
        foreach($job in 'NOTIFICATION','ALERT','ANOMALY','AUTOMATION','TASK'){
            $override+='      MES_'+$job+'_SCHEDULING_ENABLED: "true"'
        }
        $override+='      AI_ENABLED: "false"'
    }
    $paths=@(@('mes-files/uploads','/srv/mes/uploads'),@('mes-files/temp','/srv/mes/temp'))
    $mounts=@()
    foreach($entry in $paths){
        $original=Join-Path $RuntimeDirectory $entry[0]
        if(Test-Path -LiteralPath $original -PathType Container){
            $bind=(Get-Item -LiteralPath $original).FullName.Replace('\','/').Replace("'","''")
            $mounts+="      - type: bind"; $mounts+="        source: '$bind'";$mounts+='        target: '+$entry[1]
        }
    }
    if($mounts){$override+='    volumes:';$override+=$mounts}
}
if($Slot -eq 'Production'){
    docker volume inspect ai-mes-stage2-operations_https --format '{{.Name}}' | Out-Null
    if($LASTEXITCODE){throw 'Existing HTTPS trust volume unavailable'}
    $override+=@('volumes:','  tls:','    external: true','    name: ai-mes-stage2-operations_https')
}
$overrideFile=Join-Path $runtime ("native-"+$Slot.ToLowerInvariant()+"-env.yml")
$override | Set-Content -LiteralPath $overrideFile -Encoding utf8
$compose=@('compose','-p','stage2-mes-production','-f',$deployment,'-f',$overrideFile)
& docker @compose config --quiet
if($LASTEXITCODE){throw 'Deployment configuration check failed'}
if($Action -eq 'StopIngress'){
    & docker @compose stop https gateway
    if($LASTEXITCODE){throw 'Could not stop the new ingress'}
    return
}
if($Action -in 'Check','Start','Resume'){
    & (Join-Path $PSScriptRoot 'test-stage2-publish-ports.ps1') -Port @([int]$env:MES_HTTP_PORT,[int]$env:MES_HTTPS_PORT) -AllowRunningSlot
}
if($Action -in 'Check','StartCore','Start','Resume'){
    $managementPorts=@()
    foreach($entry in @(@('MES_RABBIT_ADMIN_PORT',15673),@('MES_NEO_HTTP_PORT',17474),@('MES_NEO_BOLT_PORT',17687))){
        $number=[Environment]::GetEnvironmentVariable($entry[0],'Process')
        if(!$number){$number=$entry[1]}
        $managementPorts+=[int]$number
    }
    & (Join-Path $PSScriptRoot 'test-stage2-publish-ports.ps1') -Port $managementPorts -AllowRunningSlot
}
if($Action -eq 'Check'){
    Write-Host "Validated $Slot release with pinned native database and original assistant"
    return
}
if($Action -eq 'StartCore'){
    & docker @compose up -d --wait --wait-timeout 150 redis memcached rabbitmq neo4j
    if($LASTEXITCODE){throw 'Isolated middleware failed to start'}
    return
}
foreach($service in 'worker','app-a','app-b'){
    & docker @compose up -d --wait --wait-timeout 180 $service
    if($LASTEXITCODE){throw "Readiness failed for $service. Existing ingress is unchanged"}
}
& docker @compose up -d --wait --wait-timeout 90 gateway https
if($LASTEXITCODE){throw 'Container readiness failed; the previously active release pointer is unchanged'}
$base='http://127.0.0.1:'+$env:MES_HTTP_PORT
$page=Invoke-WebRequest "$base/" -UseBasicParsing -TimeoutSec 5
if($page.StatusCode -ne 200 -or $page.Content -notmatch '/assets/.+\.js' -or $page.Content -match '/@vite/client'){throw 'Compiled entry unavailable'}
$nodes=[Collections.Generic.HashSet[string]]::new()
foreach($attempt in 1..12){
    $code=0; $node=''
    try {
        $res=Invoke-WebRequest "$base/api/auth/info" -UseBasicParsing -TimeoutSec 3
        $code=[int]$res.StatusCode
        $node=[string](@($res.Headers['X-MES-Instance'])[0])
    } catch {
        $resp=$_.Exception.Response
        if($resp){
            $code=[int]$resp.StatusCode
            if($resp.Headers){
                $vals=$null
                if($resp.Headers.PSObject.Methods['TryGetValues'] -and $resp.Headers.TryGetValues('X-MES-Instance',[ref]$vals)){
                    $node=[string](@($vals)[0])
                } else {
                    $node=[string](@($resp.Headers['X-MES-Instance'])[0])
                }
            }
        }
    }
    if($code -eq 401 -and $node -in 'app-a','app-b'){$null=$nodes.Add($node)}
    if($nodes.Count -eq 2){break}
}
if($nodes.Count -ne 2){throw 'Gateway did not reach both independently running application nodes'}
$wsdl=Invoke-WebRequest "$base/course-soap/batch-trace.wsdl" -UseBasicParsing -TimeoutSec 5
if($wsdl.StatusCode -ne 200 -or $wsdl.Content -notmatch 'GetBatchTrace'){throw 'Worker WSDL is not ready'}
$health=Invoke-RestMethod "$base/dify-api/health" -TimeoutSec 5
if($health.status -ne 'ok'){throw 'Dify is not ready'}
$now=[DateTimeOffset]::Now.ToString('o')
$record=[ordered]@{slot=$Slot;release=$release;verifiedAt=$now;nodes=@('app-a','app-b');http=$env:MES_HTTP_PORT;https=$env:MES_HTTPS_PORT;dify=$health.status}
$tempPointer=$pointer+'.'+[Guid]::NewGuid().ToString('n')+'.tmp'
$record | ConvertTo-Json | Set-Content -LiteralPath $tempPointer -Encoding utf8
Move-Item -LiteralPath $tempPointer -Destination $pointer -Force
if($EnableScheduling){
    $enrollment=[ordered]@{schema='mes_lamp_stage2_20261108';sourceUuid=$env:MES_COURSE_REPLICA_SOURCE_UUID;serverId=351;enabledAt=$now}
    $tempMarker=$schedulerMarker+'.'+[Guid]::NewGuid().ToString('n')+'.tmp'
    $enrollment | ConvertTo-Json | Set-Content -LiteralPath $tempMarker -Encoding utf8
    Move-Item -LiteralPath $tempMarker -Destination $schedulerMarker -Force
}
Write-Host "Ready at $base/ and https://localhost:$($env:MES_HTTPS_PORT)/"
