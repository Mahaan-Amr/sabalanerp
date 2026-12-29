# Explicit disposition of one already detached image only. No path parameter.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Permit,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$PermitPin,
    [Parameter(Mandatory)][string]$Authorization,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$AuthorizationPin,
    [Parameter(Mandatory)][ValidateSet('reclaim-64cb-after-independent-readback')][string]$Action
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
function Require([bool]$ok) {if (!$ok) {throw 'RECLAIM_REFUSED'}}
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
$source='C:\Users\PC\sabalanerp-qa-64cb7491bd874964ab705bfaed0c321c\data.ext4'
$raw='23d9dd9970c9e947eec8fb981b5ca457e72ee1f6f9bdafd77baf723018a71e2b'
$p=Pinned $Permit $PermitPin
$a=Pinned $Authorization $AuthorizationPin
Require ($p.format -ceq 'held-ui-disposition-permit/v1' -and $a.format -ceq 'held-ui-windows-reclaim/v1')
Require ($p.generation -ceq 'ui-64cb7491bd874964ab705bfaed0c321c' -and $p.rawSha256 -ceq $raw -and $p.rawBytes -eq 11GB)
Require ($p.detached -ceq '41229e70a39fced2ebcfdc0b0d398609e2cace7db0b07c4a16164f28fc9b423b')
Require ($p.vaultId -cmatch '^[0-9a-f]{32}$' -and $p.reservation -cmatch '^[0-9a-f]{64}$')
Require ($a.action -ceq 'RECLAIM_ONLY_64CB_SOURCE_ONCE' -and $a.permit -ceq $PermitPin)
Require ($a.operatorSha256 -ceq (Hash ([IO.File]::ReadAllBytes($PSCommandPath))) -and $a.operatorSha256 -ceq $p.windows)
Require ($a.nonce -cmatch '^[0-9a-f]{64}$' -and $a.nonce -cne $p.nonce)
foreach ($k in @('custody','reservation','rawSha256','readback','archiveSha256','keyPin','vaultId')) {
    Require ($a[$k] -ceq $p[$k])
}
foreach ($k in @('independentReview','referenceAware','exclusiveWindow','twoRecoveryPoints','holdsPreserved',
                  'recoverableOffsite','durableKeyVerified','locksVerified','sourceOnly','noActiveOperation')) {
    Require ($a[$k] -is [bool] -and $a[$k])
}
foreach ($o in @($p,$a)) {
    foreach ($k in @('releaseAdmission','releaseGeneration','engineAuthorized')) {
        Require ($o[$k] -is [bool] -and !$o[$k])
    }
}
function Window {
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Require ($p.at -is [long] -and $a.issuedAt -is [long] -and $a.deadline -is [long] -and $p.deadline -is [long])
    Require ($p.at -lt $a.issuedAt -and $a.issuedAt -le $now -and $now -lt $a.deadline -and
             $a.deadline -le $p.deadline -and $p.deadline -le $p.at+900000)
}
Window
$directory=Join-Path $env:USERPROFILE ('sabalan-preservation-'+$p.vaultId)
$null=Assert-PrivateQaItem $directory
Require ((Hash (Load-Private (Join-Path $directory 'key.dpapi'))) -ceq $p.keyPin)
$rb=Pinned $a.readbackFile $p.readback
Require ($rb.format -ceq 'isolated-ui-readback/v1' -and $rb.id -ceq $p.vaultId -and
    $rb.readbackSha256 -ceq $raw -and $rb.rawBytes -eq 11GB -and $rb.archiveSha256 -ceq $p.archiveSha256)
$physical=Join-Path $PSScriptRoot 'erp-edge-qa-physical.ps1'
Require ((Hash ([IO.File]::ReadAllBytes($physical))) -ceq '473eef52899b358b5c5cc7b873c768eea5a9e2ced4d9ab205466de326b66f79a')
$state=& $physical -AllocationOnly -Witness ui -BackingFile $source | ConvertFrom-Json
Require ($state.sufficient -and $state.backing.privateAcl -and $state.backing.bytes -eq 11GB -and $state.cFree -lt 15GB)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class HeldUi64cb {
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint mode,uint attrs,IntPtr template);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h, [Out] uint[] info);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle h,int kind,ref int info,uint size);
    public static SafeFileHandle Open() {
        return CreateFileW(@"C:\Users\PC\sabalanerp-qa-64cb7491bd874964ab705bfaed0c321c\data.ext4",
            0x80010000,0,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
    }
    public static void Check(SafeFileHandle h) {
        uint[] i=new uint[13];
        if (h.IsInvalid || !GetFileInformationByHandle(h,i) || (i[0]&0xe10)!=0 ||
            (((ulong)i[8]<<32)|i[9])!=11811160064UL || i[10]!=1 ||
            (((ulong)i[11]<<32)|i[12])!=4503599627403882UL) throw new Exception("SOURCE_IDENTITY");
    }
    public static void DisposeSource(SafeFileHandle h) {
        Check(h);
        int delete=1;
        if(!SetFileInformationByHandle(h,4,ref delete,4)) throw new Exception("SOURCE_HELD");
    }
}
'@
$handle=[HeldUi64cb]::Open()
try {
    [HeldUi64cb]::Check($handle)
    $stream=[IO.FileStream]::new($handle,[IO.FileAccess]::Read,4MB)
    try {
        $digest=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
        Require ($digest -ceq $raw -and $stream.Position -eq 11GB -and $stream.ReadByte() -eq -1)
        Window
        $intent=Save-Private 'reclaim-64cb-intent.json' (JsonBytes @{authorization=$AuthorizationPin;permit=$PermitPin;rawSha256=$raw})
        Window
        [HeldUi64cb]::DisposeSource($handle)
    } finally {$stream.Dispose()}
} finally {$handle.Dispose()}
Require (!(Test-Path -LiteralPath $source -ErrorAction Stop))
$pin=Save-Private 'reclaim-64cb-result.json' (JsonBytes @{format='held-ui-source-reclaimed/v1';intent=$intent
    authorization=$AuthorizationPin;permit=$PermitPin;reservation=$p.reservation;rawSha256=$raw;rawBytes=11GB
    detached=$p.detached;custody=$p.custody;readback=$p.readback;releaseAdmission=$false;releaseGeneration=$false
    engineAuthorized=$false;at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()})
[ordered]@{intent=$intent;receipt=$pin;releaseAdmission=$false} | ConvertTo-Json -Compress
