#!/usr/bin/env bash
# La release del escritorio en macOS: «Dotrino Terminal.app» universal (arm64 + x86_64) en un .zip
# en desktop/dist. La corre dotrino-forge/bin/native-agent.sh en la Mac, desde la raíz del repo.
set -euo pipefail
cd "$(dirname "$0")/.."
grep -q "^version = \"$VERSION\"" Cargo.toml || { echo "desktop/Cargo.toml is not at $VERSION"; exit 1; }
rustup target add aarch64-apple-darwin x86_64-apple-darwin >/dev/null
cargo build --release --locked --target aarch64-apple-darwin
cargo build --release --locked --target x86_64-apple-darwin
mkdir -p target/universal
lipo -create -output target/universal/dotrino-terminal-desktop \
  target/aarch64-apple-darwin/release/dotrino-terminal-desktop \
  target/x86_64-apple-darwin/release/dotrino-terminal-desktop
sh scripts/macos-bundle.sh target/universal universal
