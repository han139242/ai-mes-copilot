param(
    [Parameter(Mandatory=$true)][ValidateSet('assistant','backend','frontend','app-a','app-b','worker')][string]$Service,
    [string]$RuntimeDirectory='D:\AI-MES-Stage2',
    [switch]$NoCloud
)
$ErrorActionPreference='Stop'
$repository=Split-Path -Parent $PSScriptRoot
$isOperationsNode = $Service -in @('app-a','app-b','worker')
$operations = @{}
if ($isOperationsNode) { $operations.OperationsNode = $Service }
. (Join-Path $PSScriptRoot 'load-stage2-mes-environment.ps1') -RuntimeDirectory $RuntimeDirectory -NoCloud:$NoCloud @operations
if($Service -ne 'assistant') { $env:PRIVATE_DEEPSEEK_TOOLS_KEY='' }
switch($Service) {
    'assistant' {
        if(-not $NoCloud -and $env:PRIVATE_DEEPSEEK_TOOLS_ENABLED -eq '1' -and -not $env:PRIVATE_DEEPSEEK_TOOLS_KEY) {
            $keyPath=Join-Path $RuntimeDirectory 'deepseek-tools-secret.clixml'
            if(Test-Path -LiteralPath $keyPath) {
                $credential=Import-Clixml -LiteralPath $keyPath
                if($credential.ApiKey -isnot [Security.SecureString]) { throw 'Expected a Windows user-encrypted DeepSeek tools credential.' }
                $env:PRIVATE_DEEPSEEK_TOOLS_KEY=([pscredential]::new('deepseek-tools',$credential.ApiKey)).GetNetworkCredential().Password
                $credential=$null
            }
        }
        Set-Location -LiteralPath (Join-Path $repository 'services\private-assistant')
        $env:PYTHONPATH=(Get-Location).Path
        & (Join-Path $RuntimeDirectory '.venv\Scripts\python.exe') -m uvicorn assistant.app:app --host 127.0.0.1 --port $stage2State.AssistantPort --no-access-log
    }
    { $_ -eq 'backend' -or $isOperationsNode } {
        $backend=Join-Path $repository 'workspace\idea\ems'
        $jar=Join-Path $RuntimeDirectory 'build\backend\ems-0.0.1-SNAPSHOT.jar'
        $releaseDirectory=Join-Path $RuntimeDirectory 'mes-release'
        if ($isOperationsNode) {
            $jar = Join-Path $RuntimeDirectory 'build\course-candidate\backend\ems-0.0.1-SNAPSHOT.jar'
            $releaseDirectory = Join-Path $releaseDirectory 'course-candidate'
        }
        if(-not (Test-Path -LiteralPath $jar)) { throw 'Build the backend first using the isolated stage-2 environment.' }
        New-Item -ItemType Directory -Path $releaseDirectory -Force | Out-Null
        $digest=(Get-FileHash -LiteralPath $jar -Algorithm SHA256).Hash.ToLowerInvariant()
        $release=Join-Path $releaseDirectory ('mes-'+$digest.Substring(0,16)+'.jar')
        if(-not (Test-Path -LiteralPath $release)) {
            $stagedRelease = Join-Path $releaseDirectory ([guid]::NewGuid().ToString() + '.jar.tmp')
            try {
                [IO.File]::Copy($jar, $stagedRelease)
                try { [IO.File]::Move($stagedRelease, $release) }
                catch [IO.IOException] { if (-not (Test-Path -LiteralPath $release)) { throw } }
            } finally {
                if (Test-Path -LiteralPath $stagedRelease) { Remove-Item -LiteralPath $stagedRelease }
            }
        }
        if((Get-FileHash -LiteralPath $release -Algorithm SHA256).Hash.ToLowerInvariant() -ne $digest) { throw 'Staged backend artifact checksum mismatch.' }
        Set-Location -LiteralPath $backend
        $vmOptions = @('-Xms128m','-Xmx768m')
        if ($isOperationsNode) {
            $vmOptions = @('-Xms64m','-Xmx288m','-XX:MaxMetaspaceSize=190m','-XX:ActiveProcessorCount=2',
                '-Djava.rmi.server.hostname=127.0.0.1','-Djava.rmi.server.useCodebaseOnly=true')
        }
        & (Join-Path $env:JAVA_HOME 'bin\java.exe') @vmOptions -jar $release --server.address=127.0.0.1
    }
    'frontend' {
        Set-Location -LiteralPath (Join-Path $repository 'workspace\vscode\ems-forword')
        & npm.cmd run dev -- --host 127.0.0.1 --port $stage2State.FrontendPort --strictPort
    }
}
exit $LASTEXITCODE
