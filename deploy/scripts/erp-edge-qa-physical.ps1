# Read-only Windows observation. Does not create, mount, resize or detach storage.
[CmdletBinding()]
param(
    [Parameter(Mandatory,ParameterSetName='Observed')][ValidatePattern('^[0-9a-f]{64}$')][string]$QaPlanSha256,
    [Parameter(Mandatory,ParameterSetName='Allocation')][switch]$AllocationOnly,
    [Parameter(Mandatory)][ValidateSet('ui','api')][string]$Witness,
    [string]$BackingFile
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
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
$backing = $null
if ($BackingFile) {
    if ($BackingFile -cnotmatch '^C:\\Users\\[A-Za-z0-9._-]+\\sabalanerp-qa-[a-f0-9]{32}\\data\.ext4$' -or
        [IO.Path]::GetFullPath($BackingFile) -cne $BackingFile) { throw 'QA_BACKING_PATH' }
    $parent = Split-Path -LiteralPath $BackingFile
    if ((Split-Path -LiteralPath $parent) -cne $env:USERPROFILE) { throw 'QA_BACKING_PROFILE' }
    $null = Assert-PrivateQaItem $parent
    $file = Assert-PrivateQaItem $BackingFile
    if ($file.PSIsContainer -or $file.Length -le 0 -or ($file.Length % 4096)) { throw 'QA_BACKING_SIZE' }
    $links = @(& fsutil.exe hardlink list $BackingFile)
    if ($LASTEXITCODE -ne 0 -or $links.Count -ne 1) { throw 'QA_BACKING_LINKS' }
    $volume = Get-Volume -DriveLetter C
    if ($volume.FileSystem -ne 'NTFS' -or $volume.HealthStatus -ne 'Healthy') { throw 'QA_BACKING_NTFS' }
    $backing = @{path=('/mnt/c/'+$BackingFile.Substring(3).Replace('\','/'));bytes=$file.Length;privateAcl=$true}
}
$c = [int64](Get-PSDrive -Name C).Free
$d = [int64](Get-PSDrive -Name D).Free
if ($PSCmdlet.ParameterSetName -eq 'Allocation') {
    if (!$backing -or $Witness -cne 'ui') {throw 'QA_ALLOCATION'}
    [ordered]@{
        backing=$backing; observedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        cFree=$c; dFree=$d; sufficient=($c -ge 4GB -and $d -ge 4GB)
    } | ConvertTo-Json -Compress -Depth 4
    return
}
[ordered]@{
    format='sabalan-qa-physical/v1'; qaPlanSha256=$QaPlanSha256; witness=$Witness
    observedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    cFree=$c; dFree=$d; cReserve=4GB; dReserve=3GB; backing=$backing
    sufficient=($c -ge 4GB -and $d -ge 4GB)
} | ConvertTo-Json -Compress -Depth 4
