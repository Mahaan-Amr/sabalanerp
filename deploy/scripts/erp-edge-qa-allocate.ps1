# Fresh UI backing only. Invoke after the builder hands off the full Green bundle.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Manifest,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$ManifestSha256,
    [Parameter(Mandatory)][ValidateSet('green-finished-ui-approved')][string]$Handoff
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
if ($PSVersionTable.PSVersion.Major -lt 7 -or $env:USERPROFILE -cnotmatch '^C:\\Users\\[a-zA-Z0-9._-]+$') {throw 'QA_PROFILE'}
function Assert-UiBudget([long]$Remaining) {
    if ((Get-PSDrive C).Free -lt (4GB+$Remaining) -or (Get-PSDrive D).Free -lt 4GB) {throw 'QA_HOST_RESERVE'}
}
Assert-UiBudget 11GB
$volume=Get-Volume -DriveLetter C
if ($volume.HealthStatus -ne 'Healthy' -or $volume.FileSystem -ne 'NTFS') {throw 'QA_VOLUME'}
if ((Get-Item -LiteralPath $Manifest).Length -gt 65536) {throw 'QA_MANIFEST'}
$bytes=[IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Manifest).Path)
$hash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
if ($hash -cne $ManifestSha256) {throw 'QA_PIN'}
$release=[Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
if ($release.format -cne 'sabalan-qualified-erp-artifacts/v1' -or
    $release.commit -cne 'e18dd4579e0454de7827dcf6c210cc04d2129a76' -or
    $release.tree -cne 'f0eff6c2e2cdf3eeb811adb9841d115d82fe6241' -or
    $release.images.backend.archiveGraph.archiveBytes -le 1024 -or
    $release.images.frontend.archiveGraph.archiveBytes -le 1024) {throw 'QA_GREEN'}
$user=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
function New-UiSecurity($acl) {
    $acl.SetOwner($user)
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @($user,$system)) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
    }
    return $acl
}
$directory=Join-Path $env:USERPROFILE ('sabalanerp-qa-'+[guid]::NewGuid().ToString('N'))
if (Test-Path -LiteralPath $directory) {throw 'QA_COLLISION'}
[IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($directory),(New-UiSecurity ([Security.AccessControl.DirectorySecurity]::new())))
$path=Join-Path $directory 'data.ext4'
$stream=[IO.FileSystemAclExtensions]::Create([IO.FileInfo]::new($path),[IO.FileMode]::CreateNew,
    [Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,65536,
    [IO.FileOptions]::None,(New-UiSecurity ([Security.AccessControl.FileSecurity]::new())))
try {
    $buf=[byte[]]::new(4MB)
    while ($stream.Position -lt 11GB) {
        if (($stream.Position % 128MB) -eq 0) {Assert-UiBudget (11GB-$stream.Position)}
        $stream.Write($buf,0,$buf.Length)
    }
    $stream.Flush($true)
} finally {$stream.Dispose()}
Assert-UiBudget 0
# This allocation receipt cannot serve as the later, plan-bound physical observation.
$observation=& (Join-Path $PSScriptRoot 'erp-edge-qa-physical.ps1') -Witness ui -AllocationOnly -BackingFile $path | ConvertFrom-Json
if (!$observation.sufficient -or $observation.backing.bytes -ne 11GB) {throw 'QA_ALLOCATION'}
[ordered]@{
    format='sabalan-qa-ui-allocation/v1';manifestSha256=$hash
    backing=$observation.backing;observedAt=$observation.observedAt
    cFree=$observation.cFree;dFree=$observation.dFree;releaseAdmission=$false
} | ConvertTo-Json -Compress -Depth 4
