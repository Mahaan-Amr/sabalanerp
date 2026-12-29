# Cold preflight is the default. Only an independently pinned permit can start the guardian.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Token,
    [Parameter(Mandatory)][string]$ReviewPin,
    [ValidateSet('Preflight','Guardian')][string]$Mode='Preflight',
    [string]$PermitPin
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
function Require([bool]$ok) {if (!$ok) {throw 'POST_REBOOT_REFUSED'}}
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

function NowMs {return [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
function Digest($value) {Require ($value -is [string] -and $value -cmatch '\A[a-f0-9]{64}\z')}
function Recent($value,[long]$ttl) {
    $age=(NowMs)-[long]$value
    Require (($value -is [long]) -and $age -ge 0 -and $age -lt $ttl)
}
function Flags($row,$yes,$no) {
    foreach ($k in $yes) { Require ($row[$k] -is [bool] -and $row[$k]) }
    foreach ($k in $no) { Require ($row[$k] -is [bool] -and !$row[$k]) }
}
function Boot {
    $t=(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime()
    Require ($t.ToString('yyyy-MM-ddTHH:mm:ssZ',[Globalization.CultureInfo]::InvariantCulture) -ceq '2026-12-26T06:13:31Z')
    return $t.Ticks.ToString()
}
function Confirm-Cold($r) {
    Require ($r.registration -cmatch '^\{[a-fA-F0-9-]{36}\}$' -and $r.vhdxBytes -is [long] -and $r.windowsBootTicks -is [string])
    Require ((Boot) -ceq $r.windowsBootTicks)
    $keys=@(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' |
        ForEach-Object {Get-ItemProperty -LiteralPath $_.PSPath} |
        Where-Object { $_.PSObject.Properties['DistributionName'] -and $_.DistributionName -eq 'sabalanerp-qa' })
    Require ($keys.Count -eq 1)
    $d=$keys[0]
    Require ($d.DistributionName -ceq 'sabalanerp-qa' -and $d.Version -eq 2 -and $d.PSChildName -ceq $r.registration)
    $base=$d.BasePath -creplace '^\\\\\?\\',''
    Require ($base -cmatch '^D:\\' -and [IO.Path]::GetFullPath($base) -ceq $base)
    if ($d.PSObject.Properties['VhdFileName']) {Require ($d.VhdFileName -ceq 'ext4.vhdx')}
    $disk=[IO.Path]::Combine($base,'ext4.vhdx')
    Require ($disk -ceq $r.vhdx)
    for ($i=[IO.FileInfo]::new($disk); $null -ne $i;) {
        Require ($i.Exists -and !($i.Attributes -band [IO.FileAttributes]::ReparsePoint))
        if ($i -is [IO.FileInfo]) {$i=$i.Directory} else {$i=$i.Parent}
    }
    # Exclusive read handle only on the registered distro VHDX. Never read or mount its contents.
    $probe=[IO.File]::Open($disk,'Open','Read','None')
    try {
        Require ($probe.Length -eq $r.vhdxBytes -and $probe.Length -gt 0)
        Require ([IO.File]::GetLastWriteTimeUtc($probe.SafeFileHandle).Ticks.ToString() -ceq $r.vhdxWriteTicks)
    } finally {$probe.Dispose()}
    Require (!(Test-Path -LiteralPath (Join-Path $directory 'hold.json')))
    Recent $r.observedAt 120000
    foreach ($ts in $proofTimes) { Recent $ts 300000 }
}

Digest $Token
Digest $ReviewPin
$directory=Join-Path $env:USERPROFILE ('sabalan-post-reboot-'+$Token)
$null=Assert-PrivateQaItem $directory
$guest='de1ece6c9040cbac7b576e203632ce6e8792b403749af1dc2ea89cba9bcd0334'
Require ($PSCommandPath -ceq (Join-Path $directory 'post-reboot-guardian.ps1'))
$operator=Hash (Load-Private $PSCommandPath)
foreach ($name in @('guardian-intent.json','guardian.json','pulse','pulse.pending','interrupted.json','hold.json','exchange-1.json','exchange-2.json','exchange-3.json')) {
    Require (!(Test-Path -LiteralPath (Join-Path $directory $name)))
}
$source=Load-Private (Join-Path $directory 'post-reboot-guardian.py')
Require ((Hash $source) -ceq $guest)
$r=Pinned (Join-Path $directory 'review.json') $ReviewPin
Require ($r.format -ceq 'sabalan-cold-review/v1' -and $r.token -ceq $Token -and
    $r.operator -ceq $operator -and $r.guest -ceq $guest -and $r.distro -ceq 'sabalanerp-qa')
$deny=@('releaseAdmission','priorCustodyInherited','cleanExitProven','oldAccessAuthorized','serviceStart','lockAuthority')
Flags $r @('independentReview','incidentHeld') $deny
$checks=[ordered]@{
    stopped=@('stopped','registrationVerified','vhdxIdentityVerified','clockTrusted','exclusiveStartFence')
    autostart=@('offlineConfigurationVerified','wslConfSafe','fstabSafe','systemdSafe','dockerIntegrationDisabled',
                'noDaemonRestart','noTaskOrService','noMountOrRecovery','externalDeliveryDisabled')
    overlap=@('hostWide','noBorrowers','noCompetingGuardian','noCompetingWork','oldMandateFenced','noPendingConflict')
    incident=@('archive64cbVerified','unknownHeld','threeSmsHeld','journalsVerified','publicationsVerified','noExtension')
    ntfs=@('custodyVerified','sourceHeld','inPlace','noAliases','noMutation')
    capacity=@('bothHostsVerified','twoRecoveryPoints','localSixPreserved','hostMarginVerified')
}
$seen=@()
$proofTimes=@()
foreach ($kind in $checks.Keys) {
    $pin=$r.proofs[$kind]
    Digest $pin
    $p=Pinned (Join-Path $directory "$kind.json") $pin
    Require ($p.format -ceq 'sabalan-cold-proof/v1' -and $p.kind -ceq $kind -and $p.token -ceq $Token -and
        $p.windowsBootTicks -ceq $r.windowsBootTicks -and $p.registration -ceq $r.registration -and
        $p.observedAt -le $r.observedAt)
    Recent $p.observedAt 300000
    $proofTimes+=$p.observedAt
    Flags $p (@('independentReview')+$checks[$kind]) $deny
    Digest $p.sha256
    Require ($p.sha256 -cnotin $seen -and (Hash (Load-Private (Join-Path $directory "$kind.evidence"))) -ceq $p.sha256)
    $seen+=$p.sha256
    if ($kind -eq 'stopped') {
        Require ($p.vhdx -ceq $r.vhdx -and $p.vhdxWriteTicks -ceq $r.vhdxWriteTicks -and $p.vhdxBytes -eq $r.vhdxBytes)
    }
    if ($kind -eq 'incident') {
        Require ($p.rollbackIndex -ceq '2a6674ac0fc4223c017b4a12df2cef96c8090ed7a6e7d1b0dee58bdc06e6142a' -and
            $p.liveRecords -ceq '910c167d555d9c31229792383cb20377ed3cb64fa89515e307b69eaa0e689e04')
        Require ($p.lastDeadline -eq 1798224560785 -and $p.observedAt -gt $p.lastDeadline -and
            $p.extensions -is [long] -and $p.extensions -eq 0)
    }
}
$wsl=Join-Path $env:SystemRoot 'System32\wsl.exe'
Require ((Get-FileHash -LiteralPath $wsl).Hash.ToLowerInvariant() -ceq $r.wslSha256)
Confirm-Cold $r
if ($Mode -eq 'Preflight') {
    Require (!$PermitPin)
    $result=Save-Private 'preflight.json' (JsonBytes @{format='sabalan-cold-preflight/v1';review=$ReviewPin;
        operator=$operator;guest=$guest;token=$Token;at=(NowMs);startAuthorized=$false;releaseAdmission=$false})
    Write-Output "COLD_PREFLIGHT $result"
    return
}
Digest $PermitPin
$a=Pinned (Join-Path $directory 'permit.json') $PermitPin
Digest $a.preflight
Digest $a.nonce
$pre=Pinned (Join-Path $directory 'preflight.json') $a.preflight
Require ($pre.format -ceq 'sabalan-cold-preflight/v1' -and $pre.review -ceq $ReviewPin -and
    $pre.token -ceq $Token -and $pre.operator -ceq $operator -and $pre.guest -ceq $guest -and
    $a.format -ceq 'sabalan-cold-permit/v1' -and $a.action -ceq 'ONE_FOREGROUND_GUARDIAN_ONLY' -and
    $a.token -ceq $Token -and $a.review -ceq $ReviewPin -and $a.issuedAt -ge $pre.at)
Flags $a @('independentReview','exclusiveStartFence') $deny
Recent $pre.at 90000
Recent $a.issuedAt 60000
$start=[Diagnostics.ProcessStartInfo]::new($wsl)
$start.UseShellExecute=$false
$start.CreateNoWindow=$true
$start.RedirectStandardInput=$true
$start.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
$start.StandardOutputEncoding=[Text.UTF8Encoding]::new($false)
$start.RedirectStandardOutput=$true
$start.WorkingDirectory=$directory
$start.Environment.Remove('WSLENV') | Out-Null
$created=$false
$claim=Save-Private 'guardian-intent.json' (JsonBytes @{token=$Token;pid=$PID;operator=$operator;
    guest=$guest;permit=$PermitPin;review=$ReviewPin;at=(NowMs);releaseAdmission=$false})
try {
    # Carry the exact guest bytes in argv. No pre-staging inside a stopped distro.
    $code="import base64;exec(base64.b64decode('$([Convert]::ToBase64String($source))'))"
    foreach ($arg in @('--distribution','sabalanerp-qa','--user','root','--cd','/','--exec',
        '/usr/bin/python3','-IBS','-c',$code,$Token,$claim,$guest)) {$start.ArgumentList.Add($arg)}
    $guardianGuard=[Threading.Mutex]::new($true,'Global\SabalanQaPostRebootGuardian',[ref]$created)
    Require $created
    Confirm-Cold $r
    Recent $pre.at 90000
    Recent $a.issuedAt 60000
    $child=[Diagnostics.Process]::Start($start)
    $born=$child.StartTime.ToUniversalTime().Ticks
    $sequence=0
    $previous=NowMs
    while ($true) {
        Require (!$child.HasExited -and ![IO.Path]::Exists((Join-Path $directory 'hold.json')))
        $sequence++
        $challenge=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
        $line="$sequence $challenge"
        $child.StandardInput.WriteLine($line)
        $child.StandardInput.Flush()
        $task=$child.StandardOutput.ReadLineAsync()
        Require ($task.Wait(8000))
        $reply=$task.Result
        Require ($reply -cmatch ("^"+$line+" ([a-f0-9]{64}) ([a-f0-9-]{36}) ([a-f0-9]{64})$"))
        $current=$Matches[1]
        $kernel=$Matches[2]
        $pulse=$Matches[3]
        Recent $previous 12000
        $previous=NowMs
        if ($sequence -eq 1) {
            $ready=$current
            $boot=$kernel
            Require ($boot -cne '0995811f-5f0e-41fd-aad9-a15497fe318a')
            $record=Save-Private 'guardian.json' (JsonBytes @{ready=$ready;claim=$claim;wslPid=$child.Id;
                birth=$born;pid=$PID;token=$Token;boot=$boot;windowsBootTicks=$r.windowsBootTicks;releaseAdmission=$false})
        }
        Require ($ready -ceq $current -and $boot -ceq $kernel -and !$child.HasExited)
        $bytes=JsonBytes @{record=$record;ready=$ready;seq=$sequence;challenge=$challenge;guestPulse=$pulse;at=$previous}
        $null=Save-Private 'pulse.pending' $bytes
        [IO.File]::Move((Join-Path $directory 'pulse.pending'),(Join-Path $directory 'pulse'),$true)
        if ($sequence -le 3) {$null=Save-Private "exchange-$sequence.json" $bytes}
        if ($sequence -eq 3) {Write-Output "GUARDIAN_OBSERVED $record $ready"}
        Start-Sleep -Seconds 3
    }
} finally {
    if ($created) {$guardianGuard.ReleaseMutex();$guardianGuard.Dispose()}
    $null=Save-Private 'interrupted.json' (JsonBytes @{claim=$claim;at=(NowMs);releaseAdmission=$false})
}
