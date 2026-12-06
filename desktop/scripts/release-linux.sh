#!/usr/bin/env bash
# La release del escritorio en Linux (la corre la forja, ci/release.sh, desde la raíz del repo, con
# VERSION y TAG): .deb, .rpm y .tar.gz en desktop/dist. macOS y Windows: release-macos.sh y
# release-windows.ps1, en las máquinas del dueño (dotrino-forge/bin/native-agent.sh).
set -euo pipefail
cd "$(dirname "$0")/.."
grep -q "^version = \"$VERSION\"" Cargo.toml || { echo "desktop/Cargo.toml is not at $VERSION"; exit 1; }
command -v cargo >/dev/null || [ -x "$HOME/.cargo/bin/cargo" ] || curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
export PATH=$HOME/.cargo/bin:$PATH
if command -v apt-get >/dev/null && [ "$(id -u)" = 0 ]; then apt-get update -q && apt-get install -y -q --no-install-recommends libasound2-dev libxkbcommon-dev libwayland-dev; fi
cargo test --locked
cargo build --release --locked
command -v cargo-deb >/dev/null || cargo install cargo-deb --locked
command -v cargo-generate-rpm >/dev/null || cargo install cargo-generate-rpm --locked
cargo deb --no-build
cargo generate-rpm
D=dotrino-terminal-desktop-$VERSION-linux-x64
rm -rf dist && mkdir -p "dist/$D"
cp target/release/dotrino-terminal-desktop assets/dotrino-terminal.desktop assets/xfce-helper-dotrino-terminal.desktop assets/icon.svg "dist/$D/"
tar -C dist -czf "dist/$D.tar.gz" "$D" && rm -rf "dist/$D"
cp target/debian/*.deb target/generate-rpm/*.rpm dist/
