# Install or update JobFinder on Windows. In PowerShell:
#   irm https://github.com/magnanijeevesh/JobFinder/releases/latest/download/install.ps1 | iex
# Your CV, search settings, job list and resumes are not touched.
& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'  # the progress bar makes downloads very slow
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $url = 'https://github.com/magnanijeevesh/JobFinder/releases/latest/download/JobFinder-Setup.zip'
    $work = Join-Path ([IO.Path]::GetTempPath()) ('JobFinder-' + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $work | Out-Null
    try {
        $package = $env:JOBFINDER_PACKAGE  # both variables are for testing
        if (-not $package) {
            $package = Join-Path $work 'JobFinder-Setup.zip'
            Write-Host 'Downloading JobFinder...'
            Invoke-WebRequest -Uri $url -OutFile $package -UseBasicParsing
        }
        Expand-Archive -Path $package -DestinationPath $work
        $setup = Join-Path $work 'JobFinder-Setup\local-ai\install.ps1'
        if (-not (Test-Path $setup)) { throw 'The download is incomplete.' }
        $options = @()
        if ($env:JOBFINDER_FOLDER) { $options = '-Target', "$env:JOBFINDER_FOLDER\app", '-ShortcutFolder', $env:JOBFINDER_FOLDER, '-NoOpen' }
        # A separate PowerShell, because this PC may not allow script files otherwise.
        & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $setup @options
    }
    finally { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
}
