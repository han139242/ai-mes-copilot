param(
    [string]$RuntimeDirectory='D:\AI-MES-Stage2',
    [ValidateSet(5181,5418)][int]$Port=5181
)

$ErrorActionPreference='Stop'
$repository=Split-Path -Parent $PSScriptRoot
$stack=Join-Path $repository 'services/stage2-operations'
$frontend=Join-Path $repository 'workspace/vscode/ems-forword'
$runtime=Join-Path $RuntimeDirectory 'operations'
$settings=Join-Path $runtime '.env'
$state=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'mes-runtime.clixml')
if ([int]$state.FrontendPort -ne 5181) {
    throw 'Expected the existing Stage 2 frontend on port 5181.'
}

function Get-LocalListener([int]$LocalPort) {
    $entry=netstat -ano -p tcp | Select-String ("127\.0\.0\.1:"+$LocalPort+'\s+\S+\s+LISTENING\s+(\d+)\s*$') |
        Select-Object -First 1
    if ($entry) {
        Get-CimInstance Win32_Process -Filter ('ProcessId='+$entry.Matches[0].Groups[1].Value)
    }
}

$env:VITE_APP_SCOPE=$state.Scope
$env:VITE_API_PROXY_TARGET='http://127.0.0.1:8189'
$env:VITE_OPERATIONS_ENABLED='true'
$env:VITE_COURSE_DEMO='false'
$env:OPS_GATEWAY_PORT=[string]$Port

$vitePort=5191
$compiler=Join-Path $frontend 'node_modules/vite/bin/vite.js'
$viteOwner=Get-LocalListener $vitePort
if ($viteOwner -and ($viteOwner.Name -ne 'node.exe' -or $viteOwner.CommandLine -notmatch 'vite\.js.+--port 5191')) {
    throw 'Unrecognized program on the private Stage 2 frontend port 5191.'
}
if (!$viteOwner) {
    $node=(Get-Command node.exe -ErrorAction Stop).Source
    $logs=Join-Path $RuntimeDirectory 'logs'
    $stamp=Get-Date -Format 'yyyyMMdd-HHmmssfff'
    $argsQuoted=@(('"' + $compiler + '"'),'--host','127.0.0.1','--port',[string]$vitePort,'--strictPort')
    $child=Start-Process -FilePath $node -ArgumentList $argsQuoted -WorkingDirectory $frontend -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logs ("operations-web-$stamp.log")) `
        -RedirectStandardError (Join-Path $logs ("operations-web-$stamp.err")) -PassThru
    $viteDeadline=[DateTime]::UtcNow.AddSeconds(20)
    do {
        if ($child.HasExited) { throw 'The private Stage 2 frontend failed to start.' }
        try {
            $ready=(Invoke-WebRequest "http://127.0.0.1:$vitePort/" -TimeoutSec 2).StatusCode -eq 200
        } catch {
            $ready=$false
        }
        if (!$ready) { Start-Sleep -Milliseconds 300 }
    } until ($ready -or [DateTime]::UtcNow -ge $viteDeadline)
    if (!$ready) { throw 'The private Stage 2 frontend did not answer.' }
}

Push-Location -LiteralPath $stack
try {
    docker compose --env-file $settings --profile gateway up -d --no-deps --wait --wait-timeout 35 gateway
    if ($LASTEXITCODE) { throw "The Stage 2 gateway could not listen on $Port." }
    if ($Port -eq 5181) {
        docker compose --env-file $settings --profile gateway --profile https up -d --no-deps --wait --wait-timeout 20 https
        if ($LASTEXITCODE) { Write-Warning 'The optional local HTTPS endpoint did not start.' }
    }
} finally {
    Pop-Location
}
$base="http://127.0.0.1:$Port"
$page=Invoke-WebRequest $base -TimeoutSec 8
if ($page.StatusCode -ne 200 -or $page.Content -notmatch 'id="app"') {
    throw "Stage 2 frontend through port $Port is not ready."
}
$deadline=[DateTimeOffset]::UtcNow.AddSeconds(85)
$nodes=[Collections.Generic.HashSet[string]]::new()
$soapReady=$false
$assistantReady=$false
do {
    try {
        $auth=Invoke-WebRequest "$base/api/auth/info" -SkipHttpErrorCheck -TimeoutSec 3
        $node=[string](@($auth.Headers['X-MES-Instance'])[0])
        if ($auth.StatusCode -eq 401 -and $node -in @('app-a','app-b')) { $null=$nodes.Add($node) }
    } catch {}
    if (!$soapReady) {
        try {
            $wsdl=Invoke-WebRequest "$base/course-soap/batch-trace.wsdl" -TimeoutSec 3
            $soapReady=$wsdl.StatusCode -eq 200 -and $wsdl.Content -match 'GetBatchTrace'
        } catch {}
    }
    if (!$assistantReady) {
        try {
            $assistant=Invoke-RestMethod "http://127.0.0.1:$($state.AssistantPort)/health" -TimeoutSec 3
            $assistantReady=$assistant.ready -eq $true
        } catch {}
    }
    $complete=$nodes.Count -eq 2 -and $soapReady -and $assistantReady
    if (!$complete) { Start-Sleep -Seconds 1 }
} until ($complete -or [DateTimeOffset]::UtcNow -ge $deadline)
if (!$complete) {
    throw "MES dependency check failed. App nodes: $($nodes -join ', '), SOAP: $soapReady, private assistant: $assistantReady."
}
Write-Host "MES: $base/#/dashboard"
