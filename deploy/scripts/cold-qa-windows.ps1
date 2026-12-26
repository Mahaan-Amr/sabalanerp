# Local, read-only indicators only. Never resolve a shortcut or run an action.
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$pattern='(?i)(?<![\w-])sabalanerp-qa(?![\w-])|cbd0dbac-8ee7-4174-b9fd-b074c5374279|D:[\\/]WSL[\\/]sabalanerp-qa-2404'
$summary=[ordered]@{task=0;enabledTask=0;taskName=0;service=0;autoService=0;run=0;startupName=0;
    defaultIsQa=$false;incomplete=0;startAuthorized=$false}
$base='Software\Microsoft\Windows\CurrentVersion\Lxss'
$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($base,$false)
try {
    $id=$key.GetValue('DefaultDistribution',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    if (!$id) {$summary.incomplete++} else {$summary.defaultIsQa=($id -match $pattern)}
} finally {$key.Dispose()}

function Search-Registry([Microsoft.Win32.RegistryKey]$Root,[string]$Path,[bool]$Services) {
    $key=$Root.OpenSubKey($Path,$false)
    if (!$key) {return}
    try {
        $raw=[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames
        if ($Services) {
            foreach ($sub in $key.GetSubKeyNames()) {
                $child=$null
                try {
                    $child=$key.OpenSubKey($sub,$false)
                    if ($sub -match $pattern -or $child.GetValue('ImagePath','',$raw) -match $pattern) {
                        $summary.service++
                        if ($child.GetValue('Start',-1) -in 0,1,2) {$summary.autoService++}
                    }
                } catch {$summary.incomplete++} finally {if ($child) {$child.Dispose()}}
            }
        } else {
            foreach ($name in $key.GetValueNames()) {
                if ($name -match $pattern -or $key.GetValue($name,'',$raw) -match $pattern) {$summary.run++}
            }
        }
    } finally {$key.Dispose()}
}
Search-Registry ([Microsoft.Win32.Registry]::LocalMachine) 'SYSTEM\CurrentControlSet\Services' $true
foreach ($root in @([Microsoft.Win32.Registry]::CurrentUser,[Microsoft.Win32.Registry]::LocalMachine)) {
    foreach ($branch in @('Software','Software\WOW6432Node')) {
        foreach ($suffix in @('Run','RunOnce','Policies\Explorer\Run')) {
            Search-Registry $root "$branch\Microsoft\Windows\CurrentVersion\$suffix" $false
        }
    }
}

function Inspect-Folder($Folder) {
    try {
        foreach ($task in $Folder.GetTasks(1)) {
            try {
                if ($task.Path -match $pattern) {$summary.taskName++}
                foreach ($action in $task.Definition.Actions) {
                    if ($action.Type -eq 0 -and
                        ($action.Path -match $pattern -or $action.Arguments -match $pattern -or
                         $action.WorkingDirectory -match $pattern)) {
                        $summary.task++
                        if ($task.Enabled) {$summary.enabledTask++}
                    }
                }
            } catch {$summary.incomplete++}
        }
        foreach ($sub in $Folder.GetFolders(0)) {Inspect-Folder $sub}
    } catch {$summary.incomplete++}
}
if ((Get-Service Schedule).Status -ne 'Running') {throw 'No active scheduler'}
$scheduler=New-Object -ComObject Schedule.Service
$scheduler.Connect()
Inspect-Folder ($scheduler.GetFolder('\'))
foreach ($path in @('C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Startup',
        'C:\Users\PC\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup')) {
    $dir=[IO.DirectoryInfo]::new($path)
    while ($null -ne $dir) {
        if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Startup location unknown'
        }
        $dir=$dir.Parent
    }
    foreach ($item in [IO.Directory]::EnumerateFileSystemEntries($path)) {
        if ([IO.Path]::GetFileName($item) -match $pattern) {$summary.startupName++}
    }
}
$summary | ConvertTo-Json -Compress
