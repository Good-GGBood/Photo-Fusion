$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) { throw 'Please install Node.js 24+ and pnpm first.' }
if (-not (Test-Path -LiteralPath 'src-vite\node_modules')) {
    pnpm --dir src-vite install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
}
Write-Output 'Photo Fusion demo: http://127.0.0.1:3581/fusion-preview.html'
pnpm --dir src-vite preview:fusion
