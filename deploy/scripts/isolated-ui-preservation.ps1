# Windows-only. No plaintext temporary files, key arguments or remote credentials.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('measure','commit','readback')][string]$Mode,
    [Parameter(Mandatory)][string]$Review,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$ReviewPin,
    [ValidatePattern('^[0-9a-f]{32}$')][string]$Id,
    [ValidatePattern('^[0-9a-f]{64}$')][string]$MeasurementPin,
    [ValidatePattern('^[0-9a-f]{64}$')][string]$CommitPin
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
function Require([bool]$Condition) { if (!$Condition) {throw 'ISOLATED_UI_PROOF_REQUIRED'} }
Require ($IsWindows -and $PSVersionTable.PSVersion -ge [version]'7.4' -and [BitConverter]::IsLittleEndian)
Require ($Mode -cin @('measure','commit','readback'))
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
    return [IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
}
function New-Digest {return [Security.Cryptography.IncrementalHash]::CreateHash('SHA256')}
function Finish-Digest($Digest) {
    try {return [Convert]::ToHexString($Digest.GetHashAndReset()).ToLowerInvariant()} finally {$Digest.Dispose()}
}
function Compress-Frame([byte[]]$Data) {
    $buf=[IO.MemoryStream]::new()
    try {
        $zip=[IO.Compression.GZipStream]::new($buf,[IO.Compression.CompressionLevel]::Optimal,$true)
        try {$zip.Write($Data,0,$Data.Length)} finally {$zip.Dispose()}
        Require ($buf.Length -gt 0 -and $buf.Length -le $chunk+65536)
        return ,$buf.ToArray()
    } finally {$buf.Dispose()}
}
function Measure-Source($Proof) {
    $s=Open-Source $Proof
    try {
        $raw=New-Digest
        $data=[byte[]]::new($chunk)
        $total=0L
        for ($i=0;$i -lt $count;$i++) {
            $s.ReadExactly($data,0,$chunk)
            $raw.AppendData($data)
            $total+=(Compress-Frame $data).Length+20
        }
        Require ($s.ReadByte() -eq -1 -and $total -le 12GB)
        $digest=Finish-Digest $raw
        Require ($digest -ceq $Proof.rawSha256)
        return @{format='isolated-ui-measure/v1';id=$Id;generation=$Proof.generation;outcome=$Proof.outcome
            shutdown=$ReviewPin;rawSha256=$digest;rawBytes=$size;bytes=$total;frames=$count;releaseAdmission=$false}
    } finally {$s.Dispose()}
}
function Connect-Vault([string]$Action) {
    Require ($Action -cin @('commit','readback'))
    $receiver='/root/sabalan-isolated-ui-vault.py'
    $pin=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'isolated_ui_vault.py')).Hash.ToLowerInvariant()
    Require ($pin -ceq '1eb4ed7b0a21ba71c47e54c7708b64c2fe21ce9a761ec2a0d98702b55eb9506c')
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
function Transfer($request,$measurement,[byte[]]$key,[bool]$upload) {
    $aes=[Security.Cryptography.AesGcm]::new($key,16)
    $source=$null
    $ssh=$null
    try {
        $raw=New-Digest
        $cipherHash=New-Digest
        $data=[byte[]]::new($chunk)
        $total=0L
        if ($upload) {
            $source=Open-Source $measurement
            $ssh=Connect-Vault commit
        } else {
            $ssh=Connect-Vault readback
        }
        $writer=$ssh.StandardInput.BaseStream
        $reader=$ssh.StandardOutput.BaseStream
        $header=JsonBytes $request
        $writer.Write($header,0,$header.Length)
        $writer.Flush()
        if ($upload) {Require ($ssh.StandardOutput.ReadLine() -ceq 'READY')}
        else {$ssh.StandardInput.Close()}
        for ($i=0;$i -lt $count;$i++) {
            # Fresh 256-bit key per exclusive object. Nonces are unique within that key.
            $nonce=[byte[]]::new(12)
            [BitConverter]::GetBytes([uint32]$i).CopyTo($nonce,8)
            $tag=[byte[]]::new(16)
            if ($upload) {
                $source.ReadExactly($data,0,$chunk)
                $compressed=Compress-Frame $data
                $length=$compressed.Length
                $prefix=[BitConverter]::GetBytes([int]$length)
            } else {
                $prefix=[byte[]]::new(4)
                $reader.ReadExactly($prefix,0,4)
                $length=[BitConverter]::ToInt32($prefix,0)
            }
            Require ($length -gt 0 -and $length -le $chunk+65536)
            $total+=$length+20
            Require ($total -le $measurement.bytes)
            $aad=Utf8 "isolated-ui/v1|$Id|$MeasurementPin|$ReviewPin|$i|$count|$length"
            $cipher=[byte[]]::new($length)
            if ($upload) {
                $aes.Encrypt($nonce,$compressed,$cipher,$tag,$aad)
                $writer.Write($prefix,0,4)
                $writer.Write($cipher,0,$length)
                $writer.Write($tag,0,16)
            } else {
                $reader.ReadExactly($cipher,0,$length)
                $reader.ReadExactly($tag,0,16)
                $compressed=[byte[]]::new($length)
                $aes.Decrypt($nonce,$cipher,$tag,$compressed,$aad)
                $buffer=[IO.MemoryStream]::new($compressed,$false)
                $zip=[IO.Compression.GZipStream]::new($buffer,[IO.Compression.CompressionMode]::Decompress)
                try {
                    $zip.ReadExactly($data,0,$chunk)
                    Require ($zip.ReadByte() -eq -1)
                } finally {$zip.Dispose();$buffer.Dispose()}
            }
            $raw.AppendData($data)
            $cipherHash.AppendData($prefix)
            $cipherHash.AppendData($cipher)
            $cipherHash.AppendData($tag)
        }
        $sha=Finish-Digest $cipherHash
        Require ($total -eq $measurement.bytes -and (Finish-Digest $raw) -ceq $measurement.rawSha256)
        if ($upload) {
            Require ($source.ReadByte() -eq -1 -and $source.Length -eq $size)
            $writer.Write((Utf8 $sha),0,64)
            $ssh.StandardInput.Close()
            $line=$ssh.StandardOutput.ReadLine()
            Require ($line.Length -le 4096 -and $null -eq $ssh.StandardOutput.ReadLine())
            $remote=$line | ConvertFrom-Json -AsHashtable
            Require ($remote.sha256 -ceq $sha -and $remote.releaseAdmission -eq $false)
            foreach ($k in $request.Keys) {Require ($request[$k] -ceq $remote.request[$k])}
        } else {
            Require ($reader.ReadByte() -eq -1)
        }
        Require ($ssh.WaitForExit(30000) -and $ssh.ExitCode -eq 0)
        if ($upload) {return $remote}
        return $sha
    } finally {
        if ($null -ne $source) {$source.Dispose()}
        if ($null -ne $ssh) {
            try {$ssh.StandardInput.Close()} finally {$ssh.StandardOutput.Close();$ssh.Dispose()}
        }
        $aes.Dispose()
    }
}

$proof=Pinned $Review $ReviewPin
if ($Mode -eq 'measure') {
    Require (!$Id -and !$MeasurementPin -and !$CommitPin)
    $Id=[guid]::NewGuid().ToString('N')
}
Require ($Id -cmatch '^[0-9a-f]{32}$')
$directory=Join-Path $env:USERPROFILE ('sabalan-preservation-'+$Id)
if ($Mode -eq 'measure') {
    Fresh $proof
    Require ($proof.format -ceq 'isolated-ui-shutdown/v1' -and $proof.outcome -cin @('rolled-back','verified-ui'))
    Flags $proof @('engineStopped','unmounted','detached','cleanShutdown','noActiveOperation','holdsPreserved','independentReview')
    Require ($proof.shutdownSha256 -cmatch '^[a-f0-9]{64}$' -and $proof.rawSha256 -cmatch '^[a-f0-9]{64}$')
    if ($proof.outcome -ceq 'rolled-back') {Flags $proof @('rollbackVerified')}
    else {Flags $proof @('bootstrapVerified','promotionVerified')}
    $measured=Measure-Source $proof
    Require (!(Test-Path -LiteralPath $directory))
    [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($directory),(New-VaultSecurity ([Security.AccessControl.DirectorySecurity]::new())))
    $null=Assert-PrivateQaItem $directory
    $pin=Save-Private 'measure.json' (JsonBytes $measured)
    [ordered]@{id=$Id;measurementPin=$pin;bytes=$measured.bytes;releaseAdmission=$false} | ConvertTo-Json -Compress
    return
}
$null=Assert-PrivateQaItem $directory
$measured=Pinned (Join-Path $directory 'measure.json') $MeasurementPin
Require ($measured.id -ceq $Id -and $measured.format -ceq 'isolated-ui-measure/v1' -and
    $measured.frames -eq $count -and $measured.rawBytes -eq $size -and $measured.bytes -gt 0 -and $measured.bytes -le 12GB)
Require ($proof.format -ceq 'isolated-ui-admission/v1' -and $proof.measurement -ceq $MeasurementPin -and
    $proof.shutdown -ceq $measured.shutdown -and $proof.id -ceq $Id -and $proof.generation -ceq $measured.generation)
Flags $proof @('originalStillDetached','noActiveOperation','holdsPreserved','independentReview','referenceAware','exclusiveWindow')
foreach ($role in 'production','qa') {
    $gate=$proof[$role]
    Flags $gate @('ok','sufficient')
    Require ($gate.pin -cmatch '^[a-f0-9]{64}$' -and $gate.requiredBytes -is [long] -and
        $gate.availableBytes -is [long] -and $gate.observedAt -is [long] -and
        $gate.observedAt -le $proof.observedAt -and
        $gate.requiredBytes -gt 0 -and $gate.requiredBytes -lt 9007199254740992 -and $gate.availableBytes -ge $gate.requiredBytes)
}
$request=[ordered]@{id=$Id;bytes=$measured.bytes;measurement=$MeasurementPin;shutdown=$measured.shutdown
    admission=$ReviewPin;production=$proof.production.requiredBytes;qa=$proof.qa.requiredBytes;observedAt=$proof.observedAt}
$entropy=Utf8 "sabalan-isolated-preservation/v1|$Id|$MeasurementPin|$ReviewPin"
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
$key=$null
try {
    if ($Mode -eq 'commit') {
        Require (!$CommitPin)
        Fresh $proof
        foreach ($gate in @($proof.production,$proof.qa)) {
            Require ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$gate.observedAt -lt 900000)
        }
        $floor=[Math]::Max([long]$request.production,5000000000L)+[Math]::Max([long]$request.qa,1000000000L)+1GB
        Require ([Math]::Min([long]$proof.production.availableBytes,[long]$proof.qa.availableBytes) -gt
            $floor+16MB+$request.bytes)
        $key=[Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
        $protected=[Security.Cryptography.ProtectedData]::Protect($key,$entropy,$scope)
        $keyPin=Save-Private 'key.dpapi' $protected
        $check=[Security.Cryptography.ProtectedData]::Unprotect((Load-Private (Join-Path $directory 'key.dpapi')),$entropy,$scope)
        try {Require ((Hash $check) -ceq (Hash $key))} finally {[Array]::Clear($check,0,$check.Length)}
        $remote=Transfer $request $measured $key $true
        $pin=Save-Private 'commit.json' (JsonBytes @{remote=$remote;keyPin=$keyPin;releaseAdmission=$false})
        [ordered]@{id=$Id;commitPin=$pin;archiveSha256=$remote.sha256;releaseAdmission=$false} | ConvertTo-Json -Compress
    } else {
        Require ($Mode -ceq 'readback')
        $commit=Pinned (Join-Path $directory 'commit.json') $CommitPin
        foreach ($k in $request.Keys) {Require ($request[$k] -ceq $commit.remote.request[$k])}
        $protected=Load-Private (Join-Path $directory 'key.dpapi')
        Require ((Hash $protected) -ceq $commit.keyPin)
        $key=[Security.Cryptography.ProtectedData]::Unprotect($protected,$entropy,$scope)
        $sha=Transfer $request $measured $key $false
        Require ($sha -ceq $commit.remote.sha256)
        $receipt=@{format='isolated-ui-readback/v1';id=$Id;outcome=$measured.outcome;generation=$measured.generation
            measurement=$MeasurementPin;admission=$ReviewPin;commit=$CommitPin;archiveSha256=$sha;bytes=$request.bytes
            rawBytes=$size;readbackSha256=$measured.rawSha256;releaseAdmission=$false;custodyReleased=$false}
        $pin=Save-Private ('readback-'+[guid]::NewGuid().ToString('N')+'.json') (JsonBytes $receipt)
        [ordered]@{id=$Id;readbackPin=$pin;releaseAdmission=$false;custodyReleased=$false} | ConvertTo-Json -Compress
    }
} finally {if ($null -ne $key) {[Array]::Clear($key,0,$key.Length)}}
