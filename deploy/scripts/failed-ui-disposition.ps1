# Dedicated single-generation guard. The caller cannot select a source.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$PermitPin,
    [ValidatePattern('^[0-9a-f]{64}$')][string]$AuthorizationPin,
    [Parameter(Mandatory)][ValidateSet('inspect-9a9b','dispose-9a9b')][string]$Action
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
trap {
    [Console]::Error.WriteLine(('UI_DISPOSITION_STOP:{0}' -f $_.InvocationInfo.ScriptLineNumber))
    exit 1
}
function Require([bool]$ok) {if (!$ok) {throw 'RECLAIM_REFUSED'}}
Require ($Action -cin @('inspect-9a9b','dispose-9a9b'))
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
$source='C:\Users\PC\sabalanerp-qa-9a9bac9b5b2740488a7a0c3dcd03832f\data.ext4'
function Check-Prior($ref) {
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
}
$directory='C:\Users\PC\sabalan-failed-disposition-9a9bac9b5b2740488a7a0c3dcd03832f'
$null=Assert-PrivateQaItem $directory
$probe='8088624413af14f416c6494c6584c1407e038207653e6e80cd07cf003959f533'
$generation='ui-9a9bac9b5b2740488a7a0c3dcd03832f'
$size=11GB
$count=[int]($size/4MB)
$old='ui-64cb7491bd874964ab705bfaed0c321c'
$oldRaw='23d9dd9970c9e947eec8fb981b5ca457e72ee1f6f9bdafd77baf723018a71e2b'
function Flags($Proof,[string[]]$Names) {
    foreach ($name in $Names) {Require ($Proof[$name] -is [bool] -and $Proof[$name])}
}
$green='7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
$candidate='e18dd4579e0454de7827dcf6c210cc04d2129a76'
function Digest($value) {Require ($value -is [string] -and $value -cmatch '\A[0-9a-f]{64}\z')}
function Blocked($row) {Require ($row.releaseAdmission -is [bool] -and !$row.releaseAdmission)}
function Decode([byte[]]$bytes) {
    return ([Text.UTF8Encoding]::new($false,$true).GetString($bytes) | ConvertFrom-Json -AsHashtable -Depth 100)
}
function Read-Record([string]$name,[int]$length,[string]$pin) {
    $path=Join-Path $records $name
    $item=Assert-PrivateQaItem $path
    Require (!$item.PSIsContainer -and $item.Length -eq $length)
    Single $path
    $data=[IO.File]::ReadAllBytes($path)
    Require ($data.Length -eq $length)
    $stream.Write($data,0,$length)
    Require ((Hash $data) -ceq $pin)
    return ,$data
}
function Get-ExternalBundle($m) {
    $records=Join-Path $env:USERPROFILE ('sabalan-records-'+$m.generation)
    $null=Assert-PrivateQaItem $records
    $stream=[IO.MemoryStream]::new()
    try {
        Digest $m.externalRecordsSha256
        Require ($m.inventoryBytes -is [long] -and $m.inventoryBytes -ge 1 -and $m.inventoryBytes -le 65536)
        $manifest=Decode (Read-Record 'inventory.json' $m.inventoryBytes $m.externalRecordsSha256)
        Require ($manifest.format -ceq 'failed-ui-records/v1' -and $manifest.generation -ceq $m.generation -and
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
        Require ($stream.Position -eq $stream.Length -and $pins['ui-stop.json'] -ceq $m.shutdown)
        $items=@(Get-ChildItem -LiteralPath $records -Force)
        Require ($items.Count -eq $files.Count+1)
        foreach ($item in $items) {Require ($item.Name -ceq 'inventory.json' -or $item.Name -cin $files.Keys)}
        $stop=Decode $files['ui-stop.json']
        Require ($stop.format -ceq 'failed-ui-stop/v1' -and $stop.generation -ceq $m.generation -and
            $stop.observedAt -is [long] -and $stop.observedAt -le $m.reviewedAt -and $stop.rawBytes -eq $size -and $stop.rawSha256 -ceq $m.rawSha256 -and $stop.manifestSha256 -ceq $green -and
            $stop.source -ceq ('/mnt/c/Users/PC/sabalanerp-qa-'+$m.generation.Substring(3)+'/data.ext4'))
        Blocked $stop
        Flags $stop @('independentReview','postgresClean','engineStopped','cleanShutdown','unmounted','detached',
            'noActiveOperation','noUnresolvedClaim','noOutstandingHold','noActiveLease','journalClosed','fd9Closed','holdsPreserved')
        foreach ($field in 'mountGraph','postgresStop','detachment','closure','recoveryPoints') {
            Digest $stop[$field+'Sha256']
            Require ($pins[$field+'.json'] -ceq $stop[$field+'Sha256'] -and $files[$field+'.json'].Length -le 16MB)
        }
        foreach ($field in 'startup','engineExit','daemon') {
            Digest $stop[$field]
            Require ($pins[$field+'.json'] -ceq $stop[$field])
        }
        $start=Decode $files['startup.json']
        $exitRow=Decode $files['engineExit.json']
        $daemon=Decode $files['daemon.json']
        Require ($exitRow.exitCode -is [long] -and $exitRow.exitCode -eq 0 -and $exitRow.startup -ceq $stop.startup -and $exitRow.at -le $stop.observedAt -and
            $start.newGeneration -ceq $m.generation -and $start.mount -ceq $stop.mount -and $daemon.mount -ceq $stop.mount -and
            $start.pid -eq $stop.launcherPid -and $start.birth -eq $stop.launcherBirth -and $start.generationFd -eq $stop.generationFd -and
            $daemon.pid -eq $stop.daemonPid -and $daemon.birth -eq $stop.daemonBirth -and $daemon.device -ceq $stop.device)
        $expiry=[DateTimeOffset]::Parse('2026-12-25T18:49:20.785Z',[Globalization.CultureInfo]::InvariantCulture).ToUnixTimeMilliseconds()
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
        $closure=Decode $files['closure.json']
        Require ($closure.liveRecords -ceq $pins[$liveName] -and $closure.operationsSha256 -ceq $observed.operationsSha256 -and
            $closure.ledgerSha256 -ceq $observed.ledgerSha256)
        $detach=Decode $files['detachment.json']
        $pg=Decode $files['postgresStop.json']
        Require ($closure.format -ceq 'failed-ui-closure/v1' -and $stop.engineId -ceq '7cadb6b8-bed9-4603-9856-17fed9f6b1dc' -and
            $stop.startup -ceq '481e4dfdd2e8772b8079c7f0ace331286a556fb7ca542cfa1bc4de773eec2857' -and
            $stop.daemon -ceq '006cb4fc4ee8e4fe86ce36f9f5861847db8780769bbff5bccd6af5230dd010b1' -and
            $stop.sourceInode -eq 1970324838631720 -and $stop.device -ceq '/dev/loop2' -and
            $stop.mount -ceq 'mnt:[4026532939]' -and $stop.generationFd -eq 5 -and $stop.launcherPid -eq 144156 -and
            $stop.daemonPid -eq 144310 -and $stop.launcherBirth -eq '2722403' -and $stop.daemonBirth -eq '2741345')
        foreach ($row in $closure,$stop) {
            Blocked $row
            Require ($row.qualified -is [bool] -and !$row.qualified -and $row.apiAdmission -is [bool] -and !$row.apiAdmission -and
                $row.outcome -ceq 'FAILED_UI_RETURNED_BLUE' -and $row.generation -ceq $m.generation -and $row.engineId -ceq $stop.engineId -and
                $row.observedAt -gt $expiry -and $row.returnSha256 -ceq $returned -and $row.manifestSha256 -ceq $green -and
                $row.uiPlanSha256 -ceq $pins['failure-plan.json'] -and $row.publications.Count -eq 3)
            foreach ($k in 'promoteSha256','bootstrapSha256','promotionVerified','bootstrapVerified') {Require (!$row.ContainsKey($k))}
            Flags $row @('failedWitnessPreserved','blueHeadVerified','retentionExpired','allHistoryPreserved','independentReview')
            for ($n=0;$n -lt 3;$n++) {
                Require ($row.publications[$n] -ceq $publications[$n] -and $pins[('published-{0:D8}.json' -f ($n+1))] -ceq $publications[$n])
            }
        }
        foreach ($name in 'clock','support','drain','failure','history','journals','rollback','holds') {
            Digest $closure.observations[$name]
            Require ($pins['failure-'+$name+'.json'] -ceq $closure.observations[$name])
        }
        Flags $detach @('detached','unmounted')
        Flags $pg @('postgresClean')
        foreach ($record in $detach,$pg) {
            Blocked $record
            Require ($record.generation -ceq $m.generation -and $record.engineId -ceq $stop.engineId -and $record.observedAt -gt $expiry)
        }
        foreach ($field in 'rawSha256','rawBytes','source','sourceInode','device','mountGraphSha256','closureSha256','postgresStopSha256','recoveryPointsSha256','startup','daemon','engineExit') {
            Require ($detach[$field] -ceq $stop[$field])
        }
        Require ($pins['record-ui-two-return.json'] -ceq $returned -and $pins['green-manifest.json'] -ceq $green -and
            $pins['synthetic-complete.json'] -ceq '082bdd44dca914ba54f5105a84b324f7c20312aaa503785afcb5c7086fa1e188' -and
            $pins['runtime-terminal.json'] -ceq 'e6dbc8f75a97660f959c0693cf0f564be24ccce111a4af9efc8c3e13e4ce542a' -and
            $pg.syntheticLineage.complete -ceq $pins['synthetic-complete.json'] -and $pg.syntheticLineage.terminal -ceq $pins['runtime-terminal.json'])
        $greenManifest=Decode $files['green-manifest.json']
        Require ($greenManifest.commit -ceq $candidate)
        $plan=Decode $files['failure-plan.json']
        Require ($plan.applicationCommit -ceq 'f0957f6366df809c5e1ef52571d3385f98a383c9' -and
            $plan.engineId -ceq $stop.engineId -and $plan.networkNamespaceIdentity -ceq $daemon.net)
        return ,$stream.ToArray()
    } finally {$stream.Dispose()}
}

function NowMs {return [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
$p=Pinned (Join-Path $directory 'permit.json') $PermitPin
Require ($p.format -ceq 'failed-ui-disposition/v1' -and $p.action -ceq 'REVIEW_ONLY_FAILED_9A9B' -and
    $p.qualified -is [bool] -and !$p.qualified -and $p.apiAdmission -is [bool] -and !$p.apiAdmission -and
    $p.generation -ceq $generation -and $p.probe -ceq $probe -and $p.rawBytes -eq $size -and
    $p.operator -ceq (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant() -and
    $p.deletionAuthorized -is [bool] -and !$p.deletionAuthorized -and $p.identity.ntfsVolume -ceq '158262914271363137')
$raw=$p.rawSha256
$sample=$p.identity.sample
Digest $raw
Digest $sample
Require ($raw -cne $oldRaw)
foreach ($key in 'ntfsFile','ntfsParent') {
    Require ($p.identity[$key] -is [string] -and $p.identity[$key] -cmatch '\A[1-9][0-9]{0,19}\z')
    Require (([uint64]$p.identity[$key]).ToString() -ceq $p.identity[$key])
}
$Id=$p.vaultId
Require ($Id -cmatch '\A[a-f0-9]{32}\z' -and $p.receipt -cmatch '\Areadback-[a-f0-9]{32}\.json\z')
$vault=Join-Path $env:USERPROFILE ('sabalan-preservation-'+$Id)
$dispose=$Action -ceq 'dispose-9a9b'
if ($dispose) {
    Digest $AuthorizationPin
    $decision=$AuthorizationPin
    $a=Pinned (Join-Path $directory 'authorization.json') $decision
    $inspection=Pinned (Join-Path $directory 'inspection.json') $a.inspection
    Require ($a.format -ceq 'failed-ui-dispose/v1' -and $a.action -ceq 'DISPOSE_ONLY_FAILED_9A9B' -and
        $a.permit -ceq $PermitPin -and $a.deletionAuthorized -is [bool] -and $a.deletionAuthorized -and
        $a.sourceOnly -and $a.generation -ceq $generation -and $a.operator -ceq $p.operator -and
        $a.probe -ceq $probe -and $inspection.permit -ceq $PermitPin -and $inspection.rawSha256 -ceq $raw -and
        $inspection.at -ge $p.issuedAt -and $inspection.at -le $a.issuedAt)
} else {
    Require (!$AuthorizationPin)
    $decision='inspect'
}
function Window {
    $now=NowMs
    Require ($p.issuedAt -gt [DateTimeOffset]::Parse('2026-12-25T18:49:20.785Z').ToUnixTimeMilliseconds())
    Require ($p.issuedAt -is [long] -and $p.deadline -is [long] -and $p.issuedAt -le $now -and
        $now -lt $p.deadline -and $p.deadline -le $p.issuedAt+900000)
    if ($dispose) {
        Require ($a.issuedAt -is [long] -and $a.deadline -is [long] -and $a.issuedAt -le $now -and
            $now -lt $a.deadline -and $a.deadline -le $p.deadline)
    }
}
function Assert-NoClaim {
    $null=Assert-PrivateQaItem $directory
    Require (!(Test-Path -LiteralPath 'C:\Users\PC\sabalan-disposition-9a9bac9b5b2740488a7a0c3dcd03832f'))
    $names=@([IO.Directory]::EnumerateFileSystemEntries($directory) | ForEach-Object {[IO.Path]::GetFileName($_)})
    foreach ($n in 'intent.json','result.json','hold.json') {Require ($names -notcontains $n)}
    Require (($names -contains 'inspection.json') -eq $dispose -and ($names -contains 'authorization.json') -eq $dispose)
    $null=Pinned (Join-Path $directory 'permit.json') $PermitPin
    if ($dispose) {
        $null=Pinned (Join-Path $directory 'authorization.json') $decision
        $null=Pinned (Join-Path $directory 'inspection.json') $a.inspection
    }
}
function Check-Vault {
    $null=Assert-PrivateQaItem $vault
    $m=Pinned (Join-Path $vault 'measure.json') $p.measurement
    $c=Pinned (Join-Path $vault 'commit.json') $p.commit
    $rb=Pinned (Join-Path $vault $p.receipt) $p.technical
    foreach ($row in $m,$c,$c.remote,$rb) {Blocked $row}
    Require ($m.format -ceq 'failed-ui-measure/v1' -and $c.format -ceq 'failed-ui-commit/v1' -and
        $rb.observedAt -is [long] -and $rb.observedAt -le $p.issuedAt -and ((NowMs)-$rb.observedAt) -lt 900000 -and
        $rb.format -ceq 'failed-ui-readback/v1' -and $rb.authenticatedReadback -and $rb.externalRecordsVerified -and
        !$rb.custodyReleased -and $rb.readbackSha256 -ceq $raw -and $rb.commit -ceq $p.commit -and
        $rb.wrappedKeyPin -ceq $p.wrappedKeyPin -and $c.keyPin -ceq $p.wrappedKeyPin -and
        (Hash (Load-Private (Join-Path $vault 'key.dpapi'))) -ceq $p.wrappedKeyPin -and
        $c.remote.sha256 -ceq $p.archiveSha256 -and $rb.archiveSha256 -ceq $p.archiveSha256 -and
        $c.externalRecordsSha256 -ceq $p.externalRecordsSha256 -and $c.remote.request.id -ceq $Id -and
        $c.remote.request.bytes -eq $rb.bytes -and $m.bytes -eq $rb.bytes -and $rb.bytes -gt 0)
    foreach ($key in 'shutdown','measurement','admission') {
        Require ($c.remote.request[$key] -ceq $p[$key] -and $rb[$key] -ceq $p[$key])
    }
    foreach ($row in $m,$rb) {
        Require ($row.id -ceq $Id -and $row.generation -ceq $generation -and $row.rawBytes -eq $size)
        foreach ($key in 'rawSha256','shutdown','externalRecordsSha256','bundleSha256') { Require ($row[$key] -ceq $p[$key]) }
    }
    $bundle=Get-ExternalBundle $m
    try {Require ($bundle.Length -eq $m.bundleBytes -and (Hash $bundle) -ceq $p.bundleSha256)}
    finally {[Array]::Clear($bundle,0,$bundle.Length)}
    Require (($null -eq $m.basis) -eq ($null -eq $rb.basis))
    if ($null -ne $m.basis) {
        foreach ($key in 'id','archiveSha256','commit','keyPin','retentionSha256','readback','receipt','admission','measurement','shutdown') {
            Require ($m.basis[$key] -ceq $rb.basis[$key])
        }
        Check-Prior $m.basis
    }
}
Window
Assert-NoClaim
Check-Vault
$physical=Join-Path $PSScriptRoot 'erp-edge-qa-physical.ps1'
Require ((Hash ([IO.File]::ReadAllBytes($physical))) -ceq '473eef52899b358b5c5cc7b873c768eea5a9e2ced4d9ab205466de326b66f79a')
$state=& $physical -AllocationOnly -Witness ui -BackingFile $source | ConvertFrom-Json
Require ($state.sufficient -and $state.backing.privateAcl -and $state.backing.bytes -eq 11GB -and $state.cFree -ge 8GB -and $state.cFree -lt 15GB)
function Assert-AllocationGap {
    $volume=Get-Volume -DriveLetter C
    Require ($volume.HealthStatus -eq 'Healthy' -and $volume.FileSystem -eq 'NTFS')
    $free=(Get-PSDrive -Name C).Free
    Require ($free -ge 8GB -and $free -lt 15GB -and (Get-PSDrive -Name D).Free -ge 4GB)
}
Assert-AllocationGap
$cs=@'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class Failed9a9bHandle {
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint mode,uint attrs,IntPtr template);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle h, [Out] uint[] info);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle h,int kind,ref int info,uint size);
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
    public static SafeFileHandle Parent() {
        var h=CreateFileW(@"C:\Users\PC\sabalanerp-qa-9a9bac9b5b2740488a7a0c3dcd03832f",
            128,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
        try {
            Identity(h,EXPECTED_PARENT);
            uint[] i=new uint[13];
            if (!GetFileInformationByHandle(h,i) || (i[0]&0xe10)!=0x10) throw new Exception("PARENT_IDENTITY");
            return h;
        } catch {h.Dispose();throw;}
    }
    public static SafeFileHandle Anchor() {
        var h=CreateFileW(@"C:\Users\PC\sabalanerp-qa-9a9bac9b5b2740488a7a0c3dcd03832f\data.ext4",
            128,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
        try { Check(h); return h; } catch {h.Dispose();throw;}
    }
    public static SafeFileHandle Open(bool final) {
        return CreateFileW(@"C:\Users\PC\sabalanerp-qa-9a9bac9b5b2740488a7a0c3dcd03832f\data.ext4",
            final?0x80010000U:0x80000000U,0,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
    }
    public static void Check(SafeFileHandle h) {
        uint[] i=new uint[13];
        Identity(h,EXPECTED_FILE);
        var basic=new ulong[5];
        if (!GetFileInformationByHandleEx(h,0,basic,40) || basic[3]!=EXPECTED_CHANGE)
            throw new Exception("SOURCE_CHANGED");
        Standard s;
        if(!GetFileInformationByHandleEx(h,1,out s,24) || s.NumberOfLinks!=1 || s.DeletePending!=0 ||
            s.Directory!=0 || s.AllocationSize!=11811160064L || s.EndOfFile!=11811160064L)
            throw new Exception("PHYSICAL_FILE");
        if (h.IsInvalid || !GetFileInformationByHandle(h,i) || (i[0]&0xe10)!=0 ||
            (((ulong)i[8]<<32)|i[9])!=11811160064UL || i[10]!=1 ||
            (((ulong)i[11]<<32)|i[12])!=EXPECTED_FILE) throw new Exception("SOURCE_IDENTITY");
    }
    public static void DisposeSource(SafeFileHandle h) {
        Check(h);
        int delete=1;
        if(!SetFileInformationByHandle(h,4,ref delete,4)) throw new Exception("SOURCE_HELD");
    }
}
'@
Require ($p.identity.changeTime -is [string] -and $p.identity.changeTime -cmatch '\A[1-9][0-9]{0,18}\z' -and
    ([int64]$p.identity.changeTime).ToString() -ceq $p.identity.changeTime)
Add-Type -TypeDefinition ($cs.Replace('EXPECTED_CHANGE',$p.identity.changeTime+'UL').Replace('EXPECTED_PARENT',$p.identity.ntfsParent+'UL').Replace('EXPECTED_FILE',$p.identity.ntfsFile+'UL'))
$challenge=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$rows=[Collections.Generic.List[string]]::new()
function Joint([string]$Phase,[string]$Expected) {
    Window
    Assert-NoClaim
    $linux='/srv/sabalanerp-qa/ui-9a9bac9b5b2740488a7a0c3dcd03832f/failed-disposition'
    $wrapper=@'
import hashlib,os,runpy,stat,sys
from pathlib import Path
p=Path.cwd()/'failed_ui_probe.py'
st=p.lstat()
if p.resolve()!=p or not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_nlink!=1 or stat.S_IMODE(st.st_mode)!=0o400 or hashlib.sha256(p.read_bytes()).hexdigest()!=sys.argv.pop(1):sys.exit(1)
runpy.run_path(str(p),run_name='__main__')
'@
    $result=@($wrapper | & "$env:SystemRoot\System32\wsl.exe" --distribution sabalanerp-qa --user root --cd $linux --exec /usr/bin/python3 -IB - $probe $Phase $challenge $PermitPin $decision)
    Require ($LASTEXITCODE -eq 0 -and $result.Count -eq 1 -and $result[0] -ceq "$Phase|$challenge|$PermitPin|$decision|$Expected")
    Window
    $rows.Add($result[0])
}
function Sample([IO.FileStream]$Stream) {
    $buf=[byte[]]::new(65536)
    $Stream.ReadExactly($buf,0,$buf.Length)
    Require ((Hash $buf) -ceq $sample)
    $Stream.Position=0
}
$parent=[Failed9a9bHandle]::Parent()
try {
    if ($dispose) {Require ($challenge -cne $inspection.challenge)}
    $anchor=[Failed9a9bHandle]::Anchor()
    try {
    Joint 'before' $sample
    $first=[Failed9a9bHandle]::Open($false)
    try {
        [Failed9a9bHandle]::Check($first)
        $reader=[IO.FileStream]::new($first,[IO.FileAccess]::Read,65536)
        try {
            Sample $reader
            Joint 'denied' '13'
            [Failed9a9bHandle]::Check($first)
        } finally {$reader.Dispose()}
    } finally {$first.Dispose()}
    [Failed9a9bHandle]::Check($anchor)
    Joint 'after' $sample
    $handle=[Failed9a9bHandle]::Open($dispose)
    try {
        [Failed9a9bHandle]::Check($handle)
        $stream=[IO.FileStream]::new($handle,[IO.FileAccess]::Read,4MB)
        try {
            Sample $stream
            Joint 'final' '13'
            $digest=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
            Require ($digest -ceq $raw -and $stream.Position -eq 11GB -and $stream.ReadByte() -eq -1)
            Check-Vault
            Assert-AllocationGap
            Joint 'sealed' '13'
            $joint=Hash (Utf8 ($rows -join [char]10))
            [Failed9a9bHandle]::Check($handle)
            Window
            Assert-NoClaim

            Require ($rows.Count -eq 5)
            $record=[ordered]@{generation=$generation;permit=$PermitPin;operator=$p.operator;probe=$probe
                rawBytes=$size;rawSha256=$raw;challenge=$challenge;joint=$joint;observations=$rows.ToArray()
                releaseGeneration=$false;releaseAdmission=$false;engineAuthorized=$false;identity=$p.identity;at=(NowMs)}
            if (!$dispose) {
                $record['format']='failed-ui-inspection/v1'
                $record['deletionAuthorized']=$false
                $pin=Save-Private 'inspection.json' (JsonBytes $record)
                [ordered]@{inspection=$pin;releaseAdmission=$false;deletionAuthorized=$false} | ConvertTo-Json -Compress
                return
            }
            [Failed9a9bHandle]::Check($anchor)
            $anchor.Dispose()
            [Failed9a9bHandle]::Check($handle)
            $record['format']='failed-ui-intent/v1'
            $record['authorization']=$decision
            $record['inspection']=$a.inspection
            $intent=Save-Private 'intent.json' (JsonBytes $record)
            Window
            Require ((Hash (Load-Private (Join-Path $directory 'intent.json'))) -ceq $intent)
            Require (!(Test-Path -LiteralPath (Join-Path $directory 'hold.json')))
            $null=Pinned (Join-Path $directory 'authorization.json') $decision
            $null=Pinned (Join-Path $directory 'permit.json') $PermitPin
            Assert-AllocationGap
            Window
            [Failed9a9bHandle]::DisposeSource($handle)
        } finally {$stream.Dispose()}
    } finally {$handle.Dispose()}
    } finally {$anchor.Dispose()}
    Require (@([IO.Directory]::EnumerateFileSystemEntries([IO.Path]::GetDirectoryName($source))) -notcontains $source)
} finally {$parent.Dispose()}
$pin=Save-Private 'result.json' (JsonBytes @{format='failed-ui-disposed/v1';intent=$intent
    authorization=$decision;permit=$PermitPin;inspection=$a.inspection;generation=$generation;rawSha256=$raw;rawBytes=$size
    custody=$p.custody;technical=$p.technical;preserved=$p.preservationSha256;releaseAdmission=$false;releaseGeneration=$false
    challenge=$challenge;joint=$joint;probe=$probe;identity=$p.identity;engineAuthorized=$false;at=(NowMs)})
[ordered]@{intent=$intent;receipt=$pin;releaseAdmission=$false;engineAuthorized=$false} | ConvertTo-Json -Compress
