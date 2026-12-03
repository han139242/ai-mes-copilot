param(
    [int[]]$Port = @(5418,15443),
    [switch]$AllowRunningSlot
)
$ErrorActionPreference='Stop'
$excluded=@()
foreach($family in 'ipv4','ipv6') {
    $rows=@(netsh.exe interface $family show excludedportrange protocol=tcp)
    if($LASTEXITCODE) { throw "Windows $family excluded port ranges could not be checked." }
    foreach($line in $rows) {
        if($line -match '^\s*(\d+)\s+(\d+)\s*\*?\s*$') { $excluded+=,@([int]$Matches[1],[int]$Matches[2]) }
    }
}
$seen=@{}
foreach($p in $Port) {
    if($p -lt 1 -or $p -gt 65535 -or $seen.ContainsKey($p)) {throw "Invalid or repeated port $p"}
    $seen[$p]=$true
    foreach($range in $excluded) {
        if($p -ge $range[0] -and $p -le $range[1]) {throw "TCP $p is in a Windows forwarding exclusion"}
    }
    if($AllowRunningSlot) {
        $published=@(docker ps --filter 'label=com.docker.compose.project=stage2-mes-production' --format '{{.Ports}}')
        if($LASTEXITCODE){throw 'Cannot inspect candidate port ownership'}
        if($published -match ("127\.0\.0\.1:"+$p+'->')) {continue}
    }
    $probe=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$p)
    $probe.Server.ExclusiveAddressUse=$true
    try { $probe.Start() } catch {throw "Loopback TCP $p cannot be bound: $($_.Exception.Message)"}
    finally {$probe.Stop()}
}
Write-Host ("Loopback port checks passed: "+($Port -join ', '))
