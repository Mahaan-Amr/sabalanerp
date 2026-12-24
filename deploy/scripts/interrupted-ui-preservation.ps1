# Windows-only. No plaintext temporary files, key arguments or remote credentials.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('fingerprint','measure','commit','readback')][string]$Mode,
    [Parameter(Mandatory)][string]$Review,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$ReviewPin,
    [ValidatePattern('^[0-9a-f]{32}$')][string]$Id,
    [ValidatePattern('^[0-9a-f]{64}$')][string]$MeasurementPin,
    [ValidatePattern('^[0-9a-f]{64}$')][string]$CommitPin,
    [ValidatePattern('^[0-9a-f]{64}$')][string]$WrappedKeyPin
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
function Require([bool]$Condition) { if (!$Condition) {throw 'ISOLATED_UI_PROOF_REQUIRED'} }
Require ($IsWindows -and $PSVersionTable.PSVersion -ge [version]'7.4' -and [BitConverter]::IsLittleEndian)
Require ($Mode -cin @('fingerprint','measure','commit','readback'))
Require ($env:USERPROFILE -cmatch '^C:\\Users\\[a-zA-Z0-9._-]+$')
$chunk=4MB
$size=11GB
$count=[int]($size/$chunk)
$user=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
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
function Fresh($Proof) {
    Require ($Proof.observedAt -is [long])
    $age=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$Proof.observedAt
    Require ($age -ge 0 -and $age -lt 900000 -and $Proof.releaseAdmission -is [bool] -and !$Proof.releaseAdmission)
}
function Flags($Proof,[string[]]$Names) {
    foreach ($name in $Names) {Require ($Proof[$name] -is [bool] -and $Proof[$name])}
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class InterruptedEvidence {
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint mode,uint attrs,IntPtr template);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h, [Out] uint[] info);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle h,int kind,[Out] ulong[] info,uint size);
    [StructLayout(LayoutKind.Sequential)]
    struct Standard {
        public long AllocationSize, EndOfFile;
        public uint NumberOfLinks;
        public byte DeletePending, Directory;
    }
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle h,int kind,out Standard info,uint size);
    static void Identity(SafeFileHandle h,ulong id) {
        ulong[] info=new ulong[3];
        if (h.IsInvalid || !GetFileInformationByHandleEx(h,18,info,24) ||
            info[0]!=158262914271363137UL || info[1]!=id || info[2]!=0) throw new Exception("VOLUME_FILE_ID");
    }
    public static SafeFileHandle Parent(ulong parent) {
        var h=CreateFileW(@"C:\Users\PC\sabalanerp-qa-9a9bac9b5b2740488a7a0c3dcd03832f",
            128,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
        try {
            Identity(h,parent);
            uint[] i=new uint[13];
            if (!GetFileInformationByHandle(h,i) || (i[0]&0xe10)!=0x10) throw new Exception("PARENT_IDENTITY");
            return h;
        } catch {h.Dispose();throw;}
    }
    public static SafeFileHandle Open() {
        return CreateFileW(@"C:\Users\PC\sabalanerp-qa-9a9bac9b5b2740488a7a0c3dcd03832f\data.ext4",
            0x80000000U,0,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
    }
    public static void Check(SafeFileHandle h,ulong file,ulong change) {
        uint[] i=new uint[13];
        Identity(h,file);
        var basic=new ulong[5];
        if (!GetFileInformationByHandleEx(h,0,basic,40) || basic[3]!=change)
            throw new Exception("SOURCE_CHANGED");
        Standard s;
        if(!GetFileInformationByHandleEx(h,1,out s,24) || s.NumberOfLinks!=1 || s.DeletePending!=0 ||
            s.Directory!=0 || s.AllocationSize!=11811160064L || s.EndOfFile!=11811160064L)
            throw new Exception("PHYSICAL_FILE");
        if (h.IsInvalid || !GetFileInformationByHandle(h,i) || (i[0]&0xe10)!=0 ||
            (((ulong)i[8]<<32)|i[9])!=11811160064UL || i[10]!=1 ||
            (((ulong)i[11]<<32)|i[12])!=file) throw new Exception("SOURCE_IDENTITY");
    }
}
'@
function Source-Identity($p) {
    Require ($p.ntfsVolume -ceq '158262914271363137')
    foreach ($k in 'ntfsFile','ntfsParent','changeTime') {
        Require ($p[$k] -is [string] -and $p[$k] -cmatch '\A[1-9][0-9]{0,19}\z' -and ([uint64]$p[$k]).ToString() -ceq $p[$k])
    }
}
function Check-Source($stream,$p) {
    [InterruptedEvidence]::Check($stream.SafeFileHandle,[uint64]$p.ntfsFile,[uint64]$p.changeTime)
}
function Open-Source($Proof) {
    Require ($Proof.generation -cmatch '^ui-[a-f0-9]{32}$' -and $Proof.rawBytes -eq $size)
    $parent=Join-Path $env:USERPROFILE ('sabalanerp-qa-'+$Proof.generation.Substring(3))
    $null=Assert-PrivateQaItem $parent
    $path=Join-Path $parent 'data.ext4'
    $file=Assert-PrivateQaItem $path
    Require (!$file.PSIsContainer -and $file.Length -eq $size)
    Single $path
    $volume=Get-Volume -DriveLetter C
    Require ($volume.FileSystem -eq 'NTFS' -and $volume.HealthStatus -eq 'Healthy')
    $h=[InterruptedEvidence]::Open()
    try {
        [InterruptedEvidence]::Check($h,[uint64]$Proof.identity.ntfsFile,[uint64]$Proof.identity.changeTime)
        return [IO.FileStream]::new($h,[IO.FileAccess]::Read)
    } catch {$h.Dispose();throw}
}
function Connect-Vault([string]$Action,[switch]$Original) {
    Require ($Action -cin @('commit','readback'))
    if ($Original) {
        Require ($Action -ceq 'readback')
        $receiver='/root/sabalan-isolated-ui-vault.py'
        $pin=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'isolated_ui_vault.py')).Hash.ToLowerInvariant()
        Require ($pin -ceq '1eb4ed7b0a21ba71c47e54c7708b64c2fe21ce9a761ec2a0d98702b55eb9506c')
    } else {
        $receiver='/root/sabalan-interrupted-ui-vault.py'
        $pin=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'interrupted_ui_vault.py')).Hash.ToLowerInvariant()
        Require ($pin -ceq 'd827129122627379f9b58802b487e2912a962789b2f54b845d729a402e616063')
    }
    $command='cd /root && test ! -L {0} && test "$(/usr/bin/stat -c %u:%a:%h {0})" = 0:400:1 && test "$(/usr/bin/sha256sum {0})" = "{1}  {0}" && exec /usr/bin/python3 -IB {0} {2}' -f $receiver,$pin,$Action
    $info=[Diagnostics.ProcessStartInfo]::new("$env:SystemRoot\System32\OpenSSH\ssh.exe")
    $info.UseShellExecute=$false
    $info.RedirectStandardInput=$true
    $info.RedirectStandardOutput=$true
    $info.StandardInputEncoding=[Text.Encoding]::ASCII
    foreach ($arg in @('-T','-oBatchMode=yes','-oIdentitiesOnly=yes','-oStrictHostKeyChecking=yes',
            '-oControlPath=none','-oForwardAgent=no','-oClearAllForwardings=yes','-oConnectTimeout=15',
            '-oServerAliveInterval=15','-oServerAliveCountMax=3','sabalan-backup',$command)) {
        $info.ArgumentList.Add($arg)
    }
    return [Diagnostics.Process]::Start($info)
}
$codecPath=Join-Path $PSScriptRoot 'SuccessorVault.cs'
$codecPin='b6f6cf24713a14b8da60647788495a9efc28c5945c636fc89e1a291b9238d71a'
Require ((Get-FileHash -LiteralPath $codecPath).Hash.ToLowerInvariant() -ceq $codecPin)
Add-Type -Path $codecPath
$old='ui-64cb7491bd874964ab705bfaed0c321c'
$oldRaw='23d9dd9970c9e947eec8fb981b5ca457e72ee1f6f9bdafd77baf723018a71e2b'
$green='7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
$candidate='e18dd4579e0454de7827dcf6c210cc04d2129a76'
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
function Digest($value) {Require ($value -is [string] -and $value -cmatch '\A[0-9a-f]{64}\z')}
function Blocked($row) {Require ($row.releaseAdmission -is [bool] -and !$row.releaseAdmission)}
function Decode([byte[]]$bytes) {
    return ([Text.UTF8Encoding]::new($false,$true).GetString($bytes) | ConvertFrom-Json -AsHashtable -Depth 100)
}
function Read-Record([string]$name,[int]$length,[string]$pin) {
    if ($restoring) {
        $data=[byte[]]::new($length)
        $stream.ReadExactly($data,0,$length)
    } else {
        $path=Join-Path $records $name
        $item=Assert-PrivateQaItem $path
        Require (!$item.PSIsContainer -and $item.Length -eq $length)
        Single $path
        $data=[IO.File]::ReadAllBytes($path)
        Require ($data.Length -eq $length)
        $stream.Write($data,0,$length)
    }
    Require ((Hash $data) -ceq $pin)
    return ,$data
}
function External($m,[byte[]]$recovered) {
    $restoring=$Mode -ceq 'readback'
    $records=Join-Path $env:USERPROFILE ('sabalan-interrupted-records-'+$m.generation)
    if ($restoring) {$stream=[IO.MemoryStream]::new($recovered,$false)}
    else {
        $null=Assert-PrivateQaItem $records
        $stream=[IO.MemoryStream]::new()
    }
    try {
        Digest $m.externalRecordsSha256
        Require ($m.inventoryBytes -is [long] -and $m.inventoryBytes -ge 1 -and $m.inventoryBytes -le 65536)
        $manifest=Decode (Read-Record 'inventory.json' $m.inventoryBytes $m.externalRecordsSha256)
        Require ($manifest.format -ceq 'interrupted-ui-records/v1' -and $manifest.generation -ceq $m.generation -and
            $manifest.records -is [array] -and $manifest.records.Count -le 256)
        Flags $manifest @('independentReview','completeInventory','holdsPreserved')
        Blocked $manifest
        $files=@{}
        $pins=[hashtable]::new([StringComparer]::Ordinal)
        foreach ($r in $manifest.records) {
            $name=$r.name
            Require ($name -is [string] -and $name -cmatch '\A[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}[a-zA-Z0-9]\z' -and
                $name -notmatch '^(inventory\.json$|(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$))' -and
                !$files.ContainsKey($name) -and $r.bytes -is [long] -and $r.bytes -gt 0 -and $r.bytes -le 32MB -and
                $stream.Position+$r.bytes -le 256MB)
            Digest $r.sha256
            $files[$name]=Read-Record $name $r.bytes $r.sha256
            $pins[$name]=$r.sha256
        }
        Require ($stream.Position -eq $stream.Length -and $pins['incident.json'] -ceq $m.incident)
        if (!$restoring) {
            $items=@(Get-ChildItem -LiteralPath $records -Force)
            Require ($items.Count -eq $files.Count+1)
            foreach ($item in $items) {Require ($item.Name -ceq 'inventory.json' -or $item.Name -cin $files.Keys)}
        }
        $event=Decode $files['incident.json']
        Deny-Authority $event
        Flags $event @('independentReview','holdsPreserved','interruptionConfirmed','historyPreserved','oldEscrowLost',
            'noOrderlyExitProof','supportObligationPreserved','originalsRetained','unknownsPreserved')
        Require ($event.format -ceq 'interrupted-ui-incident/v1' -and $event.generation -ceq $m.generation -and
            $event.kernelBoot -ceq '0995811f-5f0e-41fd-aad9-a15497fe318a' -and $event.engineId -ceq '7cadb6b8-bed9-4603-9856-17fed9f6b1dc' -and
            $event.rawSha256 -ceq $m.rawSha256 -and $event.rawBytes -eq $size -and $event.sourceInode -ceq '1970324838631720' -and
            $event.priorGeneration -ceq $old -and $event.priorRaw -ceq $oldRaw -and
            $event.priorArchive -ceq $m.prior.archiveSha256 -and $event.priorReadback -ceq $m.prior.readback -and
            $event.observedAt -is [long] -and $event.observedAt -le $m.reviewedAt)
        foreach ($k in 'ntfsFile','ntfsParent','ntfsVolume','changeTime') {Require ($event.identity[$k] -ceq $m.identity[$k])}
        foreach ($k in 'kernel','poweroff','pid1','loop','mounts','processes','locks','leases','holds','priorCustody','inventoryMap','detachEvidence','crossOS','rawHash') {
            Digest $event.evidence[$k]
            Require ($pins[$k+'.json'] -ceq $event.evidence[$k])
        }
        Require ($pins['prior-detached.json'] -ceq '41229e70a39fced2ebcfdc0b0d398609e2cace7db0b07c4a16164f28fc9b423b' -and
            $pins['prior-transfer-ready.json'] -ceq '6184473480befdbb162bf22844109c509a7b9eea23f442d28ea5bc451f74a70c' -and
            $pins['prior-readback.json'] -ceq $m.prior.readback -and $pins['prior-commit.json'] -ceq $m.prior.commit -and
            $pins['prior-measure.json'] -ceq $m.prior.measurement -and $pins['prior-admission.json'] -ceq $m.prior.admission -and
            $pins['prior-shutdown.json'] -ceq $m.prior.shutdown)
        Require ($event.lastHealthy -ceq '2026-12-24T22:41:13Z' -and $event.poweroff -ceq '2026-12-24T22:44:23Z' -and
            $event.restartObserved -ceq '2026-12-24T22:51:15Z' -and $event.unmountKernelSeconds -ceq '50651.524282' -and
            $event.supportUntil -ceq '2026-12-25T18:49:20.785Z' -and $event.outcome -ceq 'INTERRUPTED_UNRESOLVED')
        $raw=Decode $files['rawHash.json']
        Require ($raw.format -ceq 'interrupted-ui-raw/v1' -and $raw.generation -ceq $m.generation -and
            $raw.rawBytes -eq $size -and $raw.rawSha256 -ceq $m.rawSha256 -and $raw.observedAt -le $event.observedAt -and
            $raw.review -ceq $pins['fingerprint-review.json'])
        Blocked $raw
        foreach ($k in 'ntfsFile','ntfsParent','ntfsVolume','changeTime') {Require ($raw.identity[$k] -ceq $m.identity[$k])}
        $fp=Decode $files['fingerprint-review.json']
        Deny-Authority $fp
        Require ($fp.format -ceq 'interrupted-ui-fingerprint/v1' -and $fp.generation -ceq $m.generation -and
            $fp.incident -ceq $pins['initial-incident.json'] -and $fp.fenceSha256 -ceq $pins['fingerprint-fence.json'] -and
            $fp.operatorSha256 -ceq (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant())
        $detach=Decode $files['detachEvidence.json']
        Deny-Authority $detach
        Flags $detach @('independentReview','allNamespaces','noLoopReference','noMount','noWriter','detachmentVerified','crossOSIdentityVerified')
        Require ($detach.generation -ceq $m.generation -and $detach.rawSha256 -ceq $m.rawSha256 -and
            $detach.crossOS -ceq $pins['crossOS.json'] -and $detach.observedAt -le $event.observedAt)
        Require ($pins['startup.json'] -ceq '481e4dfdd2e8772b8079c7f0ace331286a556fb7ca542cfa1bc4de773eec2857' -and
            $pins['daemon.json'] -ceq '006cb4fc4ee8e4fe86ce36f9f5861847db8780769bbff5bccd6af5230dd010b1' -and
            $pins['custody.json'] -ceq '1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881' -and
            $pins['freeze-2.json'] -ceq 'bb26cec71bc816990c01078b900262de3c55d1c9d0bc77ffe98139b87dc7e11f')
        $publications = @(
            'c4da7541eea573f174ff5d6b6e62d79f7cb18b11cd1b9f971916aca6c3959570',
            '04b34e783facd35eb3378a7c9b819a88fd796d053946079879270a1a0c1b0fc0',
            '3f7cfbd14a1b3d2001d84d4dcfa09737744d07fb97dd5d3158599a1eb404231e')
        $returned='34fe2237efa581cfe5fca87cd97846a7fad56671c43e951a41a96887dc7223f4'
        Require ($pins['ui-9a9b-rollback-index.json'] -ceq '2a6674ac0fc4223c017b4a12df2cef96c8090ed7a6e7d1b0dee58bdc06e6142a')
        $liveName='ui-9a9b-live-records-1798139144764.json'
        Require ($pins[$liveName] -ceq '910c167d555d9c31229792383cb20377ed3cb64fa89515e307b69eaa0e689e04')
        $observed=Decode $files[$liveName]
        foreach ($name in $observed.inputs.Keys) {
            Require ($pins[$name] -ceq $observed.inputs[$name].sha256 -and $files[$name].Length -eq $observed.inputs[$name].bytes)
        }
        $original=Decode $files['ui-9a9b-rollback-index.json']
        Require ($pins['record-ui-two-failure.json'] -ceq $original.failure -and $pins['record-ui-two-intent.json'] -ceq $original.intent)
        for ($n=0;$n -lt 3;$n++) {
            Require ($pins[('published-{0:D8}.json' -f ($n+1))] -ceq $publications[$n])
        }
        Require ($pins['record-ui-two-return.json'] -ceq $returned -and $pins['green-manifest.json'] -ceq $green -and
            $pins['synthetic-complete.json'] -ceq '082bdd44dca914ba54f5105a84b324f7c20312aaa503785afcb5c7086fa1e188' -and
            $pins['runtime-terminal.json'] -ceq 'e6dbc8f75a97660f959c0693cf0f564be24ccce111a4af9efc8c3e13e4ce542a' -and
            (Decode $files['green-manifest.json']).commit -ceq $candidate)
        if (!$restoring) {return ,$stream.ToArray()}
    } finally {$stream.Dispose()}
}
function Capacity($p,[bool]$fresh) {
    foreach ($role in 'production','qa') {
        $gate=$p[$role]
        Flags $gate @('ok','sufficient')
        Digest $gate.pin
        Require ($gate.requiredBytes -is [long] -and $gate.availableBytes -is [long] -and
            $gate.observedAt -is [long] -and $gate.observedAt -le $p.observedAt -and $gate.observedAt -gt 0 -and
            $gate.requiredBytes -gt 0 -and $gate.requiredBytes -lt 9007199254740992 -and $gate.availableBytes -ge $gate.requiredBytes)
        if ($fresh) {Require ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$gate.observedAt -lt 900000)}
    }
    $floor=[Math]::Max([long]$p.production.requiredBytes,5000000000L)+[Math]::Max([long]$p.qa.requiredBytes,1100000000L)+1GB+16MB
    return [Math]::Min([long]$p.production.availableBytes,[long]$p.qa.availableBytes)-$floor-1
}
function Begin-Vault($ssh,$req) {
    $data=JsonBytes $req
    $writer=$ssh.StandardInput.BaseStream
    $writer.Write($data,0,$data.Length)
    $writer.Flush()
}
function End-Vault($ssh) {
    try {if (!$ssh.HasExited) {$ssh.Kill()}} finally {$ssh.Dispose()}
}
function Import-Prior($ref) {
    $id1=$ref.id
    Require ($id1 -cmatch '\A[0-9a-f]{32}\z' -and $id1 -cne $Id)
    foreach ($k in 'commit','keyPin','archiveSha256','measurement','admission','shutdown','readback') {Digest $ref[$k]}
    $dir=Join-Path $env:USERPROFILE ('sabalan-preservation-'+$id1)
    $null=Assert-PrivateQaItem $dir
    $first=Pinned (Join-Path $dir 'commit.json') $ref.commit
    $one=Pinned (Join-Path $dir 'measure.json') $ref.measurement
    Require ($ref.receipt -cmatch '\Areadback-[a-f0-9]{32}\.json\z')
    $receipt=Pinned (Join-Path $dir $ref.receipt) $ref.readback
    $req=$first.remote.request
    Require ($req.Count -eq 8 -and $req.bytes -is [long] -and $req.bytes -gt 0 -and $req.bytes -le 12GB)
    foreach ($k in 'observedAt','production','qa') {Require ($req[$k] -is [long] -and $req[$k] -gt 0)}
    foreach ($obj in $first,$first.remote,$one,$receipt) {Blocked $obj}
    foreach ($obj in $receipt,$one) {
        Require ($obj.generation -ceq $old -and $obj.outcome -ceq 'rolled-back' -and $obj.id -ceq $id1 -and
            $obj.rawBytes -eq $size -and $obj.bytes -eq $req.bytes)
    }
    Require ($one.format -ceq 'isolated-ui-measure/v1' -and $one.frames -eq $count -and $one.rawSha256 -ceq $oldRaw -and
        $one.shutdown -ceq $ref.shutdown -and $req.shutdown -ceq $ref.shutdown -and $req.id -ceq $id1 -and
        $req.measurement -ceq $ref.measurement -and $req.admission -ceq $ref.admission -and
        $first.remote.sha256 -ceq $ref.archiveSha256 -and $first.keyPin -ceq $ref.keyPin -and
        $receipt.format -ceq 'isolated-ui-readback/v1' -and $receipt.custodyReleased -eq $false -and
        $receipt.archiveSha256 -ceq $ref.archiveSha256 -and $receipt.commit -ceq $ref.commit -and
        $receipt.admission -ceq $ref.admission -and $receipt.measurement -ceq $ref.measurement -and
        $receipt.readbackSha256 -ceq $oldRaw)
    $wrapped=Load-Private (Join-Path $dir 'key.dpapi')
    Require ((Hash $wrapped) -ceq $ref.keyPin)
    $context="$id1|$($ref.measurement)|$($ref.admission)"
    $priorKey=[Security.Cryptography.ProtectedData]::Unprotect($wrapped,(Utf8 "sabalan-isolated-preservation/v1|$context"),$scope)
    try {
        $conn=Connect-Vault readback -Original
        try {
            Begin-Vault $conn $req
            $conn.StandardInput.Close()
            $codec.Seed($conn.StandardOutput.BaseStream,$priorKey,$context,$req.bytes,$ref.archiveSha256)
            Require ($conn.WaitForExit(30000) -and $conn.ExitCode -eq 0)
        } finally {End-Vault $conn}
    } finally {[Array]::Clear($priorKey,0,$priorKey.Length)}
}
function Transfer($req,$m,[byte[]]$key,[bool]$upload) {
    $context="interrupted|$Id|$MeasurementPin|$ReviewPin"
    $source=$null
    $ssh=$null
    try {
        if ($upload) {
            Fence $proof
            $bundle=External $m $null
            $source=Open-Source $m
            Fence $proof
            Require ((Capacity $proof $true) -ge $req.bytes)
            $ssh=Connect-Vault commit
            Begin-Vault $ssh $req
            Require ($ssh.StandardOutput.ReadLine() -ceq 'READY')
            $writer=$ssh.StandardInput.BaseStream
            $null=$codec.Run($source,$writer,$key,$context,$req.bytes,$m.rawSha256,$bundle,$m.bundleBytes,$m.bundleSha256,$dependent)
            Require ($source.Length -eq $size)
            Check-Source $source $m.identity
            $writer.Write((Utf8 $codec.WireHash),0,64)
            $ssh.StandardInput.Close()
            $line=$ssh.StandardOutput.ReadLine()
            Require ($line.Length -le 4096 -and $null -eq $ssh.StandardOutput.ReadLine())
            $remote=$line | ConvertFrom-Json -AsHashtable
            Blocked $remote
            Require ($remote.sha256 -ceq $codec.WireHash)
            foreach ($k in $req.Keys) {Require ($req[$k] -ceq $remote.request[$k])}
        } else {
            $ssh=Connect-Vault readback
            Begin-Vault $ssh $req
            $ssh.StandardInput.Close()
            $restored=$codec.Run($null,$ssh.StandardOutput.BaseStream,$key,$context,$req.bytes,$m.rawSha256,$null,$m.bundleBytes,$m.bundleSha256,$dependent)
        }
        Require ($ssh.WaitForExit(30000) -and $ssh.ExitCode -eq 0)
        if ($upload) {return $remote}
        Require ($codec.WireHash -ceq $commit.remote.sha256)
        External $m $restored
        return $codec.WireHash
    } finally {
        if ($null -ne $source) {$source.Dispose()}
        if ($null -ne $ssh) {End-Vault $ssh}
    }
}
function Deny-Authority($p) {
    Blocked $p
    foreach ($k in 'qualified','apiAdmission','releaseGeneration','custodyReleased','deletionAuthorized','cleanShutdownProven','restartAuthorized','detachAuthorized','replay') {
        Require ($p[$k] -is [bool] -and !$p[$k])
    }
}
function Fence($p) {
    Fresh $p
    Flags $p @('detachmentVerified','exclusiveWindow','noReattachment','writersFenced','sourceIdentityVerified',
        'holdsPreserved','permanentDualHold','durableBaseKeyVerified','independentReview','referenceAware',
        'priorCustodyInterrupted','twoRecoveryPoints','preservationOnly','supportPreserved','localSixProtected')
    Require ($p.observedAt -gt [DateTimeOffset]::Parse('2026-12-24T22:51:15Z').ToUnixTimeMilliseconds())
    Require ($p.fenceAt -is [long] -and $p.fenceAt -le $p.observedAt -and
        [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$p.fenceAt -lt 900000)
    Digest $p.fenceSha256
    $null=Assert-PrivateQaItem (Join-Path $env:USERPROFILE 'sabalan-interrupted-fences')
    $gate=Pinned (Join-Path $env:USERPROFILE ('sabalan-interrupted-fences\'+$p.fenceSha256+'.json')) $p.fenceSha256
    Deny-Authority $gate
    Flags $gate @('independentReview','noLoopReference','noMount','noWriter','allNamespaces','noReattachment','exclusiveWindow')
    Require ($gate.generation -ceq $p.generation -and $gate.observedAt -eq $p.fenceAt -and $gate.incident -ceq $p.incident -and
        $gate.rawSha256 -ceq $p.rawSha256 -and $gate.action -ceq $Mode)
    foreach ($k in 'ntfsFile','ntfsParent','ntfsVolume','changeTime') {Require ($gate.identity[$k] -ceq $p.identity[$k])}
}
function Invoke-Preservation {
    Digest $ReviewPin
    if ($Mode -ceq 'readback') {Digest $WrappedKeyPin} else {Require (!$WrappedKeyPin)}
    $proof=Pinned $Review $ReviewPin
    Deny-Authority $proof
    Source-Identity $proof.identity
    if ($Mode -cne 'readback') {Fence $proof}
    Require ($proof.generation -ceq 'ui-9a9bac9b5b2740488a7a0c3dcd03832f' -and
        $proof.observedAt -gt [DateTimeOffset]::Parse('2026-12-24T22:51:15Z').ToUnixTimeMilliseconds() -and
        $proof.qualified -is [bool] -and !$proof.qualified -and $proof.apiAdmission -is [bool] -and !$proof.apiAdmission)
    Require ($proof.operatorSha256 -ceq (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant())
    $initial=$Mode -ceq 'measure'
    if ($initial) {
        Require (!$Id -and !$MeasurementPin -and !$CommitPin)
        $Id=[guid]::NewGuid().ToString('N')
    }
    Require ($Id -cmatch '\A[0-9a-f]{32}\z')
    $directory=Join-Path $env:USERPROFILE ('sabalan-interruption-'+$Id)
    if ($initial) {
        Fresh $proof
        Require ($proof.format -ceq 'interrupted-ui-measure-review/v1')
        Flags $proof @('independentReview','failedWitnessPreserved','historicalReturnPreserved','completeInventory','holdsPreserved',
            'detachmentVerified','writersFenced','referenceAware','exclusiveWindow')
        $maximum=Capacity $proof $true
        Require ($maximum -gt 0)
        $m=[ordered]@{format='interrupted-ui-measure/v1';id=$Id;generation=$proof.generation;rawBytes=$proof.rawBytes
            identity=$proof.identity;prior=$proof.prior;rawSha256=$proof.rawSha256;incident=$proof.incident;inventoryBytes=$proof.inventoryBytes
            externalRecordsSha256=$proof.externalRecordsSha256;dictionaryMiB=$proof.dictionaryMiB;basis=$proof.basis
            review=$ReviewPin;reviewedAt=$proof.observedAt;codec=$codecPin;releaseAdmission=$false}
    } else {
        Digest $MeasurementPin
        $null=Assert-PrivateQaItem $directory
        $m=Pinned (Join-Path $directory 'measure.json') $MeasurementPin
        Blocked $m
        Require ($m.format -ceq 'interrupted-ui-measure/v1' -and $m.codec -ceq $codecPin -and $m.id -ceq $Id -and
            $m.bytes -is [long] -and $m.bytes -gt 0 -and $m.bytes -le 12GB -and $m.bytes%4MB -eq 0)
        Require ($proof.observedAt -is [long] -and $proof.observedAt -ge $m.reviewedAt -and $proof.format -ceq 'interrupted-ui-admission/v1' -and $proof.measurement -ceq $MeasurementPin -and
            $proof.incident -ceq $m.incident -and $proof.id -ceq $Id -and $proof.generation -ceq $m.generation -and
            $proof.externalRecordsSha256 -ceq $m.externalRecordsSha256 -and $proof.review -ceq $m.review)
        Flags $proof @('detachmentVerified','writersFenced','holdsPreserved','independentReview','referenceAware','exclusiveWindow')
        if ($Mode -ceq 'commit') {Fresh $proof; Require (!$CommitPin)}
        else {Digest $CommitPin}
        Require ((Capacity $proof ($Mode -ceq 'commit')) -ge $m.bytes)
    }
    Digest $m.incident
    Require ($m.rawSha256 -ceq $proof.rawSha256 -and $m.prior.archiveSha256 -ceq $proof.prior.archiveSha256)
    foreach ($k in 'ntfsFile','ntfsParent','ntfsVolume','changeTime') {Require ($proof.identity[$k] -ceq $m.identity[$k])}
    Digest $m.rawSha256
    Require ($env:USERPROFILE -ceq 'C:\Users\PC' -and $m.generation -cmatch '\Aui-[0-9a-f]{32}\z' -and
        $m.generation -cne $old -and $m.rawSha256 -cne $oldRaw -and $m.rawBytes -is [long] -and $m.rawBytes -eq $size -and
        $m.dictionaryMiB -is [long] -and $m.dictionaryMiB -ge 256 -and $m.dictionaryMiB -le 8192)
    $os=Get-CimInstance -ClassName Win32_OperatingSystem
    Require ([Environment]::Is64BitProcess -and $os.FreePhysicalMemory*1KB -gt ($m.dictionaryMiB*1MB+3GB))
    Require ($m.dictionaryMiB%256 -eq 0)
    $codec=[SuccessorVault]::new($m.dictionaryMiB)
    $dependent=$null -ne $m.basis
    if (!$dependent) {
        # Verify the full historical archive without using it as a compression dictionary.
        $codec=[SuccessorVault]::new(256)
        Import-Prior $m.prior
        $codec=[SuccessorVault]::new($m.dictionaryMiB)
    }
    if ($dependent) {
        Flags $proof @('dependencyAuthorized','permanentDualHold','durableBaseKeyVerified')
        Digest $proof.retentionSha256
        Require ($proof.retentionSha256 -ceq $m.basis.retentionSha256)
        if ($initial) {
            $prior=$proof.standalone
            Require ($prior.id -cmatch '\A[0-9a-f]{32}\z')
            Digest $prior.measurement
            $dir=Join-Path $env:USERPROFILE ('sabalan-interruption-'+$prior.id)
            $null=Assert-PrivateQaItem $dir
            $full=Pinned (Join-Path $dir 'measure.json') $prior.measurement
            foreach ($k in 'format','generation','rawBytes','rawSha256','incident','inventoryBytes','externalRecordsSha256','dictionaryMiB','codec') {
                Require ($full[$k] -ceq $m[$k])
            }
            Blocked $full
            Require ($full.id -ceq $prior.id -and $null -eq $full.basis -and $full.bytes -gt $maximum)
        }
        foreach ($k in 'id','archiveSha256','commit','measurement','admission','shutdown','keyPin','readback','receipt') {
            Require ($m.basis[$k] -ceq $m.prior[$k])
        }
        Import-Prior $m.prior
        if ($Mode -ceq 'commit') {Fresh $proof; Require ((Capacity $proof $true) -ge $m.bytes)}
    }
    if ($initial) {
        $bundle=External $m $null
        $m.bundleBytes=$bundle.Length
        $m.bundleSha256=Hash $bundle
        Fence $proof
        Require ((Capacity $proof $true) -gt 0)
        $source=Open-Source $m
        try {
            $null=$codec.Run($source,$null,$null,'',0,$m.rawSha256,$bundle,$bundle.Length,$m.bundleSha256,$dependent)
            Check-Source $source $m.identity
            Require ($source.Length -eq $size)
        } finally {$source.Dispose()}
        $m.bytes=$codec.Bytes
        Require (!(Test-Path -LiteralPath $directory))
        $null=[IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($directory),(New-VaultSecurity ([Security.AccessControl.DirectorySecurity]::new())))
        $null=Assert-PrivateQaItem $directory
        $pin=Save-Private 'measure.json' (JsonBytes $m)
        [ordered]@{id=$Id;measurementPin=$pin;bytes=$m.bytes;dependent=$dependent
            shortfall=[Math]::Max(0L,[long]($m.bytes-$maximum));releaseAdmission=$false} | ConvertTo-Json -Compress
        return
    }
    $request=[ordered]@{id=$Id;bytes=$m.bytes;measurement=$MeasurementPin;incident=$m.incident
        admission=$ReviewPin;production=$proof.production.requiredBytes;qa=[Math]::Max(1100000000L,[long]$proof.qa.requiredBytes);observedAt=$proof.observedAt}
    $entropy=Utf8 "sabalan-interruption/v1|$Id|$MeasurementPin|$ReviewPin"
    $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
    $key=$null
    try {
        if ($Mode -eq 'commit') {
            $key=[Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
            $protected=[Security.Cryptography.ProtectedData]::Protect($key,$entropy,$scope)
            $keyPin=Save-Private 'key.dpapi' $protected
            $check=[Security.Cryptography.ProtectedData]::Unprotect((Load-Private (Join-Path $directory 'key.dpapi')),$entropy,$scope)
            try {Require ((Hash $check) -ceq (Hash $key))} finally {[Array]::Clear($check,0,$check.Length)}
            $remote=Transfer $request $m $key $true
            $pin=Save-Private 'commit.json' (JsonBytes @{format='interrupted-ui-commit/v1';observedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                externalRecordsSha256=$m.externalRecordsSha256;remote=$remote;keyPin=$keyPin;releaseAdmission=$false})
            [ordered]@{id=$Id;commitPin=$pin;archiveSha256=$remote.sha256;releaseAdmission=$false} | ConvertTo-Json -Compress
        } else {
            Require ($Mode -ceq 'readback')
            $commit=Pinned (Join-Path $directory 'commit.json') $CommitPin
            Blocked $commit
            Blocked $commit.remote
            Require ($commit.format -ceq 'interrupted-ui-commit/v1' -and $commit.externalRecordsSha256 -ceq $m.externalRecordsSha256)
            foreach ($k in $request.Keys) {Require ($request[$k] -ceq $commit.remote.request[$k])}
            $protected=Load-Private (Join-Path $directory 'key.dpapi')
            Require ((Hash $protected) -ceq $WrappedKeyPin -and $WrappedKeyPin -ceq $commit.keyPin)
            $key=[Security.Cryptography.ProtectedData]::Unprotect($protected,$entropy,$scope)
            $sha=Transfer $request $m $key $false
            Require ($sha -ceq $commit.remote.sha256)
            $receipt=@{outcome='INTERRUPTED_UNRESOLVED';priorAuthenticated=$true;priorArchive=$m.prior.archiveSha256
                cleanShutdownProven=$false;releaseGeneration=$false;deletionAuthorized=$false;qualified=$false;apiAdmission=$false
                format='interrupted-ui-readback/v1';id=$Id;incident=$m.incident;generation=$m.generation
                measurement=$MeasurementPin;admission=$ReviewPin;commit=$CommitPin;wrappedKeyPin=$WrappedKeyPin;archiveSha256=$sha;bytes=$request.bytes
                codec=$codecPin;observedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();basis=$m.basis
                bundleSha256=$m.bundleSha256;externalRecordsSha256=$m.externalRecordsSha256;rawSha256=$m.rawSha256
                authenticatedReadback=$true;externalRecordsVerified=$true;rawBytes=$size;readbackSha256=$m.rawSha256;releaseAdmission=$false;custodyReleased=$false}
            $pin=Save-Private ('readback-'+[guid]::NewGuid().ToString('N')+'.json') (JsonBytes $receipt)
            [ordered]@{id=$Id;readbackPin=$pin;releaseAdmission=$false;custodyReleased=$false} | ConvertTo-Json -Compress
        }
    } finally {if ($null -ne $key) {[Array]::Clear($key,0,$key.Length)}}

}
$parentHandle=$null
try {
    if ($Mode -cne 'readback') {
        $decision=Pinned $Review $ReviewPin
        Deny-Authority $decision
        Source-Identity $decision.identity
        Fence $decision
        Require ($env:USERPROFILE -ceq 'C:\Users\PC' -and $decision.generation -ceq 'ui-9a9bac9b5b2740488a7a0c3dcd03832f' -and
            $decision.operatorSha256 -ceq (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant())
        Digest $decision.incident
        $parentHandle=[InterruptedEvidence]::Parent([uint64]$decision.identity.ntfsParent)
    }
    if ($Mode -ceq 'fingerprint') {
        Require (!$Id -and !$MeasurementPin -and !$CommitPin -and !$WrappedKeyPin -and
            $decision.format -ceq 'interrupted-ui-fingerprint/v1' -and $null -eq $decision.rawSha256)
        Require ((Capacity $decision $true) -gt 0)
        $file=Open-Source $decision
        try {
            $sum=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($file)).ToLowerInvariant()
            Check-Source $file $decision.identity
            Require ($file.Position -eq $size)
            Fence $decision
            [ordered]@{format='interrupted-ui-raw/v1';review=$ReviewPin;generation=$decision.generation
                observedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();identity=$decision.identity
                rawBytes=$size;rawSha256=$sum;cleanShutdownProven=$false;releaseAdmission=$false;custodyReleased=$false} | ConvertTo-Json -Compress -Depth 4
        } finally {$file.Dispose()}
    } else {Invoke-Preservation}
} catch {
    [Console]::Error.WriteLine(('INTERRUPTED_EVIDENCE_STOPPED:{0}:{1}' -f $Mode,$_.InvocationInfo.ScriptLineNumber))
    exit 1
} finally {if ($null -ne $parentHandle) {$parentHandle.Dispose()}}
