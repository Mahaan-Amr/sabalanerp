# Independent read-only observation after the original API allocator.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Allocation,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$AllocationSha256,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$PreservationSha256,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$Reservation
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

if ($env:USERPROFILE -cne 'C:\Users\PC') {throw 'API_PROFILE'}
$report=Read-PinnedJson $Allocation $AllocationSha256
if ($report.format -cne 'sabalan-qa-api-allocation/v1' -or $report.manifestSha256 -cne $hash -or
    $report.preservationSha256 -cne $PreservationSha256 -or $report.releaseAdmission -isnot [bool] -or
    $report.releaseAdmission -or $report.minimumEngineFree -ne 7494920192 -or $report.cFree -lt 4GB -or
    $report.dFree -lt 4GB -or $report.backing.bytes -ne 15GB -or $report.backing.privateAcl -isnot [bool] -or
    !$report.backing.privateAcl -or $report.backing.path -cnotmatch '^/mnt/c/Users/PC/sabalanerp-qa-[a-f0-9]{32}/data\.ext4$') {
    throw 'API_ALLOCATION'
}
$path='C:\'+$report.backing.path.Substring(7).Replace('/','\')
$volume=Get-Volume -DriveLetter C
if ($volume.HealthStatus -ne 'Healthy' -or $volume.FileSystem -ne 'NTFS') {throw 'API_NTFS'}
$null=Assert-PrivateQaItem (Split-Path -LiteralPath $path)
$file=Assert-PrivateQaItem $path
if ($file.PSIsContainer -or $file.Length -ne 15GB) {throw 'API_DISK'}
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class ApiAllocationInfo {
    [StructLayout(LayoutKind.Sequential)]
    public struct Standard {
        public long AllocationSize, EndOfFile;
        public uint NumberOfLinks;
        public byte DeletePending, Directory;
    }
    [DllImport("kernel32.dll", SetLastError=true)]
    public static extern bool GetFileInformationByHandleEx(SafeFileHandle h, int type, out Standard value, uint size);
}
'@
$stream=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try {
    $info=[ApiAllocationInfo+Standard]::new()
    if (![ApiAllocationInfo]::GetFileInformationByHandleEx($stream.SafeFileHandle,1,[ref]$info,24) -or
        $info.NumberOfLinks -ne 1 -or $info.DeletePending -or $info.Directory -or
        $info.AllocationSize -ne 15GB -or $info.EndOfFile -ne 15GB) {throw 'API_PHYSICAL_BYTES'}
    Assert-ApiBudget 0
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($now -lt $report.observedAt -or $now-$report.observedAt -ge 900000) {throw 'API_STALE'}
    [ordered]@{
        format='held-api-physical/v1';observedAt=$now;reservation=$Reservation
        operatorSha256=(Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant()
        allocationSha256=$AllocationSha256;preservationSha256=$PreservationSha256;backing=$report.backing
        allocatedBytes=$info.AllocationSize;links=$info.NumberOfLinks;ntfsHealthy=$true
        cFree=[long](Get-PSDrive C).Free;dFree=[long](Get-PSDrive D).Free;releaseAdmission=$false
    } | ConvertTo-Json -Compress -Depth 4
} finally {$stream.Dispose()}
