[CmdletBinding()]
param(
 [Parameter(Mandatory)][ValidateSet("windows","linux","darwin")][string]$TargetOS,
 [Parameter(Mandatory)][string]$Output,
 [string]$RuntimePath,
 [string]$RuntimeLicense,
 [string]$GoExe = "go",
 [string]$Workspace = [System.IO.Path]::GetTempPath()
)
$ErrorActionPreference = 'Stop'
$nativeDir = [System.IO.Path]::GetFullPath($PSScriptRoot)
$root = [System.IO.Path]::GetDirectoryName($nativeDir)
$dest = [System.IO.Path]::GetFullPath($Output)
[System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($dest)) | Out-Null
$parent = [System.IO.Path]::GetFullPath($Workspace)
$build = Join-Path $parent ("host-" + [Guid]::NewGuid().ToString("N"))
[System.IO.Directory]::CreateDirectory($build) | Out-Null
$oldOs,$oldArch,$oldCgo = $env:GOOS,$env:GOARCH,$env:CGO_ENABLED
try {
 Copy-Item -LiteralPath (Join-Path $nativeDir 'go.mod') -Destination $build
 Get-ChildItem -LiteralPath $nativeDir -Filter '*.go' -File | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $build }
 Copy-Item -LiteralPath (Join-Path $nativeDir 'pack') -Destination $build -Recurse
 Push-Location -LiteralPath $build
 try {
  $env:CGO_ENABLED='0'
  $env:GOOS=$null
  $env:GOARCH=$null
  $flags=@('build','-buildvcs=false','-trimpath','-ldflags','-s -w','-o',$dest)
  if($RuntimePath){
   if(!$RuntimeLicense){throw 'The Node.js license is required'}
   & $GoExe run ./pack -root $root -node $RuntimePath -license $RuntimeLicense -output (Join-Path $build 'payload.zip')
   if ($LASTEXITCODE) {throw 'Payload generation failed'}
   $flags+='-tags=portable'
  }
  $env:GOOS=$TargetOS
  $env:GOARCH=if ($TargetOS -eq 'darwin') {'arm64'} else {'amd64'}
  & $GoExe @flags .
  if ($LASTEXITCODE) {throw 'Build failed'}
  Get-FileHash -LiteralPath $dest
 } finally { Pop-Location }
} finally {
 $env:GOOS,$env:GOARCH,$env:CGO_ENABLED = $oldOs,$oldArch,$oldCgo
 $resolved = (Resolve-Path -LiteralPath $build).ProviderPath
 if([System.IO.Path]::GetDirectoryName($resolved) -eq $parent.TrimEnd('\','/') -and [System.IO.Path]::GetFileName($resolved) -match '^host-[0-9a-f]{32}$'){
  Remove-Item -LiteralPath $resolved -Force -Recurse
 }
}
