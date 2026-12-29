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
Require ($a.format -ceq 'held-ui-reservation/v2' -and $a.action -ceq 'ALLOCATE_ONE_EMPTY_UI_V2' -and
    $a.operatorSha256 -ceq (Hash ([IO.File]::ReadAllBytes($PSCommandPath))) -and
    $a.vaultId -cmatch '^[0-9a-f]{32}$' -and $a.reservation -cmatch '^[0-9a-f]{64}$' -and
    $a.nonce -cmatch '^[0-9a-f]{64}$' -and $a.nonce -cne $a.reservation)
foreach ($k in @('referenceAware','exclusiveWindow','twoRecoveryPoints','holdsPreserved','recoverableOffsite',
                  'locksVerified','priorMandateReleased','noActiveOperation','independentReview')) {
    Require ($a[$k] -is [bool] -and $a[$k])
}
foreach ($k in @('releaseAdmission','engineAuthorized','releaseGeneration','deletionAuthorized')) {
    Require ($a[$k] -is [bool] -and !$a[$k])
}
$directory=Join-Path $env:USERPROFILE ('sabalan-preservation-'+$a.vaultId)
$null=Assert-PrivateQaItem $directory
$names=@([IO.Directory]::EnumerateFileSystemEntries($directory) | ForEach-Object {[IO.Path]::GetFileName($_)})
foreach ($n in @('reclaim-64cb-intent.json','reclaim-64cb-result.json','ui-reservation-intent.json','ui-reservation-result.json','ui-reservation-v2-intent.json','ui-reservation-v2-result.json')) {
    Require ($names -notcontains $n)
}
$result=Pinned (Join-Path $directory 'reclaim-64cb-v2-result.json') $a.disposition
Require ($result.format -ceq 'held-ui-source-reclaimed/v2' -and $result.reservation -ceq $a.reservation -and
         $result.custody -ceq $a.custody -and $result.detached -ceq '41229e70a39fced2ebcfdc0b0d398609e2cace7db0b07c4a16164f28fc9b423b')
$intentProof=Pinned (Join-Path $directory 'reclaim-64cb-v2-intent.json') $result.intent
Require ($result.legacyPermit -ceq 'f46324c0fea05c2e815c17057c36db5f6044d95da35e26ecaa318c3a40c12953' -and
    $result.legacyWindows -ceq '7e0ec6f8439495440542db49357f32dc1663cbae8c652a1805e33aad33ac9399' -and
    $result.probe -ceq 'b70cf24c007b23a5c92f8cd8296689aa3036bc0e83fd5a5cf00e5750e0e1edfb' -and
    $result.rawSha256 -ceq '23d9dd9970c9e947eec8fb981b5ca457e72ee1f6f9bdafd77baf723018a71e2b' -and
    $result.rawBytes -eq 11GB -and $result.challenge -cmatch '^[0-9a-f]{64}$' -and
    $result.permit -cmatch '^[0-9a-f]{64}$' -and $result.joint -ceq $a.joint)
foreach ($key in @('legacyPermit','legacyWindows','probe','challenge','joint','permit','authorization','rawSha256')) {
    Require ($intentProof[$key] -ceq $result[$key])
}
$sample='c7385a9476a947cba8b7483b72ff6845aef1aebfa51c97b3b19f3b32ad45dbe2'
$rows=foreach ($phase in @('before','denied','after','final','sealed')) {
    $value=if ($phase -cin @('before','after')) {$sample} else {'13'}
    "$phase|$($result.challenge)|$($result.permit)|$value"
}
Require ((Hash (Utf8 ($rows -join [char]10))) -ceq $result.joint)
Require (!(Test-Path -LiteralPath 'C:\Users\PC\sabalanerp-qa-64cb7491bd874964ab705bfaed0c321c\data.ext4' -ErrorAction Stop))
$allocator=Join-Path $PSScriptRoot 'erp-edge-qa-allocate.ps1'
Require ((Hash ([IO.File]::ReadAllBytes($allocator))) -ceq '3f9078212819fb56ee36b769f6372da8a4db25c121f9efdbaf2982d562f3ab99')
Require ((Hash ([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot 'erp-edge-qa-physical.ps1')))) -ceq '473eef52899b358b5c5cc7b873c768eea5a9e2ced4d9ab205466de326b66f79a')
$now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
Require ($a.issuedAt -is [long] -and $a.deadline -is [long] -and $result.at -lt $a.issuedAt -and
         $a.issuedAt -le $now -and $now -lt $a.deadline -and $a.deadline -le $a.issuedAt+900000)
Require ((Get-PSDrive C).Free -ge 15GB -and (Get-PSDrive D).Free -ge 4GB)
$green='7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
Require ((Hash ([IO.File]::ReadAllBytes($Manifest))) -ceq $green)
$intent=Save-Private 'ui-reservation-v2-intent.json' (JsonBytes @{authorization=$AuthorizationPin;reservation=$a.reservation})
$proof=& $allocator -Manifest $Manifest -ManifestSha256 $green -Handoff green-finished-ui-approved | ConvertFrom-Json -AsHashtable
Require ($proof.observedAt -lt $a.deadline)
$proof.intent=$intent
$proof.reservation=$a.reservation
$proof.authorization=$AuthorizationPin
$proof.disposition=$a.disposition
$pin=Save-Private 'ui-reservation-v2-result.json' (JsonBytes $proof)
[ordered]@{intent=$intent;receipt=$pin;releaseAdmission=$false} | ConvertTo-Json -Compress
