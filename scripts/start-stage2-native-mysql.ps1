param([string]$RuntimeDirectory='D:\AI-MES-Stage2')
$ErrorActionPreference='Stop'
$dir=Join-Path $RuntimeDirectory 'native-mysql'
$path=Join-Path $dir 'operator.clixml'
$cfg=Join-Path (Split-Path -Parent $PSScriptRoot) 'services/stage2-native-mysql/compose.yaml'
$locker=[Threading.Mutex]::new($false,'Local\AiMesStage2NativeProvision')
$locked=$false
try{
    try{$locked=$locker.WaitOne([TimeSpan]::FromMinutes(3))}catch [Threading.AbandonedMutexException]{$locked=$true}
    if(-not $locked){throw 'Another operator is starting native MySQL'}
    if(-not(Test-Path -LiteralPath $path)){
        $names=@(& docker ps -a --format '{{.Names}}')
        $vols=@(& docker volume ls --format '{{.Name}}')
        if($LASTEXITCODE -ne 0 -or ($names -match '^stage2-native-mysql-(source|replica)$') -or ($vols -match '^stage2-native-mysql-(source|replica)-data$')){throw 'Cannot adopt existing MySQL volumes without matching private state'}
        [void](New-Item -ItemType Directory -Path $dir -Force)
        function Cred([string]$name){
            $bytes=New-Object byte[] 32
            $rand=[Security.Cryptography.RandomNumberGenerator]::Create()
            try{$rand.GetBytes($bytes)}finally{$rand.Dispose()}
            [PSCredential]::new($name,(ConvertTo-SecureString ([BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()) -AsPlainText -Force))
        }
        $state=[pscustomobject]@{RootSource=Cred 'root';RootReplica=Cred 'root';App=Cred 'stage2_native_app';Reader=Cred 'stage2_native_reader';Replication=Cred 'stage2_native_sync'}
        $state|Export-Clixml -LiteralPath $path
    }
    $state=Import-Clixml -LiteralPath $path
    $priorSource=[Environment]::GetEnvironmentVariable('STAGE2_NATIVE_SOURCE_ROOT')
    $priorReplica=[Environment]::GetEnvironmentVariable('STAGE2_NATIVE_REPLICA_ROOT')
    try{
        $env:STAGE2_NATIVE_SOURCE_ROOT=$state.RootSource.GetNetworkCredential().Password
        $env:STAGE2_NATIVE_REPLICA_ROOT=$state.RootReplica.GetNetworkCredential().Password
        foreach($node in @('source','replica')){
            & docker compose -f $cfg up -d --wait --wait-timeout 110 $node
            if($LASTEXITCODE -ne 0){throw ('Native candidate did not become healthy: '+$node)}
        }
    }finally{
        [Environment]::SetEnvironmentVariable('STAGE2_NATIVE_SOURCE_ROOT',$priorSource)
        [Environment]::SetEnvironmentVariable('STAGE2_NATIVE_REPLICA_ROOT',$priorReplica)
    }
}finally{if($locked){$locker.ReleaseMutex()};$locker.Dispose()}
