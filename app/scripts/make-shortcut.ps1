$ErrorActionPreference = 'Stop'
$appDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$electron = Join-Path $appDir 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $electron -PathType Leaf)) { throw 'Electron is missing. Run npm install and npm start from the app folder first.' }
# Construct the localized name without depending on Windows PowerShell's script encoding.
$name = -join [char[]](0x8ba2,0x5355,0x52a9,0x624b)
$destination = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) ($name + '.lnk')
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($destination)
$launcher = (-join [char[]](0x542f,0x52a8)) + $name + '.cmd'
$link.TargetPath = Join-Path $appDir $launcher
$link.Arguments = ''
$link.WindowStyle = 7
$link.WorkingDirectory = $appDir
$link.IconLocation = $electron
$link.Save()
$destination
