# La release del escritorio en Windows: el .exe en un .zip en desktop\dist. La corre
# dotrino-forge/bin/native-agent.sh en la VM de Windows, desde la raíz del repo, con VERSION y TAG.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
if (-not (Select-String -Path Cargo.toml -Pattern "^version = `"$env:VERSION`"" -Quiet)) { throw "desktop/Cargo.toml is not at $env:VERSION" }
cargo test --locked
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
cargo build --release --locked
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$d = "dotrino-terminal-desktop-$env:VERSION-windows-x64"
if (Test-Path dist) { Remove-Item -Recurse -Force dist }
New-Item -ItemType Directory -Force "dist/$d" | Out-Null
Copy-Item target/release/dotrino-terminal-desktop.exe "dist/$d/"
Compress-Archive -Path "dist/$d" -DestinationPath "dist/$d.zip" -Force
Remove-Item -Recurse -Force "dist/$d"
