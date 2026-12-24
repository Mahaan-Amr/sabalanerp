# Explicit disposition of one already detached image only. No path parameter.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Permit,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$PermitPin,
    [Parameter(Mandatory)][string]$LegacyAuthorization,
    [Parameter(Mandatory)][string]$Authorization,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$AuthorizationPin,
    [Parameter(Mandatory)][ValidateSet('reclaim-64cb-v2-joint-proof')][string]$Action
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
$legacy='f46324c0fea05c2e815c17057c36db5f6044d95da35e26ecaa318c3a40c12953'
$legacyWindows='7e0ec6f8439495440542db49357f32dc1663cbae8c652a1805e33aad33ac9399'
$probe='b70cf24c007b23a5c92f8cd8296689aa3036bc0e83fd5a5cf00e5750e0e1edfb'
$sample='c7385a9476a947cba8b7483b72ff6845aef1aebfa51c97b3b19f3b32ad45dbe2'
$old=Pinned $LegacyAuthorization $legacyWindows
Require ($old.format -ceq 'held-ui-windows-reclaim/v1' -and $old.permit -ceq $legacy)
$p=Pinned $Permit $PermitPin
$a=Pinned $Authorization $AuthorizationPin
Require ($p.format -ceq 'held-ui-disposition-permit/v2' -and $a.format -ceq 'held-ui-windows-reclaim/v2')
Require ($p.generation -ceq 'ui-64cb7491bd874964ab705bfaed0c321c' -and $p.rawSha256 -ceq $raw -and $p.rawBytes -eq 11GB)
Require ($p.detached -ceq '41229e70a39fced2ebcfdc0b0d398609e2cace7db0b07c4a16164f28fc9b423b')
Require ($p.vaultId -cmatch '^[0-9a-f]{32}$' -and $p.reservation -cmatch '^[0-9a-f]{64}$')
Require ($a.action -ceq 'RECLAIM_64CB_V2_JOINT_ONLY' -and $a.permit -ceq $PermitPin)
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
Require ($old.custody -ceq $p.custody -and $old.reservation -ceq $p.reservation -and
    $old.vaultId -ceq $p.vaultId -and $old.nonce -cne $a.nonce -and $old.nonce -cne $p.nonce)
foreach ($grant in @($p,$a)) {
    Require ($grant.legacyPermit -ceq $legacy -and $grant.legacyWindows -ceq $legacyWindows -and
        $grant.probe -ceq $probe -and $grant.identity.ntfsVolume -ceq '158262914271363137' -and
        $grant.identity.ntfsParent -ceq '5910974510957159' -and $grant.identity.ntfsFile -ceq '4503599627403880' -and
        $grant.identity.wslDevice -ceq '158' -and $grant.identity.wslFile -ceq '4503599627403882' -and
        $grant.identity.wslParent -ceq '5910974510957161' -and $grant.identity.sample -ceq $sample -and
        $grant.identity.rawBytes -eq 11GB -and $grant.identity.rawSha256 -ceq $raw)
}
foreach ($k in @('priorRefusedBeforeIntent','jointIdentityRequired','offsiteReverified','noPriorResult')) {
    Require ($a[$k] -is [bool] -and $a[$k])
}
Require ($a.recoveryReviewSha256 -cmatch '^[0-9a-f]{64}$' -and $a.recoveryReviewSha256 -ceq $p.recoveryReviewSha256)
function Assert-NoClaim {
    $names=@([IO.Directory]::EnumerateFileSystemEntries($directory) | ForEach-Object {[IO.Path]::GetFileName($_)})
    foreach ($n in @('reclaim-64cb-intent.json','reclaim-64cb-result.json','reclaim-64cb-v2-intent.json','reclaim-64cb-v2-result.json')) {
        Require ($names -notcontains $n)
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
Assert-NoClaim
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
public static class HeldUiJoint64cb {
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint mode,uint attrs,IntPtr template);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h, [Out] uint[] info);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle h,int kind,ref int info,uint size);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle h,int kind,[Out] ulong[] info,uint size);
    static void Identity(SafeFileHandle h,ulong id) {
        ulong[] info=new ulong[3];
        if (h.IsInvalid || !GetFileInformationByHandleEx(h,18,info,24) ||
            info[0]!=158262914271363137UL || info[1]!=id || info[2]!=0) throw new Exception("VOLUME_FILE_ID");
    }
    public static SafeFileHandle Parent() {
        var h=CreateFileW(@"C:\Users\PC\sabalanerp-qa-64cb7491bd874964ab705bfaed0c321c",
            128,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
        try {
            Identity(h,5910974510957159UL);
            uint[] i=new uint[13];
            if (!GetFileInformationByHandle(h,i) || (i[0]&0xe10)!=0x10) throw new Exception("PARENT_IDENTITY");
            return h;
        } catch {h.Dispose();throw;}
    }
    public static SafeFileHandle Open(bool final) {
        return CreateFileW(@"C:\Users\PC\sabalanerp-qa-64cb7491bd874964ab705bfaed0c321c\data.ext4",
            final?0x80010000U:0x80000000U,0,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
    }
    public static void Check(SafeFileHandle h) {
        uint[] i=new uint[13];
        Identity(h,4503599627403880UL);
        if (h.IsInvalid || !GetFileInformationByHandle(h,i) || (i[0]&0xe10)!=0 ||
            (((ulong)i[8]<<32)|i[9])!=11811160064UL || i[10]!=1 ||
            (((ulong)i[11]<<32)|i[12])!=4503599627403880UL) throw new Exception("SOURCE_IDENTITY");
    }
    public static void DisposeSource(SafeFileHandle h) {
        Check(h);
        int delete=1;
        if(!SetFileInformationByHandle(h,4,ref delete,4)) throw new Exception("SOURCE_HELD");
    }
}
'@
$challenge=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$rows=[Collections.Generic.List[string]]::new()
function Joint([string]$Phase,[string]$Expected) {
    Window
    Assert-NoClaim
    $linux='/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic'
    $wrapper=@'
import hashlib,os,runpy,stat,sys
from pathlib import Path
p=Path.cwd()/'held_ui_correlation.py'
st=p.lstat()
if p.resolve()!=p or not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_nlink!=1 or stat.S_IMODE(st.st_mode)!=0o400 or hashlib.sha256(p.read_bytes()).hexdigest()!=sys.argv.pop(1):sys.exit(1)
runpy.run_path(str(p),run_name='__main__')
'@
    $result=@($wrapper | & "$env:SystemRoot\System32\wsl.exe" --distribution sabalanerp-qa --user root --cd $linux --exec /usr/bin/python3 -IB - $probe $Phase $challenge $PermitPin)
    Require ($LASTEXITCODE -eq 0 -and $result.Count -eq 1 -and $result[0] -ceq "$Phase|$challenge|$PermitPin|$Expected")
    $rows.Add($result[0])
}
function Sample([IO.FileStream]$Stream) {
    $buf=[byte[]]::new(65536)
    $Stream.ReadExactly($buf,0,$buf.Length)
    Require ((Hash $buf) -ceq $sample)
    $Stream.Position=0
}
$parent=[HeldUiJoint64cb]::Parent()
try {
    Joint 'before' $sample
    $first=[HeldUiJoint64cb]::Open($false)
    try {
        [HeldUiJoint64cb]::Check($first)
        $reader=[IO.FileStream]::new($first,[IO.FileAccess]::Read,65536)
        try {
            Sample $reader
            Joint 'denied' '13'
            [HeldUiJoint64cb]::Check($first)
        } finally {$reader.Dispose()}
    } finally {$first.Dispose()}
    Joint 'after' $sample
    $handle=[HeldUiJoint64cb]::Open($true)
    try {
        [HeldUiJoint64cb]::Check($handle)
        $stream=[IO.FileStream]::new($handle,[IO.FileAccess]::Read,4MB)
        try {
            Sample $stream
            Joint 'final' '13'
            $digest=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
            Require ($digest -ceq $raw -and $stream.Position -eq 11GB -and $stream.ReadByte() -eq -1)
            Joint 'sealed' '13'
            $joint=Hash (Utf8 ($rows -join [char]10))
            [HeldUiJoint64cb]::Check($handle)
            Window
            Assert-NoClaim
            $intent=Save-Private 'reclaim-64cb-v2-intent.json' (JsonBytes @{authorization=$AuthorizationPin;permit=$PermitPin
                rawSha256=$raw;legacyPermit=$legacy;legacyWindows=$legacyWindows;challenge=$challenge;joint=$joint;probe=$probe})
            Window
            [HeldUiJoint64cb]::DisposeSource($handle)
        } finally {$stream.Dispose()}
    } finally {$handle.Dispose()}
} finally {$parent.Dispose()}
Require (!(Test-Path -LiteralPath $source -ErrorAction Stop))
$pin=Save-Private 'reclaim-64cb-v2-result.json' (JsonBytes @{format='held-ui-source-reclaimed/v2';intent=$intent
    authorization=$AuthorizationPin;permit=$PermitPin;reservation=$p.reservation;rawSha256=$raw;rawBytes=11GB
    detached=$p.detached;custody=$p.custody;readback=$p.readback;releaseAdmission=$false;releaseGeneration=$false
    legacyPermit=$legacy;legacyWindows=$legacyWindows;challenge=$challenge;joint=$joint;probe=$probe;identity=$p.identity
    engineAuthorized=$false;at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()})
[ordered]@{intent=$intent;receipt=$pin;releaseAdmission=$false} | ConvertTo-Json -Compress
