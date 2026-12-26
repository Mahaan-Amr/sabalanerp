# Check the host process inventory only when Winmgmt is already running.
$ErrorActionPreference='Stop'
if((Get-Service Winmgmt).Status -ne 'Running'){throw 'CIM unavailable'}
$rows=@(Get-CimInstance Win32_Process -Filter "Name='wsl.exe' OR Name='wslhost.exe' OR Name='wslservice.exe'")
$svc=@($rows | Where-Object Name -eq wslservice.exe)
if($svc.Count -ne 1){throw 'WSL status unknown'}
foreach($p in $rows){
 if($p.Name -eq 'wslservice.exe'){continue}
 $line=$p.CommandLine
 if(!$line -or $line -match 'sabalanerp-qa|cbd0dbac-8ee7-4174-b9fd-b074c5374279'){throw 'cold boundary'}
 if($p.Name -eq 'wsl.exe' -and $line -match 'docker-desktop'){continue}
 if($p.Name -eq 'wslhost.exe' -and $p.ParentProcessId -eq $svc[0].ProcessId -and $line -match ' --vm-id ' -and $line -notmatch ' --distro-id '){continue}
 if($p.Name -eq 'wslhost.exe' -and $line -match ' --distro-id ' -and ($rows | Where-Object {$_.ProcessId -eq $p.ParentProcessId -and $_.Name -eq 'wsl.exe' -and $_.CommandLine -match 'docker-desktop'})){continue}
 throw 'unknown WSL activity'
}
'No QA distro host observed'

if ((Get-FileHash -LiteralPath "$PSScriptRoot/cold-qa-reader.py").Hash.ToLowerInvariant() -cne 'cf5d309b1b387c441157b20a7e4b4220326a14e9f45f03a2358c2e4f71500786') {throw 'reader pin'}
& "$env:LOCALAPPDATA\Microsoft\WindowsApps\python.exe" -IBS "$PSScriptRoot/cold-qa-reader.py"
if ($LASTEXITCODE -ne 0) {throw 'cold inspection refused'}
