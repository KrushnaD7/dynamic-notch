# One-time setup for the Dynamic Island.
#   powershell -ExecutionPolicy Bypass -File setup.ps1
# Installs dependencies, connects Claude Code (hooks), and adds Desktop + Start Menu shortcuts.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root

Write-Host '1/4  Installing Electron...'
npm install --no-fund --no-audit | Out-Null

Write-Host '2/4  Installing Python media packages...'
python -m pip install --quiet -r helper\requirements.txt

Write-Host '3/4  Connecting Claude Code (adds hooks to every account''s settings.json; backups saved as *.island-backup)...'
node scripts\make-icon.js | Out-Null
node scripts\hooks.js install

Write-Host '4/4  Creating shortcuts...'
$shell = New-Object -ComObject WScript.Shell
$targets = @(
  [Environment]::GetFolderPath('Desktop'),
  (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs')
)
foreach ($dir in $targets) {
  $lnk = $shell.CreateShortcut((Join-Path $dir 'Dynamic Island.lnk'))
  $lnk.TargetPath = 'wscript.exe'
  $lnk.Arguments = '"' + (Join-Path $root 'Start Island.vbs') + '"'
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = (Join-Path $root 'assets\icon.ico')
  $lnk.Description = 'Dynamic Island: music + Claude Code status'
  $lnk.Save()
}

Write-Host ''
Write-Host 'Done. Start it from the "Dynamic Island" shortcut. Right-click its tray icon for options'
Write-Host '(including "Start with Windows"). Restart any open Claude sessions so they pick up the hooks.'
