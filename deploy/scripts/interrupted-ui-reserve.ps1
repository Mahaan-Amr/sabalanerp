# Explicit single reservation. Never invoke the separate disposition entry.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Authorization,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$AuthorizationPin,
    [Parameter(Mandatory)][string]$Manifest
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
function Require([bool]$ok) {if (!$ok) {throw 'ALLOCATION_REFUSED'}}
Require ($IsWindows -and $PSVersionTable.PSVersion -ge [version]'7.4' -and $env:USERPROFILE -ceq 'C:\Users\PC')
$identity=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$user=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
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
function New-VaultSecurity($acl) {
    $acl.SetOwner($user)
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @($user,$system)) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
    }
    return $acl
}
function Hash([byte[]]$Data) { return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Data)).ToLowerInvariant() }
function Utf8([string]$Text) { return ,([Text.Encoding]::UTF8.GetBytes($Text)) }
function JsonBytes($Value) { return ,(Utf8 (($Value | ConvertTo-Json -Compress -Depth 8)+[char]10)) }
function Single([string]$Path) {
    $links=@(& "$env:SystemRoot\System32\fsutil.exe" hardlink list $Path)
    Require ($LASTEXITCODE -eq 0 -and $links.Count -eq 1)
}
function Load-Private([string]$Path) {
    $item=Assert-PrivateQaItem $Path
    Require (!$item.PSIsContainer -and $item.Length -gt 0 -and $item.Length -le 65536)
    Single $Path
    return ,([IO.File]::ReadAllBytes($Path))
}
function Pinned([string]$Path,[string]$Pin) {
    $data=Load-Private $Path
    Require ((Hash $data) -ceq $Pin)
    return ([Text.Encoding]::UTF8.GetString($data) | ConvertFrom-Json -AsHashtable)
}
function Save-Private([string]$Name,[byte[]]$Data) {
    $file=Join-Path $directory $Name
    $s=[IO.FileSystemAclExtensions]::Create([IO.FileInfo]::new($file),[IO.FileMode]::CreateNew,
        [Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,65536,
        [IO.FileOptions]::None,(New-VaultSecurity ([Security.AccessControl.FileSecurity]::new())))
    try {$s.Write($Data,0,$Data.Length);$s.Flush($true)} finally {$s.Dispose()}
    $pin=Hash $Data
    Require ((Hash (Load-Private $file)) -ceq $pin)
    return $pin
}
$a=Pinned $Authorization $AuthorizationPin
Require ($a.format -ceq 'interrupted-ui-reserve/v1' -and $a.action -ceq 'ALLOCATE_ACCEPTED_UI_ONLY' -and
    $a.operatorSha256 -ceq (Hash ([IO.File]::ReadAllBytes($PSCommandPath))) -and
    $a.generation -ceq 'ui-9a9bac9b5b2740488a7a0c3dcd03832f' -and $a.newGeneration -cmatch '^ui-[a-f0-9]{32}$' -and
    $a.newGeneration -cne $a.generation -and $a.newGeneration -cne 'ui-64cb7491bd874964ab705bfaed0c321c' -and
    $a.custody -cmatch '^[0-9a-f]{64}$' -and $a.token -cmatch '^[0-9a-f]{64}$')
foreach ($k in @('referenceAware','exclusiveWindow','twoRecoveryPoints','holdsPreserved','vault64cbVerified',
                  'locksVerified','priorMandateFenced','noActiveOperation','independentReview','sourceHeld',
                  'permanentHold','sixHealthy','allocationAuthorized')) { Require ($a[$k] -is [bool] -and $a[$k]) }
foreach ($k in @('releaseAdmission','engineAuthorized','releaseGeneration','deletionAuthorized','seedAuthorized','apiAdmission')) {
    Require ($a[$k] -is [bool] -and !$a[$k])
}
foreach ($k in @('nonce','acceptance','reservation','review','disposition')) {Require ($a[$k] -cmatch '^[a-f0-9]{64}$')}
$directory=Join-Path $env:USERPROFILE ('interrupted-ui-'+$a.reservation)
$null=Assert-PrivateQaItem $directory
$result=Pinned (Join-Path $directory 'accepted.json') $a.acceptance
Require ($result.format -ceq 'interrupted-ui-accepted/v1' -and $result.nonce -cne $a.nonce -and
         $result.allocator -ceq $a.operatorSha256 -and $result.sourceHeld -eq $true)
foreach ($k in @('generation','newGeneration','custody','reservation','review','disposition')) {
    Require ($result[$k] -ceq $a[$k])
}
$guardian=Join-Path $env:USERPROFILE ('sabalan-interrupted-'+$a.token)
$null=Assert-PrivateQaItem $guardian
$keeper=Pinned (Join-Path $guardian 'guardian.json') $a.windows
Require ($keeper.ready -ceq $a.custody -and $keeper.token -ceq $a.token -and $result.windows -ceq $a.windows)
function Assert-Window {
    $hostProcess=Get-Process -Id $keeper.wslPid -ErrorAction Stop
    Require ($hostProcess.StartTime.ToUniversalTime().Ticks -eq $keeper.birth -and $hostProcess.ProcessName -eq 'wsl')
    foreach ($n in @('interrupted.json','hold.json')) {Require (!(Test-Path -LiteralPath (Join-Path $guardian $n)))}
    $heartbeat=[Text.Encoding]::UTF8.GetString((Load-Private (Join-Path $guardian 'pulse'))) | ConvertFrom-Json
    $age=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$heartbeat.at
    Require ($heartbeat.keeper -ceq $a.acceptance -and $heartbeat.record -ceq $a.windows -and $age -ge 0 -and $age -lt 12000)
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Require ($now -gt 1798224560785)
    Require ($a.issuedAt -is [long] -and $a.deadline -is [long] -and $result.at -lt $a.issuedAt -and
             $a.issuedAt -le $now -and $now -lt $a.deadline -and $a.deadline -le $result.deadline)
}
Assert-Window
$ended=Pinned (Join-Path $directory 'incident.json') $a.disposition
Require ($ended.format -ceq 'interrupted-ui-incident/v1' -and $ended.generation -ceq $a.generation -and
    $ended.cleanExitProven -eq $false -and $ended.sourceHeld -eq $true -and $ended.loop -ceq '/dev/loop2' -and
    $ended.detachAuthorized -eq $false -and $ended.reclaimAuthorized -eq $false -and
    $ended.inPlace -eq $true -and $ended.unmounted -eq $true -and
    $ended.oldAccessAuthorized -eq $false -and $ended.inventorySha256 -ceq $result.inventorySha256 -and $ended.releaseAdmission -eq $false)
$ManifestSha256='7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
Require ((Hash ([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot 'erp-edge-qa-physical.ps1')))) -ceq '473eef52899b358b5c5cc7b873c768eea5a9e2ced4d9ab205466de326b66f79a')
function Assert-UiBudget([long]$Remaining) {
    Assert-Window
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
$target=Join-Path $env:USERPROFILE ('sabalanerp-qa-'+$a.newGeneration.Substring(3))
Require (!(Test-Path -LiteralPath $target) -and !(Test-Path -LiteralPath (Join-Path $directory 'allocation.json')))
$intent=Save-Private 'intent.json' (JsonBytes @{authorization=$AuthorizationPin;reservation=$a.reservation;acceptance=$a.acceptance})
Assert-Window
[IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($target),(New-VaultSecurity ([Security.AccessControl.DirectorySecurity]::new())))
$null=Assert-PrivateQaItem $target
Require (@([IO.Directory]::EnumerateFileSystemEntries($target)).Count -eq 0)
$path=Join-Path $target 'data.ext4'
$stream=[IO.FileSystemAclExtensions]::Create([IO.FileInfo]::new($path),[IO.FileMode]::CreateNew,
    [Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,65536,
    [IO.FileOptions]::None,(New-VaultSecurity ([Security.AccessControl.FileSecurity]::new())))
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
Assert-Window
Require ($observation.observedAt -lt $a.deadline -and $observation.backing.privateAcl)
$ids=@(& "$env:SystemRoot\System32\fsutil.exe" file queryfileid $path)
Require ($LASTEXITCODE -eq 0 -and $ids.Count -eq 1 -and $ids[0] -cmatch '0x[0-9a-fA-F]{16,32}\s*$')
$fileId=$Matches[0].Trim()
$proof=[ordered]@{
    format='sabalan-qa-ui-allocation/v1';manifestSha256=$hash
    backing=$observation.backing;observedAt=$observation.observedAt;windowsFileId=$fileId
    cFree=$observation.cFree;dFree=$observation.dFree;releaseAdmission=$false
    intent=$intent;reservation=$a.reservation;authorization=$AuthorizationPin;acceptance=$a.acceptance
}
$pin=Save-Private 'allocation.json' (JsonBytes $proof)
[ordered]@{intent=$intent;receipt=$pin;releaseAdmission=$false} | ConvertTo-Json -Compress
