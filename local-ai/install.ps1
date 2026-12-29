# Installs JobFinder for the current Windows user. Safe to run again: it skips what is
# already there and never overwrites cv.md, portals.yml or the job list.
param([string]$Target = "$env:USERPROFILE\JobFinder", [string]$ShortcutFolder = [Environment]::GetFolderPath('Desktop'), [switch]$NoOpen)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$source = Split-Path $PSScriptRoot
$model = 'qwen3.5:4b'
$home2 = "$env:LOCALAPPDATA\JobFinder"
$notes = @()

function Write-Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Update-Path {
  $env:Path = (@($env:Path) + [Environment]::GetEnvironmentVariable('Path', 'Machine') + [Environment]::GetEnvironmentVariable('Path', 'User')) -join ';'
}
# Runs a program; its warnings on stderr must not count as failures.
function Invoke-Tool([string]$exe, [string[]]$list, [switch]$Quiet) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { if ($Quiet) { & $exe @list 2>&1 | Out-Null } else { & $exe @list | Out-Host } } finally { $ErrorActionPreference = $old }
  return $LASTEXITCODE
}
function Install-App($id, $name) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw "Windows' own installer (winget) is missing. Install 'App Installer' from the Microsoft Store, then run this again." }
  Write-Host "Installing $name. Windows may ask for permission: choose Yes."
  $code = Invoke-Tool 'winget' @('install', '--id', $id, '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements')
  Update-Path
  return $code
}
function Test-Node {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return $false }
  $v = [version]((& node -p 'process.versions.node') -replace '-.*')
  return ($v -ge [version]'23.4.0') -or ($v.Major -eq 22 -and $v -ge [version]'22.19.0')
}
function Find-Python {
  $places = @("$env:LOCALAPPDATA\Programs\Python\Python312\python.exe", "$env:ProgramFiles\Python312\python.exe")
  $places += @(Get-Command python -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source } | Where-Object { $_ -notlike '*\WindowsApps\*' })
  foreach ($p in $places) {
    if (-not (Test-Path $p)) { continue }
    $ok = & $p -c "import sys; print((3,10) <= sys.version_info[:2] <= (3,13) and sys.maxsize > 2**32)"
    if ($ok -eq 'True') { return $p }
  }
  return $null
}
function Test-Ollama { try { Invoke-RestMethod 'http://127.0.0.1:11434/api/tags' -TimeoutSec 4 } catch { $null } }

try {
  Write-Host 'JobFinder setup. This downloads about 6 GB and can take 30 to 60 minutes.'
  if ([Environment]::OSVersion.Version.Major -lt 10 -or -not [Environment]::Is64BitOperatingSystem) { throw 'JobFinder needs 64-bit Windows 10 or 11.' }

  $inPlace = (Test-Path "$source\cv.md") -or $source -eq $Target
  $server = "$(if ($inPlace) { $source } else { $Target })\local-ai\gui\server.mjs"
  if (Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($server) }) { throw 'JobFinder is open. Close it, then run this again.' }

  Write-Step '1 of 7: JobFinder files'
  if ($inPlace) { $Target = $source; Write-Host "Using this folder: $Target" }
  else {
    # An update keeps the score keywords, which the user may have edited.
    $keep = @(); if (Test-Path "$Target\local-ai\gui\keywords.txt") { $keep = '/XF', "$source\local-ai\gui\keywords.txt" }
    $code = Invoke-Tool 'robocopy' (@($source, $Target, '/E', '/XD', "$source\.git", "$source\node_modules") + $keep + @('/NFL', '/NDL', '/NJH', '/NJS', '/NP'))
    if ($code -ge 8) { throw "The files could not be copied to $Target." }
    Write-Host "Copied to $Target"
  }
  $firstCv = -not (Test-Path "$Target\cv.md")
  if ($firstCv) { Copy-Item "$Target\local-ai\starter\starter-cv.md" "$Target\cv.md" }
  if (-not (Test-Path "$Target\portals.yml")) { Copy-Item "$Target\local-ai\starter\starter-search.yml" "$Target\portals.yml" }
  if (-not (Test-Path "$Target\.env")) { Set-Content "$Target\.env" "OLLAMA_BASE_URL=http://localhost:11434`r`nOLLAMA_MODEL=$model" -Encoding ascii }

  Write-Step '2 of 7: Node.js'
  if (-not (Test-Node)) { $null = Install-App 'OpenJS.NodeJS.LTS' 'Node.js'; if (-not (Test-Node)) { throw 'Node.js is not ready. Restart the PC and run this again.' } }
  Write-Host 'Ready.'

  Write-Step '3 of 7: Python and the window'
  $py = "$home2\venv\Scripts\python.exe"
  $hasQt = (Test-Path $py) -and ((Invoke-Tool $py @('-c', 'import PySide6.QtWebEngineWidgets') -Quiet) -eq 0)
  if (-not $hasQt) {
    $base = Find-Python
    if (-not $base) { $null = Install-App 'Python.Python.3.12' 'Python'; $base = Find-Python }
    if (-not $base) { throw 'Python is not ready. Restart the PC and run this again.' }
    if ((Invoke-Tool $base @('-m', 'venv', "$home2\venv")) -ne 0) { throw 'The Python folder could not be created.' }
    if ((Invoke-Tool $py @('-m', 'pip', 'install', '--disable-pip-version-check', '--quiet', 'PySide6==6.12.1')) -ne 0) { throw 'The window (PySide6) could not be installed. Check the internet connection and run this again.' }
  }
  Write-Host 'Ready.'

  Write-Step '4 of 7: Job search'
  Push-Location $Target
  try { if ((Invoke-Tool 'cmd' @('/c', 'npm ci --no-audit --no-fund --loglevel=error')) -ne 0) { throw 'The job search parts could not be installed. Check the internet connection and run this again.' } } finally { Pop-Location }
  Write-Host 'Ready.'

  Write-Step '5 of 7: Resume maker (LaTeX)'
  if (-not (Get-Command lualatex -ErrorAction SilentlyContinue)) {
    $null = Install-App 'MiKTeX.MiKTeX' 'MiKTeX'
    foreach ($d in "$env:LOCALAPPDATA\Programs\MiKTeX\miktex\bin\x64", "$env:ProgramFiles\MiKTeX\miktex\bin\x64") { if (Test-Path $d) { $env:Path = "$d;$env:Path" } }
    # Fetch missing LaTeX packages without asking.
    if (Get-Command initexmf -ErrorAction SilentlyContinue) { $null = Invoke-Tool 'initexmf' @('--set-config-value', '[MPM]AutoInstall=1') -Quiet }
  }
  if (Get-Command lualatex -ErrorAction SilentlyContinue) {
    Write-Host 'Testing it. The first time can take several minutes.'
    $work = Join-Path $env:TEMP "jobfinder-tex-$PID"; $null = New-Item -ItemType Directory $work
    $tex = [IO.File]::ReadAllText("$Target\templates\custom-resume.tex")
    $tex = ($tex.Substring(0, $tex.IndexOf('\begin{document}')) -replace '\{\{[A-Z0-9_]+\}\}', 'Test') + "\begin{document}Test\end{document}"
    [IO.File]::WriteAllText("$work\test.tex", $tex)
    Push-Location $work
    try { $code = Invoke-Tool 'lualatex' @('-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', 'test.tex') -Quiet } finally { Pop-Location }
    if ($code -eq 0 -and (Test-Path "$work\test.pdf")) { Write-Host 'Ready.' } else { $notes += 'The resume maker failed its test. Open "MiKTeX Console", install all updates, then run this installer again.' }
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  } else { $notes += 'MiKTeX is not ready, so resumes cannot be made yet. Restart the PC and run this installer again.' }

  Write-Step '6 of 7: Local AI'
  $ram = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
  if ($ram -lt 12) { $notes += "The local AI was skipped: it needs 12 GB of memory and this PC has $ram GB. Everything else works without it." }
  else {
    if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) { $null = Install-App 'Ollama.Ollama' 'Ollama' }
    if (-not (Test-Ollama) -and (Test-Path "$env:LOCALAPPDATA\Programs\Ollama\ollama app.exe")) { Start-Process "$env:LOCALAPPDATA\Programs\Ollama\ollama app.exe" -WindowStyle Hidden }
    for ($i = 0; $i -lt 30 -and -not (Test-Ollama); $i++) { Start-Sleep 1 }
    $tags = Test-Ollama
    if (-not $tags) { $notes += 'Ollama did not start, so the AI fit check is off. Open Ollama, then run this installer again.' }
    elseif ($tags.models.name -contains $model) { Write-Host 'Ready.' }
    elseif ((Invoke-Tool 'ollama' @('pull', $model)) -ne 0) { $notes += 'The AI model could not be downloaded. Run this installer again to retry.' }
  }

  Write-Step '7 of 7: Shortcut'
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut("$ShortcutFolder\JobFinder.lnk")
  $s.TargetPath = "$home2\venv\Scripts\pythonw.exe"; $s.Arguments = "`"$Target\local-ai\gui\desktop.py`""
  $s.WorkingDirectory = $Target; $s.IconLocation = "$Target\local-ai\gui\jobfinder.ico"; $s.Save()
  Write-Host 'JobFinder is on the desktop.'

  Write-Host "`nDone." -ForegroundColor Green
  foreach ($n in $notes) { Write-Host "- $n" -ForegroundColor Yellow }
  if ($firstCv) { Write-Host "`nNext: replace the example text in cv.md with your own CV and save it, then open JobFinder." }
  if (-not $NoOpen) { if ($firstCv) { Start-Process notepad "`"$Target\cv.md`"" } else { Start-Process "$ShortcutFolder\JobFinder.lnk" } }
} catch {
  Write-Host "`nSetup stopped: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
