# Windows-side response only. Keep the original observer's JSON bytes intact.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Challenge,
    [string]$BackingFile
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$request = $Challenge | ConvertFrom-Json
if ($request.format -cne 'sabalan-synthetic-physical-request/v1' -or
    $request.nonce -cnotmatch '^[a-f0-9]{64}$' -or
    $request.stage -cnotin @('current','accounting','reader','day','paper')) { throw 'INVALID_CHALLENGE' }
$observer = Join-Path $PSScriptRoot 'erp-edge-qa-physical.ps1'
if ((Get-FileHash -LiteralPath $observer -Algorithm SHA256).Hash -ine $request.observerSha256) {
    throw 'OBSERVER_CHANGED'
}
$bytes = [Text.Encoding]::UTF8.GetBytes([string](& $observer -QaPlanSha256 $request.qaPlanSha256 -Witness $request.witness -BackingFile $BackingFile))
$hash = [Security.Cryptography.SHA256]::Create()
try { $pin = [BitConverter]::ToString($hash.ComputeHash($bytes)).Replace('-','').ToLowerInvariant() }
finally { $hash.Dispose() }
[ordered]@{
    format='sabalan-synthetic-physical-response/v1'
    stage=$request.stage
    nonce=$request.nonce
    sha256=$pin
    body=[Convert]::ToBase64String($bytes)
} | ConvertTo-Json -Compress
