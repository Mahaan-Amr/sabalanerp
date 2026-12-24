# Windows PowerShell 5.1. Only aggregate fingerprints leave the reader.
param([string]$StateFile = 'C:\SabalanAttendance\queue\state.json')
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop') { throw 'Use Windows PowerShell 5.1.' }

# Allow atomic replacement even during this read. Never acquire reader.lock.
$share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
$stream = [IO.File]::Open($StateFile, 'Open', 'Read', $share)
try {
  $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8)
  try { $raw = $reader.ReadToEnd() } finally { $reader.Dispose() }
} finally { $stream.Dispose() }
Add-Type -AssemblyName System.Web.Extensions
$parser = [System.Web.Script.Serialization.JavaScriptSerializer]::new()
$parser.MaxJsonLength = [int]::MaxValue
try { $state = $parser.DeserializeObject($raw) } catch { throw 'Cannot parse queue.' }
if ($state.seen -isnot [array] -or $state.pending -isnot [array]) { throw 'Unknown queue format.' }

$sha = [Security.Cryptography.SHA256]::Create()
function Get-QueueDigest([string]$Text) {
  [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-','').ToLowerInvariant()
}
function Get-SetDigest([string[]]$Keys) {
  [array]::Sort($Keys, [StringComparer]::Ordinal)
  Get-QueueDigest ($Keys -join "`n")
}
try {
  $pending = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach ($item in $state.pending) {
    $key = "$($item.deviceCode)|$($item.occurredAt)|$($item.verifyMode)|$($item.inOutRaw)"
    if (-not $pending.Add($key)) { throw 'Duplicate pending key.' }
  }
  $all = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  $acked = [Collections.Generic.List[string]]::new()
  foreach ($key in $state.seen) {
    if (-not ($key -cmatch '^([A-Za-z0-9_-]{1,64})\|(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)Z\|(-?\d+)\|(-?\d+)$')) {
      throw 'Unexpected event format.'
    }
    # Mirror validatePunch's JSON array and UTC millisecond precision.
    $canonical = '["{0}","{1}.000Z",{2},{3}]' -f $Matches[1],$Matches[2],$Matches[3],$Matches[4]
    $hash = Get-QueueDigest $canonical
    if (-not $all.Add($hash)) { throw 'Duplicate event key.' }
    if (-not $pending.Remove($key)) { $acked.Add($hash) }
  }
  if ($pending.Count) { throw 'Pending events missing from seen set.' }
  [pscustomobject]@{
    Seen = $all.Count
    Pending = $state.pending.Count
    Acknowledged = $acked.Count
    AcknowledgedDigest = Get-SetDigest ($acked.ToArray())
    SeenDigest = Get-SetDigest @($all)
  }
} finally { $sha.Dispose() }
