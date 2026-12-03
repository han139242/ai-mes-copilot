param(
    [string]$RuntimeDirectory='D:\AI-MES-Stage2',
    [Parameter(Mandatory)][string]$JarPath,
    [string]$DifyWebApp='http://dify.localhost:8296/workflow/dF5sUE5q0sbib290',
    [string]$ReuseWebRelease,
    [string]$PreviousWebRelease
)
$ErrorActionPreference='Stop'
$repository=Split-Path -Parent $PSScriptRoot
$frontend=Join-Path $repository 'workspace/vscode/ems-forword'
$stage=Join-Path $repository 'services/stage2-operations'
$stamp=Get-Date -Format 'yyyyMMdd-HHmmssfff'
$release=Join-Path $RuntimeDirectory "container-releases/$stamp"
$null=New-Item -ItemType Directory -Path $release -ErrorAction Stop
$jar=Get-Item -LiteralPath $JarPath
if($jar.Extension -ne '.jar' -or $jar.Length -lt 1MB){throw 'A packaged Spring Boot JAR is required'}
Copy-Item -LiteralPath $jar.FullName -Destination (Join-Path $release 'ems.jar')
foreach($f in 'Dockerfile','gateway.conf.template','dify.conf.template') {
    Copy-Item -LiteralPath (Join-Path $stage "production/$f") -Destination $release
}
Copy-Item -LiteralPath (Join-Path $stage 'proxy-headers.conf') -Destination $release
$state=Import-Clixml -LiteralPath (Join-Path $RuntimeDirectory 'mes-runtime.clixml')
$env:VITE_APP_SCOPE=$state.Scope
$env:VITE_OPERATIONS_ENABLED='true'
$env:VITE_COURSE_DEMO='false'
$env:VITE_DIFY_DEMO_URL=$DifyWebApp
if(!$env:VITE_APP_SCOPE -or $DifyWebApp -notmatch '^https?://[^/@?#]+/workflow/[A-Za-z0-9_-]+/?$'){throw 'Public URL or deployment scope is invalid'}
$dist=Join-Path $release 'dist'
$buildNewWeb=-not $ReuseWebRelease
if($ReuseWebRelease){
    $reuse=Get-Content -Raw -LiteralPath $ReuseWebRelease | ConvertFrom-Json
    $webSource=Join-Path (Split-Path -Parent $ReuseWebRelease) 'web-image'
    $imageId=docker image inspect --format '{{.Id}}' $reuse.webImage
    if($LASTEXITCODE -or $imageId -ne $reuse.webId){throw 'Previously tested static image is unavailable'}
    foreach($f in 'Dockerfile','gateway.conf.template','dify.conf.template','proxy-headers.conf'){
        if((Get-FileHash (Join-Path $webSource $f)).Hash -ne (Get-FileHash (Join-Path $release $f)).Hash){
            throw 'Static gateway recipe changed. Build a fresh web image.'
        }
    }
    Copy-Item -LiteralPath (Join-Path $webSource 'dist') -Destination $dist -Recurse
    if((Get-FileHash (Join-Path $dist 'index.html')).Hash -ne $reuse.staticEntrySha256){throw 'Previous static entry checksum mismatch'}
}else{
    Push-Location -LiteralPath $frontend
    try {
        node node_modules/vite/bin/vite.js build --outDir $dist --emptyOutDir
        if($LASTEXITCODE){throw 'Vite production build failed'}
    } finally {Pop-Location}
}
# An already-open tab imports lazy route chunks by the previous entry's content hash.
# Record only this build's own assets, so carrying older versions never grows without bound.
$assetDir=Join-Path $dist 'assets'
$ownAssets=@(Get-ChildItem -LiteralPath $assetDir -File | Select-Object -ExpandProperty Name)
if($ReuseWebRelease -and $reuse.ownAssets){$ownAssets=@($reuse.ownAssets)}
$productionPointer=Join-Path $RuntimeDirectory 'operations/native-production-release.json'
$publishedReleaseFile=$null
if(Test-Path -LiteralPath $productionPointer -PathType Leaf){
    $publishedReleaseFile=(Get-Content -LiteralPath $productionPointer -Raw | ConvertFrom-Json).release
}
if($buildNewWeb -and $publishedReleaseFile){
    $active=Get-Content -LiteralPath $publishedReleaseFile -Raw | ConvertFrom-Json
    $ancestor=$active.previousProductionRelease
    if($ancestor -and $ancestor -isnot [string]){
        $ancestor=Join-Path $ancestor.FullName 'release.json'
    }
    foreach($file in @($publishedReleaseFile,$ancestor,$PreviousWebRelease) | Where-Object {$_} | Select-Object -Unique){
        $manifest=Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
        $oldDist=Join-Path (Split-Path -Parent $file) 'web-image/dist'
        if((Get-FileHash -LiteralPath (Join-Path $oldDist 'index.html')).Hash -ne $manifest.staticEntrySha256){
            throw 'Previous static entry checksum mismatch'
        }
        $oldAssets=Join-Path $oldDist 'assets'
        $names=$manifest.ownAssets
        if(!$names){$names=@(Get-ChildItem -LiteralPath $oldAssets -File | Select-Object -ExpandProperty Name)}
        foreach($name in $names){
            if($name -notmatch '^[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8,}\.(js|css|webp|svg|png|woff2?)$'){continue}
            $dest=Join-Path $assetDir $name
            if(!(Test-Path -LiteralPath $dest)){
                Copy-Item -LiteralPath (Join-Path $oldAssets $name) -Destination $dest
            }
        }
    }
}
# Historical 5281 acceptance files stay in the source archive and out of the live 5181 site.
$generatedDist=(Get-Item -LiteralPath $dist).FullName
$legacyEvidence=Join-Path $generatedDist 'course-evidence'
if(Test-Path -LiteralPath $legacyEvidence){
    $archive=Get-Item -LiteralPath $legacyEvidence
    if(!$archive.PSIsContainer -or (Split-Path -Parent $archive.FullName) -ne $generatedDist -or
       ($archive.Attributes -band [IO.FileAttributes]::ReparsePoint)){
        throw 'Unexpected historical evidence location in generated output'
    }
    Remove-Item -LiteralPath $archive.FullName -Recurse -Force
    $buildNewWeb=$true
}
$html=[IO.File]::ReadAllText((Join-Path $dist 'index.html'))
if($html -notmatch '/assets/.+\.js' -or $html -match '/@vite/client|/src/main'){throw 'Expected a compiled Vite entry'}
$source=[IO.File]::ReadAllText((Join-Path $frontend 'src/pages/login/index.vue'))
$demo=[regex]::Match($source,"(?m)^\s*const demoPassword\s*=.*?\?\s*'([^']+)'")
foreach($asset in Get-ChildItem -LiteralPath $dist -Recurse -File){
    if($asset.Name -match '^\.env($|\.)|\.map$|\.clixml$'){throw "Unexpected private/development file in static build: $($asset.Name)"}
    if($asset.Extension -notin '.js','.html','.json','.css','.txt','.md'){continue}
    $contents=[IO.File]::ReadAllText($asset.FullName)
    if($demo.Success -and $contents.Contains($demo.Groups[1].Value)){throw 'Development login password detected in static output'}
}
# Build contexts contain only the relevant artifacts. They never include the workspace or runtime credentials.
$backendContext=New-Item -ItemType Directory -Path (Join-Path $release 'backend-image')
$webContext=New-Item -ItemType Directory -Path (Join-Path $release 'web-image')
$deploy=New-Item -ItemType Directory -Path (Join-Path $release 'deployment/production') -Force
Copy-Item -LiteralPath (Join-Path $stage 'production/compose.yaml') -Destination $deploy.FullName
Copy-Item -LiteralPath (Join-Path $stage 'Caddyfile') -Destination $deploy.Parent.FullName
Copy-Item -LiteralPath (Join-Path $release 'Dockerfile') -Destination $backendContext.FullName
Move-Item -LiteralPath (Join-Path $release 'ems.jar') -Destination $backendContext.FullName
foreach($f in 'Dockerfile','gateway.conf.template','dify.conf.template','proxy-headers.conf') {
    Copy-Item -LiteralPath (Join-Path $release $f) -Destination $webContext.FullName
}
Move-Item -LiteralPath $dist -Destination $webContext.FullName
$backendHash=(Get-FileHash -LiteralPath (Join-Path $backendContext.FullName 'ems.jar')).Hash.ToLowerInvariant()
$recipeHash=(Get-FileHash -LiteralPath (Join-Path $backendContext.FullName 'Dockerfile')).Hash.ToLowerInvariant()
$backendTag='stage2-mes-app:'+$backendHash.Substring(0,16)+'-'+$recipeHash.Substring(0,10)
$webTag="stage2-mes-web:$stamp"
$older=@(Get-ChildItem -LiteralPath (Split-Path -Parent $release) -Directory | Where-Object {$_.Name -ne $stamp} | Sort-Object Name -Descending)
foreach($previous in $older){
    $file=Join-Path $previous.FullName 'release.json'
    $recipe=Join-Path $previous.FullName 'backend-image/Dockerfile'
    if(!(Test-Path -LiteralPath $file) -or !(Test-Path -LiteralPath $recipe)){continue}
    $descriptor=Get-Content -Raw -LiteralPath $file | ConvertFrom-Json
    if($descriptor.jarSha256 -ne $backendHash -or (Get-FileHash -LiteralPath $recipe).Hash -ne $recipeHash){continue}
    $found=docker image inspect --format '{{.Id}}' $descriptor.backendImage 2>$null
    if(!$LASTEXITCODE -and $found -eq $descriptor.backendId){$backendTag=$descriptor.backendImage;break}
}
$local=docker image inspect --format '{{.Id}}' $backendTag 2>$null
if($LASTEXITCODE){
    docker build --pull=false --target backend -t $backendTag $backendContext.FullName
    if($LASTEXITCODE){throw 'Backend image build failed'}
}
$embedded=docker run --rm --network none --entrypoint sha256sum $backendTag /opt/mes/ems.jar
if($LASTEXITCODE -or ($embedded -split '\s+')[0] -ne $backendHash){throw 'Embedded application digest mismatch'}
if($buildNewWeb){
    docker build --pull=false --target web -t $webTag $webContext.FullName
    if($LASTEXITCODE){throw 'Static gateway image build failed'}
}else{
    $webTag=$reuse.webImage
}
$backendId=docker image inspect --format '{{.Id}}' $backendTag
if($LASTEXITCODE){throw 'Backend image identity unavailable'}
$webId=docker image inspect --format '{{.Id}}' $webTag
if($LASTEXITCODE){throw 'Gateway image identity unavailable'}
$descriptor=Join-Path $release 'release.json'
[ordered]@{version=1;ownAssets=$ownAssets;previousProductionRelease=$publishedReleaseFile;builtAt=[DateTimeOffset]::Now.ToString('o');jarSha256=$backendHash;backendImage=$backendTag;backendId=$backendId;webImage=$webTag;webId=$webId;staticEntrySha256=(Get-FileHash -LiteralPath (Join-Path $webContext.FullName 'dist/index.html')).Hash} | ConvertTo-Json | Set-Content -LiteralPath $descriptor -Encoding utf8
Write-Host "Container release: $descriptor"
