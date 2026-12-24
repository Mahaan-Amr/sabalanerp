# Run directly in an independent persistent Windows PowerShell 7 process.
[CmdletBinding()]
param([Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$Token)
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

$directory=Join-Path $env:USERPROFILE ('sabalan-interrupted-'+$Token)
$null=Assert-PrivateQaItem $directory
Require (@([IO.Directory]::EnumerateFileSystemEntries($directory)).Count -eq 0)
Require ($Token -cmatch '^[0-9a-f]{64}$')
$pin='239207e1d554240591230b1445def4267d5562a04a08a01be827114e147ff22e'
$wsl=Join-Path $env:SystemRoot 'System32\wsl.exe'
$start=[Diagnostics.ProcessStartInfo]::new($wsl)
$start.UseShellExecute=$false
$start.CreateNoWindow=$true
$start.RedirectStandardInput=$true
$start.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
$start.StandardOutputEncoding=[Text.UTF8Encoding]::new($false)
$start.RedirectStandardOutput=$true
$start.WorkingDirectory=$directory
foreach ($arg in @('--distribution','sabalanerp-qa','--user','root','--exec','/usr/bin/python3','-IB',
    '/srv/sabalanerp-qa/interrupted-9a9b/interrupted_ui_guardian.py',$Token,$pin)) {$start.ArgumentList.Add($arg)}
$claim=Save-Private 'guardian-intent.json' (JsonBytes @{token=$Token;pid=$PID;operator=(Hash ([IO.File]::ReadAllBytes($PSCommandPath)));guest=$pin})
try {
    $child=[Diagnostics.Process]::Start($start)
    $born=$child.StartTime.ToUniversalTime().Ticks
    $sequence=0
    while ($true) {
        Require (!$child.HasExited -and !(Test-Path -LiteralPath (Join-Path $directory 'hold.json')))
        $sequence++
        $challenge=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
        $line="$sequence $challenge"
        $child.StandardInput.WriteLine($line)
        $child.StandardInput.Flush()
        $task=$child.StandardOutput.ReadLineAsync()
        Require ($task.Wait(8000))
        $reply=$task.Result
        Require ($reply -cmatch ("^"+$line+" ([a-f0-9]{64}) (pending|hold|[a-f0-9]{64})$"))
        if ($sequence -eq 1) {
            $ready=$Matches[1]
            $record=Save-Private 'guardian.json' (JsonBytes @{ready=$ready;claim=$claim;wslPid=$child.Id;birth=$born;pid=$PID;token=$Token})
            Write-Output "GUARDIAN_READY $record $ready"
        }
        Require ($ready -ceq $Matches[1])
        $bytes=JsonBytes @{record=$record;ready=$ready;keeper=$Matches[2];seq=$sequence;challenge=$challenge;at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
        $null=Save-Private 'pulse.pending' $bytes
        [IO.File]::Move((Join-Path $directory 'pulse.pending'),(Join-Path $directory 'pulse'),$true)
        Start-Sleep -Seconds 3
    }
} finally {
    $null=Save-Private 'interrupted.json' (JsonBytes @{claim=$claim;at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()})
}
