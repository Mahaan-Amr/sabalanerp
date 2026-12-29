# API allocation only, after independently verified UI preservation and release of its owner.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Manifest,
    [Parameter(Mandatory)][string]$Preservation,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$PreservationSha256,
    [Parameter(Mandatory)][ValidateSet('ui-preserved-api-approved')][string]$Handoff
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
if ($PSVersionTable.PSVersion.Major -lt 7 -or $env:USERPROFILE -cnotmatch '^C:\\Users\\[a-zA-Z0-9._-]+$') {throw 'QA_PROFILE'}
function Assert-ApiBudget([long]$Remaining) {
    if ((Get-PSDrive C).Free -lt (4GB+$Remaining) -or (Get-PSDrive D).Free -lt 4GB) {throw 'QA_HOST_RESERVE'}
}
function Read-PinnedJson([string]$File,[string]$Pin) {
    $item=Get-Item -LiteralPath $File -Force
    if ($item.PSIsContainer -or $item.Length -gt 65536 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'QA_INPUT'
    }
    $bytes=[IO.File]::ReadAllBytes($item.FullName)
    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant() -cne $Pin) {
        throw 'QA_PIN'
    }
    return ([Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json)
}
$hash='7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
$release=Read-PinnedJson $Manifest $hash
$proof=Read-PinnedJson $Preservation $PreservationSha256
$age=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$proof.observedAt
if ($proof.format -cne 'sabalan-qa-ui-preserved/v1' -or $proof.manifestSha256 -cne $hash -or
    $proof.releaseAdmission -isnot [bool] -or $proof.releaseAdmission -or
    $age -lt 0 -or $age -ge 900000 -or $proof.rawBytes -ne 11GB -or
    $proof.rawSha256 -cne $proof.readbackSha256 -or $proof.generation -cnotmatch '^ui-[a-f0-9]{32}$') {throw 'QA_PRESERVATION'}
foreach ($key in 'engineStopped','unmounted','custodyReleased','holdsPreserved','restoreVerified') {
    if ($proof.$key -isnot [bool] -or !$proof.$key) {throw 'QA_QUIESCENCE'}
}
foreach ($key in 'rawSha256','archiveSha256','bootstrapSha256','promoteSha256','uiPlanSha256','shutdownSha256') {
    if ($proof.$key -cnotmatch '^[a-f0-9]{64}$') {throw 'QA_PRESERVATION_PIN'}
}
# Both roles are required even when their layers might later be reusable.
$archives=[long]$release.images.backend.archiveGraph.archiveBytes + $release.images.frontend.archiveGraph.archiveBytes
$expanded=[long]$release.images.backend.uncompressedBytes + $release.images.frontend.uncompressedBytes
if ($archives -ne 896143360 -or $expanded -ne 2706469376) {throw 'QA_GREEN'}
$staging=$archives+8MB+64KB
$history=5*160MB
$retained=$staging+$archives+$expanded+$history+316928+1MB
$install=$retained+$archives+1GB
$preview=$retained+2GB
$peak=[Math]::Max([long]$install,[long]$preview)
$baseline=11GB-4884803584
if ($peak -ne 7494920192 -or $peak+$baseline -gt 15GB) {throw 'QA_API_ESTIMATE'}
Assert-ApiBudget 15GB
$volume=Get-Volume -DriveLetter C
if ($volume.HealthStatus -ne 'Healthy' -or $volume.FileSystem -ne 'NTFS') {throw 'QA_VOLUME'}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function Assert-PrivateQaItem([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::SparseFile -bor [IO.FileAttributes]::Compressed)) {
        throw 'QA_BACKING_ATTRIBUTES'
    }
    $acl = Get-Acl -LiteralPath $Path
    if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $identity) {
        throw 'QA_BACKING_OWNER'
    }
    $rules = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    if ($rules.Count -ne 2) { throw 'QA_BACKING_ACL' }
    foreach ($sid in @($identity,'S-1-5-18')) {
        $allow = @($rules | Where-Object { $_.IdentityReference.Value -eq $sid -and !$_.IsInherited -and
            $_.AccessControlType -eq 'Allow' -and $_.FileSystemRights -eq [Security.AccessControl.FileSystemRights]::FullControl })
        if ($allow.Count -ne 1) { throw 'QA_BACKING_ACL' }
    }
    return $item
}
$user=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
function New-ApiSecurity($acl) {
    $acl.SetOwner($user)
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @($user,$system)) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
    }
    return $acl
}
$directory=Join-Path $env:USERPROFILE ('sabalanerp-qa-'+[guid]::NewGuid().ToString('N'))
if (Test-Path -LiteralPath $directory) {throw 'QA_COLLISION'}
[IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($directory),(New-ApiSecurity ([Security.AccessControl.DirectorySecurity]::new())))
$path=Join-Path $directory 'data.ext4'
$stream=[IO.FileSystemAclExtensions]::Create([IO.FileInfo]::new($path),[IO.FileMode]::CreateNew,
    [Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,65536,
    [IO.FileOptions]::None,(New-ApiSecurity ([Security.AccessControl.FileSecurity]::new())))
try {
    $buf=[byte[]]::new(4MB)
    while ($stream.Position -lt 15GB) {
        if (($stream.Position % 128MB) -eq 0) {Assert-ApiBudget (15GB-$stream.Position)}
        $stream.Write($buf,0,$buf.Length)
    }
    $stream.Flush($true)
} finally {$stream.Dispose()}
Assert-ApiBudget 0
if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$proof.observedAt -ge 900000) {throw 'QA_STALE_HANDOFF'}
$null=Assert-PrivateQaItem $directory
$file=Assert-PrivateQaItem $path
$links=@(& fsutil.exe hardlink list $path)
if ($LASTEXITCODE -ne 0 -or $links.Count -ne 1 -or $file.PSIsContainer -or $file.Length -ne 15GB) {throw 'QA_API_BACKING'}
[ordered]@{
    format='sabalan-qa-api-allocation/v1';manifestSha256=$hash;preservationSha256=$PreservationSha256
    backing=@{path=('/mnt/c/'+$path.Substring(3).Replace('\','/'));bytes=$file.Length;privateAcl=$true}
    observedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    cFree=[long](Get-PSDrive C).Free;dFree=[long](Get-PSDrive D).Free
    minimumEngineFree=$peak;releaseAdmission=$false
} | ConvertTo-Json -Compress -Depth 4
