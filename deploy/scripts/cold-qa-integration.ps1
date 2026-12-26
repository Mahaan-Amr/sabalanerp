# Host settings only. No daemon, executable, live context or guest connection.
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$qa='sabalanerp-qa'
$root='C:\Users\PC\AppData\Roaming\Docker'
$files=@("$root\settings-store.json","$root\settings.json","C:\ProgramData\DockerDesktop\admin-settings.json")
foreach ($file in $files) {
    $parts=$file.Split('\')
    $current='C:\'
    $seen=$true
    foreach ($part in $parts[1..($parts.Length-1)]) {
        $current=[IO.Path]::Combine($current,$part)
        try {$item=Get-Item -LiteralPath $current -Force}
        catch [System.Management.Automation.ItemNotFoundException] {$seen=$false;break}
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Indirect settings path'}
    }
    $result=[ordered]@{source=$parts[-1];present=$seen;effectiveIntegration='UNKNOWN';startAuthorized=$false}
    if ($seen) {
        if ($item.PSIsContainer -or $item.Length -gt 1048576) {throw 'Unexpected settings file'}
        $settings=Get-Content -LiteralPath $file -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
        if ($settings -isnot [Collections.IDictionary]) {throw 'Unexpected settings format'}
        foreach ($field in @('integratedWslDistros','enableIntegrationWithDefaultWslDistro')) {
            $matchesForField=@($settings.Keys | Where-Object {$_ -ieq $field})
            if ($matchesForField.Count -ne 1) {$result[$field]='UNRESOLVED';continue}
            $value=$settings[$matchesForField[0]]
            if ($value -is [Collections.IDictionary]) {$value=$value['value']}
            if ($field -eq 'integratedWslDistros' -and $value -is [array] -and
                    !@($value | Where-Object {$_ -isnot [string]}).Count) {
                $result[$field]=($value -icontains $qa)
            } elseif ($field -eq 'enableIntegrationWithDefaultWslDistro' -and $value -is [bool]) {
                $result[$field]=$value
            } else {$result[$field]='UNRESOLVED'}
        }
    }
    $result | ConvertTo-Json -Compress
}
