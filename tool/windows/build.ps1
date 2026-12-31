param(
    [Parameter(Mandatory=$true)]
    [string]$NodeLicense,
    [string]$BrowserDirectory,
    [switch]$UseSystemBrowser,
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$tool = Split-Path -Parent $PSScriptRoot
$output = if ($OutputDirectory) { $OutputDirectory } else { Join-Path (Split-Path -Parent $tool) 'dist' }
$node = (Get-Command node.exe).Path
if ((& $node -p 'process.arch') -ne 'x64') { throw 'Use a Windows x64 Node.js installation to build.' }
$NodeLicense = (Resolve-Path -LiteralPath $NodeLicense).Path
if (!$UseSystemBrowser) {
    if (!$BrowserDirectory -or !(Test-Path -LiteralPath (Join-Path $BrowserDirectory 'chrome.exe'))) {
        throw 'Pass -BrowserDirectory with the extracted Chrome for Testing folder, or use -UseSystemBrowser.'
    }
}

$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$stage = Join-Path ([IO.Path]::GetTempPath()) ('visual-qa-build-' + [Guid]::NewGuid().ToString('N'))
$payload = Join-Path $stage 'payload'
$app = Join-Path $payload 'tool'
$modules = Join-Path $app 'node_modules'
try {
    New-Item -ItemType Directory -Path $modules, $output -Force | Out-Null
    Copy-Item -LiteralPath $node -Destination (Join-Path $payload 'node.exe')
    Copy-Item -LiteralPath $NodeLicense -Destination (Join-Path $payload 'Node-LICENSE.txt')
    foreach ($entry in 'server.js', 'package.json', 'lib', 'public', 'vendor', 'examples') {
        Copy-Item -LiteralPath (Join-Path $tool $entry) -Destination $app -Recurse
    }
    if (!$UseSystemBrowser) {
        Copy-Item -LiteralPath $BrowserDirectory -Destination (Join-Path $payload 'browser') -Recurse
    }

    Push-Location $tool
    try {
        $packages = 'const lock=require("./package-lock.json"); for (const [name, entry] of Object.entries(lock.packages)) if(name && !entry.dev) console.log(name)' | & $node
        if ($LASTEXITCODE -ne 0) { throw 'Could not read package-lock.json.' }
    } finally { Pop-Location }
    foreach ($package in $packages) {
        $source = Join-Path $tool $package
        if (!(Test-Path -LiteralPath $source)) { throw "Missing build dependency $package. Run npm ci in tool." }
        $target = Join-Path $app $package
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
        Copy-Item -LiteralPath $source -Destination $target -Recurse
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = Join-Path $stage 'payload.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($payload, $archive, [IO.Compression.CompressionLevel]::Optimal, $false)
    $exe = Join-Path $output 'VisualQA.exe'
    & $compiler /nologo /target:winexe /platform:x64 "/out:$exe" "/resource:$archive,payload.zip" `
        /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll `
        /reference:System.Windows.Forms.dll (Join-Path $PSScriptRoot 'Launcher.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Could not build VisualQA.exe.' }
    Get-Item -LiteralPath $exe
} finally {
    if (Test-Path -LiteralPath $stage) {
        $resolved = (Resolve-Path -LiteralPath $stage).Path
        if ($resolved -eq $stage) { Remove-Item -LiteralPath $resolved -Recurse -Force }
    }
}
