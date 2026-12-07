#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
  throw 'Run this setup on the Windows PC.'
}

function Refresh-Path {
  # 2 is the system-wide Path. 1 is the signed-in person's Path.
  $systemPath = [Environment]::GetEnvironmentVariable('Path', 2)
  $userPath = [Environment]::GetEnvironmentVariable('Path', 1)
  $extra = @(
    'C:\Program Files\nodejs',
    'C:\Program Files\Git\cmd',
    'C:\Program Files\GitHub CLI',
    (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\Scripts')
  ) -join ';'
  $env:Path = "$extra;$systemPath;$userPath"
}

function Install-IfMissing($command, $wingetId) {
  Refresh-Path
  if (Get-Command $command -ErrorAction SilentlyContinue) { return }
  Write-Host "Installing $command..."
  & winget install --id $wingetId -e --accept-package-agreements --accept-source-agreements
  Refresh-Path
  if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
    throw "Could not install $command. Close this window, right-click setup-windows.bat, choose Run as administrator, and try again."
  }
}

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Resolve-Path (Join-Path $here '..')
Set-Location $repo

if (-not (Test-Path (Join-Path $repo '.git'))) {
  throw 'This folder is a copy without the project history. Clone the project from GitHub, then run setup from that folder. A downloaded zip cannot publish the page.'
}

if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
  throw 'Windows does not have winget. Install App Installer from the Microsoft Store, then run setup again.'
}

Install-IfMissing node OpenJS.NodeJS.LTS
Install-IfMissing git Git.Git
Install-IfMissing gh GitHub.cli
Install-IfMissing python Python.Python.3.12

Write-Host 'Installing the 3D packager...'
& python -m pip install --user --upgrade usd-core numpy
if ($LASTEXITCODE -ne 0) { throw 'Could not install the 3D packager. Run setup again.' }

$toolDir = Join-Path $env:LOCALAPPDATA 'Artesao3DShare'
New-Item -ItemType Directory -Force -Path $toolDir | Out-Null
$fbx = Join-Path $toolDir 'FBX2glTF.exe'
if (-not (Test-Path $fbx)) {
  Write-Host 'Downloading the FBX converter...'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $url = 'https://github.com/facebookincubator/FBX2glTF/releases/download/v0.9.7/FBX2glTF-windows-x64.exe'
  Invoke-WebRequest -Uri $url -OutFile $fbx
}

Write-Host 'Installing the project tools...'
& npm install
if ($LASTEXITCODE -ne 0) { throw 'The project tools could not be installed. Run setup again.' }

$configDir = Join-Path $env:USERPROFILE '.artesao-3d-share'
New-Item -ItemType Directory -Force -Path $configDir | Out-Null
$configPath = Join-Path $configDir 'config.json'
$email = ''
try { $email = (& git config --global user.email) } catch { $email = '' }
if (-not (Test-Path $configPath)) {
  @{
    githubToken = ''
    gitName = 'Thomas Ross'
    gitEmail = "$email"
    pagesUrl = 'https://artesaofinefurniture.github.io/artesao-3d-models'
    branch = 'main'
    remote = 'origin'
    fbx2gltf = $fbx
  } | ConvertTo-Json | ForEach-Object {
    # Plain UTF-8 without a byte order mark, so the tool can read it.
    [IO.File]::WriteAllText($configPath, $_, (New-Object System.Text.UTF8Encoding $false))
  }
} else {
  Write-Host "Left the existing config in place: $configPath"
}

$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'Artesão 3D Share.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $here 'launch.bat'
$shortcut.WorkingDirectory = "$($repo.Path)"
$shortcut.WindowStyle = 7
$shortcut.Description = 'Create a private 3D link for a client'
$shortcut.Save()

Write-Host ''
Write-Host 'Setup is finished.'
Write-Host "Desktop shortcut: $shortcutPath"
Write-Host "Config file: $configPath"
Write-Host ''
Write-Host 'Before the first link, do one of these:'
Write-Host '  1. In PowerShell, run: gh auth login'
Write-Host '  2. Or paste a GitHub token into githubToken in the config file, and your email into gitEmail.'
Write-Host '     GitHub: Settings, Developer settings, Personal access tokens, Fine-grained token.'
Write-Host '     Limit it to this furniture project. Contents: Read and write.'
Write-Host ''
Write-Host 'Then double-click Artesão 3D Share on the desktop.'
