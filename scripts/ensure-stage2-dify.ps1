param([switch]$StartExisting)
$ErrorActionPreference='Stop'
$project='mes-stage2-dify'
$components=@('redis','postgres','sandbox','api','worker','web')
$info=@{}
foreach($name in $components){
    $container="$project-$name-1"
    $metadata=(docker inspect $container 2>$null | ConvertFrom-Json)[0]
    if($LASTEXITCODE -or $metadata.Config.Labels.'com.docker.compose.project' -ne $project -or $metadata.Config.Labels.'com.docker.compose.service' -ne $name){
        throw "Original Dify component identity unavailable: $name"
    }
    $info[$name]=$metadata
}
function Start-Original([string]$Name){
    if(!$info[$Name].State.Running){
        if(!$StartExisting){throw "Original Dify component is stopped: $Name"}
        docker start "$project-$Name-1" | Out-Null
        if($LASTEXITCODE){throw "Could not start original Dify $Name"}
    }
}
foreach($name in 'redis','postgres'){Start-Original $name}
$pg="$project-postgres-1"
for($i=0;$i -lt 35;$i++){
    $null=docker exec $pg pg_isready 2>$null
    if(!$LASTEXITCODE){break}
    Start-Sleep 1
}
if($LASTEXITCODE){throw 'Original Dify database is unavailable'}
if(!$info.worker.State.Running -and $StartExisting){
    $argsRedis=$info.redis.Config.Cmd
    $index=[array]::IndexOf($argsRedis,'--requirepass')
    if($index -lt 0 -or !$argsRedis[$index+1]){throw 'Original Redis runtime authentication unavailable'}
    $previous=[Environment]::GetEnvironmentVariable('REDISCLI_AUTH','Process')
    try{
        $env:REDISCLI_AUTH=$argsRedis[$index+1]
        $raw=@(docker exec -e REDISCLI_AUTH "$project-redis-1" redis-cli --raw INFO keyspace)
        if($LASTEXITCODE -or $raw -notcontains '# Keyspace'){throw 'Dify broker state unavailable'}
        $lua="local cur='0';local n=0;repeat local r=redis.call('SCAN',cur,'COUNT',100);cur=r[1];for _,k in ipairs(r[2]) do local t=redis.call('TYPE',k).ok;if t=='list' then n=n+redis.call('LLEN',k) elseif string.find(k,'unacked',1,true) then if t=='zset' then n=n+redis.call('ZCARD',k) elseif t=='hash' then n=n+redis.call('HLEN',k) end end end until cur=='0';return n"
        foreach($line in $raw){
            if($line -notmatch '^db(\d+):'){continue}
            $dbIndex=$Matches[1]
            $pending=docker exec -e REDISCLI_AUTH "$project-redis-1" redis-cli --raw -n $dbIndex EVAL $lua 0
            if($LASTEXITCODE -or [string]$pending -ne '0'){throw 'Dify broker has pending or unacknowledged tasks; inspect before replay'}
        }
    }finally{[Environment]::SetEnvironmentVariable('REDISCLI_AUTH',$previous,'Process')}
    $pgUser=($info.postgres.Config.Env|Where-Object {$_ -like 'POSTGRES_USER=*'}) -replace '^POSTGRES_USER='
    if(!$pgUser){$pgUser='postgres'}
    $database=($info.api.Config.Env|Where-Object {$_ -like 'DB_DATABASE=*'}) -replace '^DB_DATABASE='
    if(!$database){$database='dify'}
    $pending=docker exec $pg psql -U $pgUser -d $database -Atqc "SELECT count(*) FROM workflow_runs WHERE status IN ('running','pending','scheduled','queued','paused')"
    if($LASTEXITCODE -or [string]$pending -ne '0'){throw 'Dify database has unfinished workflows, or the workflow state could not be verified'}
}
foreach($name in 'sandbox','api','worker','web'){Start-Original $name}
$deadline=[DateTime]::UtcNow.AddSeconds(85)
do {
    try{
        $health=Invoke-RestMethod 'http://127.0.0.1:8297/health' -TimeoutSec 3
        $web=Invoke-WebRequest 'http://127.0.0.1:8296/' -TimeoutSec 4 -SkipHttpErrorCheck -MaximumRedirection 0 -ErrorAction SilentlyContinue
        if($health.status -eq 'ok' -and $web.StatusCode -in 200,301,302,307,308){
            Write-Host "Original Dify engine ready, version $($health.version)"
            return
        }
    }catch{}
    Start-Sleep -Milliseconds 700
}until([DateTime]::UtcNow -ge $deadline)
throw 'Original Dify API or web endpoint did not become ready'
